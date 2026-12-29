# AGENTS.md — Engineering Contract

This repository provides enterprise runtime extensions on top of **DeepSeek Harness** (`@deepseek-ai/cordis` + `@deepseek-ai/dsh-*`).

## Architecture Boundaries
- **Plugins over loop forks**: Attach governance, memory, security, and observability via documented Cordis extension points (`tools/pre-execute`, `ctx.tools.guard`, `tools/result`, `ctx.systemPrompt.context`, `tools/execute`).
- **Depend on Service Definitions**: Extensions depend on `@deepseek-ai/dsh-agent` / `@deepseek-ai/dsh-tools` contracts rather than concrete drivers.
- **Reversible registrations**: Every listener, guard, and context registration must use `ctx.on()` or `ctx.effect()` so plugin disposal leaves zero leaks.
- **Waterfall discipline**: Listeners must call `next()` unless intentionally short-circuiting a policy decision.

## Security Invariants
- **Default-deny**: Unregistered tools and missing `tenantId` are denied by default.
- **Trusted identity only**: Resolve `tenantId` and `userId` from host authentication context, never from LLM tool arguments.
- **Zero secrets in Git or logs**: Redact credentials before emitting audit records, traces, or sandbox output.

## Verification Gates
- Strict ESM (`"type": "module"`, `NodeNext`, explicit `.js` relative extensions) with `strict: true`, `noImplicitAny: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, `verbatimModuleSyntax: true`.
- Run before every commit:
  ```sh
  pnpm run typecheck && pnpm test && pnpm run eval && pnpm run build
  ```
