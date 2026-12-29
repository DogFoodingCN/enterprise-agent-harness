export type MemoryType = 'profile' | 'fact' | 'experience' | 'task'

export interface MemoryRecord {
    readonly id: string
    readonly tenantId: string
    readonly userId: string
    readonly sessionId: string
    readonly type: MemoryType
    readonly content: string
    readonly importance: number
    readonly confidence: number
    readonly tags: readonly string[]
    readonly createdAt: string
    readonly updatedAt: string
    readonly expiredAt?: string
}
export interface MemoryQuery {
    readonly tenantId: string
    readonly userId: string
    readonly query: string
    readonly limit: number
    readonly types?: readonly MemoryType[]
    readonly minConfidence?: number
}

export interface MemoryRepository {
    save(memory: MemoryRecord): Promise<void>
    findById(id: string, tenantId: string, userId: string): Promise<MemoryRecord | null>
    search(query: MemoryQuery): Promise<readonly MemoryRecord[]>
    delete(id: string, tenantId: string, userId: string): Promise<boolean>
}

export interface ExtractedMemoryDraft {
    readonly type: MemoryType
    readonly content: string
    readonly importance: number
    readonly confidence: number
    readonly tags: readonly string[]
}

export interface MemoryExtractor {
    extract(conversation: string): Promise<readonly ExtractedMemoryDraft[]>
}
