/** 会话级记忆上下文缓存. */
export class MemoryContextCache {
    private readonly cache = new Map<string, string>()
    
    set(sessionId: string, formattedMemory: string): void {
        if (!formattedMemory) {
            this.cache.delete(sessionId)
            return
        }
        this.cache.set(sessionId, formattedMemory)
    }

    get(sessionId: string): string {
        return this.cache.get(sessionId) ?? ''
    }

    delete(sessionId: string): void {
        this.cache.delete(sessionId)
    }

    clear(): void {
        this.cache.clear()
    }

    get size(): number {
        return this.cache.size
    }
}
