import type { UpdateState } from '@wb/contracts'

export function hasUpdateIndicator(state: UpdateState): boolean {
  return (
    !state.managedByStore &&
    (state.status === 'available' ||
      state.status === 'downloading' ||
      state.status === 'downloaded')
  )
}

export function describeUpdateStatus(state: UpdateState): string {
  if (state.managedByStore) {
    return '由 Microsoft Store 自动托管更新'
  }
  switch (state.status) {
    case 'available':
      return `发现新版本 v${state.latestVersion}`
    case 'downloading': {
      const pct = typeof state.downloadProgress === 'number' ? ` ${state.downloadProgress}%` : ''
      return `正在后台静默下载 v${state.latestVersion}${pct}`
    }
    case 'downloaded':
      return `v${state.latestVersion} 已下载就绪，可立即重启安装`
    case 'installing':
      return `正在应用 v${state.latestVersion} 更新…`
    case 'up-to-date':
      return '已是最新版本'
    case 'checking':
      return '正在检查更新…'
    case 'error':
      return `更新检查/下载异常：${state.error ?? '未知错误'}`
    default:
      return '尚未检查'
  }
}
