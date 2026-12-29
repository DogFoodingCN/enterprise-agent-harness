import { randomUUID } from 'node:crypto'
import { redactSecrets } from '../plugins/audit-plugin.js'
import type {
  MetricsSink,
  ModelPricing,
  SpanRecord,
  TokenCostEstimate,
  TokenUsageSample,
  TraceContext,
} from './types.js'

const HIGH_CARDINALITY_LABELS: ReadonlySet<string> = new Set([
  'traceId',
  'spanId',
  'sessionId',
  'userId',
  'taskId',
])

/** 全链路 Trace/Span 追踪器. */
export class EnterpriseTracer {
  private readonly spans: SpanRecord[] = []

  /** 创建根 TraceContext（通常在 API Gateway 或 Agent Turn 入口调用） */
  createRootContext(input: {
    readonly tenantId: string
    readonly sessionId: string
    readonly agentId?: string
    readonly taskId?: string
  }): TraceContext {
    return {
      traceId: randomUUID(),
      spanId: randomUUID().slice(0, 16),
      tenantId: input.tenantId,
      sessionId: input.sessionId,
      ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
      ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
    }
  }

  /** 基于父上下文派生子上下文，保持同一 traceId 并用 parentSpanId 串起父子调用树 */
  createChildContext(parent: TraceContext, taskId?: string): TraceContext {
    return {
      ...parent,
      parentSpanId: parent.spanId,
      spanId: randomUUID().slice(0, 16),
      ...(taskId !== undefined ? { taskId } : {}),
    }
  }

  /** 记录一个包裹异步操作的全生命周期 Span */
  async withSpan<T>(
    parentCtx: TraceContext,
    name: string,
    attributes: Readonly<Record<string, string | number | boolean>>,
    fn: (childCtx: TraceContext) => Promise<T>,
  ): Promise<T> {
    const childCtx = this.createChildContext(parentCtx)
    const startMs = Date.now()
    const startedAt = new Date(startMs).toISOString()

    try {
      const result = await fn(childCtx)
      this.spans.push({
        traceId: childCtx.traceId,
        spanId: childCtx.spanId,
        ...(childCtx.parentSpanId !== undefined ? { parentSpanId: childCtx.parentSpanId } : {}),
        tenantId: childCtx.tenantId,
        sessionId: childCtx.sessionId,
        name,
        startedAt,
        endedAt: new Date().toISOString(),
        durationMs: Date.now() - startMs,
        status: 'ok',
        attributes,
      })
      return result
    } catch (error: unknown) {
      const rawMsg = error instanceof Error ? error.message : String(error)
      this.spans.push({
        traceId: childCtx.traceId,
        spanId: childCtx.spanId,
        ...(childCtx.parentSpanId !== undefined ? { parentSpanId: childCtx.parentSpanId } : {}),
        tenantId: childCtx.tenantId,
        sessionId: childCtx.sessionId,
        name,
        startedAt,
        endedAt: new Date().toISOString(),
        durationMs: Date.now() - startMs,
        status: 'error',
        errorMessage: redactSecrets(rawMsg),
        attributes,
      })
      throw error
    }
  }

  /** 按 traceId 导出某次请求的完整 Span 列表 */
  getTraceSpans(traceId: string): readonly SpanRecord[] {
    return this.spans.filter((s) => s.traceId === traceId)
  }

  allSpans(): readonly SpanRecord[] {
    return this.spans
  }
}

/** 带高基数标签护栏的内存指标收集器. */
export class InMemoryMetricsSink implements MetricsSink {
  private readonly counters = new Map<string, number>()
  private readonly histograms = new Map<string, number[]>()

  private assertSafeLabels(labels?: Readonly<Record<string, string>>): void {
    if (!labels) return
    for (const key of Object.keys(labels)) {
      if (HIGH_CARDINALITY_LABELS.has(key)) {
        throw new Error(`High-cardinality metric label "${key}" is forbidden; log it in Trace instead`)
      }
    }
  }

  private metricKey(name: string, labels?: Readonly<Record<string, string>>): string {
    if (!labels || Object.keys(labels).length === 0) return name
    const suffix = Object.entries(labels)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join(',')
    return `${name}{${suffix}}`
  }

  increment(name: string, labels?: Readonly<Record<string, string>>): void {
    this.assertSafeLabels(labels)
    const key = this.metricKey(name, labels)
    this.counters.set(key, (this.counters.get(key) ?? 0) + 1)
  }

  observe(name: string, value: number, labels?: Readonly<Record<string, string>>): void {
    this.assertSafeLabels(labels)
    const key = this.metricKey(name, labels)
    const list = this.histograms.get(key) ?? []
    list.push(value)
    this.histograms.set(key, list)
  }

  getCounter(name: string, labels?: Readonly<Record<string, string>>): number {
    return this.counters.get(this.metricKey(name, labels)) ?? 0
  }

  /** 计算指定直方图指标的分位数（如 p = 0.95 返回 P95 延迟） */
  percentile(name: string, p: number, labels?: Readonly<Record<string, string>>): number {
    const values = [...(this.histograms.get(this.metricKey(name, labels)) ?? [])].sort((a, b) => a - b)
    if (values.length === 0) return 0
    const idx = Math.min(values.length - 1, Math.ceil(p * values.length) - 1)
    return values[idx] ?? 0
  }
}

/** 外置 DeepSeek 默认参考费率表（可通过构造函数注入最新配置覆盖） */
export const DEFAULT_MODEL_PRICING: readonly ModelPricing[] = [
  {
    model: 'deepseek-chat',
    inputPerMillionUsd: 0.27,
    cachedInputPerMillionUsd: 0.07,
    outputPerMillionUsd: 1.1,
    updatedAt: '2026-12-01',
  },
  {
    model: 'deepseek-reasoner',
    inputPerMillionUsd: 0.55,
    cachedInputPerMillionUsd: 0.14,
    outputPerMillionUsd: 2.19,
    updatedAt: '2026-12-01',
  },
]

/** 外置费率 Token 成本核算器. */
export class CostCalculator {
  private readonly table: ReadonlyMap<string, ModelPricing>

  constructor(pricingList: readonly ModelPricing[] = DEFAULT_MODEL_PRICING) {
    this.table = new Map(pricingList.map((p) => [p.model, p]))
  }

  estimate(sample: TokenUsageSample): TokenCostEstimate {
    const pricing = this.table.get(sample.model)
    if (!pricing) {
      throw new Error(`No pricing configured for model "${sample.model}"`)
    }

    const cost =
      (sample.uncachedInputTokens / 1_000_000) * pricing.inputPerMillionUsd +
      (sample.cachedInputTokens / 1_000_000) * pricing.cachedInputPerMillionUsd +
      (sample.outputTokens / 1_000_000) * pricing.outputPerMillionUsd

    return {
      model: sample.model,
      totalTokens: sample.uncachedInputTokens + sample.cachedInputTokens + sample.outputTokens,
      estimatedCostUsd: Number(cost.toFixed(6)),
      pricingUpdatedAt: pricing.updatedAt,
    }
  }
}
