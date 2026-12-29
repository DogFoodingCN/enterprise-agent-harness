import { Service, type Context } from '@deepseek-ai/cordis'
import { MemoryContextCache } from "../memory/context-cache.js"
import type { MemoryService } from "../memory/service.js"
import type { MemoryType } from "../memory/types.js"

declare module '@deepseek-ai/cordis' {
    interface Context {
        enterpriseMemory: EnterpriseMemoryService
    }
}

declare module '@deepseek-ai/dsh-system-prompt' {
    interface AssembleContext {
        enterpriseSessionId?: string
    }
}

export interface EnterpriseMemoryPluginConfig {
    readonly memoryService: MemoryService
    readonly maxContextChars?: number
    readonly onPrefetchError?: (error: unknown) => void
}

export interface PrefetchMemoryInput {
    readonly tenantId: string
    readonly userId: string
    readonly sessionId: string
    readonly query: string
    readonly limit?: number
    readonly types?: readonly MemoryType[]
    readonly signal?: AbortSignal
}

/** 企业记忆上下文插件服务. */
export class EnterpriseMemoryService extends Service {
    static readonly inject = ['systemPrompt'] as const

    readonly memory: MemoryService
    readonly cache = new MemoryContextCache
    private readonly maxContextChars: number
    private readonly onPrefetchError?: (error: unknown) => void

    constructor(ctx: Context, config: EnterpriseMemoryPluginConfig) {
        super(ctx, 'enterpriseMemory')
        this.memory = config.memoryService
        this.maxContextChars = config.maxContextChars ?? 1500
        if (config.onPrefetchError !== undefined) {
            this.onPrefetchError = config.onPrefetchError
        }

        ctx.effect(() => {
            const disposeContext = ctx.systemPrompt.context({
                name: 'enterprise:memory',
                order: 200,
                interpolate: false,
                text: ({ session, enterpriseSessionId }) => {
                    const sid = session?.id ?? enterpriseSessionId
                    return sid ? this.cache.get(sid) : ''
                },
            })

            return () => {
                disposeContext()
                this.cache.clear()
            }
        })
    }

    async prefetchForSession(input: PrefetchMemoryInput): Promise<string> {
        if (input.signal?.aborted) {
            return ''
        }

        try {
            const recalled = await this.memory.recall({
                tenantId: input.tenantId,
                userId: input.userId,
                query: input.query,
                ...(input.limit !== undefined ? { limit: input.limit } : {}),
                ...(input.types !== undefined ? { types: input.types } : {}),
            })

            if (input.signal?.aborted) {
                return ''
            }

            const formatted = this.memory.formatMemoriesForContext(recalled, this.maxContextChars)
            this.cache.set(input.sessionId, formatted)
            return formatted
        } catch (error: unknown) {
            this.onPrefetchError?.(error)
            this.cache.delete(input.sessionId)
            return ''
        }
    }

    releaseSession(sessionId: string): void {
        this.cache.delete(sessionId)
    }
}
