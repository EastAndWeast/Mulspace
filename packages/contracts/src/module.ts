export type BuiltinFeatureModuleId =
  | 'ai-assistant'
  | 'proxy-manager'
  | 'password-vault'
  | 'page-translate'
  | 'screen-capture'
  | 'multab-todo'
  | 'chrome-extensions'
  | 'meeting-copilot'
  | 'im-translator'

export type FeatureModuleKind =
  | 'builtin-feature'
  | 'runtime-pack'
  | 'chrome-extension'
  | 'mulspace-plugin'

export type FeatureModuleCategory =
  | 'ai'
  | 'network'
  | 'security'
  | 'productivity'
  | 'media'
  | 'extensions'

export type FeatureModuleHealth = 'ok' | 'degraded' | 'auto-disabled'

export type FeatureModuleConfigValue = boolean | string | number

export interface FeatureModuleConfigOption {
  value: string
  label: string
}

export interface FeatureModuleConfigField {
  key: string
  label: string
  description?: string
  type: 'boolean' | 'select' | 'string'
  defaultValue: FeatureModuleConfigValue
  options?: FeatureModuleConfigOption[]
}

export interface FeatureModuleManifest {
  id: BuiltinFeatureModuleId
  name: string
  version: string
  kind: FeatureModuleKind
  category: FeatureModuleCategory
  description: string
  mountPoints: string[]
  defaultEnabled: boolean
  configSchema: FeatureModuleConfigField[]
}

export interface FeatureModuleRecord {
  manifest: FeatureModuleManifest
  installed: boolean
  enabled: boolean
  health: FeatureModuleHealth
  lastError?: string
  config: Record<string, FeatureModuleConfigValue>
  updatedAt: number
}

export interface FeatureModulesState {
  schemaVersion: 1
  pureMode: boolean
  modules: FeatureModuleRecord[]
}

export interface TabPreloadModuleFlags {
  passwordCapture: boolean
  passwordAutofill: boolean
  meetingCopilot: boolean
  imTranslator: boolean
  disableWebAuthn?: boolean
}
