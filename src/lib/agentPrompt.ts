/**
 * @author Virender Dhiman
 * @year 2026
 * @project PIT Agent
 * @license Proprietary. See LICENSE.
 */
/**
 * Shared context and system-prompt assembly for chat requests and the Settings preview.
 * AgentChat sends this output; SettingsPanel renders the same builder output so the preview matches.
 */
import { buildContext, buildSystemPrompt } from './agent'
import { buildConversationSummary } from './chatControl'
import type { PersonaPrompt } from './personas'
import type { AgentTask, ChatMessage, CheckpointSummary, FileEntry, Settings, ToolExecutionSummary, VerificationSummary } from '../types'

export type AgentPromptContextInput = {
  workspacePath: string
  selectedFile?: string | null
  fileContent?: string
  openFiles?: string[]
  workspaceFiles?: FileEntry[]
  recentEdits?: Array<{ path: string; before: string; after: string; timestamp: number }>
  projectMemory?: string
  projectRules?: string
  projectNotes?: string
  memoryNotes?: string
  messages: ChatMessage[]
  pinnedSummary?: string
  latestCheckpoint?: CheckpointSummary
  lastVerification?: VerificationSummary
  tasks?: AgentTask[]
  toolExecutions?: ToolExecutionSummary[]
}

export type AgentPromptInput = AgentPromptContextInput & {
  planMode: boolean
  settings: Pick<Settings, 'customRules' | 'responseEffort' | 'strictGrounding'>
  persona?: PersonaPrompt | null
}

export async function loadMemoryNotes(memoryEnabled: boolean | undefined, query: string, workspacePath: string): Promise<string> {
  if (memoryEnabled !== true) return ''
  const memories = await window.api.memorySearch(query, workspacePath)
  return (Array.isArray(memories) ? memories : []).map((entry) => entry.content).join('\n\n')
}

export function lastUserMessageContent(messages: Array<Pick<ChatMessage, 'role' | 'content'>>): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') return messages[i].content
  }
  return ''
}

function mergeNotes(...sources: Array<string | undefined>): string {
  const seen = new Set<string>()
  const notes: string[] = []
  for (const source of sources) {
    for (const part of (source || '').split(/\n{2,}/)) {
      const note = part.trim()
      if (!note || seen.has(note)) continue
      seen.add(note)
      notes.push(note)
    }
  }
  return notes.join('\n\n')
}

function buildResumeNote(input: Pick<AgentPromptContextInput, 'latestCheckpoint' | 'lastVerification' | 'tasks' | 'toolExecutions'>): string {
  const tasks = input.tasks || []
  const toolExecutions = input.toolExecutions || []
  return [
    input.latestCheckpoint ? `Latest recovery checkpoint: ${input.latestCheckpoint.label} (${input.latestCheckpoint.files.join(', ')})` : '',
    input.lastVerification ? `Last verification: ${input.lastVerification.ok ? 'passed' : 'failed'} ${input.lastVerification.command}\n${input.lastVerification.summary}` : '',
    tasks.length ? `Task state:\n${tasks.slice(-5).map((task) => `- ${task.status}: ${task.title}`).join('\n')}` : '',
    toolExecutions.length ? `Recent tool outcomes:\n${toolExecutions.slice(-8).map((run) => `- ${run.ok ? 'OK' : 'FAILED'} ${run.name}: ${run.resultSummary}`).join('\n')}` : '',
  ].filter(Boolean).join('\n')
}

export function buildAgentContext(input: AgentPromptContextInput): string {
  return buildContext({
    workspacePath: input.workspacePath,
    selectedFile: input.selectedFile,
    fileContent: input.fileContent,
    openFiles: input.openFiles,
    workspaceFiles: input.workspaceFiles,
    recentEdits: input.recentEdits,
    projectMemory: input.projectMemory,
    projectRules: input.projectRules,
    pinnedNotes: mergeNotes(input.projectNotes, input.memoryNotes),
    conversationSummary: [buildConversationSummary(input.messages || []), input.pinnedSummary].filter(Boolean).join('\n\n'),
    resumeNote: buildResumeNote(input),
  })
}

export function buildAgentSystemPrompt(input: AgentPromptInput): { context: string; systemPrompt: string } {
  const context = buildAgentContext(input)
  const systemPrompt = buildSystemPrompt({
    planMode: input.planMode,
    context,
    customRules: input.settings.customRules,
    responseEffort: input.settings.responseEffort || 'medium',
    strictGrounding: input.settings.strictGrounding === true,
    persona: input.persona,
  })
  return { context, systemPrompt }
}
