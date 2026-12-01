import type http from 'node:http'

export interface SyncServerOptions {
  dataDir?: string
  nodeName?: string
  trustProxy?: boolean
  maxActiveSlots?: number
  maxTotalSlotBytes?: number
  pullRateMaxPerIp?: number
  pushRateMaxPerIp?: number
  maxVaultCreatesPerIp?: number
  maxVaultAuthFailsPerIp?: number
  maxTotalVaults?: number
  maxTotalVaultBytes?: number
  vaultIdleTtlMs?: number
}

export function createSyncServer(options?: SyncServerOptions): http.Server
