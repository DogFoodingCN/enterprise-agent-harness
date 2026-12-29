import type { WorkflowDefinition, WorkflowTask } from './types.js'

/** DAG 校验异常. */
export class DagValidationError extends Error {
  readonly code: 'EMPTY_WORKFLOW' | 'DUPLICATE_TASK_ID' | 'MISSING_DEPENDENCY' | 'CYCLE_DETECTED'

  constructor(code: DagValidationError['code'], message: string) {
    super(message)
    this.name = 'DagValidationError'
    this.code = code
  }
}

/** 工作流 DAG 静态校验器. */
export function validateWorkflowDag(definition: WorkflowDefinition): void {
  if (definition.tasks.length === 0) {
    throw new DagValidationError('EMPTY_WORKFLOW', `Workflow "${definition.id}" has no tasks`)
  }

  const taskMap = new Map<string, WorkflowTask>()
  for (const task of definition.tasks) {
    if (taskMap.has(task.id)) {
      throw new DagValidationError(
        'DUPLICATE_TASK_ID',
        `Duplicate task id "${task.id}" in workflow "${definition.id}"`,
      )
    }
    taskMap.set(task.id, task)
  }

  for (const task of definition.tasks) {
    for (const depId of task.dependsOn) {
      if (!taskMap.has(depId)) {
        throw new DagValidationError(
          'MISSING_DEPENDENCY',
          `Task "${task.id}" depends on unknown task "${depId}"`,
        )
      }
    }
  }

  const color = new Map<string, 0 | 1 | 2>()
  const pathStack: string[] = []

  const dfs = (taskId: string): void => {
    color.set(taskId, 1)
    pathStack.push(taskId)

    const task = taskMap.get(taskId)!
    for (const depId of task.dependsOn) {
      const depColor = color.get(depId) ?? 0
      if (depColor === 1) {
        const cycleStart = pathStack.indexOf(depId)
        const cyclePath = [...pathStack.slice(cycleStart), depId].join(' -> ')
        throw new DagValidationError('CYCLE_DETECTED', `Cycle detected in workflow DAG: ${cyclePath}`)
      }
      if (depColor === 0) {
        dfs(depId)
      }
    }

    pathStack.pop()
    color.set(taskId, 2)
  }

  for (const task of definition.tasks) {
    if ((color.get(task.id) ?? 0) === 0) {
      dfs(task.id)
    }
  }
}
