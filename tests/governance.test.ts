import { Context} from '@deepseek-ai/cordis'
import { describe, expect, it } from "vitest";
import {
    DefaultPolicyEngine,
    EnterpriseGovernanceService,
    InMemoryAuditSink,
    type ToolInvocation
} from "../src/index.js";

function makeInvocation(overrides: Partial<ToolInvocation> = {}): ToolInvocation {
    return {
        tenantId: 'tenant-acme',
        userId: 'user-001',
        sessionId: 'sess-001',
        agentId: 'agent-001',
        toolName: 'file_read',
        arguments: { path: '/workspace/README.md' },
        traceId: 'trace-001',
        ...overrides,
    }
}

describe('Enterprise Governance Plugin', () => {
    it('T01: denies invocations when tenantId is missing or blank', async () => {
        const engine = new DefaultPolicyEngine()
        const decision = await engine.evaluate(makeInvocation({ tenantId: '    '}))

        expect(decision.action).toBe('deny')
        expect(decision.policyId).toBe('invariant-tenant-required')
    })

    it('T02: denies unregistered tools under default-deny policy', async () => {
        const engine = new DefaultPolicyEngine()
        const decision = await engine.evaluate(makeInvocation({ toolName: 'unknown_tool'}))

        expect(decision.action).toBe('deny')
        expect(decision.policyId).toBe('invariant-default-deny')
    })

    it('T03: allows safe tools and requires approval for high-risk tools', async () => {
        const engine = new DefaultPolicyEngine()

        const readDecision = await engine.evaluate(makeInvocation({ toolName: 'file_read'}))
        expect(readDecision.action).toBe('allow')

        const deleteDecision = await engine.evaluate(makeInvocation({ toolName: 'file_delete'}))
        expect(deleteDecision.action).toBe('require_approval')

        const shutdownDecision = await engine.evaluate(makeInvocation({ toolName: 'system_shutdown' }))
        expect(shutdownDecision.action).toBe('deny')
    })

    it('T04: evaluates policy and writes structured audit records via Cordis Service', async () => {
        const ctx = new Context()
        const sink = new InMemoryAuditSink()

        const fork = await ctx.plugin(EnterpriseGovernanceService, { audit: sink})
        const decision = await ctx.enterpriseGovernance.evaluateAndAudit(
            makeInvocation({ toolName: 'shell_execute' })
        )

        expect(decision.action).toBe('require_approval')
        expect(sink.list()).toHaveLength(1)
        expect(sink.list()[0]).toMatchObject({
            tenantId: 'tenant-acme',
            toolName: 'shell_execute',
            action: 'require_approval',
            traceId: 'trace-001'
        })

        await fork.dispose()
    })

    it('T05: mounts and cleanly disposes service + ctx.effect() on Cordis fiber teardown', async () => {
        const ctx = new Context()
        const lifecycle: Array<'mounted' | 'disposed'> = []

        const fork = await ctx.plugin(EnterpriseGovernanceService, {
            onLifecycleEvent: (event) => lifecycle.push(event),
        })

        expect(ctx.enterpriseGovernance).toBeInstanceOf(EnterpriseGovernanceService)
        expect(lifecycle).toEqual(['mounted'])

        await fork.dispose()

        expect(lifecycle).toEqual(['mounted', 'disposed'])
        expect(ctx.get('enterpriseGovernance')).toBeUndefined()
    })
})
