import { calculateMemoryScore, isMemoryExpired } from '../memory/repository.js'
import type { MemoryQuery, MemoryRecord, MemoryRepository } from '../memory/types.js'

/** 多租户分区索引 + 读写一致性查询缓存. */
export class IndexedCachedMemoryRepository implements MemoryRepository {
  private readonly byId = new Map<string, MemoryRecord>()
  private readonly partitions = new Map<string, Map<string, MemoryRecord>>()
  private readonly queryCache = new Map<string, readonly MemoryRecord[]>()
  private readonly maxCacheEntries: number
  cacheHits = 0
  cacheMisses = 0

  constructor(maxCacheEntries = 512) {
    this.maxCacheEntries = maxCacheEntries
  }

  private partitionKey(tenantId: string, userId: string): string {
    return `${tenantId}::${userId}`
  }

  private invalidatePartitionCache(pKey: string): void {
    const prefix = `${pKey}|`
    for (const key of this.queryCache.keys()) {
      if (key.startsWith(prefix)) {
        this.queryCache.delete(key)
      }
    }
  }

  async save(memory: MemoryRecord): Promise<void> {
    if (!memory.tenantId.trim() || !memory.userId.trim()) {
      throw new Error('MemoryRecord requires non-empty tenantId and userId')
    }
    const frozen = Object.freeze({ ...memory })
    const pKey = this.partitionKey(frozen.tenantId, frozen.userId)
    this.byId.set(frozen.id, frozen)

    let bucket = this.partitions.get(pKey)
    if (!bucket) {
      bucket = new Map<string, MemoryRecord>()
      this.partitions.set(pKey, bucket)
    }
    bucket.set(frozen.id, frozen)
    this.invalidatePartitionCache(pKey)
  }

  async findById(id: string, tenantId: string, userId: string): Promise<MemoryRecord | null> {
    const record = this.byId.get(id)
    if (!record || record.tenantId !== tenantId || record.userId !== userId) {
      return null
    }
    return record
  }

  async search(query: MemoryQuery): Promise<readonly MemoryRecord[]> {
    const pKey = this.partitionKey(query.tenantId, query.userId)
    const typesKey = query.types ? [...query.types].sort().join(',') : '*'
    const cacheKey = `${pKey}|${query.query.trim().toLowerCase()}|${query.limit}|${query.minConfidence ?? 0.6}|${typesKey}`

    const cached = this.queryCache.get(cacheKey)
    if (cached) {
      this.cacheHits += 1
      return cached
    }
    this.cacheMisses += 1

    const bucket = this.partitions.get(pKey)
    if (!bucket || bucket.size === 0) return []

    const nowMs = Date.now()
    const minConfidence = query.minConfidence ?? 0.6
    const keywords = query.query
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter((k) => k.length > 0)

    const matched: MemoryRecord[] = []
    for (const record of bucket.values()) {
      if (isMemoryExpired(record, nowMs) || record.confidence < minConfidence) continue
      if (query.types && query.types.length > 0 && !query.types.includes(record.type)) continue
      if (keywords.length > 0) {
        const haystack = `${record.content} ${record.tags.join(' ')}`.toLowerCase()
        if (!keywords.some((kw) => haystack.includes(kw))) continue
      }
      matched.push(record)
    }

    const result = matched
      .sort((a, b) => calculateMemoryScore(b, nowMs) - calculateMemoryScore(a, nowMs))
      .slice(0, query.limit)

    if (this.queryCache.size >= this.maxCacheEntries) {
      const oldestKey = this.queryCache.keys().next().value
      if (oldestKey !== undefined) this.queryCache.delete(oldestKey)
    }
    this.queryCache.set(cacheKey, result)
    return result
  }

  async delete(id: string, tenantId: string, userId: string): Promise<boolean> {
    const existing = await this.findById(id, tenantId, userId)
    if (!existing) return false
    const pKey = this.partitionKey(tenantId, userId)
    this.byId.delete(id)
    this.partitions.get(pKey)?.delete(id)
    this.invalidatePartitionCache(pKey)
    return true
  }
}
