import type { Context } from "@deepseek-ai/cordis"
import type { PreToolDecision, ToolExecution } from "@deepseek-ai/dsh-tools"
import type { PolicyEngine, ToolInvocation } from '../governance/types.js'

export interface TrustedIdentity {
    readonly tenantId: string
    readonly userId: string
    readonly sessionId: string
    readonly agentId: string
    readonly traceId: string
}

export interface PermissionGateConfig {
    readonly engine: PolicyEngine
    readonly resolveIdentity: (exec: Readonly<ToolExecution>) => TrustedIdentity
}

export const name = 'enterprise-permission-gate'
export const inject = ['tools'] as const

export function apply(ctx: Context, config: PermissionGateConfig): void {
    ctx.on(
        'tools/pre-execute',
        async (exec, next): Promise<PreToolDecision> => {
            const identity = config.resolveIdentity(exec)
            const invocation: ToolInvocation = {
                ...identity,
                toolName: exec.name,
                arguments: 
                    typeof exec.arguments === 'object' && exec.arguments !== null ? (exec.arguments as Readonly<Record<string, unknown>>) : {},
            }

            const decision = await config.engine.evaluate(invocation)

        if (decision.action === 'deny') {
            return {
                kind: 'deny',
                reason: `[${decision.policyId ?? 'policy'}] ${decision.reason}`,
            }
        }

        if (decision.action === 'require_approval') {
            return {
                kind: 'ask',
                reason: `[${decision.policyId ?? 'policy'}] ${decision.reason}`,
            }
        }

        return next()
        },
    )
}
