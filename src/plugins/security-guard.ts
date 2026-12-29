import type { Context } from "@deepseek-ai/cordis"
import type {} from '@deepseek-ai/dsh-tools'

export interface SecurityGuardConfig {
    readonly forbiddenTools?: readonly string[]
}
export const name = 'enterprise-security-guard'
export const inject = ['tools'] as const

const DEFAULT_FORBIDDEN_TOOLS: readonly string[] = ['system_shutdown']

export function apply(ctx: Context, config: SecurityGuardConfig = {}): void {
    const forbidden = new Set(config.forbiddenTools ?? DEFAULT_FORBIDDEN_TOOLS)
    ctx.effect(() => 
        ctx.tools.guard((exec) => {
            if (forbidden.has(exec.name)) {
                return `SecurityGuard blocked forbidden tool "${exec.name}"`
            }
            return undefined
        }),
    )
}
