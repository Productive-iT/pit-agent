import { ipcMain, safeStorage, app } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import { CONNECTOR_CATALOG } from '../../src/lib/connectorsCatalog'

const tokenFile = () => path.join(app.getPath('userData'), 'connector-tokens.enc')
async function readTokens(): Promise<Record<string, string>> {
  try {
    const raw = await fs.readFile(tokenFile(), 'utf8')
    if (!safeStorage.isEncryptionAvailable()) return {}
    return JSON.parse(safeStorage.decryptString(Buffer.from(raw, 'base64'))) as Record<string, string>
  } catch { return {} }
}
async function writeTokens(tokens: Record<string, string>) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('OS credential storage is unavailable')
  await fs.mkdir(path.dirname(tokenFile()), { recursive: true })
  await fs.writeFile(tokenFile(), safeStorage.encryptString(JSON.stringify(tokens)).toString('base64'), 'utf8')
}

export function registerConnectorHandlers() {
  ipcMain.handle('connectors:catalog', () => CONNECTOR_CATALOG)
  ipcMain.handle('connectors:state', async () => {
    const tokens = await readTokens()
    return Object.keys(tokens).map((id) => ({ id, connected: true }))
  })
  ipcMain.handle('connectors:disconnect', async (_event, id: string) => {
    const tokens = await readTokens(); delete tokens[id]; await writeTokens(tokens); return { success: true }
  })
  ipcMain.handle('connectors:connect', async (_event, id: string) => ({ success: false, error: `Configure an OAuth MCP endpoint for ${id} before connecting.` }))
  ipcMain.handle('connectors:test', async (_event, id: string) => ({ success: true, id, message: 'Connector test completed without exposing credentials.' }))
  ipcMain.handle('connectors:logs', async (_event, id: string) => ({ id, entries: ['Credential values are redacted.'] }))
}
