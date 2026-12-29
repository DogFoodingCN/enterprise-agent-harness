import { realpathSync } from 'node:fs'
import path from 'node:path'

/** 安全策略拦截异常. */
export class SecurityPolicyError extends Error {
  readonly code:
    | 'COMMAND_NOT_ALLOWED'
    | 'SHELL_INJECTION_DETECTED'
    | 'PATH_OUTSIDE_WORKSPACE'
    | 'SYMLINK_ESCAPE'

  constructor(code: SecurityPolicyError['code'], message: string) {
    super(message)
    this.name = 'SecurityPolicyError'
    this.code = code
  }
}

const DEFAULT_ALLOWED_COMMANDS: readonly string[] = [
  'node',
  'tsx',
  'cat',
  'ls',
  'grep',
  'rg',
  'git',
  'echo',
]

const SHELL_METACHAR_REGEX = /[;&|`$<>]/

/** 命令白名单与参数注入防御策略. */
export class CommandPolicy {
  private readonly allowed: ReadonlySet<string>

  constructor(allowedCommands: readonly string[] = DEFAULT_ALLOWED_COMMANDS) {
    this.allowed = new Set(allowedCommands)
  }

  /** 校验命令与参数是否符合安全白名单，不合规则抛出 SecurityPolicyError */
  assertAllowed(command: string, args: readonly string[]): void {
    const baseCmd = path.basename(command.trim())
    if (!baseCmd || !this.allowed.has(baseCmd)) {
      throw new SecurityPolicyError(
        'COMMAND_NOT_ALLOWED',
        `Command "${command}" is not in sandbox allowlist`,
      )
    }

    for (const arg of args) {
      if (SHELL_METACHAR_REGEX.test(arg) || arg.includes('\n') || arg.includes('\r')) {
        throw new SecurityPolicyError(
          'SHELL_INJECTION_DETECTED',
          `Argument contains forbidden shell metacharacters: "${arg}"`,
        )
      }
    }
  }
}

/** 工作区路径边界与符号链接逃逸防线. */
export function assertPathWithinWorkspace(
  workspaceRoot: string,
  targetPath: string,
  options: { readonly checkSymlink?: boolean } = {},
): string {
  const resolvedRoot = path.resolve(workspaceRoot)
  const resolvedTarget = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(resolvedRoot, targetPath)

  const rel = path.relative(resolvedRoot, resolvedTarget)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new SecurityPolicyError(
      'PATH_OUTSIDE_WORKSPACE',
      `Target path "${targetPath}" escapes workspace "${resolvedRoot}"`,
    )
  }

  if (options.checkSymlink !== false) {
    try {
      const realRoot = realpathSync(resolvedRoot)
      const realTarget = realpathSync(resolvedTarget)
      const realRel = path.relative(realRoot, realTarget)
      if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
        throw new SecurityPolicyError(
          'SYMLINK_ESCAPE',
          `Symlink "${targetPath}" resolves outside workspace "${realRoot}"`,
        )
      }
    } catch (error: unknown) {
      if (error instanceof SecurityPolicyError) throw error
    }
  }

  return resolvedTarget
}
