import type { Context } from "@deepseek-ai/cordis";
import type { ApprovalOutcome, ApprovalRequestEvent } from "@deepseek-ai/dsh-user-approval/types";
import { nextTick } from "process";

export type ApprovalDecider = (
    req: Readonly<ApprovalRequestEvent>,
) => Promise<ApprovalOutcome> | ApprovalOutcome

export interface ApprovalAdapterConfig {
    readonly decide: ApprovalDecider
}

export const name = 'enterprise-approval-adapter'
export const inject = ['tools'] as const

export function apply(ctx: Context, config: ApprovalAdapterConfig): void {
    ctx.on('approval/request', async (req, next): Promise<ApprovalOutcome> => {
        if (req.signal?.aborted) {
            return 'cancelled'
        }
        const outcome = await config.decide(req)

        if (outcome === 'unavailable') {
            return next()
        }
    
        return outcome
    })
}
