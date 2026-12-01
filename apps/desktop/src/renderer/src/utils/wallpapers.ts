import type {
  MultabWallpaperAutoRotate,
  MultabWallpaperGallery,
  WallpaperPresetInfo,
} from '@wb/contracts'
import nightWallpaper from '../assets/multab-night-wallpaper.jpg'

export const BUILTIN_WALLPAPERS: WallpaperPresetInfo[] = [
  {
    id: 'builtin:night-harbor',
    name: '夜港都市',
    source: 'builtin',
    imageUrl: nightWallpaper,
  },
  {
    id: 'builtin:aurora-fjord',
    name: '极光峡湾',
    source: 'builtin',
    cssBackground:
      'radial-gradient(ellipse 90% 60% at 22% 18%, rgba(28, 198, 168, 0.42), transparent 62%), radial-gradient(ellipse 80% 55% at 78% 24%, rgba(65, 114, 246, 0.36), transparent 60%), linear-gradient(155deg, #07131e 0%, #0d2238 45%, #112a3d 76%, #08121f 100%)',
  },
  {
    id: 'builtin:sunset-dunes',
    name: '暮光沙丘',
    source: 'builtin',
    cssBackground:
      'radial-gradient(circle at 72% 24%, rgba(251, 146, 60, 0.45), transparent 52%), radial-gradient(ellipse 85% 60% at 20% 80%, rgba(168, 85, 247, 0.28), transparent 60%), linear-gradient(160deg, #1b1124 0%, #3d1e37 46%, #662d38 78%, #1a1220 100%)',
  },
  {
    id: 'builtin:kyoto-dusk',
    name: '紫霭星夜',
    source: 'builtin',
    cssBackground:
      'radial-gradient(ellipse 75% 55% at 30% 25%, rgba(129, 140, 248, 0.38), transparent 60%), radial-gradient(ellipse 70% 50% at 75% 70%, rgba(236, 72, 153, 0.24), transparent 58%), linear-gradient(150deg, #0d1026 0%, #1c1942 48%, #261b47 78%, #0e1124 100%)',
  },
  {
    id: 'builtin:alpine-mist',
    name: '雪岭青岚',
    source: 'builtin',
    cssBackground:
      'radial-gradient(ellipse 85% 55% at 50% 18%, rgba(125, 211, 252, 0.3), transparent 62%), radial-gradient(ellipse 80% 50% at 80% 82%, rgba(56, 189, 248, 0.2), transparent 58%), linear-gradient(170deg, #0a1726 0%, #142b42 46%, #1b3b54 78%, #0c1929 100%)',
  },
  {
    id: 'builtin:emerald-forest',
    name: '苍翠林海',
    source: 'builtin',
    cssBackground:
      'radial-gradient(ellipse 80% 58% at 26% 22%, rgba(52, 211, 153, 0.34), transparent 62%), radial-gradient(ellipse 75% 55% at 78% 76%, rgba(16, 185, 129, 0.24), transparent 60%), linear-gradient(158deg, #071915 0%, #0d2b24 48%, #13382c 78%, #071713 100%)',
  },
  {
    id: 'builtin:cosmic-silk',
    name: '深空流光',
    source: 'builtin',
    cssBackground:
      'radial-gradient(ellipse 78% 54% at 68% 22%, rgba(59, 130, 246, 0.38), transparent 58%), radial-gradient(ellipse 72% 52% at 24% 72%, rgba(14, 165, 233, 0.28), transparent 60%), linear-gradient(148deg, #060b19 0%, #0e1a36 52%, #132245 80%, #060a17 100%)',
  },
]

export function getWallpaperRotationPool(
  gallery: MultabWallpaperGallery,
  bingEnabled = false,
): WallpaperPresetInfo[] {
  return bingEnabled
    ? [...gallery.bingWallpapers, ...BUILTIN_WALLPAPERS]
    : [...BUILTIN_WALLPAPERS]
}

export function shouldRotateWallpaper(
  mode: MultabWallpaperAutoRotate | undefined,
  lastRotatedAt: number | undefined,
  now: number = Date.now(),
): boolean {
  const resolved = mode ?? 'daily'
  if (resolved === 'off') return false
  if (resolved === 'newtab') return true
  if (!lastRotatedAt || !Number.isFinite(lastRotatedAt)) return true
  if (resolved === 'hourly') {
    return now - lastRotatedAt >= 60 * 60 * 1000
  }
  return new Date(lastRotatedAt).toDateString() !== new Date(now).toDateString()
}

export function pickNextWallpaperId(
  pool: WallpaperPresetInfo[],
  currentId?: string,
): string | null {
  if (pool.length === 0) return null
  if (!currentId) return pool[0]!.id
  const idx = pool.findIndex((item) => item.id === currentId)
  if (idx < 0) return pool[0]!.id
  return pool[(idx + 1) % pool.length]!.id
}

export function resolveActiveWallpaper(
  wallpaperId: string | undefined,
  gallery: MultabWallpaperGallery,
  bingEnabled = false,
): WallpaperPresetInfo {
  if (wallpaperId === 'custom' && gallery.customWallpaperDataUrl) {
    return {
      id: 'custom',
      name: '本地自定义壁纸',
      source: 'custom',
      imageUrl: gallery.customWallpaperDataUrl,
    }
  }

  if (wallpaperId) {
    if (bingEnabled) {
      const bingMatch = gallery.bingWallpapers.find((w) => w.id === wallpaperId)
      if (bingMatch) return bingMatch
    }

    const builtinMatch = BUILTIN_WALLPAPERS.find((w) => w.id === wallpaperId)
    if (builtinMatch) return builtinMatch
  }

  // Built-in offline wallpaper is the privacy-preserving default; only show Bing when explicitly enabled
  if (bingEnabled && (!wallpaperId || wallpaperId.startsWith('bing:'))) {
    if (gallery.bingWallpapers[0]) return gallery.bingWallpapers[0]
  }
  return BUILTIN_WALLPAPERS[0]!
}
