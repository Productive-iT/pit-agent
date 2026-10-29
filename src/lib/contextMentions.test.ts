import { describe, expect, it } from 'vitest'
import { buildContextMentionItems } from './contextMentions'

describe('context mentions', () => {
  const files = [
    { name: 'src', path: 'C:/work/src', isDirectory: true },
    { name: 'app.ts', path: 'C:/work/src/app.ts', isDirectory: false },
    { name: 'README.md', path: 'C:/work/README.md', isDirectory: false },
    { name: 'AGENTS.md', path: 'C:/work/AGENTS.md', isDirectory: false },
    { name: '.env', path: 'C:/work/.env', isDirectory: false },
    { name: 'api-key.txt', path: 'C:/work/api-key.txt', isDirectory: false },
  ]

  it('ranks rules, documents, files and folders by the typed path', () => {
    const items = buildContextMentionItems(files, 'C:/work', 'AGENTS')
    expect(items[0]).toMatchObject({ relativePath: 'AGENTS.md', kind: 'rules' })
    expect(buildContextMentionItems(files, 'C:/work', 'README')[0].kind).toBe('document')
    expect(buildContextMentionItems(files, 'C:/work', 'src')[0].kind).toBe('folder')
  })

  it('filters protected files and paths outside the workspace', () => {
    const items = buildContextMentionItems([
      ...files,
      { name: 'outside.ts', path: 'C:/other/outside.ts', isDirectory: false },
    ], 'C:/work')
    expect(items.map((item) => item.relativePath)).not.toContain('.env')
    expect(items.map((item) => item.relativePath)).not.toContain('api-key.txt')
    expect(items.map((item) => item.relativePath)).not.toContain('C:/other/outside.ts')
  })
})
