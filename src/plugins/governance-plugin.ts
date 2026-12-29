import { Context, Service } from '@deepseek-ai/cordis'
import { ConsoleAuditSink, createAuditRecord } from '../governance/audit-sink.js'
import { DefaultPolicyEngine } from '../governance/policy-engine.js'
import type {
  AuditSink,
  PolicyDecision,
  PolicyEngine,
  ToolInvocation,
} from '../governance/types.js'

declare module '@deepseek-ai/cordis' {
  interface Context {
    enterpriseGovernance: EnterpriseGovernanceService
  }
}

export interface GovernancePluginConfig {
  readonly policy?: PolicyEngine
  readonly audit?: AuditSink
  readonly onLifecycleEvent?: (event: 'mounted' | 'disposed') => void
}

export class EnterpriseGovernanceService extends Service  {
  readonly policy: PolicyEngine
  readonly audit: AuditSink

  constructor(ctx: Context, config: GovernancePluginConfig = {}) {
    super(ctx, 'enterpriseGovernance')
    this.policy = config.policy ?? new DefaultPolicyEngine()
    this.audit = config.audit ?? new ConsoleAuditSink()

    ctx.effect(() => {
      config.onLifecycleEvent?.('mounted')
      return () => {
        config.onLifecycleEvent?.('disposed')
      }
    })
  }

  async evaluateAndAudit(invocation: ToolInvocation): Promise<PolicyDecision> {
    const decision = await this.policy.evaluate(invocation)
    await this.audit.write(createAuditRecord(invocation, decision))
    return decision
  }
}
