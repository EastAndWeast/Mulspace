import type { WorkspaceId } from './workspace.js'

export type DownloadStatus =
  | 'progressing'
  | 'paused'
  | 'completed'
  | 'cancelled'
  | 'interrupted'

export interface DownloadRecord {
  id: string
  workspaceId: WorkspaceId
  fileName: string
  url: string
  savePath: string
  mimeType: string
  receivedBytes: number
  totalBytes: number
  speedBytesPerSec: number
  status: DownloadStatus
  canResume: boolean
  isDangerous?: boolean
  startedAt: number
  updatedAt: number
  completedAt?: number
}
