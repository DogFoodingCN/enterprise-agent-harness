# Enterprise Agent Harness

Enterprise-grade AI Agent Runtime extensions built on top of [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`@deepseek-ai/cordis` + `@deepseek-ai/dsh-*`).

Designed around **zero-fork plugin extensibility**: reuses upstream `ToolRuntime`, `SystemPrompt`, `TokenMeter`, `Compaction`, `Approval`, `MCP`, `Skills`, `Subagent`, and `Sandbox` seams while layering multi-tenant governance, cross-session memory, DAG orchestration with checkpoint recovery, hardened container sandboxing, observability, and a standardized TypeScript SDK.

## Architecture

```text
Clients (EnterpriseAgentClient SDK / HTTP+SSE Gateway)
  ├── Trusted Auth (x-api-key -> tenantId) + Idempotency-Key + /health /ready
  ├── Multi-Agent DAG Scheduler (RoleRegistry + 3-Color Cycle Check + Checkpoint Recovery)
  ├── DeepSeek Harness Cordis Kernel (@deepseek-ai/cordis)
  │     ├── Tool Pipeline Governance (pre-execute -> approval -> guard -> redacted result audit)
  │     ├── Context & Multi-Tenant Memory (BudgetPlanner + MemoryService + SystemPrompt Context Cache)
  │     ├── MCP & Skills Governance (Allowlist + SecretProvider + Business Adapter + Path/Permission Checks)
  │     ├── Hardened Docker Sandbox (CommandPolicy + Symlink Check + --network=none + --read-only)
  │     └── Observability (TraceContext Propagation + High-Cardinality Guard + Token CostCalculator)
  └── Offline Evaluation & Benchmarks (30 JSONL Regression Cases + Optimization Benchmarks)
```

## Modules

- `src/governance/` & `src/plugins/` — Default-deny policy engine, `tools/pre-execute` gate, monotonic `ctx.tools.guard`, `approval/request` adapter, and secret-redacting `tools/result` audit plugin.
- `src/context/` & `src/memory/` — Priority-based `ContextBudgetPlanner`, multi-tenant `MemoryService` (rule + LLM extractors, PostgreSQL schema, type-aware decay), and `EnterpriseMemoryService` (`ctx.systemPrompt.context` with `interpolate: false`).
- `src/mcp/` & `src/skills/` — `McpGovernanceBridge` (server/tool allowlist, `SecretProvider`, UTF-8 byte truncation), internal business adapter, and `EnterpriseSkillService` (manifest/path-traversal checks, `requiredTools` preflight).
- `src/orchestration/` — `AgentRoleRegistry`, 3-color DFS DAG validator, `DagWorkflowScheduler` (global/role concurrency caps, idempotency-guarded retry, `AbortSignal` cancellation propagation), and `CheckpointStore`.
- `src/security/` & `src/observability/` — `CommandPolicy`, symlink-safe workspace path guard, hardened `DockerSandboxExecutor`, `EnterpriseTracer`, high-cardinality-guarded `MetricsSink`, and `CostCalculator`.
- `src/optimization/` — Multi-tenant partitioned `IndexedCachedMemoryRepository` and structured head/tail `pruneToolOutput`.
- `src/server/` & `src/sdk/` — Thin `node:http` HTTP/SSE gateway and `EnterpriseAgentClient` TypeScript SDK.

## Quick Start

```sh
pnpm install
pnpm run typecheck
pnpm test
pnpm run eval
pnpm run bench:opt
pnpm run build
```

### Run Gateway Locally

```sh
pnpm run start:gateway
# In another terminal:
bash scripts/smoke-test.sh
```

### Docker Compose Deployment

```sh
cp deploy/.env.example deploy/.env
docker compose -f deploy/docker-compose.yml up --build
```

## License

[MIT](LICENSE)
