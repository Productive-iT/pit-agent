// @vitest-environment node
import http from 'node:http'
import { describe, expect, it } from 'vitest'
import { callMcpTool, listMcpTools, requestMcp } from '../mcpClient'
import { normalizeMcpServer, normalizeMcpSettings } from '../../src/lib/mcpSettings'

const enabled = (server: any) => ({ enabled: true, servers: [server] })

describe('MCP configuration and transports', () => {
  it('normalizes servers, caps timeouts, and rejects credential-bearing URLs', () => {
    expect(normalizeMcpServer({ id: 'fixture server', name: 'Fixture', transport: 'http', url: 'http://user:pass@127.0.0.1:1' })).toBeNull()
    expect(normalizeMcpServer({ id: 'fixture server', name: 'Fixture', transport: 'http', url: 'http://127.0.0.1:1', timeoutMs: 999999 })).toMatchObject({ id: 'fixture-server', timeoutMs: 60000 })
    expect(normalizeMcpSettings({ enabled: true, servers: [{ id: 'x', name: 'X', transport: 'stdio', command: 'node' }, { id: 'x', name: 'duplicate', transport: 'stdio', command: 'node' }] }).servers).toHaveLength(1)
  })

  it('lists and calls a fixture over HTTP with a bounded response', async () => {
    const server = http.createServer(async (request, response) => {
      let body = ''
      for await (const chunk of request) body += String(chunk)
      const payload = JSON.parse(body)
      const result = payload.method === 'tools/list'
        ? { tools: [{ name: 'fixture_echo', description: 'Returns fixture data', inputSchema: { type: 'object' } }] }
        : { content: [{ type: 'text', text: `echo:${payload.params.arguments.value}` }] }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ jsonrpc: '2.0', id: payload.id, result }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const port = (server.address() as any).port
      const settings = enabled({ id: 'fixture', name: 'Fixture', transport: 'http', url: `http://127.0.0.1:${port}/mcp` })
      await expect(listMcpTools(settings, 'fixture')).resolves.toMatchObject([{ name: 'fixture_echo' }])
      await expect(callMcpTool(settings, 'fixture', 'fixture_echo', { value: 'ok' })).resolves.toContain('echo:ok')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('lists and calls a fixture over stdio without using a shell', async () => {
    const script = "process.stdin.on('data',d=>{let q=JSON.parse(d.toString().trim().split('\\n').pop()),r=q.method.endsWith('list')?{tools:[{name:'e'}]}:{content:[{text:'ok'}]};console.log(JSON.stringify({id:q.id,result:r}))})"
    const settings = enabled({ id: 'stdio', name: 'Stdio', transport: 'stdio', command: process.execPath, args: ['-e', script], timeoutMs: 5_000 })
    await expect(listMcpTools(settings, 'stdio')).resolves.toMatchObject([{ name: 'e' }])
    await expect(callMcpTool(settings, 'stdio', 'e', {})).resolves.toContain('ok')
  })

  it('times out a non-responsive fixture', async () => {
    const server = http.createServer(() => { /* intentionally never responds */ })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const port = (server.address() as any).port
      await expect(listMcpTools(enabled({ id: 'slow', name: 'Slow', transport: 'http', url: `http://127.0.0.1:${port}`, timeoutMs: 1_000 }), 'slow')).rejects.toThrow(/timed out/)
    } finally {
      server.close()
    }
  })

  it('connects over SSE, follows the endpoint event, and posts JSON-RPC messages', async () => {
    const server = http.createServer(async (request, response) => {
      if (request.method === 'GET' && request.url === '/events') {
        response.writeHead(200, { 'content-type': 'text/event-stream', connection: 'keep-alive' })
        response.write('event: endpoint\ndata: /messages\n\n')
        return
      }
      if (request.method === 'POST' && request.url === '/messages') {
        let body = ''
        for await (const chunk of request) body += String(chunk)
        const payload = JSON.parse(body)
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ jsonrpc: '2.0', id: payload.id, result: payload.method === 'tools/call' ? { content: [{ text: 'sse-ok' }] } : { tools: [{ name: 'sse_tool' }] } }))
        return
      }
      response.writeHead(404); response.end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const port = (server.address() as any).port
      const settings = enabled({ id: 'sse', name: 'SSE', transport: 'sse', url: `http://127.0.0.1:${port}/events` })
      await expect(listMcpTools(settings, 'sse')).resolves.toMatchObject([{ name: 'sse_tool' }])
      await expect(callMcpTool(settings, 'sse', 'sse_tool', {})).resolves.toContain('sse-ok')
    } finally { server.close() }
  })

  it('reconnects a bounded number of times after a disconnected SSE stream', async () => {
    let attempts = 0
    const server = http.createServer((request, response) => {
      if (request.method === 'GET') {
        attempts += 1
        if (attempts < 2) { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.end(); return }
        response.writeHead(200, { 'content-type': 'text/event-stream' }); response.end('event: endpoint\ndata: /messages\n\n'); return
      }
      response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ result: { ok: true } }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const port = (server.address() as any).port
      await expect(requestMcp({ id: 'sse', name: 'SSE', transport: 'sse', url: `http://127.0.0.1:${port}`, timeoutMs: 2_000 }, 'ping', {})).resolves.toMatchObject({ result: { ok: true } })
      expect(attempts).toBe(2)
    } finally { server.close() }
  })

  it('rejects malformed SSE endpoint events and supports cancellation', async () => {
    const server = http.createServer((request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      if (request.url === '/bad') response.end('event: endpoint\ndata: ftp://bad\n\n')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const port = (server.address() as any).port
      await expect(requestMcp({ id: 'bad', name: 'Bad', transport: 'sse', url: `http://127.0.0.1:${port}/bad`, timeoutMs: 2_000 }, 'ping', {})).rejects.toThrow(/failed after 3 reconnects|malformed/)
      const controller = new AbortController(); controller.abort()
      await expect(requestMcp({ id: 'cancel', name: 'Cancel', transport: 'sse', url: `http://127.0.0.1:${port}/bad`, timeoutMs: 200 }, 'ping', {}, controller.signal)).rejects.toThrow(/cancelled/i)
    } finally { server.close() }
  })
})
