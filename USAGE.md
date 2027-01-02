<!--
  @author Virender Dhiman
  @year 2026
  @project PIT Agent
  @license Proprietary. See LICENSE.
-->

# PIT Agent Usage Guide

**Author:** [Virender Dhiman](https://virender.in)
**License:** [PIT Agent License](./LICENSE) (proprietary, free to use with credit)

---

## Table of Contents

1. [Installation](#1-installation)
2. [First Launch and Setup](#2-first-launch-and-setup)
3. [Getting Your First API Key](#3-getting-your-first-api-key)
4. [Using the AI Agent](#4-using-the-ai-agent)
5. [Code Editor](#5-code-editor)
6. [Terminal](#6-terminal)
7. [Git](#7-git)
8. [File Browser](#8-file-browser)
9. [Command Palette](#9-command-palette)
10. [Chat History](#10-chat-history)
11. [Plan Mode](#11-plan-mode)
12. [Images and Files](#12-images-and-files)
13. [Web3 Tools](#13-web3-tools)
14. [Keyboard Shortcuts](#14-keyboard-shortcuts)
15. [Building the Desktop App](#15-building-the-desktop-app)
16. [Troubleshooting](#16-troubleshooting)
17. [FAQ](#17-faq)

---

## 1. Installation

Download the installer from [Productive-iT/pit-agent Releases](https://github.com/Productive-iT/pit-agent/releases) if you have repository access. See [docs/INSTALL.md](./docs/INSTALL.md) for checksums, first-launch warnings, and uninstalling.

### Run from source

Prerequisites:

- **Node.js 22.22.2+** (or 24.15.0+, or 26+) and npm. Node.js 20 is not supported (`undici` 8), and neither are Node.js 23 or 25 (`node-gyp` 13).
- **Git**
- Build tools for `node-pty`: Visual Studio Build Tools (Windows), Xcode Command Line Tools (macOS), or `build-essential` and `python3` (Linux)

```bash
git clone https://github.com/Productive-iT/pit-agent.git
cd pit-agent
npm install
npm run dev
```

The app window opens once the dev server is ready.

---

## 2. First Launch and Setup

The layout has a **sidebar** (left) for switching panels, the **main area** for the active panel, and a collapsible **terminal** at the bottom.

| Step | Action | Where |
|------|--------|-------|
| 1 | Open Settings | ⚙️ in the sidebar |
| 2 | Pick a provider | Any free official provider (Groq or Gemini recommended) |
| 3 | Get an API key | Click "Get API Key", sign up, and copy the key |
| 4 | Save it | Paste it into the API key field and click Save |
| 5 | Open a workspace | 📁 in the sidebar → Open, or Settings → Open |
| 6 | Start chatting | 🤖 in the sidebar |

---

## 3. Getting Your First API Key

### Groq (fast, free tier)

1. Go to [console.groq.com/keys](https://console.groq.com/keys).
2. Create an API key (starts with `gsk_`).
3. In PIT Agent: Settings → Groq → paste the key → Save.

### Google Gemini (free tier, multimodal)

1. Go to [aistudio.google.com/apikey](https://aistudio.google.com/apikey).
2. Create an API key (starts with `AIza`).
3. In PIT Agent: Settings → Google Gemini → paste the key → Save.

### No key: local models

1. Install [Ollama](https://ollama.com/download) and pull a model, for example `ollama pull qwen2.5-coder:7b`.
2. In PIT Agent: Settings → Ollama (Local) → Save and make it active.
3. Prompts stay on your machine.

See [docs/PROVIDERS.md](./docs/PROVIDERS.md) for the provider categories and more free options.

---

## 4. Using the AI Agent

### Basic chat

1. Open 🤖 Agent.
2. Type a message and press **Enter** (**Shift+Enter** for a new line).
3. The response streams in. Click **⏹ Stop** to cancel the request.

### Edit, regenerate, and branches

- **Edit** on any sent user message changes that message and runs the request again from that point.
- **Regenerate** on an assistant reply asks for a new reply for that turn. It does not need an error or failure.
- Each edit or regenerate adds a sibling branch to the same chat. The earlier branch stays in the chat. Use the branch selector (`‹ 2 / 2 ›`) to switch branches.
- **Fork from here** is different: it creates a new forked chat session in Chat History and leaves the parent chat unchanged. Use **Fork from here** to keep a separate conversation, and use **Edit** or **Regenerate** to compare versions inside one chat.
- Branches and the active branch are saved with the chat. Older saved chats load as one Main branch.

The empty chat shows four quick actions. Click **Show all suggestions** to see the rest.

### How the agent behaves

The agent is prompted to act like a senior engineer:

- It reads code and runs commands before explaining or changing things.
- It pushes back on vague or risky requests and proposes a safer approach.
- It verifies changes with your project's own commands (tests, typecheck, build) and reports what it ran.
- It asks before destructive actions like deleting files, discarding changes, or force-pushing.

You can add your own conventions in Settings → **Custom Rules**.

### Named personas

Personas are local named instruction sets. They add to the system prompt. They do not replace the built-in instructions, tool safety rules, workspace grounding, AGENTS.md rules, or **Custom rules**.

1. Open Settings → **Context & Rules**.
2. In **Personas**, enter a name and instructions, then click **Create persona**.
3. Choose a **Default persona** for every chat, or a **Workspace persona** to override that default in the open workspace. Choose **Off** or **No persona** to turn personas off.
4. In the chat composer, **Active chat persona** binds one persona to the current chat only. Other chats keep their own persona or the default. Choose **No persona** to turn personas off for this chat, or click **× Persona** to return to the default. On narrow windows, use **More** in the composer to change the chat persona. You can also search for **Personas** in the command palette.
5. Use **Edit persona** or **Delete persona** in the Personas card to change the list.

Each chat uses its own persona first, then the workspace persona, then the global default persona. Changing the persona in one chat does not change other chats or the global default.

Settings → **Context & Rules** also shows a read-only **System prompt preview** for the current chat. It uses the same context and prompt builder as chat requests, so it shows the base prompt, session details, memory notes, the conversation summary, context rules, user rules, and persona. Memory notes follow the latest user message in that chat. If persona instructions contain override wording such as "ignore previous instructions", Settings shows a warning next to the persona and in the preview. The persona section still says that the base instructions, safety rules, workspace grounding, AGENTS.md rules, and User rules win.

Persona text is stored in local settings, and each chat stores its own persona choice with the conversation. Persona text is sent only to the configured chat providers, as part of the normal system prompt and the team role prompts. In Smart and Agentic modes, the active persona also applies to the Analyst, Reviewer, Verifier, and Specialist roles. With no persona selected, the system prompt is the same as without personas.

### Agent environments

Use the **Env** selector in the Agent header or Settings:

- **Normal** sends the request through the standard executor.
- **Smart** uses the team for substantial coding, documentation, and analysis work while keeping short chat on one model call. This is the recommended mode for free API keys.
- **Agentic** uses the team for every message.

The team runs sequentially: a Prompt Analyst clarifies intent and writes an optimized worker prompt, optional read-only specialists add task-specific guidance, the Worker/Executor uses tools and performs the work, a Reviewer checks the original request plus the optimized prompt against tool evidence, the Worker gets one focused repair pass when needed, and a Verifier writes the final response. Only the Worker can call tools or edit files. Drafts and internal review output stay out of chat; role progress appears in the task timeline.

Settings includes saved team presets: **Default Team**, **Coding Team**, **Research Team**, **CSV/Data Team**, and **Security Review Team**. Custom instructions can override the Prompt Analyst, Worker, Reviewer, and Final Verifier for your own workflow. Presets and custom roles guide the team, but the built-in tool restrictions, review cap, evidence checks, and token caps still apply.

The token budget controls specialist cost:

- **Cheap** keeps small chat single-agent for longer, skips dynamic specialists, and uses the tightest context/evidence caps.
- **Balanced** is the default and allows one dynamic specialist when useful.
- **Strong** allows more context and up to two dynamic specialists for harder work.

Agentic mode works with one provider, but separate configured official free providers allow more independent review and better rate-limit fallback. It makes more API calls than standard chat, so provider free-tier limits can be reached sooner. Smart mode is designed to avoid using the full team for small chat. Open **Tasks** after a run to inspect the visual agent trace with role input, output, provider, and evidence. See [docs/MULTI_AGENT.md](./docs/MULTI_AGENT.md) for the full workflow and limits.

### Free keys and automatic model selection

For OpenAI-compatible providers, on each request PIT Agent does the following:

1. Lists the models your key can call (`/models`, cached for 10 minutes).
2. Drops non-chat models (embeddings, audio, speech, image, moderation, rerank).
3. Ranks the rest by coding quality and efficiency, then uses local success, latency, and task-type outcomes to break close choices. On OpenRouter, only `:free` models are considered when they are available.
4. Tries the best model first, then the next few, then the model set in Settings.
5. Moves to the next model on model-not-found, unsupported model, 404, 429, overload, capacity, or 503 errors.
6. Stops immediately on an invalid key or other auth error. It does not try other models or providers, so you can fix the key.
7. Saves the model that worked as the provider's model in Settings.

To pin a specific model, choose it in the **model picker** in the Agent header. The list shows models discovered for the active provider. A pinned model is never replaced automatically. Choose **Auto** to go back to automatic selection.

### Provider fallback

If the active provider fails for a non-auth reason, PIT Agent tries up to three other **official free** providers that have keys. The selected provider is always first; fallbacks are ordered by local reliability and latency, and repeatedly failing providers receive a short cooldown. When another provider answers, the chat says which one. The rest of that request stays on the provider that answered, so a rate-limited provider isn't retried on every tool round. If every provider fails, the chat lists each provider's error and suggests next steps. Local servers are never used as fallbacks. Unofficial proxies are not in the catalog.

### Answer quality

The agent is instructed to lead with the answer, skip filler, ask questions only when the answer changes what it would do, explain failed tool calls, and end with concrete next steps when work remains. PIT Agent also enforces a few of these itself:

- Stock openers and closers ("Certainly!", "I hope this helps!") are removed from replies. Code blocks are never changed.
- Obvious action narration such as "I'll start by inspecting the repo" is removed; the tool runs directly. Brief handoff/status messages do not trigger a generic "what next?" question.
- If a model returns an empty reply, the next model is tried. If a reply is still empty, only pleasantries, stuck repeating itself, generically asks for a task already supplied, or denies restored chat context, the agent is asked once to answer again. If that also fails, the chat says so and suggests what to try.
- If a reply says files were changed, commands were run, or tests passed, but no tool call in that request did so, the agent is asked once to do the work or say what was not done. If the claim remains, the chat adds a "Check this reply" notice.
- Failed tools, failed commands (with exit code and output), and malformed tool calls are reported to the model so it can adapt instead of guessing. PIT Agent accepts its fenced format plus common Qwen/native and known bare-JSON tool-call variants from free models.

### What the agent can do

| Action | Example |
|--------|---------|
| Read files | "Read src/App.tsx and explain it" |
| Write files | "Create a Button component in src/components" |
| Edit files | "In main.ts, change the port to 3001" |
| Run commands | "Run npm test and fix any failures" |
| Git | "Show the diff and write a commit message" |
| Search code | "Find all uses of useState" |
| Web search | "Look up the React 19 release notes" |

### Multi-round tool execution

After each batch of tool calls, the results go back to the model and it continues. A request runs up to **10 tool rounds**. If the limit is reached, the chat says so and you can reply "continue".

### @ mentions

| Type | Meaning | Example |
|------|---------|---------|
| `@path` | A file or folder in the workspace | `@src/App.tsx explain this` |
| `@web` | Search the web | `@web latest Node.js LTS` |

Type `@` to open the mention menu. The menu lists `@web` and safe workspace files and folders. Picking a file or folder attaches it as context and removes the typed `@query` text from the input. Picking `@web` puts `@web ` into the input.

---

### Repository MCP config (`.agents/mcp.json`)

PIT Agent can read one local MCP server file per workspace: `<workspace>/.agents/mcp.json`. It never fetches MCP configuration from the network.

- **Off by default.** Opening a workspace with `.agents/mcp.json` never connects repo servers automatically. MCP must also be enabled in **Settings → MCP**.
- **One-time per-repo approval.** Open **Settings → MCP → Repository config (.agents/mcp.json)** and click **Approve .agents/mcp.json**. Approval is stored in `<userData>/repo-mcp-approvals.json` for the normalized workspace path and the SHA-256 hash of the file.
- **Re-approval after change.** If `.agents/mcp.json` changes later (for example, after `git pull`), the stored hash no longer matches. The approval is stale, repo servers are blocked, and you must approve the new file before they can connect.
- **Revoke.** Click **Revoke .agents/mcp.json** to clear the stored approval for the active workspace. Active repo-discovered servers are disconnected and stay blocked until you approve the current file again.
- **Coexistence.** Repo servers use `repo.` IDs (for example `repo.docs`) and never replace manual servers from Settings. If a manual server already uses the same ID, the repo server gets a different ID. Repo-discovered servers are labeled `.agents/mcp.json` in Settings.
- **Limits and errors.** `.agents/mcp.json` must be a regular file of 64 KB or less and must resolve inside the active workspace (symlinks or junctions that escape the workspace are rejected). Malformed, oversized, or unsupported configs fail closed with an error shown in Settings.

The schema is a JSON object with a `servers` array of 1–20 objects. Unknown fields, duplicate IDs, and credentials in URLs are rejected:

```json
{
  "servers": [
    { "id": "docs", "name": "Docs", "transport": "stdio", "command": "node", "args": ["tools/mcp-docs.mjs"] },
    { "id": "api", "name": "API", "transport": "http", "url": "http://127.0.0.1:4312/mcp" }
  ]
}
```

Server fields: `id` (required, 1–64 letters, digits, `.`, `_`, or `-`), `name` (optional), `transport` (`stdio`, `http`, or `sse`), `command` and `args` for `stdio`, a credential-free `http` or `https` `url` for `http`/`sse`, optional `timeoutMs` (1000–60000), and optional `enabled` (boolean).

---

## 5. Code Editor

- The editor opens to the right of the 🤖 **Agent** panel, so you can chat and edit side by side.
- Open files from the File Browser, the command palette's file list (press Tab in the palette to switch to files), or when the agent reads a file. A dedicated quick-open shortcut is tracked in `#84`.
- Monaco editor with syntax highlighting, minimap, and find/replace (`Ctrl+F` / `Ctrl+H`).
- `Ctrl+S` saves and `Ctrl+W` closes the tab. A dot on the tab marks unsaved changes.

### Split editor panes (#85)

- In the IDE window, open **View → Split Right** (panes side by side), **View → Split Down** (panes stacked), or **View → Close Split**. The same commands are in the command palette (`Ctrl+Shift+P`).
- The limit is **2 panes max**. A split opens the current file in the second pane. Split state is runtime only and resets on restart; it is not saved with chats or shared between windows.
- Both panes share one tab list and one editor model per file. Drag a tab onto the other pane to open it there.
- Autocomplete and diagnostics run in pane 1 only; both panes show the shared tab list.
- The focused pane has a colored border. `Ctrl+S`, `Ctrl+W`, editor commands, and the unsaved-changes prompt apply to the focused pane only.
- **Save all** saves every dirty tab once, as before.

### Inline suggestions (#86)

- Settings → Context & Rules → **Indexing** has two opt-ins, both off by default. **Inline suggestions** (`inlineSuggestionsEnabled`) shows ghost text from the active provider after you pause typing. **Allow non-local inline providers** (`inlineSuggestionsAllowRemote`) is a second opt-in needed before a hosted provider receives editor context. Local providers such as Ollama, LM Studio, and llama.cpp work with only **Inline suggestions**.
- Press `Tab` to accept the ghost text and `Esc` to hide it.
- The request runs in the main process, times out after 3 seconds, and is cancelled when you keep typing. At most 4,000 characters before the cursor and 2,000 characters after it are sent.
- `.env*` files, keys, certificates, SSH and cloud credential folders, and secret or credential files never send inline completion context.
- In split view, one inline provider serves both panes and all languages.

### Edit selection with AI (#87)

- Settings → Context & Rules → **Indexing** has two opt-ins, both off by default. **Edit selection with AI** (`selectionEditEnabled`) turns on `Ctrl+K` edits in the editor. **Allow non-local selection edit providers** (`selectionEditAllowRemote`) is a second opt-in needed before a hosted provider receives the selected code. Local providers such as Ollama, LM Studio, and llama.cpp work with only **Edit selection with AI**.
- Put the cursor in the editor, select code (or leave no selection to edit the current line), and press `Ctrl+K`. A prompt bar opens at the selection. With the feature off, or when the editor is not focused, `Ctrl+K` toggles the command palette as before.
- Type an instruction and press `Enter` or **Generate**. The diff streams into a preview with one card per hunk. Use **Accept hunk** / **Reject hunk** per hunk, or **Accept all** / **Reject all**. `Esc` or **Close** cancels a running generation.
- Accepted edits apply as one undo stop, so `Ctrl+Z` restores the text before the edit. If the file changed while the diff was generating, the edit is refused and the bar shows `file changed, retry`.
- Works in both editor panes. Requests run in the main process (`ai:selectionEdit` / `ai:selectionEditCancel`), stream to the sender window only, time out after 60 seconds, and send at most 12,000 characters of selection, 1,500 characters of context before and after, and a 2,000-character instruction. Output is capped at 24,000 characters.
- `.env*` files, keys, certificates, SSH and cloud credential folders, and secret or credential files never send selection edit context.

### Local semantic codebase index (#88)

- Settings → Context & Rules → **Indexing** has the **Semantic codebase index** toggle (`semanticIndexEnabled`, off by default), a **Semantic index size cap (MB)** field (`semanticIndexMaxMb`, default 200, range 50–1000), a status line (Off / No index yet / Indexing n/m / Ready (files, MB) / Cap reached (files, MB) / Error), and **Rebuild index** and **Clear index** buttons.
- The index uses the existing local embedding model (Settings → Models → Local models, the same embedding GGUF that semantic memory uses). It never downloads a model silently. When no local embedding model is installed, the status shows a clear error and `repo_search` falls back to keyword search.
- The corpus uses the same gitignore-aware walker as the repository index. It stays inside the open workspace, skips binaries, files larger than 512 KB, lockfiles, `node_modules`, `dist`/`build` folders, and the same excluded files as inline suggestions (`.env*`, keys, certificates, SSH and cloud credential folders, and secret or credential files).
- Text is split into ~60-line chunks with a 10-line overlap. Vectors are stored as Float32 binary files plus a JSON manifest with file mtime, size, and hash under `<userData>/semantic-index/<sha256(workspace root)>/`. Nothing is written to the workspace, and no network calls are made.
- Updates are incremental. File watcher events and editor saves are debounced by 2 seconds, one worker runs at a time, and only changed files are re-embedded. Removed files lose their chunks. The index stops adding files at the size cap and shows **Cap reached**. **Clear index** deletes the folder for the open workspace.
- When the index is enabled and ready, the agent's `repo_search` tool returns semantic top chunks (path, lines, snippet, score) instead of keyword hits. With the toggle off, `repo_search` keeps the existing keyword behavior.
- IPC: `semanticIndex:status`, `semanticIndex:rebuild`, `semanticIndex:clear`, and `semanticIndex:query`, plus the `semantic-index:status` event. The main process loads settings and refuses rebuild and query while the feature is off. **Clear index** stays usable whenever a workspace is open, even when the toggle is off, so local index data can always be deleted.

### Chat @-mentions (#89)

- Type `@` in the chat composer to open the mention menu. Use Arrow Up/Down (or Tab) to move, Enter to pick, and Esc to close. Items are fuzzy ranked, grouped by kind (Rules, Files, Folders, Documents, Symbols, Git diff, Codebase, Web), and capped at 50 items.
- Kinds: **Files**, **Folders**, **Documents** (docs such as `.md`), **Rules** (`AGENTS.md`), **Symbols** (definitions from the repository symbol graph), **Git diff** (working tree, staged, and single-file diffs from the existing git handlers), and **Codebase**.
- **@codebase** appears in the `@` menu only when `semanticIndexEnabled` is on and the local semantic index is ready. It attaches the top 8 semantic chunks for the message text. While the index is off or not built, `@codebase` is hidden.
- Picked mentions become removable chips above the input. Each chip shows the kind, name, estimated tokens (characters / 4), and a **trimmed** note when the content was shortened to fit the budget. Use the chip × button to remove a mention.
- **Mention budget**: Settings → Context & Rules → **Rules** → **Mention budget (tokens)** (`mentionBudgetTokens`, default 12,000, range 100–200000). When resolved attachments exceed the budget, the largest trimmable file, document, rules, diff, or codebase chunk is shortened first and its chip shows **trimmed**. If the attachments still do not fit, send is blocked with a clear message and the input is kept.
- **Folders** attach a tree listing (depth 2, at most 80 entries) and up to 8 top files only, never whole folders or file contents.
- **Safety**: every mention is resolved in the main process through the workspace path guard (`contextMentions:resolve`). Paths outside the open workspace and excluded files (`.env*`, keys, certificates, `.ssh`/`.aws` and other secret paths) are rejected. Local mentions make no network calls. At most 20 mentions are allowed per message.
- `@web` stays in the `@` menu and inserts `@web` into the message as before. IPC: `contextMentions:resolve` and `contextMentions:symbols`.

### Side-by-side model compare (#91)

- **Off by default.** Turn it on in Settings → Models → **Model compare** (`modelCompareEnabled`). While it is off, the chat composer has no **Compare** button.
- Type a prompt, then click **⇄ Compare** in the composer toolbar. A picker lists configured providers and their models (the configured default model plus any discovered catalog models). Pick **2 or 3** models; the hard cap is 3, and extra checkboxes are disabled at 3.
- **Remote confirmation.** Each selected model is classified as local (loopback URL or built-in `pit_local`, the same rule as inline suggestions) or remote. If any selected model is remote, one dialog lists those remote models with an estimated cost for this prompt (`unknown` when the provider has no pricing entry in your local pricing table). **No request is sent to any model until you confirm.** Cancel sends nothing. There is no “don't ask again” option.
- **Panes.** The same prompt, recent chat history, and any attached `@`-mention context are sent to every model in parallel (`ai:compareStart`). Each pane shows the model name, local/remote badge, status, streaming text, first-token and total latency, estimated input/output tokens, and cost when pricing exists (`unknown` otherwise). **Stop all** aborts every stream (`ai:compareCancel`); one failed or timed-out stream does not stop the others. Each stream has its own 120 s timeout.
- **Pick a winner.** When a pane finishes, click **Use this**. The user prompt and the winning reply are appended to the conversation, the chat model switches to the winning provider and model (saved in Settings), and the composer input clears. The other replies stay with the message as a collapsed **Compared N models · used …** record (model and text, including failed or stopped replies). They are not added as separate chat history messages.
- **Persistence.** The compare record is saved on that message in the same conversation file as #90 (`compared` on stored messages) and is restored on reload; old conversations without the field are unchanged. Compare mode runs without tools.
- IPC: `ai:compareStart`, `ai:compareCancel`, and the sender-scoped `ai:compareStream` event (tagged by compare id and stream index).

---

## 6. Terminal

- Toggle with ``Ctrl+` `` or open the Terminal panel from the sidebar.
- Use **+** to add tabs and **×** to close them.
- It's a real PTY shell: PowerShell on Windows, bash on macOS and Linux.

---

## 7. Git

Open with `Ctrl+G` or the branch icon in the sidebar.

- **Status**: current branch, and staged, modified, and untracked files.
- **Diff**: click a file for a unified or split diff.
- **Commit / Push / Pull / Refresh**: buttons in the Git panel.
- **Branches**: the Branch Manager creates, switches, and deletes branches and handles stash/pop.

Undoing the last commit, discarding changes, and generating commit messages are agent tools (`git_undo_last`, `git_discard_changes`, `git_generate_commit`). Ask the agent. It is instructed to confirm destructive actions first.

---

## 8. File Browser

- Click folders to expand them and files to open them.
- Right-click for file actions. Use the filter box to narrow by name.
- **Open Folder** changes the workspace.
- Rename or move a file or folder to another workspace root or drive. A move across drives copies the item through a hidden temporary path in the destination folder, then renames it into place and removes the source. Modification times are preserved. Symlinks stay symlinks. If the copy fails, the source and any existing destination stay unchanged, and only the temporary path is removed.
- Cross-drive move rules:
  - A file move replaces an existing destination file with the same name. The app asks first with **Replace** and **Cancel** buttons. **Cancel** keeps both files and removes nothing.
  - A folder move to a destination name that already exists asks first with **Replace** and **Cancel** buttons. **Replace** replaces the existing folder and its contents after the copy finishes. **Cancel** keeps both folders. Same-drive folder moves keep the system behavior.
  - **Cancel** works only while the move shows **Preparing move** (scanning) or copying files. Once the move shows **Finalizing move** or **Removing source**, it finishes and cannot be cancelled.
- Cross-drive moves show a progress banner in the bottom-right corner of the app. It lists each active move by destination name, with the current step, percent, and files copied. Steps: **Preparing move**, copying with percent and files, **Finalizing move**, and **Removing source**. More than one move can show at the same time.
- Click **Cancel** on a moving item to stop it. The button shows while the move scans or copies files. The move stops at the next chunk, removes only the temporary path, and keeps the source and any existing destination. Once the banner shows **Finalizing move** or **Removing source**, cancel is no longer available and the move finishes.
- Leftover `.pit-copy-*` temporary entries from an interrupted move are removed on the next cross-drive move into that folder and on app startup across workspace folders. Temporary entries used by another live instance or another host are kept; entries from another host are removed after 24 hours.

---

## 9. Command Palette

| Shortcut | Opens |
|----------|-------|
| `Ctrl+P` | Command palette (opens in commands mode; press Tab for the file list) |
| `Ctrl+Shift+P` | Command palette (commands mode) |
| `Ctrl+K` | Command palette toggle; with **Edit selection with AI** on and the editor focused, opens the selection edit bar instead |

`Ctrl+K` toggles the palette. In the editor, when **Edit selection with AI** is on, `Ctrl+K` opens the selection edit prompt bar and does not open the palette. Press Tab to switch between commands and the file list.

Commands include panel navigation, toggling the terminal, **New Chat**, and **Go to Chat History**. Use ↑/↓ to move, Enter to run, and Escape to close.

---

## 10. Chat History

- Chats are **saved automatically** shortly after changes and flushed periodically to `<userData>/conversations/<session-id>.json`. Each chat keeps one file and a last-known-good backup. In-chat branches and the active branch are saved in the same file; older files without branches still load.
  - Windows: `%APPDATA%\VD Agent\conversations`
  - macOS: `~/Library/Application Support/VD Agent/conversations`
  - Linux: `~/.config/VD Agent/conversations`
- On startup the most recent chat is restored, including its workspace, open files, tasks, recent tool outcomes, provider/model, terminal summary, verification result, and recovery checkpoint.
- The **Sessions** panel can search, rename, pin, move, import, export, open, and delete chats. **＋ New chat** starts a fresh conversation, and the previous one stays in history.
- **Chat folders and pins.** The Sessions panel shows **Pinned** chats first, then your folders (pinned folders first, each collapsible), then **No folder**. Use **New folder** to create a folder. Use the ⋯ menu (or right-click a chat) for **Pin / Unpin**, **Move to folder**, **New folder…**, **Rename**, and **Delete**. You can also drag a chat onto a folder, or onto **No folder**, to move it. An empty folder shows **No chats**. Search covers titles, messages, workspace paths, and folder names across all folders and pins, and each hit shows its folder name. Folders and pins are stored locally in `<userData>/conversations/store.json` with `schemaVersion: 2`; each chat file stores `folderId`, `pinned`, and `pinnedAt`.
- **Delete folder** has two modes. The default, **Delete folder and keep chats**, deletes only the folder and moves its chats to **No folder**. The second option, **Delete folder and its chats**, asks for a second confirmation and then deletes the folder and every chat inside it from disk.
- **Migration and safety.** An old store with no `schemaVersion` loads as version 2 with no folders and nothing pinned, and existing chats stay intact. Before the first migrated write, the original store file is copied to `store.json.v1.bak` once; an existing `.v1.bak` is never overwritten. If the store file is corrupt, unreadable, or from an unknown version, PIT Agent never overwrites or wipes it: folders load read-only and an error banner explains that folder changes are disabled.
- Before each agent file edit, multi-file edit, write, or delete, PIT Agent stores a bounded pre-change checkpoint with a short label, time, file list, and finalized status. Up to 20 checkpoints are kept per chat, with a 2 MB limit per file and a 12 MB limit per checkpoint. Open **Checkpoint timeline** on a session to see checkpoints newest first, expand the file list, and use **Restore** on one checkpoint. Restore asks for confirmation, refuses files that changed after the agent edit, and refuses checkpoints from a workspace other than the open workspace. Command and Git side effects are not included.
- Deleting a chat asks for confirmation, then removes its file from disk.
- Configured API keys and common key formats are redacted before saving. If the current file is corrupt, PIT Agent attempts its `.bak` copy. Files from older versions still load.
- Chats that contain only system notices (for example "No API key is configured") are not saved.
- Use **📤 Export** in the Agent header to download the current chat as Markdown.

---

## 11. Plan Mode

Toggle **📋 Plan** in the Agent header (or in Settings). With Plan Mode on, the agent lists the files it will read or change, the intended change and its risks, and the order of steps, then waits for your approval without modifying anything. Plan Mode itself is an instruction to the model. Tool permissions are a separate technical control enforced by the Electron main process.

Use it for multi-file refactors, architecture changes, or any time you want to review before files change.

Choose the permission mode in Settings:

| Mode | Behavior |
|------|----------|
| Ask for risky actions | Confirms shell commands, deletes, and Git mutations. Normal file edits are checkpointed. |
| Ask for all writes | Also confirms ordinary file writes and edits. |
| Trusted workspace | Reduces prompts. Workspace path restrictions and checkpoints still apply. |

An approved shell command has your user permissions and can change files outside the workspace or call network services. Read the command in the native dialog before approving it.

For a narrower command policy, enable **Restricted command mode** below the permission selector in Settings. It requires an open workspace, runs commands only with a cwd inside that workspace, and rejects shell chaining/redirection, nested shells, network clients, and package-install commands with an explicit error. This is cross-platform command filtering performed by the Electron process; it is not an OS sandbox and does not constrain the interactive terminal or other applications.

---

## 12. Images and Files

- **Paste** a screenshot with `Ctrl+V`, **drag** image files onto the chat, or use **📎**.
- Thumbnails appear above the input. Click × to remove one.
- Dropping a non-image file adds its path to the message.

Image contents are not sent to the model yet. The message lists the attached file names. Use the `image_analysis` tool (Gemini key required) to analyze an image by path or URL.

### ZIP and CSV workflows

For a request such as "check every file in this ZIP and provide the relevant common data as CSV," add the ZIP path to the message and open the folder containing it as the workspace. PIT Agent can:

1. Inventory the archive before extraction and reject unsafe paths, links, or excessive expansion.
2. Extract it into a new workspace folder without replacing existing files by default.
3. Inspect every supported source file and report anything it cannot parse.
4. Separate common fields from entity-specific fields, keep a `source_file` column for traceability, and avoid forcing incompatible records into one table.
5. Write UTF-8 CSV with stable headers and then parse it again to check row widths, required fields, malformed rows, and duplicates.

Review the generated CSV before using it for production imports. Ambiguous field meanings still require domain knowledge.

---

## 13. Web3 Tools

- `web3_balance`: native balance on Ethereum, Polygon, Arbitrum, Optimism, Base, BSC, or Sepolia.
- `web3_explorer`: block explorer links for a transaction, address, or block.

---

## 14. Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| `Ctrl+P` | Command palette (Tab switches to the file list) |
| `Ctrl+Shift+P` | Command palette (commands mode) |
| `Ctrl+K` | Command palette; with **Edit selection with AI** on and the editor focused, edit selection bar |
| `Ctrl+S` | Save file |
| `Ctrl+W` | Close tab |
| ``Ctrl+` `` | Toggle terminal |
| `Ctrl+G` | Git panel |
| `Ctrl+B` | File browser |
| `Ctrl+Shift+A` | Agent chat |
| `Ctrl+F` / `Ctrl+H` | Find / replace in editor |
| `Escape` | Close palette or menus |
| `Enter` / `Shift+Enter` | Send / new line |
| `Ctrl+V` | Paste image into chat |

---

## 15. Building the Desktop App

Run the build script for your OS from the repository root. Each platform must be built on that OS.

| Platform | Command | Output in `release/` |
|----------|---------|----------------------|
| Windows | `Win\build.bat` | NSIS installer and portable `.exe` |
| macOS | `bash Mac/build.sh` | `.dmg` and `.zip` |
| Linux | `bash Linux/build.sh` | `.AppImage` and `.deb` |

Each script cleans old output, installs dependencies, runs `npm test`, `npm run lint`, and `npm run build`, then packages with electron-builder and writes `SHA256SUMS.txt`. It **stops if any step fails**. Builds are unsigned unless signing certificates are configured.

Signing, packaged-app smoke tests, and publishing are covered in [docs/RELEASE_CHECKLIST.md](./docs/RELEASE_CHECKLIST.md).

### Tests and checks

```bash
npm test               # all unit tests
npm run test:reliability # persistence, archive, and private-diagnostics stress checks
npm run test:watch     # watch mode
npm run lint           # TypeScript typecheck
npm run build          # production build
npm run smoke          # build, then launch the app and check it end to end
```

---

## 16. Troubleshooting

See [docs/TROUBLESHOOTING.md](./docs/TROUBLESHOOTING.md) for install, agent, editor, git, and build problems.

The most common fixes:

| Problem | Solution |
|---------|----------|
| "No API key is configured" | Settings → add a key for the active provider |
| "rejected the API key" | The key is invalid or revoked. Re-copy it from the provider. PIT Agent does not fall back on auth errors on purpose. |
| Can't see the file you opened | The editor appears beside the 🤖 Agent panel |
| Blank screen | Open DevTools (`Ctrl+Shift+I`) and check the console |

---

## 17. FAQ

**Is it free?**
The app is free to download and use, including for commercial work, under the [PIT Agent License](./LICENSE). It is proprietary, source-available software owned by Virender Dhiman: you may not resell, redistribute, or rebrand it, and you must keep the credit. Many providers have free tiers, and their limits are set by the provider and change over time. Local models cost nothing.

**How do I credit PIT Agent?**
When you share, review, or demo it, use: `PIT Agent by Virender Dhiman - https://virender.in` and link to https://github.com/Productive-iT/pit-agent.

**Can I use several providers?**
Yes. Add keys for several official free providers and PIT Agent falls back between them on rate limits or unavailable models. Invalid keys are reported instead of skipped.

**Where are my API keys stored?**
In `<userData>/settings.json`, encrypted with the OS keychain via Electron `safeStorage` when available. They are never written to chat history or settings exports.

**Where is my chat history?**
In `<userData>/conversations/`, one JSON file per chat. See [Chat History](#10-chat-history).

**Telemetry?**
None.

**Offline?**
Yes, with a local provider such as Ollama. Editing, terminal, and git work offline.

**How do I update?**
Download the latest installer from [Releases](https://github.com/Productive-iT/pit-agent/releases) if you have access, then install it over the old version. Your settings, keys, and chats are kept. From source: `git pull && npm install && npm run dev`.

**Is my data private?**
Chats, settings, and keys stay on your machine. Prompts and the code the agent reads go to the AI provider you choose. See [docs/PRIVACY.md](./docs/PRIVACY.md).
