import type { Context } from "@deepseek-ai/cordis"
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { McpGovernanceOptions, McpServerConfig, McpToolDescriptor, McpTransportClient } from "./types.js"

export class McpGovernanceError extends Error {
    readonly code: 'SERVER_NOT_ALLOWED' | 'SERVER_DISABLED' | 'TIMEOUT'

    constructor(code: 'SERVER_NOT_ALLOWED' | 'SERVER_DISABLED' | 'TIMEOUT', message: string) {
        super(message)
        this.name = 'McpGovernanceError'
        this.code = code 
    }
}

export function truncateUtf8ByBytes(text: string, maxBytes: number): string {
    const buf = Buffer.from(text, 'utf8')
    if (buf.byteLength <= maxBytes) return text
    const sliced = buf.subarray(0, maxBytes).toString('utf8')
    return `${sliced}\n...[truncated: exceeded ${maxBytes} bytes limit]`
}

export class McpGovernanceBridge {
    private readonly allowedServers: ReadonlySet<string>
    private readonly allowedTools: ReadonlySet<string> | null
    private readonly maxResponseBytes: number
    private readonly timeoutMs: number
    private readonly registeredDisposers = new Map<string, Array<() => void>>()

    constructor(
        private readonly ctx: Context,
        private readonly client: McpTransportClient,
        private readonly options: McpGovernanceOptions,
    ){
        this.allowedServers = new Set(options.allowedServerIds)
        this.allowedTools = options.allowedTools ? new Set(options.allowedTools) : null
        this.maxResponseBytes = options.maxResponseBytes ?? 16*1024
        this.timeoutMs = options.timeoutMs ?? 10_000
    }

    async mountServer(config: McpServerConfig): Promise<readonly string[]> {
        if (!config.enabled) {
            throw new McpGovernanceError('SERVER_DISABLED', `MCP server "${config.id}" is disabled`)
        }
        if (!this.allowedServers.has(config.id)) {
            throw new McpGovernanceError(
                'SERVER_NOT_ALLOWED',
                 `MCP server "${config.id}" is not in enterprise allowlist`
            )
        }

        await this.client.connect(config)
        const discovered = await this.client.listTools(config.id)

        const disposers: Array<() => void> = []
        const registeredNames: string[] = []

        for (const descriptor of discovered) {
            if (this.allowedTools && !this.allowedTools.has(`${config.id}:${descriptor.name}`)) {
                continue
            }
            const qualifiedName = `mcp__${config.id}__${descriptor.name}`
            const dispose = this.registerBridgedTool(qualifiedName, descriptor)
            disposers.push(dispose)
            registeredNames.push(qualifiedName)
        }
        this.registeredDisposers.set(config.id, disposers)
        return registeredNames
    }

    private registerBridgedTool(qualifiedName: string, descriptor: McpToolDescriptor): () => void {
        return this.ctx.tools.register(
            defineTool({
                name: qualifiedName,
                description: `[MCP:${descriptor.serverId}] ${descriptor.description}`,
                parameters: {
                    payload: {
                        type: 'string',
                        required: true,
                        description: 'JSON string or plain text input for the MCP tool',
                    },
                },
                output: {
                    schema: { type: 'string' },
                    render: (_args, value) => [{ type: 'text', text: value }],
                },
                execute: async (args, exec) => {
                    const credentials = this.options.getSecrets
                        ? await this.options.getSecrets(descriptor.serverId)
                        : {}
                    const timeoutSignal = AbortSignal.timeout(this.timeoutMs)
                    const combinedSignal = AbortSignal.any([exec.signal, timeoutSignal])

                    const rawOutput = await this.client.callTool(
                        descriptor.serverId,
                        descriptor.name,
                        { payload: args.payload },
                        credentials,
                        combinedSignal,
                    )

                    return truncateUtf8ByBytes(rawOutput, this.maxResponseBytes)
                },
            }),
        )
    }
    
    async unmountServer(serverId: string): Promise<void> {
        const disposers = this.registeredDisposers.get(serverId) ?? []
        for (const dispose of disposers) {
            dispose()
        }
        this.registeredDisposers.delete(serverId)
        await this.client.close(serverId)
    }
}
