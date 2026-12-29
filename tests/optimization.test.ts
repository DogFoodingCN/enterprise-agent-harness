import { describe, expect, it } from 'vitest'
import {
  IndexedCachedMemoryRepository,
  MemoryService,
  pruneToolOutput,
} from '../src/index.js'

describe('Performance Optimizations', () => {
  it('O1: serves repeated multi-tenant queries from cache and invalidates on write', async () => {
    const repo = new IndexedCachedMemoryRepository()
    const svc = new MemoryService(repo)

    await svc.remember({
      tenantId: 'tenant-1',
      userId: 'u1',
      sessionId: 's1',
      type: 'fact',
      content: 'Backend uses PostgreSQL 16',
      importance: 90,
      confidence: 0.95,
    })

    const first = await svc.recall({ tenantId: 'tenant-1', userId: 'u1', query: 'PostgreSQL' })
    const second = await svc.recall({ tenantId: 'tenant-1', userId: 'u1', query: 'PostgreSQL' })
    expect(first).toHaveLength(1)
    expect(second).toHaveLength(1)
    expect(repo.cacheMisses).toBe(1)
    expect(repo.cacheHits).toBe(1)

    await svc.remember({
      tenantId: 'tenant-1',
      userId: 'u1',
      sessionId: 's2',
      type: 'fact',
      content: 'PostgreSQL uses GIN index',
      importance: 85,
      confidence: 0.9,
    })
    const third = await svc.recall({ tenantId: 'tenant-1', userId: 'u1', query: 'PostgreSQL' })
    expect(third).toHaveLength(2)
    expect(repo.cacheMisses).toBe(2)

    expect(await svc.recall({ tenantId: 'tenant-2', userId: 'u1', query: 'PostgreSQL' })).toEqual([])
  })

  it('O2: deduplicates noisy logs and preserves head/tail while cutting tokens', () => {
    const noisyLog = [
      'HEAD: build started for enterprise-agent-harness',
      ...Array.from({ length: 120 }, () => 'WARN: retrying transient socket connect...'),
      ...Array.from({ length: 60 }, (_, idx) => `INFO: compiled module_${idx}.ts with verbose metadata payload`),
      'TAIL: FATAL Error at src/server/gateway.ts:42',
    ].join('\n')

    const pruned = pruneToolOutput(noisyLog, { maxChars: 600 })
    expect(pruned.pruned).toBe(true)
    expect(pruned.savedTokens).toBeGreaterThan(1000)
    expect(pruned.text).toContain('HEAD: build started')
    expect(pruned.text).toContain('[repeated 120x]')
    expect(pruned.text).toContain('TAIL: FATAL Error')
  })
})
