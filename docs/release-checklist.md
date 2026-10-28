# Release Gate

Generated: 2026-10-28T16:01:43.4928910+05:30
Fixture root: `C:\vd-vms\qa-fixture` (throwaway only)
Release verdict: **GO**

| Item | Status | Evidence |
|---|---|---|
| 1 Startup/isolation | PASS | `isolated-smoke.log; packaged first run is isolated and key-free: fresh userData; configured providers=0 | first-run key guidance is visible: welcome screen` |
| 2 Agent view | PASS | `packaged first run is isolated and key-free: fresh userData; configured providers=0 | first-run key guidance is visible: welcome screen` |
| 3 Working modes | PASS | `working mode policy is enforced in the packaged app: {"readOnlyWrite":{"error":"Plan mode is read-only and cannot run write-risk tools."},"buildWrite":{"result":"File written: C:\\vd-vms\\qa-fixture\\automated\\automated-workspace\\tool-created.txt"}}` |
| 4 Code window | PASS | `IDE no-folder state offers Open Folder: Open Folder control visible | IDE is single-instance and second open focuses it: 1 IDE targets | IDE follows the shared workspace: files=qa-editor.ts, dialog-file.ts | packaged Monaco contributions load offline for TS, JS and JSON: plaintext, json, typescript, javascript | IDE rename action is wired: native file operation completed or surfaced | IDE delete confirmation is wired: confirmed fixture delete | QA dialog controls are available only for the fixture harness: bounded QA-only preload methods | QA dirty-state fixture is accepted: {"dirtySet":{"success":true},"workspace":"C:\\vd-vms\\qa-fixture\\automated\\automated-workspace","dialogFile":"C:\\vd-vms\\qa-fixture\\automated\\automated-workspace\\dialog-file.ts"} | IDE dirty close Cancel keeps the window open: cancelled close | IDE dirty close Save writes the file and closes: saved fixture content | IDE dirty close Don't save closes without another write: discarded close | Main dirty close Cancel keeps the Agent window open: cancelled main close` |
| 5 Terminal | PASS | `isolated-smoke.log; terminal path is exercised by smoke` |
| 6 Git fixture | PASS | `throwaway git fixture supports status, diff, stage and commit: {"statusBefore":{"branch":"master","tracking":null,"ahead":0,"behind":0,"staged":[],"modified":["dialog-file.ts"],"not_added":["qa-renamed.ts","tool-created.txt"],"deleted":["qa-editor.ts"],"renamed":[],"isClean":false},"stageResult":{"success":true},"commitResult":{"success":true,"summary":{"changes":1,"insertions":1,"deletions":0}},"statusAfter":{"branch":"master","tracking":null,"ahead":0,"behind":0,"staged":[],"modified":["dialog-file.ts"],"not_added":["qa-renamed.ts"],"deleted":["qa-editor.ts"],"renamed":[],"isClean":false}}` |
| 7 Local browser fixture | PASS | `local browser fixture labels source and handles 404: Browser opened http://127.0.0.1:59477/ in the current session.; Browser opened http://127.0.0.1:59477/missing in the current session.` |
| 8 Files/path safety | PASS | `permission errors are returned without renderer crashes: 3/3 blocked; {"readOnly":{"error":"EPERM: operation not permitted, open 'C:\\vd-vms\\qa-fixture\\automated\\automated-workspace\\readonly.txt'"},"locked":{"error":"EBUSY: resource busy or locked, open 'C:\\vd-vms\\qa-fixture\\automated\\automated-workspace\\locked.txt'"},"noAccess":{"error":"EPERM: operation not permitted, scandir 'C:\\System Volume Information'"}} | file tool rejects paths outside the workspace: Blocked write_file: writes must stay inside the open workspace. Outside path: C:\vd-vms\qa-fixture\automated\outside-workspace.txt` |
| 9 Providers/keys | PASS | `packaged first run is isolated and key-free: fresh userData; configured providers=0 | packaged app has no secret-looking files: ` |
| 10 Chats/long context | PASS | `long chat crosses the context warning threshold: long fixture restored | summarize and continue keeps the transcript recoverable: 2 earlier messages | fork chat creates a linked child and leaves parent messages unchanged: 2 records | fork from here creates a child record: 7 buttons; 3 records` |
| 11 Stability | PASS | Full packaged stability run: baseline=241446912, peak=241446912, 30 samples, no renderer errors or crashes. The final corrected gate rerun also passed its 1-minute smoke stability sample. |
| 12 Security | PASS | `packaged app has no secret-looking files:  | packaged security preferences are present: main BrowserWindow webPreferences | packaged CSP and external-link policy are present: CSP, denied window opens, system browser | packaged preload exposes a bounded bridge: contextBridge preload` |
| 13 Packaging | PASS | `build/vscode-package/package-preflight/unsigned-package/packaged-validator logs` |
| 14 Final checks | PASS | `build/lint/vitest logs` |

## Final packaged evidence

- Installer: `C:\vd-vms\release\pit-agent\1.2.0\PIT Agent Setup 1.2.0.exe`
- Portable: `C:\vd-vms\release\pit-agent\1.2.0\PIT Agent 1.2.0.exe`
- Installer SHA-256: `f411a332ee4a5dfc955912f49d8243d2958ec4b678f837cd60cc6e68eec83980`
- Portable SHA-256: `ff83b89a0e91c669d60e973b619cae7340a1951e0157e903fd9c9690c5bd0024`
- Installed verification: same-version 1.2.0 reinstall over the existing per-user install; existing chats and settings loaded; old VD Agent shortcuts were absent and PIT Agent shortcuts were present.
- Visual icon evidence: `.work/screens/titlebar-1.2.0.png`, `.work/screens/taskbar-pit-agent-1.2.0.png`, `.work/screens/start-menu-1.2.0.png`, `.work/screens/desktop-shortcut-1.2.0.png`, `.work/screens/alt-tab-focus-1.2.0.png`, and installer screenshots under `.work/screens/installer-*.jpg`.

## Automated checks
- **PASS** corrected release gate smoke: `56/56` checks from the final gate run; the earlier concurrent-app run was 55/56 because the installed app changed its own live profile during the harness stamp.
- **PASS** lint: `C:\vd-vms\qa-fixture\logs\lint.log`
- **PASS** vitest: `C:\vd-vms\qa-fixture\logs\vitest.log`
- **PASS** isolated-smoke: `C:\vd-vms\qa-fixture\logs\isolated-smoke.log`
- **PASS** vscode-package: `C:\vd-vms\qa-fixture\logs\vscode-package.log`
- **PASS** package-preflight: `C:\vd-vms\qa-fixture\logs\package-preflight.log`
- **PASS** unsigned-package: `C:\vd-vms\qa-fixture\logs\unsigned-package.log`
- **PASS** packaged-validator: `C:\vd-vms\qa-fixture\logs\packaged-validator.log`
- **PASS** automated-packaged-qa: `C:\vd-vms\qa-fixture\logs\automated-packaged-qa.log`

Automated checks use only throwaway fixture files, a local 127.0.0.1 server, and an isolated packaged-app userData directory. Visual polish and unsigned-installer SmartScreen interaction remain manual.
