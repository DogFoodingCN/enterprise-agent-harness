/** 容器沙箱资源与安全隔离配置. */
export interface SandboxConfig {
  readonly image: string
  readonly networkEnabled: boolean
  readonly readOnlyRoot: boolean
  readonly memoryLimitMb: number
  readonly cpuLimit: number
  readonly timeoutMs: number
  readonly workspacePath: string
  readonly user?: string
}

/** 单次沙箱命令执行请求. */
export interface SandboxRequest {
  readonly tenantId: string
  readonly taskId: string
  readonly command: string
  readonly args: readonly string[]
  readonly env?: Readonly<Record<string, string>>
}

/** 沙箱执行结果，stdout/stderr 均已脱敏. */
export interface SandboxResult {
  readonly containerName: string
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly durationMs: number
  readonly timedOut: boolean
}

/** 沙箱执行器抽象接口. */
export interface SandboxExecutor {
  execute(
    request: SandboxRequest,
    config: SandboxConfig,
    signal?: AbortSignal,
  ): Promise<SandboxResult>
}
