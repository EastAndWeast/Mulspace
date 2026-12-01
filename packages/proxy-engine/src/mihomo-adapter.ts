import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import { basename, join } from 'node:path'
import type { ProxyNode } from '@wb/contracts'
import { generateMihomoConfig, type WorkspaceListenerMapping } from './config-generator.js'
import { findFreePort } from './port-allocator.js'

export async function resolveMihomoBinary(candidates: Array<string | undefined>): Promise<string | null> {
  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      await access(candidate, fsConstants.X_OK)
      return candidate
    } catch {
      // Try next candidate
    }
  }

  // Search PATH
  const exeName = process.platform === 'win32' ? 'mihomo.exe' : 'mihomo'
  const pathDirs = (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':').filter(Boolean)
  for (const dir of pathDirs) {
    const full = join(dir, exeName)
    try {
      await access(full, fsConstants.X_OK)
      return full
    } catch {
      // Continue
    }
  }
  return null
}

export interface MihomoCoreStatusEvent {
  running: boolean
  restarting?: boolean
  error?: string
}

export interface MihomoCoreAdapterOptions {
  onStatusChange?: (event: MihomoCoreStatusEvent) => void
  spawnFn?: typeof spawn
  restartBackoffMs?: number[]
  maxRestartAttempts?: number
  healthyResetMs?: number
}

const DEFAULT_RESTART_BACKOFF_MS = [1000, 2000, 4000, 8000, 15000]
const DEFAULT_MAX_RESTART_ATTEMPTS = 5
const DEFAULT_HEALTHY_RESET_MS = 15_000

export class MihomoCoreAdapter {
  private process: ChildProcess | null = null
  private controllerPort: number | null = null
  private readonly controllerSecret = randomUUID().replace(/-/g, '')
  private binaryPath: string | null = null
  private lastError: string | undefined
  private intentionalStop = false
  private hasActiveMappings = false
  private lastConfigPath: string | null = null
  private lastYamlText: string | null = null
  private restartAttempt = 0
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private healthyTimer: ReturnType<typeof setTimeout> | null = null
  private readonly spawnFn: typeof spawn
  private readonly restartBackoffMs: number[]
  private readonly maxRestartAttempts: number
  private readonly healthyResetMs: number
  private readonly onStatusChange?: (event: MihomoCoreStatusEvent) => void

  constructor(
    private readonly runtimeDir: string,
    options: MihomoCoreAdapterOptions = {},
  ) {
    this.onStatusChange = options.onStatusChange
    this.spawnFn = options.spawnFn ?? spawn
    this.restartBackoffMs = options.restartBackoffMs?.length
      ? options.restartBackoffMs
      : DEFAULT_RESTART_BACKOFF_MS
    this.maxRestartAttempts = options.maxRestartAttempts ?? DEFAULT_MAX_RESTART_ATTEMPTS
    this.healthyResetMs = options.healthyResetMs ?? DEFAULT_HEALTHY_RESET_MS
  }

  async findBinary(customPath?: string, resourcesPath?: string): Promise<string | null> {
    if (customPath && !/^(mihomo|clash-meta|clash)(\.exe)?$/i.test(basename(customPath.trim()))) {
      throw new Error('自定义代理内核可执行文件名不合法，仅允许 mihomo / clash-meta / clash')
    }
    const exeName = process.platform === 'win32' ? 'mihomo.exe' : 'mihomo'
    const platformTag = `${process.platform}-${process.arch}`
    this.binaryPath = await resolveMihomoBinary([
      customPath,
      resourcesPath ? join(resourcesPath, 'bin', exeName) : undefined,
      resourcesPath ? join(resourcesPath, 'bin', platformTag, exeName) : undefined,
      join(process.cwd(), 'resources', 'bin', exeName),
      join(process.cwd(), 'resources', 'bin', platformTag, exeName),
    ])
    return this.binaryPath
  }

  getStatusSnapshot() {
    return {
      binaryFound: this.binaryPath !== null,
      binaryPath: this.binaryPath,
      running: this.process !== null && !this.process.killed,
      controllerUrl: this.controllerPort ? `http://127.0.0.1:${this.controllerPort}` : null,
      lastError: this.lastError,
    }
  }

  private clearTimers(): void {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    if (this.healthyTimer) {
      clearTimeout(this.healthyTimer)
      this.healthyTimer = null
    }
  }

  private scheduleHealthyReset(): void {
    if (this.healthyTimer) {
      clearTimeout(this.healthyTimer)
    }
    this.healthyTimer = setTimeout(() => {
      this.healthyTimer = null
      if (this.process && !this.process.killed) {
        this.restartAttempt = 0
      }
    }, this.healthyResetMs)
  }

  private scheduleRestart(): void {
    if (this.intentionalStop || !this.hasActiveMappings || !this.binaryPath || !this.lastConfigPath) {
      return
    }
    if (this.restartTimer) return
    const attempt = this.restartAttempt
    if (attempt >= this.maxRestartAttempts) {
      this.onStatusChange?.({
        running: false,
        restarting: false,
        error: this.lastError ?? 'mihomo 代理内核多次异常退出，已停止自动重启',
      })
      return
    }
    this.restartAttempt += 1
    const delayMs = this.restartBackoffMs[Math.min(attempt, this.restartBackoffMs.length - 1)] ?? 1000
    this.onStatusChange?.({
      running: false,
      restarting: true,
      error: this.lastError,
    })
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      if (this.intentionalStop || !this.hasActiveMappings || !this.binaryPath || !this.lastConfigPath) {
        return
      }
      this.spawnCore(this.binaryPath, this.lastConfigPath)
      if (this.process) {
        this.lastError = undefined
        this.onStatusChange?.({ running: true })
      }
    }, delayMs)
  }

  private spawnCore(bin: string, configPath: string): void {
    this.intentionalStop = false
    const child = this.spawnFn(bin, ['-d', this.runtimeDir, '-f', configPath], {
      detached: false,
      stdio: 'ignore',
    })
    this.process = child
    this.scheduleHealthyReset()

    const handleFailure = (reason: string): void => {
      if (this.process !== child) return
      if (this.healthyTimer) {
        clearTimeout(this.healthyTimer)
        this.healthyTimer = null
      }
      this.process = null
      if (this.intentionalStop || !this.hasActiveMappings) return
      this.lastError = reason
      this.scheduleRestart()
    }

    child.on('error', (err) => {
      handleFailure(`mihomo 代理内核启动或运行失败: ${err.message}`)
    })
    child.on('exit', (code, signal) => {
      const detail = signal ? `signal=${signal}` : `code=${code ?? 'unknown'}`
      handleFailure(`mihomo 代理内核异常退出 (${detail})`)
    })
  }

  private stopProcessOnly(): void {
    this.intentionalStop = true
    this.clearTimers()
    if (this.process) {
      const proc = this.process
      this.process = null
      if (!proc.killed) {
        proc.kill()
      }
    }
  }

  async applyConfig(
    nodes: ProxyNode[],
    workspaceMappings: WorkspaceListenerMapping[],
    customBinaryPath?: string,
    resourcesPath?: string,
  ): Promise<void> {
    if (workspaceMappings.length === 0) {
      this.hasActiveMappings = false
      await this.stop()
      return
    }

    this.hasActiveMappings = true
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }

    const prevBin = this.binaryPath
    const bin = await this.findBinary(customBinaryPath, resourcesPath)
    await mkdir(this.runtimeDir, { recursive: true, mode: 0o700 })

    if (!this.controllerPort) {
      this.controllerPort = await findFreePort(19100, 19499, new Set())
    }

    const yamlText = generateMihomoConfig({
      nodes,
      workspaceMappings,
      controllerPort: this.controllerPort,
      controllerSecret: this.controllerSecret,
    })

    const configPath = join(this.runtimeDir, 'mihomo.yaml')
    this.lastConfigPath = configPath
    await writeFile(configPath, yamlText, { encoding: 'utf8', mode: 0o600 })
    await chmod(configPath, 0o600).catch(() => undefined)

    if (!bin) {
      this.lastYamlText = null
      this.stopProcessOnly()
      this.lastError =
        '未检测到 mihomo 内核可执行文件：已阻断托管节点工作区网络以防直连泄露，请将 mihomo 放入 resources/bin 或在代理设置中指定内核路径。'
      return
    }

    this.lastError = undefined
    this.restartAttempt = 0
    if (this.process && !this.process.killed && prevBin === bin && this.lastYamlText === yamlText) {
      return
    }
    this.lastYamlText = yamlText
    if (this.process && !this.process.killed) {
      // Reload config via External Controller REST API
      try {
        const res = await fetch(`http://127.0.0.1:${this.controllerPort}/configs?force=true`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.controllerSecret}`,
          },
          body: JSON.stringify({ path: configPath }),
        })
        if (res.ok) return
      } catch {
        // Fallback to clean restart below
      }
      this.stopProcessOnly()
    }

    this.spawnCore(bin, configPath)
  }

  async testNodeDelay(nodeName: string): Promise<number | null> {
    if (!this.process || !this.controllerPort) return null
    try {
      const url = `http://127.0.0.1:${this.controllerPort}/proxies/${encodeURIComponent(nodeName)}/delay?timeout=5000&url=http://www.gstatic.com/generate_204`
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${this.controllerSecret}` },
      })
      if (!res.ok) return null
      const json = (await res.json()) as { delay?: number }
      return typeof json.delay === 'number' ? json.delay : null
    } catch {
      return null
    }
  }

  async stop(): Promise<void> {
    this.hasActiveMappings = false
    this.lastYamlText = null
    this.stopProcessOnly()
    await rm(join(this.runtimeDir, 'mihomo.yaml'), { force: true }).catch(() => undefined)
  }
}
