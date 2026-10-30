declare module '../../scripts/fixtures/mock-oauth-mcp.mjs' {
  export function createMockOAuthMcpServer(options?: { tokenTtlSeconds?: number }): Promise<{ baseUrl: string; stats: { refreshes: number; revokes: number; sends: number }; close: () => Promise<void> }>
}
