import { describe, expect, it } from 'vitest'
import {
  AgentRoleRegistry,
  DagValidationError,
  DagWorkflowScheduler,
  InMemoryCheckpointStore,
  RetryableTaskError,
  validateWorkflowDag,
  type AgentTaskRunner,
  type WorkflowDefinition,
} from '../src/index.js'

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('Multi-Agent Runtime & DAG Task Orchestration', () => {
  it('T01: registers 3 built-in roles, rejects duplicate IDs, and matches by capability', () => {
    const registry = new AgentRoleRegistry()
    expect(registry.list()).toHaveLength(3)
    expect(registry.findByCapability('security').map((r) => r.role)).toEqual(['review'])

    expect(() =>
      registry.register({
        id: 'role-research',
        role: 'research',
        description: 'Duplicate',
        capabilities: ['read'],
        maxConcurrency: 1,
      }),
    ).toThrow(/already registered/)
  })

  it('T02: detects DAG cycles and reports exact cycle path before execution', () => {
    const cyclic: WorkflowDefinition = {
      id: 'wf-cycle',
      tasks: [
        { id: 'A', role: 'research', dependsOn: ['B'], instruction: 'step A', input: {} },
        { id: 'B', role: 'coding', dependsOn: ['A'], instruction: 'step B', input: {} },
      ],
    }

    expect(() => validateWorkflowDag(cyclic)).toThrow(DagValidationError)
    try {
      validateWorkflowDag(cyclic)
    } catch (err) {
      expect((err as DagValidationError).code).toBe('CYCLE_DETECTED')
      expect((err as Error).message).toContain('A -> B -> A')
    }
  })

  it('T03: rejects workflows with missing dependencies or duplicate task IDs', () => {
    expect(() =>
      validateWorkflowDag({
        id: 'wf-missing',
        tasks: [{ id: 'A', role: 'research', dependsOn: ['NO_SUCH_TASK'], instruction: 'x', input: {} }],
      }),
    ).toThrow(DagValidationError)

    expect(() =>
      validateWorkflowDag({
        id: 'wf-dup',
        tasks: [
          { id: 'A', role: 'research', dependsOn: [], instruction: 'x', input: {} },
          { id: 'A', role: 'coding', dependsOn: [], instruction: 'y', input: {} },
        ],
      }),
    ).toThrow(DagValidationError)
  })

  it('T04: runs independent tasks concurrently and passes upstream outputs to downstream', async () => {
    const timeline: string[] = []
    const runner: AgentTaskRunner = {
      async run({ task, upstreamOutputs }) {
        timeline.push(`start:${task.id}`)
        await delay(15)
        timeline.push(`end:${task.id}`)
        return { id: task.id, sawUpstream: Object.keys(upstreamOutputs).sort() }
      },
    }

    const scheduler = new DagWorkflowScheduler(runner, { maxGlobalConcurrency: 4 })
    const wf: WorkflowDefinition = {
      id: 'wf-diamond',
      tasks: [
        { id: 'research', role: 'research', dependsOn: [], instruction: 'analyze', input: {} },
        { id: 'code_api', role: 'coding', dependsOn: ['research'], instruction: 'api', input: {} },
        { id: 'code_ui', role: 'coding', dependsOn: ['research'], instruction: 'ui', input: {} },
        { id: 'review', role: 'review', dependsOn: ['code_api', 'code_ui'], instruction: 'review', input: {} },
      ],
    }

    const states = await scheduler.run(wf)
    expect(states.get('review')?.status).toBe('succeeded')
    expect(states.get('review')?.output).toEqual({
      id: 'review',
      sawUpstream: ['code_api', 'code_ui'],
    })
    expect(timeline.indexOf('start:code_ui')).toBeLessThan(timeline.indexOf('end:code_api'))
  })

  it('T05: enforces global concurrency cap across parallel tasks', async () => {
    let active = 0
    let maxObserved = 0
    const runner: AgentTaskRunner = {
      async run({ task }) {
        active += 1
        maxObserved = Math.max(maxObserved, active)
        await delay(20)
        active -= 1
        return task.id
      },
    }

    const scheduler = new DagWorkflowScheduler(runner, { maxGlobalConcurrency: 2 })
    const states = await scheduler.run({
      id: 'wf-cap',
      tasks: [
        { id: 't1', role: 'research', dependsOn: [], instruction: '1', input: {} },
        { id: 't2', role: 'research', dependsOn: [], instruction: '2', input: {} },
        { id: 't3', role: 'research', dependsOn: [], instruction: '3', input: {} },
        { id: 't4', role: 'research', dependsOn: [], instruction: '4', input: {} },
      ],
    })

    expect(maxObserved).toBeLessThanOrEqual(2)
    expect([...states.values()].every((s) => s.status === 'succeeded')).toBe(true)
  })

  it('T06: propagates parent AbortSignal cancellation to running child agents', async () => {
    let childObservedAbort = false
    const ac = new AbortController()

    const runner: AgentTaskRunner = {
      async run({ signal }) {
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            childObservedAbort = true
            reject(new Error('Child aborted'))
          })
        })
      },
    }

    const scheduler = new DagWorkflowScheduler(runner)
    setTimeout(() => ac.abort(), 20)

    const states = await scheduler.run(
      {
        id: 'wf-cancel',
        tasks: [
          { id: 'long_step', role: 'research', dependsOn: [], instruction: 'wait', input: {} },
          { id: 'next_step', role: 'review', dependsOn: ['long_step'], instruction: 'after', input: {} },
        ],
      },
      ac.signal,
    )

    expect(childObservedAbort).toBe(true)
    expect(states.get('long_step')?.status).toBe('cancelled')
    expect(states.get('next_step')?.status).toBe('cancelled')
  })

  it('T07: isolates child failure and blocks only dependent downstream tasks in best-effort mode', async () => {
    const runner: AgentTaskRunner = {
      async run({ task }) {
        if (task.id === 'branch_a') throw new Error('Branch A crashed')
        return `ok:${task.id}`
      },
    }

    const scheduler = new DagWorkflowScheduler(runner, { failFast: false })
    const states = await scheduler.run({
      id: 'wf-isolate',
      tasks: [
        { id: 'branch_a', role: 'coding', dependsOn: [], instruction: 'fail', input: {} },
        { id: 'after_a', role: 'review', dependsOn: ['branch_a'], instruction: 'blocked', input: {} },
        { id: 'branch_b', role: 'research', dependsOn: [], instruction: 'succeed', input: {} },
      ],
    })

    expect(states.get('branch_a')?.status).toBe('failed')
    expect(states.get('after_a')?.status).toBe('blocked')
    expect(states.get('branch_b')?.status).toBe('succeeded')
  })

  it('T08: retries transient errors with exponential backoff for idempotent tasks', async () => {
    let calls = 0
    const runner: AgentTaskRunner = {
      async run() {
        calls += 1
        if (calls < 3) throw new RetryableTaskError('RATE_LIMIT', '429 Too Many Requests')
        return 'recovered-on-attempt-3'
      },
    }

    const scheduler = new DagWorkflowScheduler(runner, { baseRetryDelayMs: 5 })
    const states = await scheduler.run({
      id: 'wf-retry-ok',
      tasks: [
        {
          id: 'fetch_docs',
          role: 'research',
          dependsOn: [],
          instruction: 'fetch',
          input: {},
          idempotent: true,
          maxRetries: 3,
        },
      ],
    })

    expect(states.get('fetch_docs')?.status).toBe('succeeded')
    expect(states.get('fetch_docs')?.attempts).toBe(3)
    expect(states.get('fetch_docs')?.output).toBe('recovered-on-attempt-3')
  })

  it('T09: refuses auto-retry for non-idempotent side-effect tasks even on transient errors', async () => {
    let calls = 0
    const runner: AgentTaskRunner = {
      async run() {
        calls += 1
        throw new RetryableTaskError('TIMEOUT', 'Create-ticket RPC timed out (outcome unknown)')
      },
    }

    const scheduler = new DagWorkflowScheduler(runner, { baseRetryDelayMs: 5 })
    const states = await scheduler.run({
      id: 'wf-no-blind-retry',
      tasks: [
        {
          id: 'create_ticket',
          role: 'coding',
          dependsOn: [],
          instruction: 'create external ticket',
          input: {},
          idempotent: false,
          maxRetries: 3,
        },
      ],
    })

    expect(calls).toBe(1)
    expect(states.get('create_ticket')?.status).toBe('failed')
    expect(states.get('create_ticket')?.attempts).toBe(1)
  })

  it('T10: resumes a 4-node workflow from Checkpoint after crash without re-running succeeded nodes', async () => {
    const checkpointStore = new InMemoryCheckpointStore()
    const runLog: string[] = []
    let simulateCrash = true

    const runner: AgentTaskRunner = {
      async run({ task }) {
        runLog.push(task.id)
        if (task.id === 'coding' && simulateCrash) {
          throw new Error('Worker process OOM crash')
        }
        return `result:${task.id}`
      },
    }

    const wf: WorkflowDefinition = {
      id: 'wf-checkpoint-demo',
      tasks: [
        { id: 'research', role: 'research', dependsOn: [], instruction: '1', input: {} },
        { id: 'coding', role: 'coding', dependsOn: ['research'], instruction: '2', input: {} },
        { id: 'review', role: 'review', dependsOn: ['coding'], instruction: '3', input: {} },
      ],
    }

    const scheduler = new DagWorkflowScheduler(runner, { checkpointStore })

    const firstRun = await scheduler.run(wf)
    expect(firstRun.get('research')?.status).toBe('succeeded')
    expect(firstRun.get('coding')?.status).toBe('failed')
    expect(firstRun.get('review')?.status).toBe('blocked')
    expect(runLog).toEqual(['research', 'coding'])

    simulateCrash = false
    const resumedRun = await scheduler.run(wf)
    expect(resumedRun.get('research')?.status).toBe('succeeded')
    expect(resumedRun.get('coding')?.status).toBe('succeeded')
    expect(resumedRun.get('review')?.status).toBe('succeeded')
    expect(runLog).toEqual(['research', 'coding', 'coding', 'review'])
  })
})
