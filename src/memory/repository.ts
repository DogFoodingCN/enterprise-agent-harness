import { match } from "assert";
import type { MemoryQuery, MemoryRecord, MemoryRepository } from "./types.js";

export function isMemoryExpired(memory: MemoryRecord, nowMs = Date.now()): boolean {
    if (!memory.expiredAt) return false
    return new Date(memory.expiredAt).getTime() <= nowMs
}

export function calculateMemoryScore(memory: MemoryRecord, nowMs = Date.now()): number {
    if (isMemoryExpired(memory, nowMs)) return 0

    const baseScore = memory.importance * memory.confidence
    if (memory.type === 'profile') {
        return baseScore
    }

    const ageDays = Math.max(0, (nowMs - new Date(memory.createdAt).getTime()) / 86_400_000)
    const decay = Math.exp(-ageDays / 90)
    return baseScore * decay
}

export class InMemoryMemoryRepository implements MemoryRepository {
    private readonly store = new Map<string, MemoryRecord>()
    async save(memory: MemoryRecord): Promise<void> {
        if (!memory.tenantId.trim() || !memory.userId.trim) {
            throw new Error('MemoryRecord requires non-empty tenantId and userId')
        }
        this.store.set(memory.id, Object.freeze({ ...memory }))
    }

    async findById(id: string, tenantId: string, userId: string): Promise<MemoryRecord | null> {
        const record = this.store.get(id)
        if (!record || record.tenantId !== tenantId || record.userId !== userId) {
            return null
        }
        return record
    }

    async search(query: MemoryQuery): Promise<readonly MemoryRecord[]> {
        const nowMs = Date.now()
        const minConfidence = query.minConfidence ?? 0.6
        const keywords = query.query
                            .trim()
                            .toLowerCase()
                            .split(/\s+/)
                            .filter((k) => k.length > 0)

        const mateched: MemoryRecord[] = []
        for (const record of this.store.values()) {
            if (record.tenantId !== query.tenantId || record.userId !== query.userId) continue
            if (isMemoryExpired(record, nowMs) || record.confidence < minConfidence) continue
            if (query.types && query.types.length > 0 && !query.types.includes(record.type)) continue
            if (keywords.length > 0) {
                const haystack = `${record.content} ${record.tags.join(' ')}`.toLowerCase()
                const hit = keywords.some((kw) => haystack.includes(kw))
                if (!hit) continue
            }
            mateched.push(record)
        }

        return mateched
            .sort((a, b) => calculateMemoryScore(b, nowMs) - calculateMemoryScore(a, nowMs))
            .slice(0, query.limit)
    }

    async delete(id: string, tenantId: string, userId: string): Promise<boolean> {
        const existing = await this.findById(id, tenantId, userId)
        if (!existing) return false
        return this.store.delete(id)
    }
}
