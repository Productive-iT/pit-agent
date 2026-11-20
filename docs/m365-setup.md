<!--
  @author Virender Dhiman
  @year 2026
  @project PIT Agent
  @license Proprietary. See LICENSE.
-->

# Microsoft 365 connector setup (#66)

Microsoft 365 sign-in is **off by default**. PIT Agent never ships a hard-coded Azure client ID or tenant. Configure via Settings or environment variable **names** only — never commit IDs into the repo.

## Environment variable names

| Name | Purpose |
|------|---------|
| `PIT_M365_CLIENT_ID` | Azure app (public client) application (client) ID |
| `PIT_M365_TENANT` | Tenant ID, or `common` / `organizations` / `consumers` |

Settings UI fields `microsoft365ClientId` / `microsoft365Tenant` override empty defaults; env wins when set at process start (see `resolveMicrosoft365AuthConfig`).

## Azure app registration (Virender)

1. In [Microsoft Entra admin center](https://entra.microsoft.com/) → **App registrations** → **New registration**.
2. Name: e.g. `PIT Agent` (local).
3. Supported account types: single tenant, or multitenant if you intentionally need `common`.
4. Platform: **Mobile and desktop applications**.
5. Redirect URI: `http://127.0.0.1` (loopback; PIT Agent binds a random local port under `/callback`). Also allow `http://localhost` if the portal requires it.
6. **Allow public client flows**: Yes. Do **not** create a client secret (public client + PKCE only).
7. Copy the **Application (client) ID**. Optionally copy the **Directory (tenant) ID**.

### API permissions (delegated only — minimal set)

Add Microsoft Graph **delegated** permissions, then grant admin consent if your tenant requires it:

| Scope | Why |
|-------|-----|
| `User.Read` | Sign-in profile for the connected account label |
| `Mail.Read` | Search / read Outlook messages |
| `Mail.Send` | Send mail (write path; always user-approved in-app) |
| `Calendars.ReadWrite` | List / create calendar events (create is user-approved) |
| `Files.Read` | OneDrive search / read |
| `offline_access` | Refresh token so the connector can renew access without a full re-login every hour |

Do not add application (daemon) permissions. Do not embed secrets in the desktop app.

## In-app behaviour

- Without `PIT_M365_CLIENT_ID` / Settings client ID: Connect returns a clear message; no browser window; feature stays off.
- When Microsoft identity / Graph is unreachable: discovery and Graph calls use a short timeout and surface a readable error (no hang, no crash).
- Write tools (`outlook_draft`, `outlook_send`, `calendar_create`) still require in-app approval.

## Local verify (no secrets in git)

```powershell
$env:PIT_M365_CLIENT_ID = "<application client id>"
$env:PIT_M365_TENANT = "<tenant id or common>"
# Start the app, Settings → Connectors → Microsoft 365 → Connect
```

## What Virender must provide

1. Complete the Azure app registration above.
2. Set `PIT_M365_CLIENT_ID` and optionally `PIT_M365_TENANT` on the machine (or paste the client ID into Settings).
3. Run a real Connect + Graph smoke (mail search or calendar list) on a test account.
