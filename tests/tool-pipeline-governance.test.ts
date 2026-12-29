import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime, { defineTool, type PreToolDecision } from '@deepseek-ai/dsh-tools'
import type { ApprovalOutcome, ApprovalRequestEvent } from '@deepseek-ai/dsh-user-approval/types'
import { describe, expect, it } from 'vitest'
import {
  ApprovalAdapterPlugin,
  AuditPlugin,
  DefaultPolicyEngine,
  InMemoryToolResultAuditSink,
  PermissionGatePlugin,
  SecurityGuardPlugin,
  type TrustedIdentity,
} from '../src/index.js'

const TRUSTED_IDENTITY: TrustedIdentity = {
  tenantId: 'tenant-acme',
  userId: 'user-001',
  sessionId: 'sess-d2-001',
  agentId: 'agent-001',
  traceId: 'trace-d2-001',
}

async function mountGovernedStack() {
  const ctx = new Context()
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)

  ctx.provide('approval', {
    request: (req: ApprovalRequestEvent): Promise<ApprovalOutcome> =>
      ctx.waterfall('approval/request', req, async () => 'unavailable'),
  } as never)

  const executedTools: string[] = []

  ctx.tools.register(
    defineTool({
      name: 'file_read',
      description: 'Read a file safely.',
      parameters: { path: { type: 'string', required: true } },
      output: { schema: { type: 'string' }, render: (_args, val) => [{ type: 'text', text: val }] },
      async execute(args) {
        executedTools.push('file_read')
        return `Read ${args.path} with key sk-1234567890abcdef`
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'file_delete',
      description: 'Delete a file (requires approval).',
      parameters: { path: { type: 'string', required: true } },
      output: { schema: { type: 'string' }, render: (_args, val) => [{ type: 'text', text: val }] },
      async execute(args) {
        executedTools.push('file_delete')
        return `Simulated delete: ${args.path}`
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'unknown_tool',
      description: 'Unregistered tool for default-deny check.',
      parameters: {},
      output: { schema: { type: 'string' }, render: (_args, val) => [{ type: 'text', text: val }] },
      async execute() {
        executedTools.push('unknown_tool')
        return 'should-never-run'
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'system_shutdown',
      description: 'Forbidden system shutdown tool.',
      parameters: {},
      output: { schema: { type: 'string' }, render: (_args, val) => [{ type: 'text', text: val }] },
      async execute() {
        executedTools.push('system_shutdown')
        return 'shutdown-executed'
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'flaky_read',
      description: 'Tool that throws an unexpected error.',
      parameters: {},
      output: { schema: { type: 'string' }, render: (_args, val) => [{ type: 'text', text: val }] },
      async execute() {
        executedTools.push('flaky_read')
        throw new Error('Disk I/O failure with Bearer super_secret_token')
      },
    }),
  )

  return { ctx, executedTools }
}

const TEST_AGENT = { id: 'agent-001' } as never as Agent

function invokeTool(ctx: Context, name: string, args: Record<string, unknown> = {}) {
  return executeToolFixture(ctx, {
    signal: new AbortController().signal,
    callId: brandString<ToolCallId>(`call-${name}`),
    name,
    arguments: args,
    agent: TEST_AGENT,
  })
}

describe('Tool Execution Pipeline Governance', () => {
  it('T01: allows whitelisted tool and executes tool body', async () => {
    const { ctx, executedTools } = await mountGovernedStack()
    await ctx.plugin(PermissionGatePlugin, {
      engine: new DefaultPolicyEngine(),
      resolveIdentity: () => TRUSTED_IDENTITY,
    })

    const result = await invokeTool(ctx, 'file_read', { path: '/app/config.yml' })

    expect(result.isError).toBe(false)
    expect(executedTools).toEqual(['file_read'])
    await ctx.fiber.dispose()
  })

  it('T02: denies unregistered tool by default without running body', async () => {
    const { ctx, executedTools } = await mountGovernedStack()
    await ctx.plugin(PermissionGatePlugin, {
      engine: new DefaultPolicyEngine(),
      resolveIdentity: () => TRUSTED_IDENTITY,
    })

    const result = await invokeTool(ctx, 'unknown_tool')

    expect(result.isError).toBe(true)
    expect(executedTools).toEqual([])
    await ctx.fiber.dispose()
  })

  it('T03: executes high-risk tool when human approval grants allowed-once', async () => {
    const { ctx, executedTools } = await mountGovernedStack()
    await ctx.plugin(PermissionGatePlugin, {
      engine: new DefaultPolicyEngine(),
      resolveIdentity: () => TRUSTED_IDENTITY,
    })
    await ctx.plugin(ApprovalAdapterPlugin, {
      decide: () => 'allowed-once',
    })

    const result = await invokeTool(ctx, 'file_delete', { path: '/tmp/demo.txt' })

    expect(result.isError).toBe(false)
    expect(executedTools).toEqual(['file_delete'])
    await ctx.fiber.dispose()
  })

  it('T04: skips high-risk tool when human approval rejects', async () => {
    const { ctx, executedTools } = await mountGovernedStack()
    await ctx.plugin(PermissionGatePlugin, {
      engine: new DefaultPolicyEngine(),
      resolveIdentity: () => TRUSTED_IDENTITY,
    })
    await ctx.plugin(ApprovalAdapterPlugin, {
      decide: () => 'rejected',
    })

    const result = await invokeTool(ctx, 'file_delete', { path: '/tmp/demo.txt' })

    expect(result.isError).toBe(true)
    expect(executedTools).toEqual([])
    await ctx.fiber.dispose()
  })

  it('T05: monotone SecurityGuard blocks forbidden tool even if pre-execute returns allow', async () => {
    const { ctx, executedTools } = await mountGovernedStack()
    ctx.on('tools/pre-execute', async (): Promise<PreToolDecision> => ({ kind: 'allow' }))
    await ctx.plugin(SecurityGuardPlugin)

    const result = await invokeTool(ctx, 'system_shutdown')

    expect(result.isError).toBe(true)
    expect(executedTools).toEqual([])
    await ctx.fiber.dispose()
  })

  it('T06: records redacted audit entry on successful execution', async () => {
    const { ctx } = await mountGovernedStack()
    const sink = new InMemoryToolResultAuditSink()

    await ctx.plugin(PermissionGatePlugin, {
      engine: new DefaultPolicyEngine(),
      resolveIdentity: () => TRUSTED_IDENTITY,
    })
    await ctx.plugin(AuditPlugin, {
      sink,
      resolveIdentity: () => TRUSTED_IDENTITY,
    })

    await invokeTool(ctx, 'file_read', { path: '/app/secret.env' })

    expect(sink.list()).toHaveLength(1)
    expect(sink.list()[0]).toMatchObject({
      tenantId: 'tenant-acme',
      toolName: 'file_read',
      isError: false,
    })
    expect(sink.list()[0]?.outputPreview).toContain('[REDACTED_API_KEY]')
    expect(sink.list()[0]?.outputPreview).not.toContain('sk-1234567890abcdef')
    await ctx.fiber.dispose()
  })

  it('T07: records error audit entry with secret redaction when tool throws', async () => {
    const { ctx } = await mountGovernedStack()
    const sink = new InMemoryToolResultAuditSink()

    const customEngine = new DefaultPolicyEngine([
      { id: 'rule-allow-flaky', toolName: 'flaky_read', action: 'allow' },
    ])
    await ctx.plugin(PermissionGatePlugin, {
      engine: customEngine,
      resolveIdentity: () => TRUSTED_IDENTITY,
    })
    await ctx.plugin(AuditPlugin, {
      sink,
      resolveIdentity: () => TRUSTED_IDENTITY,
    })

    const result = await invokeTool(ctx, 'flaky_read')

    expect(result.isError).toBe(true)
    expect(sink.list()).toHaveLength(1)
    expect(sink.list()[0]?.isError).toBe(true)
    expect(sink.list()[0]?.outputPreview).toContain('[REDACTED_TOKEN]')
    expect(sink.list()[0]?.outputPreview).not.toContain('super_secret_token')
    await ctx.fiber.dispose()
  })

  it('T08: disposing governance plugins cleanly removes guards and listeners', async () => {
    const { ctx, executedTools } = await mountGovernedStack()
    const sink = new InMemoryToolResultAuditSink()

    const guardFork = await ctx.plugin(SecurityGuardPlugin)
    const auditFork = await ctx.plugin(AuditPlugin, {
      sink,
      resolveIdentity: () => TRUSTED_IDENTITY,
    })

    const blocked = await invokeTool(ctx, 'system_shutdown')
    expect(blocked.isError).toBe(true)
    expect(sink.list()).toHaveLength(1)

    await guardFork.dispose()
    await auditFork.dispose()

    const unblocked = await invokeTool(ctx, 'system_shutdown')
    expect(unblocked.isError).toBe(false)
    expect(executedTools).toEqual(['system_shutdown'])
    expect(sink.list()).toHaveLength(1)

    await ctx.fiber.dispose()
  })
})
