import { randomUUID } from 'node:crypto'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import { EnterpriseTracer } from '../observability/tracer.js'
import { DagWorkflowScheduler } from '../orchestration/scheduler.js'
import type { AgentTaskRunner, TaskState, WorkflowDefinition } from '../orchestration/types.js'

export interface AuthPrincipal {
  readonly tenantId: string
  readonly userId: string
}

export interface GatewayTaskRecord {
  readonly taskId: string
  readonly tenantId: string
  readonly userId: string
  readonly traceId: string
  readonly input: string
  readonly status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  readonly createdAt: string
  readonly updatedAt: string
  readonly nodeStates?: Readonly<Record<string, TaskState>>
  readonly error?: string
}

export interface GatewayOptions {
  readonly apiKeys: Readonly<Record<string, AuthPrincipal>>
  readonly runner?: AgentTaskRunner
  readonly tracer?: EnterpriseTracer
  readonly maxBodyBytes?: number
}

const defaultDemoRunner: AgentTaskRunner = {
  async run({ task, upstreamOutputs, signal }) {
    if (signal.aborted) throw new Error('Task aborted')
    return {
      role: task.role,
      summary: `[${task.role}] processed "${task.instruction}"`,
      upstreamCount: Object.keys(upstreamOutputs).length,
    }
  },
}

/** 读取并限制 HTTP 请求体字节数 */
async function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.byteLength
    if (total > maxBytes) {
      throw new Error(`Request body exceeds ${maxBytes} bytes limit`)
    }
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  return JSON.parse(raw) as Record<string, unknown>
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

/** 轻量生产级 HTTP / SSE 网关. */
export class EnterpriseAgentGateway {
  private readonly tasks = new Map<string, GatewayTaskRecord>()
  private readonly idempotencyIndex = new Map<string, string>()
  private readonly abortControllers = new Map<string, AbortController>()
  private readonly scheduler: DagWorkflowScheduler
  private readonly tracer: EnterpriseTracer
  private readonly maxBodyBytes: number
  private readonly server: http.Server

  constructor(private readonly options: GatewayOptions) {
    this.tracer = options.tracer ?? new EnterpriseTracer()
    this.maxBodyBytes = options.maxBodyBytes ?? 64 * 1024
    this.scheduler = new DagWorkflowScheduler(options.runner ?? defaultDemoRunner)
    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res)
    })
  }

  /** 启动监听（port 传 0 时由操作系统分配随机空闲端口，便于并发测试） */
  async listen(port = 3080, host = '127.0.0.1'): Promise<{ readonly url: string; readonly port: number }> {
    await new Promise<void>((resolve) => {
      this.server.listen(port, host, resolve)
    })
    const addr = this.server.address()
    const boundPort = typeof addr === 'object' && addr ? addr.port : port
    return { url: `http://${host}:${boundPort}`, port: boundPort }
  }

  /** 优雅关闭网关并取消全部运行中任务 */
  async close(): Promise<void> {
    for (const ac of this.abortControllers.values()) {
      ac.abort(new Error('Gateway shutting down'))
    }
    this.abortControllers.clear()
    await new Promise<void>((resolve, reject) => {
      this.server.close((err) => (err ? reject(err) : resolve()))
    })
  }

  private authenticate(req: IncomingMessage): AuthPrincipal | null {
    const key = req.headers['x-api-key']
    if (typeof key !== 'string') return null
    return this.options.apiKeys[key] ?? null
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? 'GET'
    const urlObj = new URL(req.url ?? '/', 'http://localhost')
    const pathname = urlObj.pathname

    if (method === 'GET' && pathname === '/health') {
      sendJson(res, 200, { status: 'ok', service: 'enterprise-agent-harness' })
      return
    }
    if (method === 'GET' && pathname === '/ready') {
      sendJson(res, 200, { status: 'ready', activeTasks: this.abortControllers.size })
      return
    }

    const principal = this.authenticate(req)
    if (!principal) {
      sendJson(res, 401, { error: 'UNAUTHORIZED', message: 'Valid x-api-key header is required' })
      return
    }

    try {
      if (method === 'POST' && pathname === '/api/v1/tasks') {
        const body = await readJsonBody(req, this.maxBodyBytes)
        const input = typeof body['input'] === 'string' ? body['input'].trim() : ''
        if (!input) {
          sendJson(res, 400, { error: 'INVALID_INPUT', message: 'Field "input" must be a non-empty string' })
          return
        }

        const idemHeader = req.headers['idempotency-key']
        const idemKey = typeof idemHeader === 'string' && idemHeader.trim() ? idemHeader.trim() : undefined
        if (idemKey) {
          const existingId = this.idempotencyIndex.get(`${principal.tenantId}:${idemKey}`)
          if (existingId) {
            const existing = this.tasks.get(existingId)
            if (existing) {
              sendJson(res, 200, { ...existing, deduplicated: true })
              return
            }
          }
        }

        const taskId = `task-${randomUUID().slice(0, 12)}`
        const rootTrace = this.tracer.createRootContext({
          tenantId: principal.tenantId,
          sessionId: typeof body['sessionId'] === 'string' ? body['sessionId'] : `sess-${taskId}`,
          taskId,
        })
        const now = new Date().toISOString()
        const record: GatewayTaskRecord = {
          taskId,
          tenantId: principal.tenantId,
          userId: principal.userId,
          traceId: rootTrace.traceId,
          input,
          status: 'queued',
          createdAt: now,
          updatedAt: now,
        }
        this.tasks.set(taskId, record)
        if (idemKey) {
          this.idempotencyIndex.set(`${principal.tenantId}:${idemKey}`, taskId)
        }

        this.launchWorkflow(record, rootTrace)
        sendJson(res, 202, record)
        return
      }

      const taskMatch = /^\/api\/v1\/tasks\/([^/]+)$/.exec(pathname)
      if (method === 'GET' && taskMatch?.[1]) {
        const record = this.tasks.get(taskMatch[1])
        if (!record || record.tenantId !== principal.tenantId) {
          sendJson(res, 404, { error: 'NOT_FOUND', message: 'Task not found' })
          return
        }
        sendJson(res, 200, {
          ...record,
          traceSpans: this.tracer.getTraceSpans(record.traceId),
        })
        return
      }

      const sseMatch = /^\/api\/v1\/tasks\/([^/]+)\/events$/.exec(pathname)
      if (method === 'GET' && sseMatch?.[1]) {
        const record = this.tasks.get(sseMatch[1])
        if (!record || record.tenantId !== principal.tenantId) {
          sendJson(res, 404, { error: 'NOT_FOUND', message: 'Task not found' })
          return
        }
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        })
        res.write(`event: status\ndata: ${JSON.stringify(record)}\n\n`)
        res.end()
        return
      }

      const cancelMatch = /^\/api\/v1\/tasks\/([^/]+)\/cancel$/.exec(pathname)
      if (method === 'POST' && cancelMatch?.[1]) {
        const record = this.tasks.get(cancelMatch[1])
        if (!record || record.tenantId !== principal.tenantId) {
          sendJson(res, 404, { error: 'NOT_FOUND', message: 'Task not found' })
          return
        }
        const ac = this.abortControllers.get(record.taskId)
        ac?.abort(new Error('Cancelled by API request'))
        const updated: GatewayTaskRecord = {
          ...record,
          status: 'cancelled',
          updatedAt: new Date().toISOString(),
        }
        this.tasks.set(record.taskId, updated)
        sendJson(res, 200, updated)
        return
      }

      sendJson(res, 404, { error: 'ROUTE_NOT_FOUND', message: `No route for ${method} ${pathname}` })
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error)
      sendJson(res, 400, { error: 'BAD_REQUEST', message: msg })
    }
  }

  private launchWorkflow(record: GatewayTaskRecord, rootTrace: ReturnType<EnterpriseTracer['createRootContext']>): void {
    const ac = new AbortController()
    this.abortControllers.set(record.taskId, ac)

    const workflow: WorkflowDefinition = {
      id: record.taskId,
      tasks: [
        { id: 'research', role: 'research', dependsOn: [], instruction: record.input, input: {}, idempotent: true, maxRetries: 1 },
        { id: 'coding', role: 'coding', dependsOn: ['research'], instruction: record.input, input: {} },
        { id: 'review', role: 'review', dependsOn: ['coding'], instruction: record.input, input: {}, idempotent: true, maxRetries: 1 },
      ],
    }

    this.tasks.set(record.taskId, {
      ...record,
      status: 'running',
      updatedAt: new Date().toISOString(),
    })

    void this.tracer
      .withSpan(rootTrace, 'workflow:execute', { taskId: record.taskId }, async () =>
        this.scheduler.run(workflow, ac.signal),
      )
      .then((stateMap) => {
        const current = this.tasks.get(record.taskId)
        if (!current) return
        const nodeStates: Record<string, TaskState> = {}
        for (const [k, v] of stateMap) nodeStates[k] = v

        const allSucceeded = [...stateMap.values()].every((s) => s.status === 'succeeded')
        const anyCancelled = [...stateMap.values()].some((s) => s.status === 'cancelled')
        this.tasks.set(record.taskId, {
          ...current,
          status: anyCancelled ? 'cancelled' : allSucceeded ? 'succeeded' : 'failed',
          nodeStates,
          updatedAt: new Date().toISOString(),
        })
      })
      .catch((error: unknown) => {
        const current = this.tasks.get(record.taskId)
        if (!current) return
        this.tasks.set(record.taskId, {
          ...current,
          status: 'failed',
          error: error instanceof Error ? error.message : String(error),
          updatedAt: new Date().toISOString(),
        })
      })
      .finally(() => {
        this.abortControllers.delete(record.taskId)
      })
  }
}
