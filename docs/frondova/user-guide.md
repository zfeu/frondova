# Frondova User Guide

English | [中文](user-guide.zh.md)

This guide is for **users** of Frondova (元多叶): installing it, first launch, configuring models, running tasks, and installing plugins. Frondova is built on the upstream DSH engine; engine-level technical details live in [Engine documentation (upstream)](#upstream-engine-docs) at the end. This guide covers only the Frondova layer.

## 1. Install

Official desktop installers target Windows x64 and are published on the[Releases page](https://github.com/zfeu/frondova/releases). The installer is named `Frondova-<version>-win-x64.exe`. Builds are unsigned developer previews, so Windows SmartScreen warns on first run; this is expected (see [SECURITY.md](../../SECURITY.md)).

You can also run from source:

```sh
corepack enable
pnpm install
pnpm run build
pnpm dsh web
```

## 2. First launch

Desktop: start Frondova from the Start menu or its install directory; the first launch opens the main window.

Web: `pnpm dsh web` prints an access URL (with a one-time token) in the terminal; open it in a browser. The `dsh` process uses its invoking directory as the default filesystem location; a fresh Web UI selects no workspace until you add one.

## 3. Choose a workspace

Click **Choose workspace**, add the directory you want the agent to work in, and select it. Until a workspace is selected, the session composer is unavailable. The agent can only read and write the workspaces and paths you explicitly grant.

## 4. Configure models

Open **Settings → Models**.

- **DeepSeek**: enter an API key on the DeepSeek card and save. The model route takes effect immediately, with no restart.
- **Third-party providers**: click **Add model provider**, pick a built-in provider (for example `anthropic`, `openai`, `moonshotai`, `zai`), enter its key, and save. OpenAI-compatible self-hosted gateways can be configured too.

Keys are write-only: after saving, the page shows only a redacted preview and never the literal secret. Credentials are stored in Frondova's data directory; settings keep only a reference.

> DeepSeek appears in the provider list as an **external model service name** — an objective description of the service, not an affiliation or endorsement.

## 5. Run a task

Start a session and send a task, for example:

> Summarize this repository and identify its main packages.

The agent can read and edit workspace files, run commands, delegate subtasks, and maintain a plan. Before operations that need approval under the active permission policy, the UI asks you first.

## 6. Install plugins

Frondova's core idea is "everything is a plugin": tools, skills, UI, and MCP integrations are all provided by plugins. Third-party plugins install, uninstall, enable, and disable independently, and take effect immediately in forms that support hot reload.

In the Web sidebar, open **Plugins**:

1. Under **Experimental plugins**, switch on **Custom plugin indexes**.
2. The page then shows **Installed** and **Discover** tabs.
3. In **Discover**, add an index source URL (an https link to an `index.json`), then browse and install its plugins.

Each install first shows the source and a trust notice; only after you confirm does it enter the normal install flow (including compatibility and dependency checks). Built-in plugins (plugin manager, loader, gateway, and so on) are part of the product and appear as read-only cards with no toggle.

To develop your own plugin, see the [Plugin development guide](plugin-development.md).

## 7. Uninstall

Desktop uninstall removes program files and, by default, also cleans Frondova's user data and update cache, stating on the completion page whether personal data is kept. If you choose to keep data, the program is removed but user data remains.

## 8. Data and configuration locations

- User data root: `%APPDATA%\frondova` (desktop)
- Engine data root: the directory named by the `DSH_HOME` environment variable (by default an engine directory under your home directory)
- Plugins are installed under the corresponding profile directory and maintained by the package manager

## <a id="upstream-engine-docs"></a>Engine documentation (upstream)

The following documents describe the **upstream engine**'s behavior and development interfaces. They belong to the upstream project and are included verbatim, updated with upstream syncs; Frondova does not modify their content. The links are technical references only; `DSH` in them means the engine itself.

- [Use the Web UI (upstream)](../user/guide/index.md)
- [Configure models (upstream)](../user/guide/providers.md)
- [Plugin indexes and market (upstream)](../user/guide/plugin-market.md)
- [Network proxy (upstream)](../user/guide/network-proxy.md)
- [MCP and memory (upstream)](../user/guide/mcp-memory.md)
- [Python SDK (upstream)](../user/guide/python-sdk.md)
- [Scheduling (upstream)](../user/guide/schedule.md)
- [Public deployments (upstream)](../user/guide/public-deployments.md)
- [Desktop uninstall cleanup (upstream)](../user/guide/desktop-uninstall-cleanup.md)
- [Developer tutorial: your first plugin (upstream)](../cordis-tutorial/index.md)

## 9. Reporting issues

Report Frondova product-layer issues (install, desktop behavior, packaging, docs) as issues in this repository. Report issues that reproduce in **unmodified upstream** to the upstream project. Report security vulnerabilities through the private channel described in [SECURITY.md](../../SECURITY.md),never a public issue.
