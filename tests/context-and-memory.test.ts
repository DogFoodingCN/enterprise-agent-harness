import { Context } from "@deepseek-ai/cordis";
import { calculateMemoryScore, ContextBudgetExceededError, ContextBudgetPlanner, EnterpriseMemoryService, estimateTokensHeuristic, InMemoryMemoryRepository, LlmMemoryExtractor, MemoryService, RuleMemoryExtractor, type ContextItem, type MemoryRecord, type MemoryRepository } from "../src/index.js";
import PersistedSessionDataService from "@deepseek-ai/dsh-session-data-persisted";
import SessionProjectionRegistry from "@deepseek-ai/dsh-session-projection";
import SystemPrompt from "@deepseek-ai/dsh-system-prompt";
import { describe, expect, it } from 'vitest'

function makeContextItem(
    id: string,
    estimatedTokens: number,
    priority: number,
    required = false,
): ContextItem {
    return {
        id,
        source: required ? 'system' : 'memory',
        content: `content-${id}`,
        priority,
        estimatedTokens,
        required,
    }
}

async function mountSystemPromptStack(): Promise<Context> {
    const ctx = new Context()
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt, {})
    return ctx
}

describe('Context Engineering & Multi-Tenant Memory Engine', () => {
    it('T01: plans empty and normal context within token budget.', () => {
        const planner = new ContextBudgetPlanner({
            contextWindow: 1000,
            outputReserve: 200,
            safetyMargin: 100,
        })

        expect(planner.availableBudget()).toBe(700)
        expect(estimateTokensHeuristic('你好世界')).toBe(2)

        const emptyResult = planner.plan([])
        expect(emptyResult.items).toEqual([])
        expect(emptyResult.truncated).toBe(false)
    })

    it('T02: throws ContextBudgetExceededError when required items exceed budget.', () => {
        const planner = new ContextBudgetPlanner({
            contextWindow: 500,
            outputReserve: 200,
            safetyMargin: 100,
        })

        expect(() =>
            planner.plan([makeContextItem('sys', 250, 1000, true)]),
        ).toThrow(ContextBudgetExceededError)
    })

    it('T03: keeps high-priority optional items and drops low-priority ones on overflow.', () => {
        const planner = new ContextBudgetPlanner({
            contextWindow: 600,
            outputReserve: 100,
            safetyMargin: 100,
        })

        const result = planner.plan([
            makeContextItem('sys', 150, 1000, true),
            makeContextItem('low-tool', 150, 300, false),
            makeContextItem('high-memory', 150, 800, false),
        ])

        expect(result.truncated).toBe(true)
        expect(result.items.map((i) => i.id)).toEqual(['sys', 'high-memory'])
        expect(result.droppedItems).toEqual(['low-tool'])
        expect(result.totalEstimatedTokens).toBe(300)
    })

    it('T04: enforce strict multi-tenant and cross-user isolation.', async () => {
        const repo = new InMemoryMemoryRepository()
        const service = new MemoryService(repo)

        const saved = await service.remember({
            tenantId: 'tenant-A',
            userId: 'user-1',
            sessionId: 'sess-1',
            type: 'fact',
            content: '项目后端使用 Go 和 PostgreSQL',
            importance: 90,
            confidence: 0.95,
        })

        expect(await repo.findById(saved.id, 'tenant-A', 'user-1')).not.toBeNull()
        expect(await repo.findById(saved.id, 'tenant-B', 'user-1')).toBeNull()
        expect(
            await service.recall({ tenantId: 'tenant-B', userId: 'user-1', query: 'PostgreSQl' }),
        ).toEqual([])
        expect(
            await service.recall({ tenantId: 'tenant-A', userId: 'user-2', query: 'PostgreSQL' }),
        ).toEqual([])
    })

    it('T05: filters expired and low-confidence memories during recall.', async () => {
        const repo = new InMemoryMemoryRepository()
        const service = new MemoryService(repo)

        await service.remember({
            tenantId: 'tenant-A',
            userId: 'user-1',
            sessionId: 'sess-1',
            type: 'task',
            content: '已过期的临时任务',
            importance: 90,
            confidence: 0.9,
            expiresAt: new Date(Date.now() - 3_600_000).toISOString(),
        })

        await service.remember({
            tenantId: 'tenant-A',
            userId: 'user-1',
            sessionId: 'sess-1',
            type: 'fact',
            content: '低置信度的猜测事实',
            importance: 90,
            confidence: 0.3,
        })

        const recalled = await service.recall({
            tenantId: 'tenant-A',
            userId: 'user-1',
            query: '',
        })
        expect(recalled).toEqual([])
    })

    it('T06: preserves profile score without time decay while decaying old facts.', () => {
        const oldDate = new Date(Date.now() - 180 * 86_400_000).toISOString()
        const base = {
            id: 'm1',
            tenantId: 't1',
            userId: 'u1',
            sessionId: 's1',
            content: 'test',
            importance: 100,
            confidence: 1,
            tags: [],
            createdAt: oldDate,
            updatedAt: oldDate,
        }

        const profileScore = calculateMemoryScore({ ...base, type: 'profile' } as MemoryRecord)
        const factScore = calculateMemoryScore({ ...base, type: 'fact' } as MemoryRecord)

        expect(profileScore).toBe(100)
        expect(factScore).toBeLessThan(20)
    })

    it('T07: extracts memories deterministically via RuleMemoryExtractor.', async () => {
        const repo = new InMemoryMemoryRepository()
        const service = new MemoryService(repo, new RuleMemoryExtractor())

        const saved = await service.extractAndSave({
            tenantId: 'tenant-A',
            userId: 'user-1',
            sessionId: 'sess-1',
            conversation: '我偏好 TypeScript 和 Go。后端使用 PostgreSQL 存储数据。',
        })

        expect(saved).toHaveLength(2)
        expect(saved.map((m) => m.type).sort()).toEqual(['fact', 'profile'])
    })

    it('T08: extracts and safely validates structured JSON via LlmMemoryExtractor.', async () => {
        const llmExtractor = new LlmMemoryExtractor(async () =>
            JSON.stringify([
                { type: 'fact', content: '订单服务部署在武汉集群', importance: 999, confidence: 0.92, tags: ['infra'] },
                { type: 'invalid_type', content: '非法类型应被忽略' },
            ]),
        )
        const drafts = await llmExtractor.extract('任意对话')
        expect(drafts).toHaveLength(1)
        expect(drafts[0]).toMatchObject({
            type: 'fact',
            content: '订单服务部署在武汉集群',
            importance: 100,
        })

        const brokenExtractor = new LlmMemoryExtractor(async () => 'not-valid-json{{{')
        expect(await brokenExtractor.extract('任意对话')).toEqual([])
    })

    it('T09: injects cross-session memory into official ctx.systemPrompt.assemble() without template interpolation.', async () => {
        const ctx = await mountSystemPromptStack()
        const repo = new InMemoryMemoryRepository()
        const memoryService = new MemoryService(repo)

        await memoryService.remember({
            tenantId: 'tenant-A',
            userId: 'user-1',
            sessionId: 'session-A',
            type: 'fact',
            content: '项目后端使用 Go + PostgreSQL，测试字面量 {{secret_var}}',
            importance: 95,
            confidence: 0.95,
        })

        const fork = await ctx.plugin(EnterpriseMemoryService, { memoryService })

        await ctx.enterpriseMemory.prefetchForSession({
            tenantId: 'tenant-A',
            userId: 'user-1',
            sessionId: 'session-B',
            query: 'PostgreSQL',
        })

        const assembly = await ctx.systemPrompt.assemble({
            enterpriseSessionId: 'session-B',
        })

        const memCtx = assembly.contexts.find((c) => c.name === 'enterprise:memory')
        expect(memCtx).toBeDefined()
        expect(memCtx?.text).toContain('项目后端使用 Go + PostgreSQL')
        expect(memCtx?.text).toContain('session=session-A')
        expect(memCtx?.text).toContain('{{secret_var}}')

        await fork.dispose()
        expect(ctx.get('enterpriseMemory')).toBeUndefined()
        await ctx.fiber.dispose()
    })

    it('T10: degrades gracefully on repository failure and honors AbortSignal.', async () => {
        const ctx = await mountSystemPromptStack()
        const errors: unknown[] = []

        const failingRepo: MemoryRepository = {
            save: async () => { },
            findById: async () => null,
            search: async () => {
                throw new Error('PostgreSQL connection refused')
            },
            delete: async () => false,
        }

        await ctx.plugin(EnterpriseMemoryService, {
            memoryService: new MemoryService(failingRepo),
            onPrefetchError: (err) => errors.push(err),
        })

        const fallback = await ctx.enterpriseMemory.prefetchForSession({
            tenantId: 'tenant-A',
            userId: 'user-1',
            sessionId: 'session-C',
            query: 'Go',
        })
        expect(fallback).toBe('')
        expect(errors).toHaveLength(1)

        const ac = new AbortController()
        ac.abort()
        const cancelled = await ctx.enterpriseMemory.prefetchForSession({
            tenantId: 'tenant-A',
            userId: 'user-1',
            sessionId: 'session-C',
            query: 'Go',
            signal: ac.signal,
        })
        expect(cancelled).toBe('')
        expect(errors).toHaveLength(1)

        await ctx.fiber.dispose()
    })

})
