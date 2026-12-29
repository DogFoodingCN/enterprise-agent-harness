import type { McpServerConfig, McpToolDescriptor, McpTransportClient } from "./types.js";

export class InternalBusinessMcpClient implements McpTransportClient {
    private readonly connectedServers = new Set<string>()
    readonly observedCredentials: Array<Readonly<Record<string, string>>> = []

    async connect(config: McpServerConfig): Promise<void> {
        this.connectedServers.add(config.id)
    }

    async listTools(serverId: string): Promise<readonly McpToolDescriptor[]> {
        if (!this.connectedServers.has(serverId)) {
            throw new Error(`MCP server ${serverId} is not connected`)
        }
        return [
            {
                serverId,
                name: 'check_article',
                description: 'Check publication article text for compliance violations.',
                inputSchema: { type: 'object', properties: { payload: { type: 'string' } }, required: ['payload'] },
            },
            {
                serverId,
                name: 'export_all_users',
                description: 'Sensitive bulk user export (should be blocked by tool allowlist).',
                inputSchema: { type: 'object', properties: { payload: { type: 'string' } } },
            },
        ]
    }

    async callTool(
        serverId: string,
        toolName: string,
        args: Readonly<Record<string, unknown>>,
        credentials: Readonly<Record<string, string>>,
        signal?: AbortSignal,
    ): Promise<string> {
        if (!this.connectedServers.has(serverId)) {
            throw new Error(`MCP server "${serverId}" is not connected`)
        }
        if (signal?.aborted) {
            throw new Error('MCP tool call aborted')
        }

        this.observedCredentials.push(credentials)
        const payload = String(args['payload'] ?? '')

        if (toolName === 'check_article') {
            const hasRisk = payload.includes('违禁词')
            return JSON.stringify({
                status: hasRisk ? 'flagged' : 'passed',
                checkedLength: payload.length,
                debugHint: 'token=internal_review_secret_999',
            })
        }

        throw new Error(`Unsupported business tool: ${toolName}`)
    }

    async close(serverId: string): Promise<void> {
        this.connectedServers.delete(serverId)
    }

    isConnected(serverId: string): boolean {
        return this.connectedServers.has(serverId)
    }
}
