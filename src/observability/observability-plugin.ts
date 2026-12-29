import { Service, type Context } from '@deepseek-ai/cordis'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { EnterpriseTracer, InMemoryMetricsSink } from './tracer.js'
import type { MetricsSink, TraceContext } from './types.js'

declare module '@deepseek-ai/cordis' {
  interface Context {
    enterpriseObservability: EnterpriseObservabilityService
  }
}

export interface ObservabilityPluginConfig {
  readonly tracer?: EnterpriseTracer
  readonly metrics?: MetricsSink
  readonly resolveTraceContext: (exec: Readonly<ToolExecution>) => TraceContext
}

/** 企业级可观测性 Cordis 插件. */
export class EnterpriseObservabilityService extends Service {
  static readonly inject = ['tools'] as const

  readonly tracer: EnterpriseTracer
  readonly metrics: MetricsSink

  constructor(ctx: Context, config: ObservabilityPluginConfig) {
    super(ctx, 'enterpriseObservability')
    this.tracer = config.tracer ?? new EnterpriseTracer()
    this.metrics = config.metrics ?? new InMemoryMetricsSink()

    ctx.on('tools/execute', async (exec, next) => {
      const parentCtx = config.resolveTraceContext(exec)
      const startMs = Date.now()
      const result = await this.tracer.withSpan(
        parentCtx,
        `tool:${exec.name}`,
        { toolName: exec.name },
        () => next(),
      )
      this.metrics.observe('tool_execution_duration_ms', Date.now() - startMs, {
        tool: exec.name,
        status: result.isError ? 'error' : 'ok',
      })
      return result
    })

    ctx.on('tools/result', (exec, result) => {
      this.metrics.increment('tool_calls_total', {
        tool: exec.name,
        outcome: result.isError ? 'error' : 'ok',
      })
      return undefined
    })
  }
}
