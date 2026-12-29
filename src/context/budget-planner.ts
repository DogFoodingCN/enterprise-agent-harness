import type { ContextItem, ContextPlanResult, TokenBudgetConfig } from "./types.js"

export class ContextBudgetExceededError extends Error {
    readonly requiredTokens: number
    readonly availableBudget: number

    constructor(requiredTokens: number, availableBudget: number) {
        super(
            `Required context (${requiredTokens} tokens) exceeds available budget ${availableBudget} tokens`,
        )
        this.name = 'ContextBudgetExceededError'
        this.requiredTokens = requiredTokens
        this.availableBudget = availableBudget
    }
}

export function estimateTokensHeuristic(text: string): number {
    if (!text) return 0
    return Math.ceil(Array.from(text).length / 2)
}

export class ContextBudgetPlanner {
    constructor(private readonly config: TokenBudgetConfig) {
        const available = this.availableBudget()
        if (available <= 0) {
            throw new RangeError(
                `Invalid token budget config: available budget must be positive, got ${available}`,
            )
        }
    }

    availableBudget(): number {
        return (
            this.config.contextWindow - 
            this.config.outputReserve - 
            this.config.safetyMargin
        )
    }

    plan(items: readonly ContextItem[]): ContextPlanResult {
        const available = this.availableBudget()
        const required = items.filter((item) => item.required)
        const optional = items
                            .filter((item) => !item.required)
                            .sort((a, b) => b.priority - a.priority)
        const requiredTokens = required.reduce((sum, item) => sum + item.estimatedTokens, 0)
        if (requiredTokens > available) {
            throw new ContextBudgetExceededError(requiredTokens, available)
        }

        const selected: ContextItem[] = [...required]
        const droppedItems: string[] = []
        let usedTokens = requiredTokens

        for (const item of optional) {
            if (usedTokens + item.estimatedTokens <= available) {
                selected.push(item)
                usedTokens += item.estimatedTokens
            } else {
                droppedItems.push(item.id)
            }
        }

        return {
            items: selected,
            totalEstimatedTokens: usedTokens,
            availableBudget: available,
            droppedItems,
            truncated: droppedItems.length > 0
        }

    }
}
