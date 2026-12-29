export type PolicyAction = 'allow' | 'deny' | 'require_approval'

export interface ToolInvocation {
  readonly tenantId: string
  readonly userId: string
  readonly sessionId: string
  readonly agentId: string
  readonly toolName: string
  readonly arguments: Readonly<Record<string, unknown>>
  readonly traceId: string 
}

export interface PolicyRule {
  readonly id: string
  readonly toolName: string
  readonly action: PolicyAction
  readonly description?: string
}

export interface PolicyDecision {
  readonly action: PolicyAction
  readonly reason: string
  readonly policyId?: string
}

export interface PolicyEngine {
  evaluate(invocation: ToolInvocation): Promise<PolicyDecision>
}

export interface AuditRecord {
  readonly id: string
  readonly tenantId: string
  readonly userId: string
  readonly sessionId: string
  readonly traceId: string
  readonly toolName: string
  readonly action: PolicyAction
  readonly reason: string
  readonly policyId?: string
  readonly createdAt: string
}

export interface AuditSink {
  write(record: AuditRecord): Promise<void>
}
