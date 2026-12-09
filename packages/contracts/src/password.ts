import type { TabId, WorkspaceId } from './workspace.js'

export interface PasswordEntrySummary {
  id: string
  workspaceId: WorkspaceId
  origin: string
  host: string
  username: string
  title?: string
  createdAt: number
  updatedAt: number
  lastUsedAt?: number
}

export interface PasswordSavePrompt {
  promptId: string
  workspaceId: WorkspaceId
  tabId: TabId
  origin: string
  host: string
  username: string
  mode: 'save' | 'update'
  isInsecureHttp: boolean
}

export interface SavePasswordCredentialInput {
  workspaceId: WorkspaceId
  origin: string
  username: string
  password: string
  title?: string
}

export interface PasswordFillResult {
  ok: boolean
  filledUsername: boolean
  filledPassword: boolean
  error?: string
}

export interface PasswordVaultStatus {
  available: boolean
  error?: string
  entries: PasswordEntrySummary[]
  neverSaveOrigins: string[]
}

export interface TabPasswordAutofillList {
  workspaceName: string
  entries: PasswordEntrySummary[]
}
