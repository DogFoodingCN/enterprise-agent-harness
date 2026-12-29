import { randomUUID } from "node:crypto"
import type { Context } from "@deepseek-ai/cordis"
import type { ToolExecution, ToolExecutionResult } from "@deepseek-ai/dsh-tools"
import type { TrustedIdentity } from "./permission-gate.js"

export interface ToolResultAuditRecord {
    readonly id: string
    readonly tenantId: string
    readonly userId: string
    readonly sessionId: string
    readonly traceId: string
    readonly toolName: string
    readonly isError: boolean
    readonly outputPreview: string
    readonly timestamp: string
}

export interface ToolResultAuditSink {
    write(record: ToolResultAuditRecord): Promise<void> | void
}

export class InMemoryToolResultAuditSink implements ToolResultAuditSink {
    private readonly records: ToolResultAuditRecord[] = []

    write(record: ToolResultAuditRecord): Promise<void> | void {
        this.records.push(Object.freeze({ ...record }))
    }

    list(): readonly ToolResultAuditRecord[] {
        return this.records
    }
}

export function redactSecrets(text: string): string {
    return text
        .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_API_KEY]')
        .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED_TOKEN]')
        .replace(/(password|secret|token)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
}

export interface AuditPluginConfig {
    readonly sink: ToolResultAuditSink
    readonly resolveIdentity: (exec: Readonly<ToolExecution>) => TrustedIdentity
    readonly onError?: (error: unknown) => void
}

export const name = 'enterprise-tool-audit'
export const inject = ['tools'] as const

function summarizeResult(result: Readonly<ToolExecutionResult>): string {
    const rawText = result.content
        .map((block) => (block.type === 'text' ? block.text : `[${block.type}]`))
        .join('\n')
    const redacted = redactSecrets(rawText)
    return redacted.length > 500 ? `${redacted.slice(0, 500)}...[truncated]` : redacted
}

export function apply(ctx: Context, config: AuditPluginConfig):void {
    ctx.on('tools/result', (exec, result) => {
        const identity = config.resolveIdentity(exec)

        const record: ToolResultAuditRecord = {
            id: randomUUID(),
            tenantId: identity.tenantId,
            userId: identity.userId,
            sessionId: identity.sessionId,
            traceId: identity.traceId,
            toolName: exec.name,
            isError: result.isError,
            outputPreview: summarizeResult(result),
            timestamp: new Date().toISOString(),
        }

        void Promise.resolve(config.sink.write(record)).catch((error: unknown) => {
            config.onError?.(error)
        })

        return undefined
    })
}
