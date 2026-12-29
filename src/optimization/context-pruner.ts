import { estimateTokensHeuristic } from '../context/budget-planner.js'

export interface PruneToolOutputOptions {
  readonly maxChars?: number
  readonly headRatio?: number
}

export interface PrunedToolOutput {
  readonly text: string
  readonly tokensBefore: number
  readonly tokensAfter: number
  readonly savedTokens: number
  readonly pruned: boolean
}

/** 超长工具输出连续行去重 + 头尾保留结构化裁剪. */
export function pruneToolOutput(
  rawText: string,
  options: PruneToolOutputOptions = {},
): PrunedToolOutput {
  const maxChars = options.maxChars ?? 1600
  const headRatio = options.headRatio ?? 0.5
  const tokensBefore = estimateTokensHeuristic(rawText)

  const lines = rawText.split('\n')
  const deduped: string[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    let count = 1
    while (i + count < lines.length && lines[i + count] === line) {
      count += 1
    }
    deduped.push(count > 1 ? `${line} [repeated ${count}x]` : line)
    i += count
  }

  let result = deduped.join('\n')
  let pruned = result.length < rawText.length

  if (result.length > maxChars) {
    const headBudget = Math.floor(maxChars * headRatio)
    const tailBudget = Math.max(0, maxChars - headBudget)
    const omitted = result.length - headBudget - tailBudget
    const marker = `\n...[pruned ${omitted} chars to fit token budget]...\n`
    result = `${result.slice(0, headBudget)}${marker}${result.slice(result.length - tailBudget)}`
    pruned = true
  }

  const tokensAfter = estimateTokensHeuristic(result)
  return {
    text: result,
    tokensBefore,
    tokensAfter,
    savedTokens: Math.max(0, tokensBefore - tokensAfter),
    pruned,
  }
}
