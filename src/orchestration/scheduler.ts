import { randomUUID } from 'node:crypto'
import { validateWorkflowDag } from './dag-validator.js'
import { AgentRoleRegistry } from './role-registry.js'
import type {
  AgentRole,
  AgentTaskRunner,
  CheckpointStore,
  TaskState,
  WorkflowDefinition,
  WorkflowTask,
} from './types.js'

/** 带错误码的任务执行异常. */
export class RetryableTaskError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'RetryableTaskError'
    this.code = code
  }
}

export interface DagSchedulerOptions {
  readonly maxGlobalConcurrency?: number
  readonly retryableErrorCodes?: readonly string[]
  readonly baseRetryDelayMs?: number
  readonly failFast?: boolean
  readonly roleRegistry?: AgentRoleRegistry
  readonly checkpointStore?: CheckpointStore
}

const DEFAULT_RETRYABLE_CODES: readonly string[] = ['RATE_LIMIT', 'TIMEOUT', 'TRANSIENT_NETWORK']

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason ?? new Error('Aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** 企业级多 Agent DAG 并发编排调度器. */
export class DagWorkflowScheduler {
  private readonly maxGlobalConcurrency: number
  private readonly retryableCodes: ReadonlySet<string>
  private readonly baseRetryDelayMs: number
  private readonly failFast: boolean
  private readonly roleRegistry: AgentRoleRegistry
  private readonly checkpointStore?: CheckpointStore

  constructor(
    private readonly runner: AgentTaskRunner,
    options: DagSchedulerOptions = {},
  ) {
    this.maxGlobalConcurrency = options.maxGlobalConcurrency ?? 4
    this.retryableCodes = new Set(options.retryableErrorCodes ?? DEFAULT_RETRYABLE_CODES)
    this.baseRetryDelayMs = options.baseRetryDelayMs ?? 20
    this.failFast = options.failFast ?? false
    this.roleRegistry = options.roleRegistry ?? new AgentRoleRegistry()
    if (options.checkpointStore !== undefined) {
      this.checkpointStore = options.checkpointStore
    }
  }

  /** 执行或从 Checkpoint 恢复一个 DAG 工作流. */
  async run(
    definition: WorkflowDefinition,
    parentSignal?: AbortSignal,
  ): Promise<ReadonlyMap<string, TaskState>> {
    validateWorkflowDag(definition)

    const states = new Map<string, TaskState>()
    const existingCheckpoint = this.checkpointStore
      ? await this.checkpointStore.load(definition.id)
      : null

    for (const task of definition.tasks) {
      const saved = existingCheckpoint?.states[task.id]
      if (saved && saved.status === 'succeeded') {
        states.set(task.id, saved)
      } else {
        states.set(task.id, {
          taskId: task.id,
          status: 'pending',
          attempts: saved?.attempts ?? 0,
        })
      }
    }

    const workflowAbort = new AbortController()
    const onParentAbort = () => workflowAbort.abort(parentSignal?.reason ?? new Error('Workflow cancelled'))
    if (parentSignal?.aborted) {
      onParentAbort()
    } else {
      parentSignal?.addEventListener('abort', onParentAbort, { once: true })
    }

    let runningGlobal = 0
    const runningByRole = new Map<AgentRole, number>()
    const inFlight = new Set<Promise<void>>()

    const persistCheckpoint = async (): Promise<void> => {
      if (!this.checkpointStore) return
      const record: Record<string, TaskState> = {}
      for (const [k, v] of states) record[k] = v
      await this.checkpointStore.save({
        workflowId: definition.id,
        updatedAt: new Date().toISOString(),
        states: record,
      })
    }

    /** 将所有因上游失败/取消/阻塞而无法执行的 pending 节点标记为 blocked */
    const propagateBlocked = (): void => {
      let changed = true
      while (changed) {
        changed = false
        for (const task of definition.tasks) {
          const st = states.get(task.id)!
          if (st.status !== 'pending' && st.status !== 'ready') continue
          const hasFailedDep = task.dependsOn.some((depId) => {
            const depStatus = states.get(depId)!.status
            return depStatus === 'failed' || depStatus === 'blocked' || depStatus === 'cancelled'
          })
          if (hasFailedDep) {
            states.set(task.id, {
              ...st,
              status: 'blocked',
              errorMessage: 'Blocked by failed or cancelled upstream dependency',
              finishedAt: new Date().toISOString(),
            })
            changed = true
          }
        }
      }
    }

    /** 获取当前已满足全部上游依赖、且受限于并发配额可立即启动的任务 */
    const findSchedulableTasks = (): WorkflowTask[] => {
      const ready: WorkflowTask[] = []
      for (const task of definition.tasks) {
        const st = states.get(task.id)!
        if (st.status !== 'pending' && st.status !== 'ready') continue
        const allDepsSucceeded = task.dependsOn.every(
          (depId) => states.get(depId)!.status === 'succeeded',
        )
        if (!allDepsSucceeded) continue

        if (st.status === 'pending') {
          states.set(task.id, { ...st, status: 'ready' })
        }

        const roleLimit = this.roleRegistry.getByRole(task.role)?.maxConcurrency ?? 2
        const roleCurrent = runningByRole.get(task.role) ?? 0
        if (runningGlobal < this.maxGlobalConcurrency && roleCurrent < roleLimit) {
          ready.push(task)
          runningGlobal += 1
          runningByRole.set(task.role, roleCurrent + 1)
        }
      }
      return ready
    }

    /** 执行单个任务节点（含超时控制、可重试错误白名单与幂等防重） */
    const executeSingleTask = async (task: WorkflowTask): Promise<void> => {
      const startedAt = new Date().toISOString()
      const maxRetries = task.maxRetries ?? 0
      const canAutoRetry = task.idempotent === true || Boolean(task.idempotencyKey)

      const upstreamOutputs: Record<string, unknown> = {}
      for (const depId of task.dependsOn) {
        upstreamOutputs[depId] = states.get(depId)?.output
      }

      let attempts = states.get(task.id)!.attempts
      try {
        while (true) {
          if (workflowAbort.signal.aborted) {
            states.set(task.id, {
              taskId: task.id,
              status: 'cancelled',
              attempts,
              errorCode: 'CANCELLED',
              errorMessage: 'Workflow cancelled',
              startedAt,
              finishedAt: new Date().toISOString(),
            })
            await persistCheckpoint()
            return
          }

          attempts += 1
          const attemptId = randomUUID()
          states.set(task.id, {
            taskId: task.id,
            status: 'running',
            attempts,
            lastAttemptId: attemptId,
            startedAt,
          })

          const signals: AbortSignal[] = [workflowAbort.signal]
          if (task.timeoutMs !== undefined) {
            signals.push(AbortSignal.timeout(task.timeoutMs))
          }
          const taskSignal = AbortSignal.any(signals)

          try {
            const output = await this.runner.run({
              workflowId: definition.id,
              task,
              attempt: attempts,
              attemptId,
              upstreamOutputs,
              signal: taskSignal,
            })

            states.set(task.id, {
              taskId: task.id,
              status: 'succeeded',
              attempts,
              lastAttemptId: attemptId,
              output,
              startedAt,
              finishedAt: new Date().toISOString(),
            })
            await persistCheckpoint()
            return
          } catch (error: unknown) {
            const isCancelled = workflowAbort.signal.aborted
            const errCode =
              error instanceof RetryableTaskError
                ? error.code
                : taskSignal.aborted && !workflowAbort.signal.aborted
                  ? 'TIMEOUT'
                  : 'EXECUTION_ERROR'
            const errMsg = error instanceof Error ? error.message : String(error)

            if (isCancelled) {
              states.set(task.id, {
                taskId: task.id,
                status: 'cancelled',
                attempts,
                lastAttemptId: attemptId,
                errorCode: 'CANCELLED',
                errorMessage: errMsg,
                startedAt,
                finishedAt: new Date().toISOString(),
              })
              await persistCheckpoint()
              return
            }

            const retriesUsed = attempts - 1
            const isRetryableCode = this.retryableCodes.has(errCode)
            if (canAutoRetry && isRetryableCode && retriesUsed < maxRetries) {
              const delayMs = this.baseRetryDelayMs * Math.pow(2, retriesUsed)
              try {
                await sleepWithAbort(delayMs, workflowAbort.signal)
                continue
              } catch {
                continue
              }
            }

            states.set(task.id, {
              taskId: task.id,
              status: 'failed',
              attempts,
              lastAttemptId: attemptId,
              errorCode: errCode,
              errorMessage: errMsg,
              startedAt,
              finishedAt: new Date().toISOString(),
            })
            await persistCheckpoint()
            if (this.failFast) {
              workflowAbort.abort(new Error(`Fail-fast triggered by task "${task.id}"`))
            }
            return
          }
        }
      } finally {
        runningGlobal -= 1
        runningByRole.set(task.role, Math.max(0, (runningByRole.get(task.role) ?? 1) - 1))
      }
    }

    try {
      while (true) {
        if (workflowAbort.signal.aborted) {
          for (const task of definition.tasks) {
            const st = states.get(task.id)!
            if (st.status === 'pending' || st.status === 'ready') {
              states.set(task.id, {
                ...st,
                status: 'cancelled',
                errorCode: 'CANCELLED',
                errorMessage: 'Cancelled before start',
                finishedAt: new Date().toISOString(),
              })
            }
          }
        }

        propagateBlocked()

        const toLaunch = workflowAbort.signal.aborted ? [] : findSchedulableTasks()
        for (const task of toLaunch) {
          const job = executeSingleTask(task).finally(() => {
            inFlight.delete(job)
          })
          inFlight.add(job)
        }

        if (inFlight.size === 0) break
        await Promise.race(inFlight)
      }
    } finally {
      parentSignal?.removeEventListener('abort', onParentAbort)
    }

    return states
  }
}
