/**
 * Pin the in-app update installer to the directory of the running application.
 *
 * electron-updater appends `/D=<installDirectory>` only when that field is set;
 * otherwise the NSIS installer reuses whatever directory the registry records.
 * A user who installed outside that directory (or a test harness with an
 * isolated install path) would receive a second copy in the old location.
 */

/**
 * @param updater - Electron updater owned by the Desktop coordinator.
 * @param executable - Absolute path of the running application executable.
 * @returns The directory passed to the installer.
 */
export function pinUpdateInstallDirectory(
  updater: object,
  executable: string,
): string {
  const directory = executable.replace(/[\\/][^\\/]+$/u, '')
  if (directory === '' || directory === executable) {
    throw new Error(`desktop update: cannot derive the install directory from ${executable}`)
  }
  // The NsisUpdater field is not in the public AppUpdater declarations.
  ;(updater as { installDirectory?: string }).installDirectory = directory
  return directory
}
