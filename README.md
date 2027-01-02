<!--
  @author Virender Dhiman
  @year 2026
  @project PIT Agent
  @license Proprietary. See LICENSE.
-->

# PIT Agent

**A desktop AI coding agent that works with free API keys.**

PIT Agent by [Virender Dhiman](https://virender.in) · [PIT Agent License](./LICENSE): free to use, credit required

[Private source](https://github.com/Productive-iT/pit-agent)
![License](https://img.shields.io/badge/license-PIT%20Agent%20License-blueviolet)
![Platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)

![PIT Agent welcome screen](./docs/images/welcome.png)

---

## What is PIT Agent?

PIT Agent is a desktop app that pairs an AI coding assistant with a code editor, terminal, and git client for the projects on your computer. You describe a task, and the agent reads your code, edits files, runs commands, and checks its own work with your project's tests and build.

It is built to work well on **free API keys**. It asks your key which models it can use, picks the strongest chat model, and moves on to the next one when a model is rate-limited or unavailable. It can also run fully offline with a local model such as Ollama.

Your chats, settings, and keys stay on your machine. There is no account and no telemetry.

## Features

- **Agent that verifies its work.** Reads before it claims, pushes back on risky requests, runs your tests or build before it reports success, and asks before destructive actions.
- **Modern agentic environments.** Choose Normal, Smart, or Agentic. Substantial chat requests can move through a prompt analyst, optional specialists, tool-enabled worker, independent reviewer, bounded repair, and final verifier. Team presets, token budgets, custom roles, and a visual trace panel keep the workflow strong without wasting tokens. See [Agentic Environments](./docs/MULTI_AGENT.md).
- **Tools.** Files, code search, shell commands, git, web search, and some media and Web3 helpers. See [TOOLS.md](./TOOLS.md).
- **Safe archive-to-CSV workflows.** Inventories ZIP files before extraction, rejects unsafe entries, and guides the agent to inspect every source, preserve provenance, and verify structured CSV output.
- **Plan Mode.** The agent proposes a plan and waits for your approval before it changes files.
- **Appearance themes.** PIT Brand is the default and follows your system's light or dark setting. You can also choose System, Light, Dark, Pink Light, or Pink Dark. Changes apply immediately and persist.
- **Automatic model selection.** Discovers and ranks the models your key can call, and falls back between models and providers. See [How model selection works](#how-model-selection-works).
- **Durable resume and recovery.** Chats, tasks, workspace state, recent tool outcomes, terminal context, and verification state survive restarts. Agent file edits get pre-change recovery checkpoints.
- **Searchable chat history.** Reopen, rename, pin, search, export, import, restore, or delete local sessions.
- **Technical safety controls.** Electron-native approval prompts protect commands and destructive Git/file actions; agent writes outside the open workspace are blocked, and editor/explorer writes, creates, renames, deletes, and workspace switches are confined to the active workspace root.
- **Built-in tools for developers.** Monaco code editor, multi-tab terminal, git status, diff, commit, branches, and a command palette (`Ctrl+P`).
- **Code workspace.** Lazy nested Explorer tree with keyboard navigation, per-tab dirty buffers with **Save all** and a close guard for unsaved files, and a workspace **Search** panel with a grouped replace preview (regex, case, whole word, include/exclude globs), stale-file skip, line-ending and BOM preservation, and undo for disk replacements.
- **Opt-in terminal secret filter.** **Hide secrets from integrated terminal** removes credential-like environment variables from the integrated terminal. This is a filter, not a sandbox; the integrated terminal is not sandboxed.
- **Custom Rules.** Your own conventions added to every request.

**Release status.** 1.4.0 was released on 2026-11-21 (tag `v1.4.0`); 1.5.0 is in progress. Published Windows and macOS builds are unsigned unless signing credentials are configured, and Microsoft 365 sign-in stays off until an Azure app registration is provided (open items #64, #65, #66). See [docs/ROADMAP.md](./docs/ROADMAP.md).

### Settings navigation

Settings now has a searchable left navigation with General, Appearance, Agents, Models, MCP, Tools & Approvals, Context & Rules, Source Control, Browser & Network, Updates, Privacy & Logs, Beta, and Help/Docs. Search finds rows across all pages. The Models page retains the provider catalog and its key, model discovery, Ollama, pricing, and settings import/export controls. MCP server entries can be added, edited, enabled, and tested from the MCP page. Optional tools and update checks stay off until enabled. API keys are accepted only when the OS credential store is available; saved values are never shown in Settings.

![Settings with provider list and About card](./docs/images/settings.png)

---

## Download and Install

1. Open the [Releases page](https://github.com/Productive-iT/pit-agent/releases) and download the file for your system:

   | System | File |
   |--------|------|
   | Windows 10/11 (64-bit) | `PIT Agent Setup <version>.exe` (installer) or `PIT Agent <version>.exe` (portable) |
   | macOS | `PIT Agent-<version>.dmg` (Apple Silicon builds end in `-arm64`) |
   | Linux (64-bit) | `PIT Agent-<version>.AppImage` or `vd-agent_<version>_amd64.deb` |

The product is branded PIT Agent, while the existing `VD Agent` user-data folder remains the stable upgrade location so existing chats, settings, and keys are preserved.

**Linux AppImage notes:** install the host **FUSE2** stack (`fuse` / `libfuse2` + `fusermount`), run as a **non-root** user, and keep Chromium's sandbox enabled (unprivileged user namespaces; never `--no-sandbox`). Building from source or packaging requires **Node.js >= 22.22.2** (or 24.15.0+; odd releases 23 and 25 are not supported). macOS terminal `sandbox-exec` isolation is **not yet verified**. Details: [docs/INSTALL.md](./docs/INSTALL.md) and [docs/sandbox.md](./docs/sandbox.md).

**Updates:** installed builds default to the public feed at `https://productiveit.in/downloads/pit-agent/`. Override with `VD_AGENT_UPDATE_URL` for local QA. Check and install from Settings → Updates.

2. Optional but recommended: check the file against `SHA256SUMS.txt` from the same release. See [verify your download](./docs/INSTALL.md#verify-your-download).
3. Install and launch it. If Windows SmartScreen or macOS Gatekeeper warns about an unsigned build, see [first launch](./docs/INSTALL.md#first-launch-warnings).

If no release is listed yet, [run from source](#run-from-source). Full instructions, updating, and uninstalling are in [docs/INSTALL.md](./docs/INSTALL.md).

## Run from source

You need **Node.js 22.22.2 or newer** (or 24.15.0+, or 26+), **git**, and native build tools for the terminal (`node-pty`). See [prerequisites](./docs/INSTALL.md#run-from-source).

```bash
git clone https://github.com/Productive-iT/pit-agent.git
cd pit-agent
npm install
npm run dev
```

To build your own installer, run `Win\build.bat`, `bash Mac/build.sh`, or `bash Linux/build.sh`. See [docs/RELEASE_CHECKLIST.md](./docs/RELEASE_CHECKLIST.md).

---

## Free API key setup

You need one key to start. Groq and Google Gemini have free tiers and are good first choices.

1. Open **Settings** (⚙️ in the sidebar) and select **Groq** or **Google Gemini**.
2. Click **Get API Key**. The provider's site opens in your browser. Create a key there and copy it.
3. Paste the key into PIT Agent and click **Save**. Selecting a provider in the list also makes it the active one.
4. Open a project folder (📁 **Files → Open**), go to 🤖 **Agent**, and send a message.

No key? Install [Ollama](https://ollama.com/download), run `ollama pull qwen2.5-coder:7b`, and pick **Ollama (Local)** in Settings. Prompts never leave your machine.

Adding keys for more than one free provider makes rate limits less of a problem, because PIT Agent can fall back between them. Free-tier limits are set by each provider and change often. See [docs/PROVIDERS.md](./docs/PROVIDERS.md) for other providers and their trade-offs.

### How model selection works

For OpenAI-compatible providers, PIT Agent:

1. Lists the models your key can call and drops non-chat models such as embeddings, speech, image, and moderation models.
2. Ranks the rest by coding quality and efficiency, then learns from local success, failure, and latency history. If a live list is available, stale saved model IDs are dropped automatically.
3. Moves to the next model on rate limits (429), model-not-found or unsupported model errors, overload, and 503s.
4. **Stops immediately on an invalid key**, so you can fix it instead of having the problem hidden.
5. Saves the refreshed live model list and the model that worked, unless you pinned a model in the Agent header.

If the active provider fails for any reason other than an invalid key, PIT Agent tries other official free providers that have keys. Local servers are never used automatically. The catalog is official APIs and local OpenAI-compatible servers only.

---

## Privacy and local data

PIT Agent has no server, account, telemetry, or analytics. Everything it stores stays in your user data folder:

| OS | Folder |
|----|--------|
| Windows | `%APPDATA%\VD Agent` |
| macOS | `~/Library/Application Support/VD Agent` |
| Linux | `~/.config/VD Agent` |

- **Chats**: `conversations/<id>.json`, one file per chat. API keys are redacted before a chat is written.
- **Recovery checkpoints**: `checkpoints/<session-id>/`, bounded pre-edit copies of files changed by agent file tools.
- **Project memory**: `project-memory/`, a deterministic local summary used to resume work with repository context.
- **Settings**: `settings.json`, with provider configuration, custom rules, and preferences.
- **API keys**: new API keys are accepted only when Electron `safeStorage` is backed by the OS credential store (DPAPI, Keychain, or Secret Service/KWallet). The secret value is never written to settings, logs, exports, or IPC payloads; only OS-encrypted ciphertext is persisted. Legacy machine-bound ciphertext can be read for migration, but no new fallback keys are created.
- **Private diagnostics**: an optional local JSON export contains app/runtime metadata and aggregate health counts only. It excludes API keys, chats, filenames, workspace paths, and source code.

Your prompts and code go **only** to the AI provider you choose, plus any service an agent tool calls on your behalf (for example web search). Details are in [docs/PRIVACY.md](./docs/PRIVACY.md). The agent runs commands with your user permissions, so read [docs/SECURITY.md](./docs/SECURITY.md) before pointing it at important work.

---

## Documentation

| Guide | What's in it |
|-------|--------------|
| [USAGE.md](./USAGE.md) | Using the agent, editor, terminal, git, chat history, and shortcuts |
| [docs/INSTALL.md](./docs/INSTALL.md) | Installing, verifying downloads, updating, uninstalling, running from source |
| [docs/PROVIDERS.md](./docs/PROVIDERS.md) | Setting up providers, local models, and how fallback works |
| [docs/PRIVACY.md](./docs/PRIVACY.md) | What is stored, where, and what leaves your machine |
| [docs/SECURITY.md](./docs/SECURITY.md) | Security model, safe use, and reporting vulnerabilities |
| [docs/AI_AGENT_TESTING.md](./docs/AI_AGENT_TESTING.md) | Functional, trajectory, and visual testing for the agent |
| [docs/MULTI_AGENT.md](./docs/MULTI_AGENT.md) | Agentic environments, custom roles, safety boundaries, provider use, and limits |
| [docs/VSCODE_BRIDGE.md](./docs/VSCODE_BRIDGE.md) | Optional VS Code extension bridge for active editor, selection, and open-file context |
| [docs/RESUME_AND_RECOVERY.md](./docs/RESUME_AND_RECOVERY.md) | Restart resume state, local project memory, checkpoints, and rollback limits |
| [docs/TROUBLESHOOTING.md](./docs/TROUBLESHOOTING.md) | Fixes for common problems |
| [TOOLS.md](./TOOLS.md) | Reference for every agent tool |
| [ARCHITECTURE.md](./ARCHITECTURE.md) | How the code is organized |
| [docs/CONTRIBUTING.md](./docs/CONTRIBUTING.md) | Development setup and pull requests |
| [docs/RELEASE_CHECKLIST.md](./docs/RELEASE_CHECKLIST.md) | Building, signing, and publishing releases |
| [docs/release-1.4.0-checklist.md](./docs/release-1.4.0-checklist.md) | Remaining 1.4.0 blockers before tag/publish |
| [docs/ROADMAP.md](./docs/ROADMAP.md) | 1.5.0 in-progress work and planned 1.6.0 desktop-agent updates |
| [CHANGELOG.md](./CHANGELOG.md) | Release history |

---

## Support the project

Product support: [https://productiveit.in/support/](https://productiveit.in/support/) (also linked from Settings → Help/Docs → About).

The source repository is private: [Productive-iT/pit-agent](https://github.com/Productive-iT/pit-agent).

If you share, review, demo, or write about PIT Agent, the license asks you to credit it:

```
PIT Agent by Virender Dhiman - https://virender.in
```

Please link to https://github.com/Productive-iT/pit-agent as well. Bug reports and pull requests are welcome to authorized contributors; see [docs/CONTRIBUTING.md](./docs/CONTRIBUTING.md).

## License

Copyright (c) 2025-2026 [Virender Dhiman](https://virender.in). All rights reserved.

PIT Agent is proprietary, source-available software and the exclusive property of Virender Dhiman. From version 1.0.1 it is licensed under the [PIT Agent License](./LICENSE):

| You may | You may not |
|---------|-------------|
| Download it from the official repository or releases, and build it | Sell, redistribute, or republish it, modified or not |
| Use it free of charge for personal and commercial work | Remove or change the name, logo, or author credits |
| Modify your own copy for your own use | Offer it, or a service based on it, as a hosted service |

Credit is required when you share or showcase it. PIT Agent is built on open-source dependencies such as Electron, React, and Monaco Editor, which keep their own licenses (many are MIT-licensed); those licenses cover the dependencies, not PIT Agent itself. This summary is for convenience and is not legal advice; the [LICENSE](./LICENSE) file is the binding text. For permissions the license does not cover, contact the author through [virender.in](https://virender.in).
