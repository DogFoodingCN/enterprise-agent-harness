import type { AgentRole, AgentRoleDefinition } from './types.js'

/** 内置三大标准多 Agent 角色. */
export const BUILTIN_AGENT_ROLES: readonly AgentRoleDefinition[] = [
  {
    id: 'role-research',
    role: 'research',
    description: 'Read-only research and codebase/knowledge investigation agent.',
    capabilities: ['search', 'analysis', 'read'],
    maxConcurrency: 3,
  },
  {
    id: 'role-coding',
    role: 'coding',
    description: 'Scoped implementation and code generation agent.',
    capabilities: ['code', 'refactor', 'test'],
    maxConcurrency: 2,
  },
  {
    id: 'role-review',
    role: 'review',
    description: 'Security, architecture, and quality review agent.',
    capabilities: ['review', 'security', 'audit'],
    maxConcurrency: 2,
  },
]

/** 多 Agent 角色注册表. */
export class AgentRoleRegistry {
  private readonly byId = new Map<string, AgentRoleDefinition>()
  private readonly byRole = new Map<AgentRole, AgentRoleDefinition>()

  constructor(initialRoles: readonly AgentRoleDefinition[] = BUILTIN_AGENT_ROLES) {
    for (const def of initialRoles) {
      this.register(def)
    }
  }

  register(def: AgentRoleDefinition): void {
    if (this.byId.has(def.id)) {
      throw new Error(`AgentRoleDefinition "${def.id}" is already registered`)
    }
    if (!Number.isInteger(def.maxConcurrency) || def.maxConcurrency <= 0) {
      throw new RangeError(`maxConcurrency for "${def.id}" must be a positive integer`)
    }
    this.byId.set(def.id, def)
    this.byRole.set(def.role, def)
  }

  getByRole(role: AgentRole): AgentRoleDefinition | undefined {
    return this.byRole.get(role)
  }

  findByCapability(capability: string): readonly AgentRoleDefinition[] {
    const target = capability.trim().toLowerCase()
    return [...this.byId.values()].filter((def) =>
      def.capabilities.some((c) => c.toLowerCase() === target),
    )
  }

  list(): readonly AgentRoleDefinition[] {
    return [...this.byId.values()]
  }
}
