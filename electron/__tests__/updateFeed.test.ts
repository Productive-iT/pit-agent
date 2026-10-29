import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import http from 'node:http'
import { fetchUpdateMetadata, parseFeedVersion, resolveUpdateFeedUrl } from '../updateFeed'

let server: http.Server
let base = ''

beforeAll(async () => {
  server = http.createServer((request, response) => {
    if (request.url === '/latest.yml' || request.url === '/latest-mac.yml' || request.url === '/latest-linux.yml') {
      response.writeHead(200, { 'content-type': 'text/yaml' })
      response.end('version: 1.2.1-test\npath: PIT-Agent-test.exe\n')
    } else { response.writeHead(404); response.end('missing') }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/`
})

afterAll(() => server.close())

describe('update feed selection and fixture verification', () => {
  it('defaults to the public Productive IT feed and rejects unsafe schemes', () => {
    expect(resolveUpdateFeedUrl()).toBe('https://productiveit.in/downloads/pit-agent/')
    expect(() => resolveUpdateFeedUrl('file:///tmp/feed')).toThrow('http or https')
  })

  it('reads 1.2.1-test from local generic metadata for all supported platforms', async () => {
    expect(parseFeedVersion('version: 1.2.1-test')).toBe('1.2.1-test')
    for (const name of ['latest.yml', 'latest-mac.yml', 'latest-linux.yml']) {
      const result = await fetchUpdateMetadata(base, name)
      expect(result.version).toBe('1.2.1-test')
      expect(result.source).toContain(name)
    }
  })
})
