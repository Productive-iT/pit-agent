/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * IPC handlers for workspace `.agents/mcp.json` status, one-time approval, and revoke.
 * The active workspace comes only from the main process; renderer arguments are ignored.
 */
import { app, ipcMain } from 'electron'
import type { McpServerConfig } from '../../src/types'
import {
  REPO_MCP_CONFIG_RELATIVE,
  approveRepoMcpWorkspace,
  clearActiveRepoMcpServers,
  planRepoMcpAccess,
  readRepoMcpConfig,
  repoMcpApprovalFile,
  revokeRepoMcpWorkspace,
} from '../repoMcpConfig'
import { loadRuntimeSettings } from './settings'

async function manualServers(): Promise<McpServerConfig[]> {
  try {
    const settings = await loadRuntimeSettings()
    return Array.isArray(settings?.mcp?.servers) ? settings.mcp.servers : []
  } catch {
    return []
  }
}

export function registerRepoMcpHandlers(getWorkspacePath: () => string | null | undefined = () => null) {
  const activeWorkspace = () => {
    const value = getWorkspacePath()
    return typeof value === 'string' && value.trim() ? value : null
  }
  const approvalFile = () => repoMcpApprovalFile(app.getPath('userData'))

  ipcMain.handle('repoMcp:status', async () => {
    try {
      const plan = await planRepoMcpAccess(approvalFile(), activeWorkspace(), await manualServers())
      return plan.status
    } catch (error: any) {
      return { error: error?.message || String(error) }
    }
  })

  ipcMain.handle('repoMcp:approve', async () => {
    try {
      const workspace = activeWorkspace()
      if (!workspace) return { error: 'Open a workspace first.' }
      const read = await readRepoMcpConfig(workspace)
      if (!read.exists) return { error: `No ${REPO_MCP_CONFIG_RELATIVE} in the active workspace.` }
      if (!read.valid || !read.hash) return { error: read.error || `${REPO_MCP_CONFIG_RELATIVE} could not be loaded.` }
      await approveRepoMcpWorkspace(approvalFile(), workspace, read.hash)
      const plan = await planRepoMcpAccess(approvalFile(), workspace, await manualServers())
      return { success: true as const, status: plan.status }
    } catch (error: any) {
      return { error: error?.message || String(error) }
    }
  })

  ipcMain.handle('repoMcp:revoke', async () => {
    try {
      const workspace = activeWorkspace()
      if (!workspace) return { error: 'Open a workspace first.' }
      await revokeRepoMcpWorkspace(approvalFile(), workspace)
      const disconnected = clearActiveRepoMcpServers(workspace)
      const plan = await planRepoMcpAccess(approvalFile(), workspace, await manualServers())
      return { success: true as const, disconnected, status: plan.status }
    } catch (error: any) {
      return { error: error?.message || String(error) }
    }
  })
}
