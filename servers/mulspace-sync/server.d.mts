import type http from 'node:http'

export interface SyncServerOptions {
  dataDir?: string
  nodeName?: string
}

export function createSyncServer(options?: SyncServerOptions): http.Server
