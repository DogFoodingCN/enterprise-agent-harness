import { writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  CostCalculator,
  InMemoryMemoryRepository,
  IndexedCachedMemoryRepository,
  MemoryService,
  pruneToolOutput,
} from '../src/index.js'

async function runBenchmark(): Promise<void> {
  const baselineRepo = new InMemoryMemoryRepository()
  const optimizedRepo = new IndexedCachedMemoryRepository()
  const baselineSvc = new MemoryService(baselineRepo)
  const optimizedSvc = new MemoryService(optimizedRepo)

  const totalTenants = 50
  const perTenant = 100
  for (let t = 0; t < totalTenants; t++) {
    for (let i = 0; i < perTenant; i++) {
      const payload = {
        tenantId: `tenant-${t}`,
        userId: 'user-1',
        sessionId: `sess-${i}`,
        type: 'fact' as const,
        content: `Tenant ${t} service-${i} uses PostgreSQL and Redis cluster node-${i % 5}`,
        importance: 50 + (i % 50),
        confidence: 0.9,
      }
      await baselineSvc.remember(payload)
      await optimizedSvc.remember(payload)
    }
  }

  const iterations = 200
  const baseLatencies: number[] = []
  const optLatencies: number[] = []

  for (let i = 0; i < iterations; i++) {
    const q = { tenantId: `tenant-${i % 10}`, userId: 'user-1', query: 'PostgreSQL Redis', limit: 5 }
    const s1 = performance.now()
    await baselineSvc.recall(q)
    baseLatencies.push(performance.now() - s1)

    const s2 = performance.now()
    await optimizedSvc.recall(q)
    optLatencies.push(performance.now() - s2)
  }

  const p95 = (arr: number[]) => {
    const sorted = [...arr].sort((a, b) => a - b)
    return Number((sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)] ?? 0).toFixed(3))
  }
  const avg = (arr: number[]) => Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(3))

  const memBaseP95 = p95(baseLatencies)
  const memOptP95 = p95(optLatencies)
  const memSpeedup = memOptP95 > 0 ? Number((memBaseP95 / memOptP95).toFixed(1)) : 0

  const noisyToolOutput = [
    'HEAD: vitest integration suite report',
    ...Array.from({ length: 200 }, () => 'WARN: transient MCP reconnect attempt backoff=200ms'),
    ...Array.from({ length: 120 }, (_, i) => `DEBUG: loaded plugin chunk #${i} payload=0123456789abcdef0123456789abcdef`),
    'TAIL: FAIL tests/sample.test.ts: expected 200 received 500',
  ].join('\n')

  const pruned = pruneToolOutput(noisyToolOutput, { maxChars: 1200 })
  const calculator = new CostCalculator()
  const costBefore = calculator.estimate({
    model: 'deepseek-chat',
    uncachedInputTokens: pruned.tokensBefore * 1000,
    cachedInputTokens: 0,
    outputTokens: 0,
  }).estimatedCostUsd
  const costAfter = calculator.estimate({
    model: 'deepseek-chat',
    uncachedInputTokens: pruned.tokensAfter * 1000,
    cachedInputTokens: 0,
    outputTokens: 0,
  }).estimatedCostUsd

  const tokenReductionPct = Number(((pruned.savedTokens / Math.max(1, pruned.tokensBefore)) * 100).toFixed(1))

  const report = {
    generatedAt: new Date().toISOString(),
    optimization1_memoryRetrieval: {
      datasetSize: totalTenants * perTenant,
      queries: iterations,
      baselineAvgMs: avg(baseLatencies),
      baselineP95Ms: memBaseP95,
      optimizedAvgMs: avg(optLatencies),
      optimizedP95Ms: memOptP95,
      p95SpeedupFactor: memSpeedup,
      cacheHits: optimizedRepo.cacheHits,
      cacheMisses: optimizedRepo.cacheMisses,
    },
    optimization2_toolOutputPruning: {
      rawChars: noisyToolOutput.length,
      prunedChars: pruned.text.length,
      tokensBefore: pruned.tokensBefore,
      tokensAfter: pruned.tokensAfter,
      tokenReductionPct,
      estimatedUsdPer1kCallsBefore: costBefore,
      estimatedUsdPer1kCallsAfter: costAfter,
    },
  }

  const outPath = path.resolve('evaluation/optimization-report.json')
  writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
  console.info(JSON.stringify(report, null, 2))
}

await runBenchmark()
