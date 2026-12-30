import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import type { McpTunnelStatus } from '@wb/contracts'

const TRY_CLOUDFLARE_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i
const START_TIMEOUT_MS = 20_000

export function parseTryCloudflareUrl(chunk: string): string | null {
  const match = TRY_CLOUDFLARE_RE.exec(chunk)
  return match ? match[0].toLowerCase() : null
}

export interface McpTunnelManagerOptions {
  userDataDir: string
  onPublicOriginChange: (origin: string | null) => { pairingPin: string | null }
}

export class McpTunnelManager {
  private child: ChildProcess | null = null
  private localPort: number | null = null
  private publicUrl: string | null = null
  private pairingPin: string | null = null
  private starting = false
  private lastError: string | undefined

  constructor(private readonly options: McpTunnelManagerOptions) {}

  findBinary(): string | null {
    const exeName = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'
    const candidates: string[] = [
      join(this.options.userDataDir, 'runtime', exeName),
    ]

    if (process.platform === 'darwin') {
      candidates.push('/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared')
    } else if (process.platform === 'win32') {
      if (process.env.ProgramFiles) {
        candidates.push(join(process.env.ProgramFiles, 'cloudflared', exeName))
      }
      if (process.env.LOCALAPPDATA) {
        candidates.push(join(process.env.LOCALAPPDATA, 'cloudflared', exeName))
      }
    } else {
      candidates.push('/usr/local/bin/cloudflared', '/usr/bin/cloudflared')
    }

    const pathEnv = process.env.PATH ?? ''
    for (const dir of pathEnv.split(delimiter)) {
      const trimmed = dir.trim()
      if (trimmed) {
        candidates.push(join(trimmed, exeName))
      }
    }

    for (const candidate of candidates) {
      try {
        if (existsSync(candidate)) {
          return candidate
        }
      } catch {
        // Ignore unreadable candidate path
      }
    }
    return null
  }

  refreshPairingPin(): McpTunnelStatus {
    if (this.child && this.publicUrl) {
      const { pairingPin } = this.options.onPublicOriginChange(this.publicUrl)
      this.pairingPin = pairingPin
    }
    return this.getStatus()
  }

  getStatus(): McpTunnelStatus {
    const binaryPath = this.findBinary()
    const running = this.child !== null && this.publicUrl !== null
    return {
      running,
      starting: this.starting,
      publicUrl: this.publicUrl,
      mcpEndpointUrl: this.publicUrl ? `${this.publicUrl}/mcp` : null,
      pairingPin: this.pairingPin,
      binaryFound: binaryPath !== null,
      ...(binaryPath ? { binaryPath } : {}),
      ...(this.lastError ? { lastError: this.lastError } : {}),
    }
  }

  async start(localPort: number): Promise<McpTunnelStatus> {
    if (!Number.isInteger(localPort) || localPort <= 0 || localPort > 65535) {
      throw new Error('本地 MCP 服务端口无效，请先启用内置 Browser MCP 服务')
    }
    if (this.child && this.publicUrl && this.localPort === localPort) {
      return this.getStatus()
    }
    await this.stop()

    const binPath = this.findBinary()
    if (!binPath) {
      const msg =
        '未检测到 cloudflared 隧道组件，请先安装（macOS: brew install cloudflared；Windows: winget install Cloudflare.cloudflared）后重试'
      this.lastError = msg
      throw new Error(msg)
    }

    this.starting = true
    this.lastError = undefined
    this.localPort = localPort
    this.publicUrl = null
    this.pairingPin = null

    return new Promise<McpTunnelStatus>((resolve, reject) => {
      let settled = false
      let outputTail = ''

      const child = spawn(
        binPath,
        ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${localPort}`],
        {
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      )
      this.child = child

      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        this.starting = false
        this.lastError = '启动 Cloudflare HTTPS 隧道超时，请检查本机网络或代理设置后重试'
        void this.stop().finally(() => {
          reject(new Error(this.lastError))
        })
      }, START_TIMEOUT_MS)

      const finishError = (message: string): void => {
        clearTimeout(timer)
        this.starting = false
        if (this.child === child) {
          this.child = null
          this.localPort = null
          this.publicUrl = null
          this.pairingPin = null
          this.options.onPublicOriginChange(null)
        }
        this.lastError = message
        if (!settled) {
          settled = true
          reject(new Error(message))
        }
      }

      const handleChunk = (buf: Buffer): void => {
        const text = buf.toString('utf8')
        outputTail = (outputTail + text).slice(-2000)
        if (settled || this.child !== child) return
        const foundUrl = parseTryCloudflareUrl(text) ?? parseTryCloudflareUrl(outputTail)
        if (!foundUrl) return
        settled = true
        clearTimeout(timer)
        this.starting = false
        this.publicUrl = foundUrl
        const { pairingPin } = this.options.onPublicOriginChange(foundUrl)
        this.pairingPin = pairingPin
        this.lastError = undefined
        resolve(this.getStatus())
      }

      child.stdout?.on('data', handleChunk)
      child.stderr?.on('data', handleChunk)

      child.once('error', (err) => {
        finishError(`启动 cloudflared 失败：${err.message}`)
      })

      child.once('exit', (code, signal) => {
        const wasCurrent = this.child === child
        clearTimeout(timer)
        if (wasCurrent) {
          this.child = null
          this.localPort = null
          this.publicUrl = null
          this.pairingPin = null
          this.starting = false
          this.options.onPublicOriginChange(null)
        }
        if (!settled) {
          settled = true
          const reason = signal ? `信号 ${signal}` : `退出码 ${code ?? 'unknown'}`
          const msg = `cloudflared 隧道提前退出（${reason}），请检查网络后重试`
          this.lastError = msg
          reject(new Error(msg))
        }
      })
    })
  }

  async stop(): Promise<McpTunnelStatus> {
    const child = this.child
    this.child = null
    this.localPort = null
    this.publicUrl = null
    this.pairingPin = null
    this.starting = false
    this.options.onPublicOriginChange(null)

    if (child && !child.killed && child.exitCode === null) {
      await new Promise<void>((resolve) => {
        let done = false
        const finish = (): void => {
          if (done) return
          done = true
          clearTimeout(forceTimer)
          resolve()
        }
        const forceTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL')
          } catch {
            // ignore
          }
          finish()
        }, 3000)
        child.once('exit', finish)
        try {
          child.kill('SIGTERM')
        } catch {
          finish()
        }
      })
    }

    return this.getStatus()
  }
}
