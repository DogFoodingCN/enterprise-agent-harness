import type {
    PolicyDecision,
    PolicyEngine,
    PolicyRule,
    ToolInvocation,
  } from './types.js'
  
  export const DEFAULT_POLICY_RULES: readonly PolicyRule[] = [
    {
      id: 'rule-allow-file-read',
      toolName: 'file_read',
      action: 'allow',
      description: 'Read-only file inspection is allowed',
    },
    {
      id: 'rule-approve-file-delete',
      toolName: 'file_delete',
      action: 'require_approval',
      description: 'Destructive file deletion requires human approval',
    },
    {
      id: 'rule-approve-shell-exec',
      toolName: 'shell_execute',
      action: 'require_approval',
      description: 'Arbitrary shell execution requires human approval',
    },
    {
      id: 'rule-approve-db-write',
      toolName: 'database_write',
      action: 'require_approval',
      description: 'Database mutation requires human approval',
    },
    {
      id: 'rule-deny-system-shutdown',
      toolName: 'system_shutdown',
      action: 'deny',
      description: 'System shutdown is strictly forbidden',
    },
  ]
  
  export class DefaultPolicyEngine implements PolicyEngine {
    private readonly rulesByTool: ReadonlyMap<string, PolicyRule>
  
    constructor(rules: readonly PolicyRule[] = DEFAULT_POLICY_RULES) {
      this.rulesByTool = new Map(rules.map((rule) => [rule.toolName, rule]))
    }
  
    async evaluate(invocation: ToolInvocation): Promise<PolicyDecision> {
      if (!invocation.tenantId.trim()) {
        return {
          action: 'deny',
          reason: 'Missing tenant identity',
          policyId: 'invariant-tenant-required',
        }
      }
  
      const matched = this.rulesByTool.get(invocation.toolName)
      if (!matched) {
        return {
          action: 'deny',
          reason: `Tool "${invocation.toolName}" is not registered in policy (default-deny)`,
          policyId: 'invariant-default-deny',
        }
      }
  
      return {
        action: matched.action,
        reason: matched.description ?? `Matched policy action: ${matched.action}`,
        policyId: matched.id,
      }
    }
  }
