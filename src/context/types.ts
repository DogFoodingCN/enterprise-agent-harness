export type ContextSource = 'system' | 'session' | 'memory' | 'retrieval' | 'tool'

export interface ContextItem {
    readonly id: string
    readonly source: ContextSource
    readonly content: string
    readonly priority: number
    readonly estimatedTokens: number
    readonly required: boolean
}

export interface TokenBudgetConfig {
    readonly contextWindow: number
    readonly outputReserve: number
    readonly safetyMargin: number
}

export interface ContextPlanResult {
    readonly items: readonly ContextItem[]
    readonly totalEstimatedTokens: number
    readonly availableBudget: number
    readonly droppedItems: readonly string[]
    readonly truncated: boolean
}
