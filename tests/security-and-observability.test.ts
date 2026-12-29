import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import { describe, expect, it } from 'vitest'
import {
  CommandPolicy,
  CostCalculator,
  DockerSandboxExecutor,
  EnterpriseObservabilityService,
  EnterpriseTracer,
  InMemoryMetricsSink,
  SecurityPolicyError,
  assertPathWithinWorkspace,
  buildDockerRunArgv,
  type ProcessRunner,
  type SandboxConfig,
} from '../src/index.js'

const BASE_SANDBOX_CONFIG: SandboxConfig = {
  image: 'node:24-alpine',
  networkEnabled: false,
  readOnlyRoot: true,
  memoryLimitMb: 256,
  cpuLimit: 0.5,
  timeoutMs: 2000,
  workspacePath: '/tmp/dsh-tenant-ws',
}

describe('Sandbox Security & Observability', () => {
  it('T01: allows whitelisted commands and blocks non-allowlisted commands', () => {
    const policy = new CommandPolicy()
    expect(() => policy.assertAllowed('node', ['-v'])).not.toThrow()
    expect(() => policy.assertAllowed('rm', ['-rf', '/'])).toThrow(SecurityPolicyError)
    expect(() => policy.assertAllowed('curl', ['http://evil.com'])).toThrow(SecurityPolicyError)
  })

  it('T02: blocks shell metacharacter injection in command arguments', () => {
    const policy = new CommandPolicy()
    expect(() => policy.assertAllowed('echo', ['hello; rm -rf /'])).toThrow(SecurityPolicyError)
    expect(() => policy.assertAllowed('cat', ['$(cat /etc/passwd)'])).toThrow(SecurityPolicyError)
  })

  it('T03: blocks path traversal and real symlink escapes outside workspace', () => {
    const tmpBase = mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-test-'))
    const workspace = path.join(tmpBase, 'workspace')
    const outsideSecret = path.join(tmpBase, 'host-secret.txt')
    writeFileSync(outsideSecret, 'TOP_SECRET')

    try {
      expect(() => assertPathWithinWorkspace(workspace, '../host-secret.txt')).toThrow(
        SecurityPolicyError,
      )

      const wsDir = mkdtempSync(path.join(tmpBase, 'real-ws-'))
      const evilLink = path.join(wsDir, 'escape.txt')
      symlinkSync(outsideSecret, evilLink)
      expect(() => assertPathWithinWorkspace(wsDir, 'escape.txt')).toThrow(SecurityPolicyError)
    } finally {
      rmSync(tmpBase, { recursive: true, force: true })
    }
  })

  it('T04: builds hardened Docker argv (non-root, no-net, read-only, cap-drop, limits)', () => {
    const argv = buildDockerRunArgv(
      'dsh-sbx-test',
      { tenantId: 't1', taskId: 'task1', command: 'node', args: ['-e', 'console.log(1)'] },
      BASE_SANDBOX_CONFIG,
    )

    expect(argv).toContain('--network=none')
    expect(argv).toContain('--read-only')
    expect(argv).toContain('--cap-drop=ALL')
    expect(argv).toContain('--security-opt=no-new-privileges')
    expect(argv).toContain('65532:65532')
    expect(argv).toContain('256m')
  })

  it('T05: executes sandbox command and redacts secrets from stdout/stderr', async () => {
    const fakeRunner: ProcessRunner = async () => ({
      exitCode: 0,
      stdout: 'ok apiKey=sk-secret9988776655',
      stderr: 'warn Bearer top_secret_jwt_token',
      timedOut: false,
    })

    const executor = new DockerSandboxExecutor({ runProcess: fakeRunner })
    const res = await executor.execute(
      { tenantId: 'tenant-1', taskId: 'task-1', command: 'node', args: ['-v'] },
      BASE_SANDBOX_CONFIG,
    )

    expect(res.exitCode).toBe(0)
    expect(res.stdout).toContain('[REDACTED_API_KEY]')
    expect(res.stdout).not.toContain('sk-secret9988776655')
    expect(res.stderr).toContain('[REDACTED_TOKEN]')
    expect(res.stderr).not.toContain('top_secret_jwt_token')
  })

  it('T06: force-removes container on timeout or parent cancellation', async () => {
    const invokedCommands: string[][] = []
    const fakeRunner: ProcessRunner = async (_bin, argv) => {
      invokedCommands.push([...argv])
      if (argv[0] === 'run') {
        return { exitCode: 137, stdout: '', stderr: 'killed', timedOut: true }
      }
      return { exitCode: 0, stdout: '', stderr: '', timedOut: false }
    }

    const executor = new DockerSandboxExecutor({ runProcess: fakeRunner })
    const res = await executor.execute(
      { tenantId: 'tenant-1', taskId: 'task-2', command: 'node', args: ['-v'] },
      BASE_SANDBOX_CONFIG,
    )

    expect(res.timedOut).toBe(true)
    expect(invokedCommands[1]?.slice(0, 2)).toEqual(['rm', '-f'])
    expect(invokedCommands[1]?.[2]).toBe(res.containerName)
  })

  it('T07: propagates traceId and parentSpanId across nested spans', async () => {
    const tracer = new EnterpriseTracer()
    const root = tracer.createRootContext({ tenantId: 't1', sessionId: 's1' })

    await tracer.withSpan(root, 'agent:turn', { turn: 1 }, async (turnCtx) => {
      await tracer.withSpan(turnCtx, 'llm:request', { model: 'deepseek-chat' }, async () => 'ok')
      await tracer.withSpan(turnCtx, 'subagent:coding', { role: 'coding' }, async () => 'done')
    })

    const spans = tracer.getTraceSpans(root.traceId)
    expect(spans).toHaveLength(3)
    const turnSpan = spans.find((s) => s.name === 'agent:turn')!
    const llmSpan = spans.find((s) => s.name === 'llm:request')!
    expect(llmSpan.traceId).toBe(root.traceId)
    expect(llmSpan.parentSpanId).toBe(turnSpan.spanId)
  })

  it('T08: calculates DeepSeek token cost accurately with cached vs uncached input', () => {
    const calculator = new CostCalculator()
    const est = calculator.estimate({
      model: 'deepseek-chat',
      uncachedInputTokens: 1_000_000,
      cachedInputTokens: 1_000_000,
      outputTokens: 1_000_000,
    })

    expect(est.totalTokens).toBe(3_000_000)
    expect(est.estimatedCostUsd).toBe(1.44)
    expect(est.pricingUpdatedAt).toBe('2026-12-01')
  })

  it('T09: rejects high-cardinality labels in MetricsSink and computes P95 latency', () => {
    const metrics = new InMemoryMetricsSink()
    expect(() => metrics.increment('requests_total', { sessionId: 'sess-123' })).toThrow(
      /High-cardinality/,
    )

    for (const ms of [10, 20, 30, 40, 50, 60, 70, 80, 90, 200]) {
      metrics.observe('latency_ms', ms, { tool: 'file_read' })
    }
    expect(metrics.percentile('latency_ms', 0.95, { tool: 'file_read' })).toBe(200)
    expect(metrics.percentile('latency_ms', 0.5, { tool: 'file_read' })).toBe(50)
  })

  it('T10: hooks official dsh-tools pipeline to emit tool Spans and metrics', async () => {
    const ctx = new Context()
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)

    const tracer = new EnterpriseTracer()
    const metrics = new InMemoryMetricsSink()
    const rootTrace = tracer.createRootContext({ tenantId: 't-obs', sessionId: 's-obs' })

    await ctx.plugin(EnterpriseObservabilityService, {
      tracer,
      metrics,
      resolveTraceContext: () => rootTrace,
    })

    ctx.tools.register(
      defineTool({
        name: 'ping_tool',
        description: 'Health check tool.',
        parameters: {},
        output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
        async execute() {
          return 'pong'
        },
      }),
    )

    const res = await executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: brandString<ToolCallId>('call-obs-1'),
      name: 'ping_tool',
      arguments: {},
    })

    expect(res.isError).toBe(false)
    expect(tracer.getTraceSpans(rootTrace.traceId)).toHaveLength(1)
    expect(tracer.getTraceSpans(rootTrace.traceId)[0]?.name).toBe('tool:ping_tool')
    expect(metrics.getCounter('tool_calls_total', { tool: 'ping_tool', outcome: 'ok' })).toBe(1)

    await ctx.fiber.dispose()
  })
})
