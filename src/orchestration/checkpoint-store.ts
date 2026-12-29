import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { CheckpointStore, WorkflowCheckpoint } from './types.js'

/** 内存版断点存储，专供单元测试与快速回归使用. */
export class InMemoryCheckpointStore implements CheckpointStore {
  private readonly store = new Map<string, WorkflowCheckpoint>()

  async save(checkpoint: WorkflowCheckpoint): Promise<void> {
    this.store.set(checkpoint.workflowId, structuredClone(checkpoint))
  }

  async load(workflowId: string): Promise<WorkflowCheckpoint | null> {
    const found = this.store.get(workflowId)
    return found ? structuredClone(found) : null
  }

  async delete(workflowId: string): Promise<void> {
    this.store.delete(workflowId)
  }
}

/** 文件持久化断点存储. */
export class FileCheckpointStore implements CheckpointStore {
  constructor(private readonly baseDir: string) {}

  private filePath(workflowId: string): string {
    const safeId = workflowId.replace(/[^a-zA-Z0-9_-]/g, '_')
    return path.join(this.baseDir, `${safeId}.checkpoint.json`)
  }

  async save(checkpoint: WorkflowCheckpoint): Promise<void> {
    await mkdir(this.baseDir, { recursive: true })
    await writeFile(this.filePath(checkpoint.workflowId), JSON.stringify(checkpoint, null, 2), 'utf8')
  }

  async load(workflowId: string): Promise<WorkflowCheckpoint | null> {
    try {
      const raw = await readFile(this.filePath(workflowId), 'utf8')
      return JSON.parse(raw) as WorkflowCheckpoint
    } catch {
      return null
    }
  }

  async delete(workflowId: string): Promise<void> {
    await rm(this.filePath(workflowId), { force: true })
  }
}
