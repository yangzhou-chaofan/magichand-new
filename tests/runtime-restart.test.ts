import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildRuntime,
  isSupervisorManaged,
  npmCommand,
  restartLogPath,
  tailOutput,
} from '../server/runtime-restart'

const tempDirs: string[] = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magichand-restart-'))
  tempDirs.push(dir)
  return dir
}

function fakeNpm(dir: string, name: string, script: string): string {
  const file = path.join(dir, name)
  fs.writeFileSync(file, `#!/usr/bin/env node\n${script}\n`)
  fs.chmodSync(file, 0o755)
  return file
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('runtime restart helpers', () => {
  it('picks the configured npm command', () => {
    expect(npmCommand({ MAGICHAND_NPM_BIN: '/tmp/custom-npm' })).toBe('/tmp/custom-npm')
    expect(npmCommand({})).toMatch(/^npm(\.cmd)?$/)
  })

  it('places the restart log under .magichand/logs', () => {
    expect(restartLogPath('/srv/magichand')).toBe('/srv/magichand/.magichand/logs/restart.log')
  })

  it('detects supervisor-managed runtimes', () => {
    expect(isSupervisorManaged({})).toBe(false)
    expect(isSupervisorManaged({ pm_id: '0' })).toBe(true)
    expect(isSupervisorManaged({ INVOCATION_ID: 'abc' })).toBe(true)
    expect(isSupervisorManaged({ MAGICHAND_RESTART_MODE: 'exit' })).toBe(true)
  })

  it('keeps only the tail of build output and strips ANSI colors', () => {
    const output = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join('\n')
    const tail = tailOutput(`\u001b[31mfailed\u001b[0m\n${output}`, 5)
    expect(tail.split('\n')).toHaveLength(5)
    expect(tail).not.toContain('\u001b')
    expect(tail.endsWith('line 30')).toBe(true)
  })

  it('reports a successful build', async () => {
    const dir = tempDir()
    const npm = fakeNpm(
      dir,
      'npm-ok',
      "console.log('built dist ok'); process.exit(0);",
    )
    const outcome = await buildRuntime({
      root: dir,
      env: { ...process.env, MAGICHAND_NPM_BIN: npm },
      timeoutMs: 10_000,
    })
    expect(outcome.ok).toBe(true)
    expect(outcome.output).toContain('built dist ok')
  })

  it('reports build failures with the failing output', async () => {
    const dir = tempDir()
    const npm = fakeNpm(
      dir,
      'npm-bad',
      "console.error('typecheck failed: boom'); process.exit(2);",
    )
    const outcome = await buildRuntime({
      root: dir,
      env: { ...process.env, MAGICHAND_NPM_BIN: npm },
      timeoutMs: 10_000,
    })
    expect(outcome.ok).toBe(false)
    expect(outcome.output).toContain('typecheck failed: boom')
  })

  it('times out a hanging build', async () => {
    const dir = tempDir()
    const npm = fakeNpm(dir, 'npm-hang', 'setTimeout(() => {}, 60_000);')
    const outcome = await buildRuntime({
      root: dir,
      env: { ...process.env, MAGICHAND_NPM_BIN: npm },
      timeoutMs: 300,
    })
    expect(outcome.ok).toBe(false)
    expect(outcome.output).toContain('timed out')
  })
})
