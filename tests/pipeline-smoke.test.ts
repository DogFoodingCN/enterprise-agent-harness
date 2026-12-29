import { Context } from "@deepseek-ai/cordis"
import { brandString } from '@deepseek-ai/dsh-brand'
import { ToolCallId } from "@deepseek-ai/dsh-llm"
import PersistedSessionDataService from "@deepseek-ai/dsh-session-data-persisted"
import SessionProjectionRegistry from "@deepseek-ai/dsh-session-projection"
import SystemPrompt from "@deepseek-ai/dsh-system-prompt"
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime, { defineTool } from "@deepseek-ai/dsh-tools"
import { describe, expect, it } from 'vitest'

async function mountMinimalToolStack(): Promise<Context> {
    const ctx = new Context()
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    return ctx
}

describe('Official dsh-tools Pipeline Smoke', () => {
    it('register a real tool and executes it through ToolExecutionPipeline', async () => {
        const ctx = await mountMinimalToolStack()
        
        const disposeTool = ctx.tools.register(
            defineTool({
                name: 'file_read',
                description: 'Read a file content from governance verification.',
                parameters: {
                    path: {
                        type: 'string',
                        required: true,
                        description: 'Target file path',
                    },
                },
                output: {
                    schema: { type: 'string' },
                    render: (_args, value) => [{ type: 'text', text: value}],
                },
                async execute(args) {
                    return `CONTENT_OF:${args.path}`
                }
            })
        )
        const result = await executeToolFixture(ctx, {
             signal: new AbortController().signal,
             callId: brandString<ToolCallId>('call-smoke-001'),
             name: 'file_read',
             arguments: { path: '/workspace/README.md' },
        })

        expect(result.isError).toBe(false)
        expect(result.content).toEqual([{ type: 'text', text: 'CONTENT_OF:/workspace/README.md'}])

        disposeTool()
        await ctx.fiber.dispose()
    })

})
