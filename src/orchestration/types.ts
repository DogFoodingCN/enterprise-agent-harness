export type AgentRole = 'research' | 'coding' | 'review' | 'general'

/** 角色能力与并发配额定义. */
export interface AgentRoleDefinition {
  readonly id: string
  readonly role: AgentRole
  readonly description: string
  readonly capabilities: readonly string[]
  readonly maxConcurrency: number
}

/** DAG 任务节点状态机封闭联合类型. */
export type TaskStatus =
  | 'pending'
  | 'ready'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'blocked'

/** DAG 工作流中的单个任务节点定义. */
export interface WorkflowTask {
  readonly id: string
  readonly role: AgentRole
  readonly dependsOn: readonly string[]
  readonly instruction: string
  readonly input: Readonly<Record<string, unknown>>
  readonly timeoutMs?: number
  readonly maxRetries?: number
  readonly idempotent?: boolean
  readonly idempotencyKey?: string
}

/** 完整 DAG 工作流定义. */
export interface WorkflowDefinition {
  readonly id: string
  readonly tasks: readonly WorkflowTask[]
}

/** 单个任务节点的运行时与持久化状态. */
export interface TaskState {
  readonly taskId: string
  readonly status: TaskStatus
  readonly attempts: number
  readonly lastAttemptId?: string
  readonly output?: unknown
  readonly errorCode?: string
  readonly errorMessage?: string
  readonly startedAt?: string
  readonly finishedAt?: string
}

/** 传给具体 AgentRunner 的执行上下文. */
export interface AgentExecutionContext {
  readonly workflowId: string
  readonly task: WorkflowTask
  readonly attempt: number
  readonly attemptId: string
  readonly upstreamOutputs: Readonly<Record<string, unknown>>
  readonly signal: AbortSignal
}

/** 多 Agent 执行器抽象接口. */
export interface AgentTaskRunner {
  run(execCtx: AgentExecutionContext): Promise<unknown>
}

/** 工作流断点快照，供进程崩溃重启后续跑. */
export interface WorkflowCheckpoint {
  readonly workflowId: string
  readonly updatedAt: string
  readonly states: Readonly<Record<string, TaskState>>
}

/** 断点持久化存储抽象接口. */
export interface CheckpointStore {
  save(checkpoint: WorkflowCheckpoint): Promise<void>
  load(workflowId: string): Promise<WorkflowCheckpoint | null>
  delete(workflowId: string): Promise<void>
}
