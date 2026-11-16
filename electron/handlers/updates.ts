/** Packaged-app update flow with release metadata integrity checks. Development builds stay offline. */
import { app, ipcMain, type BrowserWindow } from 'electron'
import electronUpdater from 'electron-updater'
import fs from 'fs'
import path from 'path'
import { APP_NAME } from '../../shared/brand'
import { appendDiagnosticsLog } from '../diagnostics'
import { resolveUpdateFeedUrl } from '../updateFeed'

export type UpdateStatus = {
  state: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'current' | 'error' | 'unavailable'
  message: string
  version?: string
  percent?: number
}

let status: UpdateStatus = { state: 'idle', message: 'Updates have not been checked.' }
let initialized = false

async function updatePreferences(): Promise<{ autoUpdate?: boolean; updateChannel?: string }> {
  try {
    return JSON.parse(await fs.promises.readFile(path.join(app.getPath('userData'), 'settings.json'), 'utf-8'))
  } catch { return {} }
}

function updater() {
  const { autoUpdater } = electronUpdater
  return autoUpdater
}

/** Map electron-updater log lines into the bounded diagnostics log (no secrets/paths beyond feed host). */
export function logUpdaterEvent(severity: 'info' | 'warn' | 'error', message: string): void {
  try {
    appendDiagnosticsLog(app.getPath('userData'), { source: 'main', severity, message: `updater: ${message}` })
  } catch {
    // Diagnostics must never break the update flow.
  }
}

function createUpdaterLogger() {
  const write = (severity: 'info' | 'warn' | 'error', message: string) => {
    logUpdaterEvent(severity, message)
    const sink = severity === 'error' ? console.error : severity === 'warn' ? console.warn : console.info
    sink(`[updater] ${message}`)
  }
  return {
    info: (message: string) => write('info', message),
    warn: (message: string) => write('warn', message),
    error: (message: string) => write('error', message),
    debug: (message: string) => write('info', message),
  }
}

function configureUpdateFeed() {
  const url = resolveUpdateFeedUrl(process.env.VD_AGENT_UPDATE_URL)
  updater().setFeedURL({ provider: 'generic', url })
}

async function runUpdateCheck(): Promise<UpdateStatus> {
  const autoUpdater = updater()
  autoUpdater.allowPrerelease = (await updatePreferences()).updateChannel === 'beta'
  const result = await autoUpdater.checkForUpdates()
  // checkForUpdates resolves before the download finishes; await the download so callers
  // observe update-downloaded / error instead of returning while bytes are still in flight.
  const downloadPromise = result?.downloadPromise
  if (downloadPromise) {
    try {
      await downloadPromise
    } catch (err: any) {
      // error event already published; keep status and rethrow only for logging callers
      logUpdaterEvent('error', err?.message || String(err))
    }
  }
  return status
}

export function registerUpdateHandlers(getWindows: () => BrowserWindow[]) {
  const publish = (next: UpdateStatus) => {
    status = next
    for (const window of getWindows()) if (!window.isDestroyed()) window.webContents.send('updates:status', next)
  }

  if (!initialized) {
    initialized = true
    const autoUpdater = updater()
    autoUpdater.logger = createUpdaterLogger()
    // First installs have no cached installer.exe for differential reuse; full download is reliable.
    autoUpdater.disableDifferentialDownload = true
    configureUpdateFeed()
    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.on('checking-for-update', () => {
      logUpdaterEvent('info', 'checking-for-update')
      publish({ state: 'checking', message: 'Checking for a verified release update...' })
    })
    autoUpdater.on('update-available', (info) => {
      logUpdaterEvent('info', `update-available ${info.version}`)
      publish({ state: 'available', message: `Downloading ${APP_NAME} ${info.version}...`, version: info.version })
    })
    autoUpdater.on('update-not-available', (info) => {
      logUpdaterEvent('info', `update-not-available ${info.version}`)
      publish({ state: 'current', message: `${APP_NAME} ${info.version} is current.`, version: info.version })
    })
    autoUpdater.on('download-progress', (progress) => publish({ state: 'downloading', message: `Downloading update: ${Math.round(progress.percent)}%`, percent: progress.percent }))
    autoUpdater.on('update-downloaded', (info) => {
      logUpdaterEvent('info', `update-downloaded ${info.version}`)
      publish({ state: 'downloaded', message: `${APP_NAME} ${info.version} is ready. Restart to install.`, version: info.version })
    })
    autoUpdater.on('error', (error) => {
      logUpdaterEvent('error', error.message)
      publish({ state: 'error', message: `Update check failed: ${error.message}` })
    })
  }

  ipcMain.handle('updates:status', () => status)
  ipcMain.handle('updates:check', async () => {
    if (!app.isPackaged) {
      publish({ state: 'unavailable', message: 'Update checks run only in an installed release build.' })
      return status
    }
    try {
      return await runUpdateCheck()
    } catch (err: any) {
      publish({ state: 'error', message: `Update check failed: ${err?.message || String(err)}` })
      return status
    }
  })
  ipcMain.handle('updates:install', () => {
    if (status.state !== 'downloaded') return { error: 'No downloaded update is ready.' }
    // The user already confirmed from the UI; silent mode keeps the handoff unattended.
    logUpdaterEvent('info', 'quitAndInstall')
    updater().quitAndInstall(true, true)
    return { success: true }
  })

  if (app.isPackaged) {
    setTimeout(async () => {
      const preferences = await updatePreferences()
      if (preferences.autoUpdate !== true) return
      void runUpdateCheck().catch((err) => logUpdaterEvent('error', err?.message || String(err)))
    }, 15_000)
  }
}
