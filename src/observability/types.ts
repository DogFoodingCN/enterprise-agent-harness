/** 全链路追踪上下文. */
export interface TraceContext {
  readonly traceId: string
  readonly spanId: string
  readonly parentSpanId?: string
  readonly tenantId: string
  readonly sessionId: string
  readonly agentId?: string
  readonly taskId?: string
}

/** 单条已完成或进行中的 Span 追踪记录. */
export interface SpanRecord {
  readonly traceId: string
  readonly spanId: string
  readonly parentSpanId?: string
  readonly tenantId: string
  readonly sessionId: string
  readonly name: string
  readonly startedAt: string
  readonly endedAt: string
  readonly durationMs: number
  readonly status: 'ok' | 'error'
  readonly errorMessage?: string
  readonly attributes: Readonly<Record<string, string | number | boolean>>
}

/** 指标采集抽象接口. */
export interface MetricsSink {
  increment(name: string, labels?: Readonly<Record<string, string>>): void
  observe(name: string, value: number, labels?: Readonly<Record<string, string>>): void
}

/** 外置模型单价配置，单位：USD / 1M Tokens，带更新日期便于审计. */
export interface ModelPricing {
  readonly model: string
  readonly inputPerMillionUsd: number
  readonly cachedInputPerMillionUsd: number
  readonly outputPerMillionUsd: number
  readonly updatedAt: string
}

export interface TokenUsageSample {
  readonly model: string
  readonly uncachedInputTokens: number
  readonly cachedInputTokens: number
  readonly outputTokens: number
}

export interface TokenCostEstimate {
  readonly model: string
  readonly totalTokens: number
  readonly estimatedCostUsd: number
  readonly pricingUpdatedAt: string
}
