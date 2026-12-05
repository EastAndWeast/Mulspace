import type http from 'node:http'

export interface SyncServerOptions {
  dataDir?: string
  nodeName?: string
  trustProxy?: boolean
  maxActiveSlots?: number
  maxTotalSlotBytes?: number
  maxActiveSlotsPerSubnet?: number
  pullRateMaxPerIp?: number
  pullRateMaxPerSubnet?: number
  pushRateMaxPerIp?: number
  pushRateMaxPerSubnet?: number
  globalPushRateMax?: number
  slotRateMaxPerCode?: number
  maxVaultCreatesPerIp?: number
  maxVaultCreatesPerSubnet?: number
  globalVaultCreateMax?: number
  maxVaultAuthFailsPerIp?: number
  maxTotalVaults?: number
  maxTotalVaultBytes?: number
  vaultIdleTtlMs?: number
}

export function normalizeClientIpKey(rawIp: string): string
export function getClientSubnetKey(rawIp: string): string
export function createSyncServer(options?: SyncServerOptions): http.Server
