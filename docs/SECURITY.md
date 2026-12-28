<!--
  @author Virender Dhiman
  @year 2026
  @project PIT Agent
  @license Proprietary. See LICENSE.
-->

# Security

## What the agent can do

PIT Agent is a coding agent. When you ask it to, it can **read and write files, run shell commands, and run git commands with your user permissions**. File writes are restricted to the open workspace; reads outside it require approval unless the workspace is trusted. By default, commands are **not** OS-sandboxed. Opt-in **Terminal sandbox** (`prefer` / `require`) can wrap approved `run_command` tasks in Docker, bubblewrap, or macOS `sandbox-exec` when available; see [Terminal sandbox](sandbox.md). `run_command` starts in the workspace with a 30-second timeout and, without that opt-in, can still access anything your account can access.

The system prompt tells the agent to inspect before acting and to ask before destructive actions, but a model can still make mistakes or be misled.

## Using it safely

- **Work in a git repository** and commit before large changes, so you can review diffs and roll back.
- **Turn on Plan Mode** for bigger tasks. It is an instruction to the model, while the separate permission policy below is enforced by the Electron main process.
- **Read tool calls** in the agent's replies, and check the **Tasks** panel for what ran.
- **Watch for prompt injection.** File contents, web pages, and command output go to the model and can contain instructions aimed at it. Be careful with untrusted repositories and web content.
- **Keep secrets out of the workspace**, or use a local model. Anything the agent reads may be sent to your AI provider.
- Provider keys are accepted only when the OS credential store is available. Electron safeStorage protects new keys with DPAPI, Keychain, Secret Service, or KWallet; settings may contain only OS-encrypted ciphertext and never the secret value. Legacy machine-bound ciphertext is read for migration compatibility, but new saves never create it.
- The provider list is limited to official APIs and local servers. Unofficial proxies are not offered, and a saved settings file cannot keep them as fallbacks.

## How the app is hardened

- **Integrated terminal sandbox (#96, off by default).** Settings → Tools & Approvals → **Integrated terminal sandbox** (`terminalSandbox`: `off` / `auto` / `docker` / `bwrap` / `wsl-bwrap` / `sandbox-exec`). When a backend is active the interactive PTY is spawned inside Docker (`run -it --rm`, container `pit-term-<pid>-<runId>-<id>`), Linux `bwrap`, WSL + `bwrap`, or macOS `sandbox-exec` with the same mount and network policy as agent commands: only workspace roots are bind-mounted at `/workspace/<rootName>-<pathHash>` (a short hash of the full root path; agent commands use `/workspace` when there is one root), plus a private temp folder at `/tmp`, network is off (`--network none` / `--unshare-net` / `(deny network*)`), secret-like env vars are filtered, there is no host home mount, no `--privileged`, and no Docker socket. Setting `off` keeps the legacy PTY spawn unchanged. Windows Job Object and `none` never claim isolation: the terminal opens the normal shell and shows a visible `Not sandboxed: <reason>` banner. A failed or unavailable backend also falls back to the normal shell only with that banner. Sandbox containers are force-removed on terminal kill, PTY exit, and app quit, scoped to the current app run so live containers of another running instance are kept; stale `pit-term-*` containers whose owning app process is gone are removed on start. This is local OS isolation, not a guarantee against kernel or Docker daemon vulnerabilities.
- The renderer runs with `contextIsolation`, `sandbox`, and no `nodeIntegration`. It can only reach the system through the APIs exposed by the preload script (`window.api`).
- A Content-Security-Policy limits which scripts the window can load. The code editor (Monaco) is bundled with the app rather than loaded from a CDN.
- External links open in your default browser. The app window cannot open new windows or navigate away from the app.
- API keys are encrypted with the OS keychain when available, redacted from saved chats and provider error messages, and left out of settings exports. The settings window receives a "key saved" flag instead of the decrypted secret. The main process attaches the key when it calls a provider. The model list cache is keyed by a hash of the key. Gemini image analysis sends the key in the `x-goog-api-key` header.
- Chat session IDs are validated so a chat file can't be read or deleted outside the conversations folder.
- Agent file tools cannot write or delete outside the open workspace. The main process evaluates every tool call instead of trusting renderer or model-provided paths.
- The default **Ask for risky actions** mode shows an approval window for shell commands, file deletion, and Git mutations. The full command is shown in a scrollable view. **Ask for all writes** also confirms normal file edits. **Trusted workspace** reduces prompts but does not add an OS sandbox.
- Before agent file writes and deletes, PIT Agent stores a bounded local checkpoint that can be restored from Sessions. Shell commands and Git operations can have effects that checkpoints cannot capture.
- Installed builds use electron-updater with HTTPS and SHA-512 artifact integrity. Release packages are code-signed when the required certificates are configured. Update checks can be disabled. A private GitHub repository cannot serve anonymous updates to normal clients, so public distribution needs public releases or a separate public update feed.
- Renderer permission requests are denied by default. PIT Agent does not load remote application code or send telemetry.

## Verifying downloads

Download only from the [official Releases page](https://github.com/Productive-iT/pit-agent/releases) if you have repository access and check the file against `SHA256SUMS.txt` (see [INSTALL.md](./INSTALL.md#verify-your-download)). Official releases should be code-signed; treat an unsigned file from anywhere else as untrusted.

## Supported versions

Security fixes go into the latest release. Please update before reporting a problem.

## Reporting a vulnerability

Please **don't open a public issue** for security problems. Contact the maintainer privately through [virender.in](https://virender.in), with:

- the PIT Agent version and your OS,
- steps to reproduce, and
- the impact you expect.

You'll get an acknowledgement, and the fix will be credited in the changelog unless you prefer otherwise.
