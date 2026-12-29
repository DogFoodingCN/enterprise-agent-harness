import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { redactSecrets } from '../plugins/audit-plugin.js'
import { CommandPolicy } from './command-policy.js'
import type { SandboxConfig, SandboxExecutor, SandboxRequest, SandboxResult } from './types.js'

/** 底层子进程执行结果. */
export interface ProcessRunOutcome {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
}

/** 可注入的受控进程启动器接口. */
export type ProcessRunner = (
  binary: string,
  argv: readonly string[],
  signal: AbortSignal,
) => Promise<ProcessRunOutcome>

/** 生产默认子进程执行器（shell: false 避免二次 Shell 解析注入） */
export const defaultSpawnRunner: ProcessRunner = (binary, argv, signal) =>
  new Promise((resolve, reject) => {
    const child = spawn(binary, [...argv], { shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let timedOut = false

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })

    const onAbort = () => {
      timedOut = true
      child.kill('SIGKILL')
    }
    if (signal.aborted) {
      onAbort()
    } else {
      signal.addEventListener('abort', onAbort, { once: true })
    }

    child.on('error', (err) => {
      signal.removeEventListener('abort', onAbort)
      reject(err)
    })

    child.on('close', (code) => {
      signal.removeEventListener('abort', onAbort)
      resolve({
        exitCode: code ?? (timedOut ? 137 : 1),
        stdout,
        stderr,
        timedOut,
      })
    })
  })

/** 构造遵循纵深防御最佳实践的 docker run 参数数组. */
export function buildDockerRunArgv(
  containerName: string,
  request: SandboxRequest,
  config: SandboxConfig,
): string[] {
  const argv: string[] = [
    'run',
    '--rm',
    '--name',
    containerName,
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--pids-limit=64',
    '--user',
    config.user ?? '65532:65532',
    '--memory',
    `${config.memoryLimitMb}m`,
    '--cpus',
    String(config.cpuLimit),
    '-w',
    '/workspace',
    '-v',
    `${path.resolve(config.workspacePath)}:/workspace:rw`,
  ]

  if (!config.networkEnabled) {
    argv.push('--network=none')
  }
  if (config.readOnlyRoot) {
    argv.push('--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m')
  }

  for (const [k, v] of Object.entries(request.env ?? {})) {
    argv.push('-e', `${k}=${v}`)
  }

  argv.push(config.image, request.command, ...request.args)
  return argv
}

/** 企业级 Docker 隔离沙箱执行器. */
export class DockerSandboxExecutor implements SandboxExecutor {
  private readonly commandPolicy: CommandPolicy
  private readonly runProcess: ProcessRunner

  constructor(options: {
    readonly commandPolicy?: CommandPolicy
    readonly runProcess?: ProcessRunner
  } = {}) {
    this.commandPolicy = options.commandPolicy ?? new CommandPolicy()
    this.runProcess = options.runProcess ?? defaultSpawnRunner
  }

  async execute(
    request: SandboxRequest,
    config: SandboxConfig,
    parentSignal?: AbortSignal,
  ): Promise<SandboxResult> {
    this.commandPolicy.assertAllowed(request.command, request.args)

    const containerName = `dsh-sbx-${request.tenantId.replace(/[^a-zA-Z0-9]/g, '')}-${randomUUID().slice(0, 8)}`
    const argv = buildDockerRunArgv(containerName, request, config)

    const timeoutSignal = AbortSignal.timeout(config.timeoutMs)
    const combinedSignal = parentSignal
      ? AbortSignal.any([parentSignal, timeoutSignal])
      : timeoutSignal

    const startMs = Date.now()
    try {
      const outcome = await this.runProcess('docker', argv, combinedSignal)
      if (outcome.timedOut || combinedSignal.aborted) {
        await this.forceRemoveContainer(containerName)
      }
      return {
        containerName,
        exitCode: outcome.exitCode,
        stdout: redactSecrets(outcome.stdout),
        stderr: redactSecrets(outcome.stderr),
        durationMs: Date.now() - startMs,
        timedOut: outcome.timedOut || combinedSignal.aborted,
      }
    } catch (error: unknown) {
      await this.forceRemoveContainer(containerName)
      throw error
    }
  }

  /** 强制清理可能残留的容器（忽略容器已自动退出导致的报错） */
  private async forceRemoveContainer(containerName: string): Promise<void> {
    try {
      await this.runProcess('docker', ['rm', '-f', containerName], AbortSignal.timeout(3_000))
    } catch {
    }
  }
}
