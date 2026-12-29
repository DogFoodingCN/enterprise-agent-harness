import type { SpanRecord } from '../observability/types.js'
import type { GatewayTaskRecord } from '../server/gateway.js'

export interface EnterpriseClientConfig {
  readonly baseUrl: string
  readonly apiKey: string
}

export interface TaskDetailResponse extends GatewayTaskRecord {
  readonly traceSpans?: readonly SpanRecord[]
  readonly deduplicated?: boolean
}

/** 标准化业务接入 TypeScript SDK. */
export class EnterpriseAgentClient {
  private readonly baseUrl: string

  constructor(private readonly config: EnterpriseClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, '')
  }

  async health(): Promise<{ readonly status: string; readonly service: string }> {
    const res = await fetch(`${this.baseUrl}/health`)
    if (!res.ok) throw new Error(`Health check failed: HTTP ${res.status}`)
    return (await res.json()) as { readonly status: string; readonly service: string }
  }

  async createTask(input: {
    readonly prompt: string
    readonly sessionId?: string
    readonly idempotencyKey?: string
  }): Promise<TaskDetailResponse> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'x-api-key': this.config.apiKey,
    }
    if (input.idempotencyKey) {
      headers['idempotency-key'] = input.idempotencyKey
    }

    const res = await fetch(`${this.baseUrl}/api/v1/tasks`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        input: input.prompt,
        ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      }),
    })
    if (!res.ok) {
      throw new Error(`createTask failed: HTTP ${res.status} ${await res.text()}`)
    }
    return (await res.json()) as TaskDetailResponse
  }

  async getTask(taskId: string): Promise<TaskDetailResponse> {
    const res = await fetch(`${this.baseUrl}/api/v1/tasks/${encodeURIComponent(taskId)}`, {
      headers: { 'x-api-key': this.config.apiKey },
    })
    if (!res.ok) {
      throw new Error(`getTask failed: HTTP ${res.status}`)
    }
    return (await res.json()) as TaskDetailResponse
  }

  async cancelTask(taskId: string): Promise<TaskDetailResponse> {
    const res = await fetch(`${this.baseUrl}/api/v1/tasks/${encodeURIComponent(taskId)}/cancel`, {
      method: 'POST',
      headers: { 'x-api-key': this.config.apiKey },
    })
    if (!res.ok) {
      throw new Error(`cancelTask failed: HTTP ${res.status}`)
    }
    return (await res.json()) as TaskDetailResponse
  }

  /** 轮询等待任务收敛至终态（succeeded / failed / cancelled） */
  async waitForTask(taskId: string, timeoutMs = 5_000, pollIntervalMs = 20): Promise<TaskDetailResponse> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const task = await this.getTask(taskId)
      if (task.status === 'succeeded' || task.status === 'failed' || task.status === 'cancelled') {
        return task
      }
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs))
    }
    throw new Error(`Timed out waiting for task "${taskId}" after ${timeoutMs}ms`)
  }
}
