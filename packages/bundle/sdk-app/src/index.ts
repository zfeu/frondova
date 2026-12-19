/**
 * The SDK profile's command-line and stdin-lifetime provider. A successful
 * parse publishes {@link SDK_APP_STARTUP_SERVICE}; the JSON-RPC server waits
 * for that service, so help starts no transport.
 * @module @deepseek-ai/dsh-sdk-app
 */

import { Command } from 'commander'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { exitOnStdinEnd, parseCmdline } from '@deepseek-ai/dsh-cmdline'

/** Stable Cordis plugin name. */
export const name = 'sdk-app-startup'

/** Launcher service required before this app can parse its invocation. */
export const inject = ['cmdlineArgs']

/** Service the JSON-RPC server row waits for before claiming stdio. */
export const SDK_APP_STARTUP_SERVICE = 'sdkAppStartup'

/** SDK stdio startup configuration. */
export interface Config {
  /** Profile name rendered in help and diagnostics (default `sdk`). */
  profile?: string
}

/** Validate and default SDK stdio startup configuration. */
export const Config: z<Config> = z.object({
  profile: z.string().default('sdk'),
})

/**
 * Build this app's zero-option command and help.
 * @param profile - selected profile name rendered in the command grammar.
 * @returns a fresh program for one invocation.
 */
function sdkCommand(profile: string): Command {
  const configuredTitle = process.env.DSH_CLIENT_TITLE?.trim()
  // sdk-minimal 是刻意保留的上游中性示例（不注入产品层），帮助文案保持上游原样。
  const surfaceName = profile === 'sdk-minimal' || configuredTitle === undefined || configuredTitle === ''
    ? 'DeepSeek Harness'
    : configuredTitle === 'Frondova' ? '元多叶' : configuredTitle
  return new Command()
    .name(`dsh --profile ${profile}`)
    .description(`Serve ${surfaceName} SDK clients over stdio JSON-RPC.`)
    .helpOption('-h, --help', 'show this help')
    .addHelpText('after', `
Example:
  dsh --profile ${profile}     serve one SDK runtime until its client disconnects
`)
}

/**
 * Accept an SDK profile invocation, publish readiness, and bind EOF to the
 * launcher's bounded shutdown.
 * @param ctx - plugin context carrying command-line and exit launcher values.
 * @param config - selected profile identity for command help.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const program = sdkCommand(config.profile ?? 'sdk')
  program.action(() => {
    exitOnStdinEnd(ctx, 'sdk-app.stdin')
    ctx.provide(SDK_APP_STARTUP_SERVICE, { accepted: true })
  })
  parseCmdline(ctx, program)
}
