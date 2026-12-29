export const HARNESS_EXTENSION_VERSION = '0.1.0'

export type {
    AuditRecord,
    AuditSink,
    PolicyAction,
    PolicyDecision,
    PolicyEngine,
    PolicyRule,
    ToolInvocation
} from './governance/types.js'
export { DEFAULT_POLICY_RULES, DefaultPolicyEngine } from './governance/policy-engine.js'
export { ConsoleAuditSink, InMemoryAuditSink, createAuditRecord } from './governance/audit-sink.js'
export {
    EnterpriseGovernanceService,
    type GovernancePluginConfig,
} from './plugins/governance-plugin.js'

export * as PermissionGatePlugin from './plugins/permission-gate.js'
export type { PermissionGateConfig, TrustedIdentity } from './plugins/permission-gate.js'

export * as SecurityGuardPlugin from './plugins/security-guard.js'
export type { SecurityGuardConfig } from './plugins/security-guard.js'

export * as ApprovalAdapterPlugin from './plugins/approval-adapter.js'
export type { ApprovalAdapterConfig, ApprovalDecider } from './plugins/approval-adapter.js'

export * as AuditPlugin from './plugins/audit-plugin.js'
export {
    InMemoryToolResultAuditSink,
    redactSecrets,
    type AuditPluginConfig,
    type ToolResultAuditRecord,
    type ToolResultAuditSink
} from './plugins/audit-plugin.js'

export type {
    ContextItem,
    ContextPlanResult,
    ContextSource,
    TokenBudgetConfig,
  } from './context/types.js'
  export {
    ContextBudgetExceededError,
    ContextBudgetPlanner,
    estimateTokensHeuristic,
  } from './context/budget-planner.js'
  
  export type {
    ExtractedMemoryDraft,
    MemoryExtractor,
    MemoryQuery,
    MemoryRecord,
    MemoryRepository,
    MemoryType,
  } from './memory/types.js'
  export {
    InMemoryMemoryRepository,
    calculateMemoryScore,
    isMemoryExpired,
  } from './memory/repository.js'
  export {
    LlmMemoryExtractor,
    RuleMemoryExtractor,
    type LlmJsonCompleter,
  } from './memory/extractor.js'
  export { MemoryService, type RememberInput } from './memory/service.js'
  export { MemoryContextCache } from './memory/context-cache.js'
  export {
    EnterpriseMemoryService,
    type EnterpriseMemoryPluginConfig,
    type PrefetchMemoryInput,
  } from './plugins/memory-context-plugin.js'
export type {
  McpGovernanceOptions,
  McpServerConfig,
  McpToolDescriptor,
  McpTransportClient,
  McpTransportKind,
  SecretProvider,
} from './mcp/types.js'
export {
  McpGovernanceBridge,
  McpGovernanceError,
  truncateUtf8ByBytes,
} from './mcp/governance.js'
export { InternalBusinessMcpClient } from './mcp/business-adapter.js'

export type { GovernedSkill, SkillManifest } from './skills/types.js'
export {
  SkillSecurityError,
  assertSafeResourcePath,
  validateSkillStatic,
  validateSkillToolPermissions,
} from './skills/validator.js'
export {
  BUILTIN_ENTERPRISE_SKILLS,
  EnterpriseSkillService,
  type EnterpriseSkillPluginConfig,
} from './skills/registry-plugin.js'

export type {
  AgentExecutionContext,
  AgentRole,
  AgentRoleDefinition,
  AgentTaskRunner,
  CheckpointStore,
  TaskState,
  TaskStatus,
  WorkflowCheckpoint,
  WorkflowDefinition,
  WorkflowTask,
} from './orchestration/types.js'
export { AgentRoleRegistry, BUILTIN_AGENT_ROLES } from './orchestration/role-registry.js'
export { DagValidationError, validateWorkflowDag } from './orchestration/dag-validator.js'
export { FileCheckpointStore, InMemoryCheckpointStore } from './orchestration/checkpoint-store.js'
export {
  DagWorkflowScheduler,
  RetryableTaskError,
  type DagSchedulerOptions,
} from './orchestration/scheduler.js'

export type {
  SandboxConfig,
  SandboxExecutor,
  SandboxRequest,
  SandboxResult,
} from './security/types.js'
export {
  CommandPolicy,
  SecurityPolicyError,
  assertPathWithinWorkspace,
} from './security/command-policy.js'
export {
  DockerSandboxExecutor,
  buildDockerRunArgv,
  defaultSpawnRunner,
  type ProcessRunOutcome,
  type ProcessRunner,
} from './security/docker-sandbox.js'

export type {
  MetricsSink,
  ModelPricing,
  SpanRecord,
  TokenCostEstimate,
  TokenUsageSample,
  TraceContext,
} from './observability/types.js'
export {
  CostCalculator,
  DEFAULT_MODEL_PRICING,
  EnterpriseTracer,
  InMemoryMetricsSink,
} from './observability/tracer.js'
export {
  EnterpriseObservabilityService,
  type ObservabilityPluginConfig,
} from './observability/observability-plugin.js'

export {
  EnterpriseAgentGateway,
  type AuthPrincipal,
  type GatewayOptions,
  type GatewayTaskRecord,
} from './server/gateway.js'
export {
  EnterpriseAgentClient,
  type EnterpriseClientConfig,
  type TaskDetailResponse,
} from './sdk/client.js'

export { IndexedCachedMemoryRepository } from './optimization/cached-memory-repository.js'
export {
  pruneToolOutput,
  type PruneToolOutputOptions,
  type PrunedToolOutput,
} from './optimization/context-pruner.js'
