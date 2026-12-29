import type { ExtractedMemoryDraft, MemoryExtractor, MemoryType } from "./types.js";

const VALID_TYPES: ReadonlySet<string> = new Set<MemoryType>([
    'profile',
    'fact',
    'experience',
    'task',
])

/** 规则提取器. */
export class RuleMemoryExtractor implements MemoryExtractor {
    async extract(conversation: string): Promise<readonly ExtractedMemoryDraft[]> {
        const results: ExtractedMemoryDraft[] = []
        const patterns: ReadonlyArray<{
            readonly regex: RegExp
            readonly type: MemoryType
            readonly importance: number
        }> = [
            { regex: /我偏好([^。\n]{2,60})/g, type: 'profile', importance: 90 },
            { regex: /项目使用([^。\n]{2,60})/g, type: 'fact', importance: 85 },
            { regex: /后端使用([^。\n]{2,60})/g, type: 'fact', importance: 85 },
            { regex: /后续需要([^。\n]{2,60})/g, type: 'task', importance: 70 },
        ]

        for (const pattern of patterns) {
            for (const match of conversation.matchAll(pattern.regex)) {
                results.push({
                    type: pattern.type,
                    content: match[0].trim(),
                    importance: pattern.importance,
                    confidence: 0.85,
                    tags: [pattern.type],
                })
            }
        }
        return results;
    }
}

export type LlmJsonCompleter = (promt: string) => Promise<string>
/** LLM 结构化 JSON 记忆提取器. */
export class LlmMemoryExtractor implements MemoryExtractor {
    constructor(private readonly completeJson: LlmJsonCompleter) {}
    async extract(conversation: string): Promise<readonly ExtractedMemoryDraft[]> {
        const promt = [
            'Extract durable long-term memories from the conversation as a JSON array.',
            'Each item must have: { "type": "profile"|"fact"|"experience"|"task", "content": string, "importance": 0-100, "confidence": 0-1, "tags": string[] }.',
            'Return [] if nothing is worth remembering long-term.',
            `Conversation:\n${conversation}`,    
        ].join('\n')

        const raw = await this.completeJson(promt)
        let parsed: unknown
        try {
            parsed = JSON.parse(raw)
        } catch {
            return []
        }

        if (!Array.isArray(parsed)) return []

        const drafts: ExtractedMemoryDraft[] = []
        for (const item of parsed) {
            if (typeof item != 'object' || item === null) continue
            const obj = item as Record<string, unknown>
            if (
                typeof obj['type'] === 'string' &&
                VALID_TYPES.has(obj['type']) &&
                typeof obj['content'] === 'string' &&
                obj['content'].trim().length > 0
            ) {
                const importance = typeof obj['importance'] === 'number' ? obj['importance'] : 60
                const confidence = typeof obj['confidence'] === 'number' ? obj['confidence'] : 0.75
                const tags = Array.isArray(obj['tags'])
                    ? obj['tags'].filter((t): t is string => typeof t === 'string' )
                    : []

                drafts.push({
                    type: obj['type'] as MemoryType,
                    content: obj['content'].trim(),
                    importance: Math.max(0, Math.min(100, importance)),
                    confidence: Math.max(0, Math.min(1, confidence)),
                    tags,
                })
            }
        }
        return drafts
    }
}
