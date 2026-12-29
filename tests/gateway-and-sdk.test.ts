import { afterEach, describe, expect, it } from 'vitest'
import {
  EnterpriseAgentClient,
  EnterpriseAgentGateway,
  type AgentTaskRunner,
} from '../src/index.js'

const gateways: EnterpriseAgentGateway[] = []
afterEach(async () => {
  for (const gw of gateways.splice(0)) {
    await gw.close()
  }
})

async function startTestGateway(runner?: AgentTaskRunner) {
  const gw = new EnterpriseAgentGateway({
    apiKeys: {
      'key-tenant-a': { tenantId: 'tenant-A', userId: 'alice' },
      'key-tenant-b': { tenantId: 'tenant-B', userId: 'bob' },
    },
    ...(runner !== undefined ? { runner } : {}),
  })
  gateways.push(gw)
  return gw.listen(0, '127.0.0.1')
}

describe('Thin HTTP/SSE Gateway & TypeScript SDK', () => {
  it('T01: exposes /health and /ready probes without auth', async () => {
    const { url } = await startTestGateway()
    const client = new EnterpriseAgentClient({ baseUrl: url, apiKey: 'key-tenant-a' })
    const health = await client.health()
    expect(health).toEqual({ status: 'ok', service: 'enterprise-agent-harness' })

    const readyRes = await fetch(`${url}/ready`)
    expect(readyRes.status).toBe(200)
  })

  it('T02: rejects unauthenticated task creation with HTTP 401', async () => {
    const { url } = await startTestGateway()
    const res = await fetch(`${url}/api/v1/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: 'build order service' }),
    })
    expect(res.status).toBe(401)
  })

  it('T03: creates multi-agent DAG task via SDK and completes with Trace Spans', async () => {
    const { url } = await startTestGateway()
    const client = new EnterpriseAgentClient({ baseUrl: url, apiKey: 'key-tenant-a' })

    const created = await client.createTask({ prompt: '设计并评审订单模块' })
    expect(created.tenantId).toBe('tenant-A')

    const finished = await client.waitForTask(created.taskId)
    expect(finished.status).toBe('succeeded')
    expect(Object.keys(finished.nodeStates ?? {}).sort()).toEqual(['coding', 'research', 'review'])
    expect((finished.traceSpans ?? []).length).toBeGreaterThanOrEqual(1)
  })

  it('T04: deduplicates repeated task creation with Idempotency-Key', async () => {
    const { url } = await startTestGateway()
    const client = new EnterpriseAgentClient({ baseUrl: url, apiKey: 'key-tenant-a' })

    const first = await client.createTask({ prompt: 'idempotent job', idempotencyKey: 'req-001' })
    const second = await client.createTask({ prompt: 'idempotent job', idempotencyKey: 'req-001' })

    expect(second.taskId).toBe(first.taskId)
    expect(second.deduplicated).toBe(true)
  })

  it('T05: enforces strict tenant isolation on GET /api/v1/tasks/:id', async () => {
    const { url } = await startTestGateway()
    const clientA = new EnterpriseAgentClient({ baseUrl: url, apiKey: 'key-tenant-a' })
    const clientB = new EnterpriseAgentClient({ baseUrl: url, apiKey: 'key-tenant-b' })

    const taskA = await clientA.createTask({ prompt: 'secret tenant-A task' })
    await expect(clientB.getTask(taskA.taskId)).rejects.toThrow(/HTTP 404/)
  })

  it('T06: cancels in-flight task via SDK and propagates AbortSignal', async () => {
    const slowRunner: AgentTaskRunner = {
      async run({ signal }) {
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('Aborted by test')))
        })
      },
    }
    const { url } = await startTestGateway(slowRunner)
    const client = new EnterpriseAgentClient({ baseUrl: url, apiKey: 'key-tenant-a' })

    const created = await client.createTask({ prompt: 'long running task' })
    const cancelled = await client.cancelTask(created.taskId)
    expect(cancelled.status).toBe('cancelled')
  })
})
