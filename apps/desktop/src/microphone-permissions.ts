/** Microphone access belongs to the primary application frame and the operating system; other permissions are allow-listed. */
import { systemPreferences, type Session, type WebContents } from 'electron'

function applicationFrame(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'dsh-app:' && parsed.hostname === 'app'
  } catch (_error) { return false /* Invalid frame URLs cannot request microphone access. */ }
}

/**
 * Non-media permissions the product itself uses. Everything not listed is
 * denied instead of inheriting Electron's grant-by-default: a future remote
 * page inside the primary session must never become a silent grant channel.
 * - fullscreen: viewer surfaces that expand to the whole window.
 * - pointerLock: interactive previews that capture the mouse.
 * - clipboard-sanitized-write: in-app copy actions (reads go through IPC).
 */
const GRANTED_PERMISSIONS: ReadonlySet<string> = new Set(['fullscreen', 'pointerLock', 'clipboard-sanitized-write'])

/**
 * Handle permission requests from the owned application window.
 * @param session - application's browser session.
 * @param primary - current primary window contents, absent while no window is open.
 */
export function installMicrophonePermissions(session: Pick<Session, 'setPermissionCheckHandler' | 'setPermissionRequestHandler'>, primary: () => WebContents | undefined): void {
  session.setPermissionCheckHandler((contents, permission, origin, details) => {
    if (permission !== 'media') return GRANTED_PERMISSIONS.has(permission)
    return contents != null && contents === primary() && details.isMainFrame
      && applicationFrame(origin) && details.mediaType === 'audio'
      && (process.platform !== 'darwin' || systemPreferences.getMediaAccessStatus('microphone') === 'granted')
  })
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (permission !== 'media') { callback(GRANTED_PERMISSIONS.has(permission)); return }
    const allowed = contents === primary() && details.isMainFrame && applicationFrame(details.requestingUrl)
      && 'mediaTypes' in details && details.mediaTypes.length === 1 && details.mediaTypes[0] === 'audio'
    if (!allowed) { callback(false); return }
    if (process.platform !== 'darwin') { callback(true); return }
    void systemPreferences.askForMediaAccess('microphone').then(callback, () => { callback(false) })
  })
}
