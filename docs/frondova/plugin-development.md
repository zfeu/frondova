# Frondova Plugin Development Guide

English | [中文](plugin-development.zh.md)

This guide explains how to develop a **distributable standalone plugin** for Frondova (元多叶): a plugin that users install, uninstall, enable, and disable independently and that appears on the Plugins page — not a built-in static card.

Frondova's plugin runtime, loader, and package format are identical to the upstream DSH engine (native, not forked). This guide adds only the **Frondova layer** conventions for naming, packaging, and publishing. For engine-level plugin mechanics (`apply (ctx)`, lifecycle, services, events, config), see [Engine documentation](#engine-docs) at the end — that is the authoritative reference.

## 1. Two kinds of plugins

| | Built-in plugin | Standalone plugin (this guide) |
|---|---|---|
| Source | Shipped with the installer | Installed by the user from npm / Git |
| Plugins page | Read-only card, no toggle | Enable/disable toggle |
| Install/uninstall | No | Yes |
| Hot reload | No | Yes (in forms that support it) |

Built-in plugins are part of the product (plugin manager, loader, gateway, web server, tool registry, and so on), maintained by the product, and not open for development. **You build a standalone plugin.**

## 2. What a plugin is

A Cordis plugin is a module that named-exports an `apply` function. When Cordis loads it, it calls`apply` with a **context** `ctx`; the plugin registers everything it contributes (tools, services, events, commands, UI) through `ctx`. Registration is an effect and is undone on unload.

```ts
import type { Context } from '@deepseek-ai/cordis'

export const name = 'hello'
export function apply(ctx: Context) {
  console.log('hello from my first plugin')
}
```

`name` is optional display metadata used to label the plugin in diagnostics.

## 3. Register a tool (minimal working example)

A tool is a capability the agent can call. This registers a `greet` tool:

```ts
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'

export const name = 'greet-tool'
export const inject = ['tools']

export function apply(ctx: Context) {
  ctx.tools.register(defineTool({
    name: 'greet',
    description: 'Greet the named person.',
    parameters: {
      name: { type: 'string', required: true, description: 'Who to greet' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      return `Hello, ${args.name}!`
    },
  }))
}
```

`inject = ['tools']` declares a dependency on the `tools` service: Cordis waits until that service is ready before calling `apply`.

## 4. Make it a distributable bundle

A standalone plugin must be an **npm package** that declares itself a bundle in `package.json`:

```json
{
  "name": "@your-scope/dsh-plugin-greet",
  "version": "0.1.0",
  "type": "module",
  "main": "index.js",
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" }
  }
}
```

`cordis.patch.yml` declares which plugin rows this bundle injects into a profile:

```yaml
- insert:
    - id: greet-tool
      name: '@your-scope/dsh-plugin-greet'
```

Key points:

- **Two manifests, never mixed**: `dsh.bundle` (this package is a bundle, with a patch) and `dsh.profile` (this package is a profile, listing bundles to compose) are different roles; one`package.json` declares exactly one.
- **Icon and localization**: you can provide an `icon` (the `icon` field in `package.json`) and `locale/*.json` with `meta.title` / `meta.description` for the Plugins page and market. Titles and descriptions in more languages make the plugin readable to more users.

## 5. Naming and ownership conventions

- Use `@frondova/*` or your own npm scope for your plugins; do not take the upstream `@deepseek-ai/*` namespace.
- Plugin **identifiers** (package name, plugin ID, config keys, protocol routes) are compatibility contracts: once published, do not rename them; add a new name instead of renaming an existing contract.
- Plugins must not rewrite the upstream engine or plugin runtime; contribute capabilities through the `ctx` seams, not by changing the core.

## 6. Verify locally

During development, install and enable your plugin in a local profile and observe the Plugins page and runtime behavior:

```sh
dsh plugin --profile <your-profile> add <plugin path or name>
```

`dsh plugin` is a package-manager forwarder: it initializes a core-backed profile and reconciles`dsh.profile.bundles` with installed bundle declarations. Enabling/disabling writes `disabled` in the profile's `cordis.patch.yml`; it takes effect immediately with hot reload, otherwise after a restart.

## 7. Publish and enter the market

1. **Publish to npm** (recommended) or keep it in a Git repository (pin versions with release tags).
2. Add the plugin to a **market index**: a market index is a static `index.json` listing installable bundles with titles, icons, authors, versions, and compatibility. Generate one with this repository's generator from a source list:

   ```sh
   node apps/plugin-market-generator/src/bin.ts --input plugins.txt --output site/index.json --title "Your Market"
   ```

3. Host `index.json` and its icon files on any static host (https).
4. In Frondova's **Plugins → Discover**, users add that index URL, then browse and install.

The index format (fields, versions, `engines.dsh` compatibility, and so on) is documented in[Plugin indexes and market (upstream)](../user/guide/plugin-market.md).

## 8. Compatibility

Plugins declare the engine version range they support via `engines.dsh`, for example`">=0.2.0 <0.3.0"`. The install flow evaluates compatibility and will not install an incompatible version. Publish plugin updates alongside engine releases to avoid falling behind.

## <a id="engine-docs"></a>Engine documentation (upstream)

The following are the upstream engine's authoritative plugin-development documents, included verbatim and updated with upstream syncs; Frondova does not modify their content. `DSH` in them means the engine itself. Reading them in order is recommended:

- [Developer tutorial index (upstream)](../cordis-tutorial/index.md)
- [Your first plugin (upstream)](../user/develop/basic/index.md)
- [Plugin configuration (upstream)](../user/develop/basic/config.md)
- [Register a tool (upstream)](../user/develop/basic/tool.md)
- [Package and install a plugin (upstream)](../user/develop/basic/publish.md)
- [Framework: services (upstream)](../user/develop/framework/service.md)
- [Framework: events (upstream)](../user/develop/framework/events.md)
- [Practice: LLM adapter (upstream)](../user/develop/practice/llm-adapter.md)
- [Practice: dynamic Cordis (upstream)](../user/develop/practice/dynamic-cordis.md)
- [Cordis primer (upstream)](../cordis-primer.md)
- [Plugin compatibility contract (Frondova)](../../product/docs/plugin-compatibility.md)
