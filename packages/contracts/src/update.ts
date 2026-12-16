export type UpdateStatusKind =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'up-to-date'
  | 'error'

export type UpdateRemindMode = 'silent' | 'prompt' | 'force'

export interface UpdateAsset {
  name: string
  downloadUrl: string
  sizeBytes: number
  sha512?: string
}

export interface UpdateState {
  status: UpdateStatusKind
  currentVersion: string
  latestVersion: string | null
  releaseName?: string
  releaseNotes?: string
  releaseUrl?: string
  matchedAsset?: UpdateAsset | null
  publishedAt?: string
  checkedAt?: number
  error?: string
  repoSlug: string
  downloadProgress?: number
  downloadedBytes?: number
  totalBytes?: number
  downloadedFilePath?: string | null
  downloadedVersion?: string | null
  downloadedSha512?: string | null
  managedByStore?: boolean
  remindMode?: UpdateRemindMode
  remindTitle?: string
  remindMessage?: string
}

export interface UpdateInstallResult {
  ok: boolean
  mode: 'silent-relaunch' | 'opened-installer' | 'revealed' | 'cancelled'
  message?: string
}
