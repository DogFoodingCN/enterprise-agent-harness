export type McpTransportKind = 'stdio' | 'http'

export interface McpServerConfig {
    readonly id: string
    readonly transport: McpTransportKind
    readonly command?: string
    readonly args?: readonly string[]
    readonly url?: string
    readonly enabled: boolean
}

export interface McpToolDescriptor {
    readonly serverId: string
    readonly name: string
    readonly description: string
    readonly inputSchema: Readonly<Record<string, unknown>>
}

export interface McpTransportClient {
    connect(config: McpServerConfig): Promise<void>
    listTools(serverId: string): Promise<readonly McpToolDescriptor[]>
    callTool(
        serverId: string,
        toolName: string,
        args: Readonly<Record<string, unknown>>,
        credentials: Readonly<Record<string, string>>,
        signal?: AbortSignal
    ): Promise<string>
    close(serverId: string): Promise<void>
}

export type SecretProvider = (serverId: string) => Promise<Readonly<Record<string, string>>> | Readonly<Record<string, string>>

export interface McpGovernanceOptions {
    readonly allowedServerIds: readonly string[]
    readonly allowedTools?: readonly string[]
    readonly maxResponseBytes?: number
    readonly timeoutMs?: number
    readonly getSecrets?: SecretProvider
}
