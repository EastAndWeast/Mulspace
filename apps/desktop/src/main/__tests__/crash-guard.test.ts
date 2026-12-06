import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  appendCrashLog,
  clearStartupAttempt,
  formatCrashLogEntry,
  installProcessErrorGuards,
  recordStartupAttempt,
  STARTUP_CRASH_LOOP_WINDOW_MS,
} from '../crash-guard.js'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'wb-crash-guard-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('crash-guard', () => {
  it('formats Error, plain object, and circular objects without throwing', () => {
    const fixedDate = new Date('2026-12-02T12:00:00.000Z')

    const errEntry = formatCrashLogEntry('uncaughtException', new Error('boom'), fixedDate)
    expect(errEntry).toContain('[2026-12-02T12:00:00.000Z] [uncaughtException]')
    expect(errEntry).toContain('boom')

    const objEntry = formatCrashLogEntry('render-gone', { reason: 'oom', exitCode: 9 }, fixedDate)
    expect(objEntry).toContain('"reason":"oom"')
    expect(objEntry).toContain('"exitCode":9')

    const circular: Record<string, unknown> = { label: 'loop' }
    circular.self = circular
    const circEntry = formatCrashLogEntry('circular', circular, fixedDate)
    expect(circEntry).toContain('"label":"loop"')
    expect(circEntry).toContain('[Circular]')
  })

  it('creates missing directories, appends logs, and rotates when exceeding maxBytes', async () => {
    const dir = await makeTempDir()
    const logPath = join(dir, 'logs', 'crash.log')

    const first = 'A'.repeat(120) + '\n'
    const second = 'B'.repeat(40) + '\n'

    appendCrashLog(logPath, first, 100)
    appendCrashLog(logPath, second, 100)

    const rotatedContent = await readFile(`${logPath}.1`, 'utf8')
    const currentContent = await readFile(logPath, 'utf8')
    expect(rotatedContent).toBe(first)
    expect(currentContent).toBe(second)

    const info = await stat(logPath)
    expect(info.size).toBe(second.length)
  })

  it('records uncaughtException and unhandledRejection cleanly without crashing', async () => {
    const dir = await makeTempDir()
    const logPath = join(dir, 'logs', 'crash.log')
    const fakeProcess = new EventEmitter()
    const logged: Array<{ kind: string; entry: string }> = []
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    try {
      installProcessErrorGuards(fakeProcess as unknown as Pick<NodeJS.Process, 'on'>, {
        logFilePath: logPath,
        isBootstrapped: () => true,
        onLog: (kind, entry) => logged.push({ kind, entry }),
      })

      fakeProcess.emit('uncaughtException', new Error('sync boom'), 'uncaughtException')
      fakeProcess.emit('unhandledRejection', { code: 'ERR_PROMISE' })

      const diskContent = await readFile(logPath, 'utf8')
      expect(diskContent).toContain('[uncaughtException:uncaughtException]')
      expect(diskContent).toContain('sync boom')
      expect(diskContent).toContain('[unhandledRejection]')
      expect(diskContent).toContain('ERR_PROMISE')
      expect(logged).toHaveLength(2)
    } finally {
      errSpy.mockRestore()
    }
  })

  it('triggers safe mode after consecutive unfinished boots within the window and clears cleanly', async () => {
    const dir = await makeTempDir()
    const markerPath = join(dir, 'startup-guard.json')
    const t0 = 1_700_000_000_000

    expect(recordStartupAttempt(markerPath, t0)).toEqual({
      safeMode: false,
      consecutiveUnfinishedBoots: 1,
    })

    expect(recordStartupAttempt(markerPath, t0 + 10_000)).toEqual({
      safeMode: true,
      consecutiveUnfinishedBoots: 2,
    })

    clearStartupAttempt(markerPath)
    expect(recordStartupAttempt(markerPath, t0 + 20_000)).toEqual({
      safeMode: false,
      consecutiveUnfinishedBoots: 1,
    })

    expect(
      recordStartupAttempt(markerPath, t0 + 20_000 + STARTUP_CRASH_LOOP_WINDOW_MS + 1_000),
    ).toEqual({
      safeMode: false,
      consecutiveUnfinishedBoots: 1,
    })
  })
})
