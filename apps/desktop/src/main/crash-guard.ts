import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname } from 'node:path'

export const MAX_CRASH_LOG_BYTES = 256 * 1024
export const STARTUP_CRASH_LOOP_WINDOW_MS = 5 * 60 * 1000
export const STARTUP_CRASH_LOOP_THRESHOLD = 2

export interface StartupGuardResult {
  safeMode: boolean
  consecutiveUnfinishedBoots: number
}

export interface CrashGuardOptions {
  logFilePath: string
  isBootstrapped: () => boolean
  onLog?: (kind: string, entry: string) => void
}

function serializeDetail(detail: unknown): string {
  if (detail instanceof Error) {
    return detail.stack || `${detail.name}: ${detail.message}`
  }
  if (typeof detail === 'string') {
    return detail
  }
  const seen = new WeakSet<object>()
  try {
    return JSON.stringify(detail, (_key, value: unknown) => {
      if (value instanceof Error) {
        return {
          name: value.name,
          message: value.message,
          stack: value.stack,
        }
      }
      if (typeof value === 'object' && value !== null) {
        if (seen.has(value)) return '[Circular]'
        seen.add(value)
      }
      return value
    })
  } catch {
    try {
      return String(detail)
    } catch {
      return '[Unserializable]'
    }
  }
}

/**
 * Formats a timestamped single-entry crash or unhandled error record without
 * throwing on circular objects or custom Error subclasses.
 */
export function formatCrashLogEntry(kind: string, detail: unknown, now = new Date()): string {
  const ts = now.toISOString()
  const body = serializeDetail(detail)
  return `[${ts}] [${kind}] ${body}\n`
}

/**
 * Appends a crash diagnostic entry to disk synchronously and rotates to `.1`
 * when the active log exceeds `maxBytes`. Never throws.
 */
export function appendCrashLog(
  logFilePath: string,
  entry: string,
  maxBytes = MAX_CRASH_LOG_BYTES,
): void {
  try {
    mkdirSync(dirname(logFilePath), { recursive: true })
    try {
      const info = statSync(logFilePath)
      if (info.size > maxBytes) {
        renameSync(logFilePath, `${logFilePath}.1`)
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      if (code !== 'ENOENT') {
        // Ignore stat/rename failure and still attempt append below
      }
    }
    appendFileSync(logFilePath, entry, 'utf8')
  } catch {
    // Logging must never crash the caller
  }
}

/**
 * Installs main-process `uncaughtException` and `unhandledRejection` guards
 * that log diagnostics and prevent post-bootstrap exceptions from terminating
 * the browser unexpectedly.
 */
export function installProcessErrorGuards(
  proc: Pick<NodeJS.Process, 'on'>,
  options: CrashGuardOptions,
): void {
  const record = (kind: string, detail: unknown): void => {
    const entry = formatCrashLogEntry(kind, detail)
    appendCrashLog(options.logFilePath, entry)
    try {
      options.onLog?.(kind, entry)
    } catch {
      // Ignore callback error
    }
  }

  proc.on('uncaughtException', (err: Error, origin: string) => {
    record(`uncaughtException:${origin}`, err)
    console.error(`[CrashGuard][uncaughtException:${origin}]`, err)
    if (!options.isBootstrapped()) {
      // Allow pre-bootstrap fatal configuration errors to remain visible in diagnostics
      console.error('[CrashGuard] Exception occurred before bootstrap completed.')
    }
  })

  proc.on('unhandledRejection', (reason: unknown) => {
    record('unhandledRejection', reason)
    console.error('[CrashGuard][unhandledRejection]', reason)
  })
}

/**
 * Tracks unfinished app boots within `STARTUP_CRASH_LOOP_WINDOW_MS` so repeated
 * startup crashes automatically enter safe recovery mode without manual JSON edits.
 */
export function recordStartupAttempt(
  markerPath: string,
  now = Date.now(),
): StartupGuardResult {
  let nextCount = 1
  try {
    const raw = readFileSync(markerPath, 'utf8')
    const parsed = JSON.parse(raw) as {
      consecutiveUnfinishedBoots?: unknown
      lastBootAt?: unknown
    }
    const prevCount =
      typeof parsed.consecutiveUnfinishedBoots === 'number' &&
      Number.isFinite(parsed.consecutiveUnfinishedBoots)
        ? Math.max(0, Math.floor(parsed.consecutiveUnfinishedBoots))
        : 0
    const lastBootAt =
      typeof parsed.lastBootAt === 'number' && Number.isFinite(parsed.lastBootAt)
        ? parsed.lastBootAt
        : 0
    if (
      prevCount > 0 &&
      lastBootAt > 0 &&
      now - lastBootAt >= 0 &&
      now - lastBootAt < STARTUP_CRASH_LOOP_WINDOW_MS
    ) {
      nextCount = prevCount + 1
    }
  } catch {
    nextCount = 1
  }

  try {
    mkdirSync(dirname(markerPath), { recursive: true })
    writeFileSync(
      markerPath,
      JSON.stringify({ consecutiveUnfinishedBoots: nextCount, lastBootAt: now }),
      { encoding: 'utf8', mode: 0o600 },
    )
  } catch {
    return { safeMode: false, consecutiveUnfinishedBoots: 1 }
  }

  return {
    safeMode: nextCount >= STARTUP_CRASH_LOOP_THRESHOLD,
    consecutiveUnfinishedBoots: nextCount,
  }
}

/** Clears the startup attempt marker once the app finishes booting stably or exits cleanly. */
export function clearStartupAttempt(markerPath: string): void {
  try {
    rmSync(markerPath, { force: true })
  } catch {
    // Never throw from crash guard cleanup
  }
}
