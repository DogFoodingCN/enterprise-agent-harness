import { randomUUID } from "node:crypto"
import type {
    AuditRecord,
    AuditSink,
    PolicyDecision,
    ToolInvocation,
} from './types.js'

export function createAuditRecord(
    invocation: ToolInvocation,
    decision: PolicyDecision,
): AuditRecord {
    return {
        id: randomUUID(),
        tenantId: invocation.tenantId,
        userId: invocation.userId,
        sessionId: invocation.sessionId,
        traceId: invocation.traceId,
        toolName: invocation.toolName,
        action: decision.action,
        reason: decision.reason,
        ...(decision.policyId !== undefined ? {policyId: decision.policyId} : {}),
        createdAt: new Date().toISOString(),
    }
}

export class InMemoryAuditSink implements AuditSink {
    private readonly records: AuditRecord[] = []

    async write(record: AuditRecord): Promise<void> {
        this.records.push(Object.freeze({ ...record }))
    }

    list(): readonly AuditRecord[]{
        return this.records
    }
}

export class ConsoleAuditSink implements AuditSink {
    async write(record: AuditRecord): Promise<void> {
        console.info('[ENTERPRISE_AUDIT]', JSON.stringify(record))
    }
}
