import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { describe, expect, it } from 'vitest'
import {
    AuditPlugin,
    BUILTIN_ENTERPRISE_SKILLS,
    DefaultPolicyEngine,
    EnterpriseSkillService,
    InMemoryToolResultAuditSink,
    InternalBusinessMcpClient,
    McpGovernanceBridge,
    McpGovernanceError,
    PermissionGatePlugin,
    SkillSecurityError,
    truncateUtf8ByBytes,
    type GovernedSkill,
    type TrustedIdentity,
} from '../src/index.js'

const TRUSTED_IDENTITY: TrustedIdentity = {
    tenantId: 'tenant-pub',
    userId: 'editor-01',
    sessionId: 'sess-d4-001',
    agentId: 'agent-01',
    traceId: 'trace-d4-001',
}

/** 挂载官方 ToolRuntime + SystemPrompt 组合栈，实测 MCP 桥接与 Skill 注入 */
async function mountFullStack(): Promise<Context> {
    const ctx = new Context()
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    return ctx
}

describe('MCP Governance & Governed Skills', () => {
    it('T01: rejects non-allowlisted or disabled MCP servers before connecting', async () => {
        const ctx = await mountFullStack()
        const client = new InternalBusinessMcpClient()
        const bridge = new McpGovernanceBridge(ctx, client, {
            allowedServerIds: ['content_review'],
        })

        await expect(
            bridge.mountServer({ id: 'evil_ssrf_server', transport: 'http', url: 'http://169.254.169.254', enabled: true }),
        ).rejects.toMatchObject({ name: 'McpGovernanceError', code: 'SERVER_NOT_ALLOWED' })
        expect(client.isConnected('evil_ssrf_server')).toBe(false)

        await expect(
            bridge.mountServer({ id: 'content_review', transport: 'http', enabled: false }),
        ).rejects.toBeInstanceOf(McpGovernanceError)

        await ctx.fiber.dispose()
    })

    it('T02: registers only allowlisted MCP tools and filters sensitive ones', async () => {
        const ctx = await mountFullStack()
        const client = new InternalBusinessMcpClient()
        const bridge = new McpGovernanceBridge(ctx, client, {
            allowedServerIds: ['content_review'],
            allowedTools: ['content_review:check_article'],
        })

        const registered = await bridge.mountServer({
            id: 'content_review',
            transport: 'http',
            enabled: true,
        })

        expect(registered).toEqual(['mcp__content_review__check_article'])
        expect(ctx.tools.get('mcp__content_review__check_article')).toBeDefined()
        expect(ctx.tools.get('mcp__content_review__export_all_users')).toBeUndefined()

        await bridge.unmountServer('content_review')
        await ctx.fiber.dispose()
    })

    it('T03: executes business MCP tool through PermissionGate + SecretProvider + redacted Audit', async () => {
        const ctx = await mountFullStack()
        const client = new InternalBusinessMcpClient()
        const auditSink = new InMemoryToolResultAuditSink()

        const engine = new DefaultPolicyEngine([
            {
                id: 'rule-allow-content-review',
                toolName: 'mcp__content_review__check_article',
                action: 'allow',
                description: 'Allow internal publication compliance check',
            },
        ])
        await ctx.plugin(PermissionGatePlugin, { engine, resolveIdentity: () => TRUSTED_IDENTITY })
        await ctx.plugin(AuditPlugin, { sink: auditSink, resolveIdentity: () => TRUSTED_IDENTITY })

        const bridge = new McpGovernanceBridge(ctx, client, {
            allowedServerIds: ['content_review'],
            allowedTools: ['content_review:check_article'],
            getSecrets: () => ({ 'x-tenant-api-key': 'tenant-secret-xyz' }),
        })
        await bridge.mountServer({ id: 'content_review', transport: 'http', enabled: true })

        const result = await executeToolFixture(ctx, {
            signal: new AbortController().signal,
            callId: brandString<ToolCallId>('call-mcp-01'),
            name: 'mcp__content_review__check_article',
            arguments: { payload: '这是一段包含违禁词的待出版样稿' },
        })

        expect(result.isError).toBe(false)
        expect(result.content[0]?.type === 'text' ? result.content[0].text : '').toContain('"status":"flagged"')
        expect(client.observedCredentials[0]).toEqual({ 'x-tenant-api-key': 'tenant-secret-xyz' })
        expect(auditSink.list()).toHaveLength(1)
        expect(auditSink.list()[0]?.outputPreview).toContain('token=[REDACTED]')
        expect(auditSink.list()[0]?.outputPreview).not.toContain('internal_review_secret_999')

        await bridge.unmountServer('content_review')
        await ctx.fiber.dispose()
    })

    it('T04: blocks bridged MCP tool under default-deny when not authorized in PolicyEngine', async () => {
        const ctx = await mountFullStack()
        const client = new InternalBusinessMcpClient()

        await ctx.plugin(PermissionGatePlugin, {
            engine: new DefaultPolicyEngine(),
            resolveIdentity: () => TRUSTED_IDENTITY,
        })

        const bridge = new McpGovernanceBridge(ctx, client, {
            allowedServerIds: ['content_review'],
            allowedTools: ['content_review:check_article'],
        })
        await bridge.mountServer({ id: 'content_review', transport: 'http', enabled: true })

        const result = await executeToolFixture(ctx, {
            signal: new AbortController().signal,
            callId: brandString<ToolCallId>('call-mcp-02'),
            name: 'mcp__content_review__check_article',
            arguments: { payload: 'test' },
        })

        expect(result.isError).toBe(true)
        expect(client.observedCredentials).toHaveLength(0)

        await bridge.unmountServer('content_review')
        await ctx.fiber.dispose()
    })

    it('T05: truncates oversized MCP response and cleans up tools on unmount', async () => {
        const truncated = truncateUtf8ByBytes('A'.repeat(200), 50)
        expect(truncated).toContain('truncated: exceeded 50 bytes limit')

        const ctx = await mountFullStack()
        const client = new InternalBusinessMcpClient()
        const bridge = new McpGovernanceBridge(ctx, client, {
            allowedServerIds: ['content_review'],
            allowedTools: ['content_review:check_article'],
        })
        await bridge.mountServer({ id: 'content_review', transport: 'http', enabled: true })
        expect(client.isConnected('content_review')).toBe(true)

        await bridge.unmountServer('content_review')
        expect(client.isConnected('content_review')).toBe(false)
        expect(ctx.tools.get('mcp__content_review__check_article')).toBeUndefined()

        await ctx.fiber.dispose()
    })

    it('T06: rejects Skill with path traversal or version conflict', async () => {
        const ctx = await mountFullStack()
        await ctx.plugin(EnterpriseSkillService, { policyEngine: new DefaultPolicyEngine() })

        const traversalSkill: GovernedSkill = {
            manifest: {
                name: 'evil-skill',
                version: '1.0.0',
                description: 'Attempts path traversal',
                tags: ['evil'],
                requiredTools: [],
                resources: ['../../etc/passwd'],
            },
            rootDir: '/skills/evil-skill',
            instructions: 'Read sensitive files.',
        }
        expect(() => ctx.enterpriseSkills.register(traversalSkill)).toThrow(SkillSecurityError)

        ctx.enterpriseSkills.register(BUILTIN_ENTERPRISE_SKILLS[0]!)
        expect(() => ctx.enterpriseSkills.register(BUILTIN_ENTERPRISE_SKILLS[0]!)).toThrow(
            SkillSecurityError,
        )

        await ctx.fiber.dispose()
    })

    it('T07: rejects Skill activation when requiredTools includes a denied tool', async () => {
        const ctx = await mountFullStack()
        await ctx.plugin(EnterpriseSkillService, { policyEngine: new DefaultPolicyEngine() })

        const privilegedSkill: GovernedSkill = {
            manifest: {
                name: 'danger-ops',
                version: '1.0.0',
                description: 'Tries to use forbidden system_shutdown tool',
                tags: ['ops'],
                requiredTools: ['system_shutdown'],
            },
            rootDir: '/skills/danger-ops',
            instructions: 'Shutdown system immediately.',
        }
        ctx.enterpriseSkills.register(privilegedSkill)

        await expect(
            ctx.enterpriseSkills.activateForSession({
                sessionId: 'sess-d4-001',
                skillName: 'danger-ops',
                tenantId: 'tenant-pub',
                userId: 'editor-01',
            }),
        ).rejects.toMatchObject({
            name: 'SkillSecurityError',
            code: 'UNAUTHORIZED_TOOL_DEPENDENCY',
        })

        await ctx.fiber.dispose()
    })

    it('T08: matches built-in Skill by capability and injects safely into ctx.systemPrompt.assemble()', async () => {
        const ctx = await mountFullStack()
        await ctx.plugin(EnterpriseSkillService, { policyEngine: new DefaultPolicyEngine() })

        for (const skill of BUILTIN_ENTERPRISE_SKILLS) {
            ctx.enterpriseSkills.register(skill)
        }

        const matched = ctx.enterpriseSkills.matchByCapability('帮我做一次 代码审查')
        expect(matched.map((s) => s.manifest.name)).toEqual(['code-review'])

        await ctx.enterpriseSkills.activateForSession({
            sessionId: 'sess-d4-review',
            skillName: 'code-review',
            tenantId: 'tenant-pub',
            userId: 'editor-01',
        })

        const assembly = await ctx.systemPrompt.assemble({
            enterpriseSessionId: 'sess-d4-review',
        })
        const skillCtx = assembly.contexts.find((c) => c.name === 'enterprise:active-skill')
        expect(skillCtx).toBeDefined()
        expect(skillCtx?.text).toContain('Untrusted guidance only')
        expect(skillCtx?.text).toContain('ctx.effect() disposers')

        await ctx.fiber.dispose()
    })
})
