/**
 * Runtime "restart & update" support.
 *
 * The button in the Runtime popover asks the running server to rebuild the
 * frontend (`npm run build`) and then restart itself so the new backend code
 * and static bundle are served. The restart is performed by a detached helper
 * (server/restart-helper.mjs) that waits for this process to exit before
 * starting a fresh `npm start`, so it works without pm2/systemd as well.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

export interface BuildOutcome {
  ok: boolean
  output: string
}

export interface RuntimeRestartOptions {
  root: string
  timeoutMs?: number
  env?: NodeJS.ProcessEnv
}

/** npm executable to use for build/restart. */
export function npmCommand(env: NodeJS.ProcessEnv = process.env): string {
  return env.MAGICHAND_NPM_BIN || (process.platform === 'win32' ? 'npm.cmd' : 'npm')
}

/** Default log file for the detached restart helper and the new server. */
export function restartLogPath(root: string): string {
  return path.join(root, '.magichand', 'logs', 'restart.log')
}

/**
 * True when an external supervisor already restarts this process, so we only
 * need to exit instead of launching our own detached `npm start`.
 */
export function isSupervisorManaged(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.MAGICHAND_RESTART_MODE === 'exit') return true
  return Boolean(env.pm_id || env.PM2_HOME || env.INVOCATION_ID)
}

/** Tail of process output, trimmed so an API error stays readable. */
export function tailOutput(output: string, maxLines = 14, maxChars = 4000): string {
  const lines = output
    .replace(/\u001b\[[0-9;]*m/g, '')
    .trim()
    .split(/\r?\n/)
    .filter((line) => line.trim())
  const tail = lines.slice(-maxLines).join('\n')
  return tail.length > maxChars ? tail.slice(-maxChars) : tail
}

/** Run `npm run build` in the project root. */
export function buildRuntime(options: RuntimeRestartOptions): Promise<BuildOutcome> {
  const { root, env = process.env } = options
  const timeoutMs = options.timeoutMs ?? Number(env.MAGICHAND_UPDATE_TIMEOUT_MS ?? 240_000)
  return new Promise((resolve) => {
    let settled = false
    let output = ''
    let child: ReturnType<typeof spawn>
    const finish = (outcome: BuildOutcome) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(outcome)
    }
    const timer = setTimeout(() => {
      try {
        child?.kill('SIGTERM')
      } catch {
        // ignore
      }
      finish({ ok: false, output: `Build timed out after ${Math.round(timeoutMs / 1000)}s.` })
    }, timeoutMs)
    try {
      child = spawn(npmCommand(env), ['run', 'build'], {
        cwd: root,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      finish({
        ok: false,
        output: `Could not start build: ${error instanceof Error ? error.message : String(error)}`,
      })
      return
    }
    const append = (chunk: unknown) => {
      output += String(chunk)
      if (output.length > 40_000) output = output.slice(-40_000)
    }
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    child.on('error', (error) => {
      finish({ ok: false, output: `Could not start build: ${error.message}` })
    })
    child.on('close', (code, signal) => {
      const tail = tailOutput(output)
      if (code === 0) {
        finish({ ok: true, output: tail })
        return
      }
      finish({
        ok: false,
        output: tail || `Build failed (${signal ? `signal ${signal}` : `exit ${code}`}).`,
      })
    })
  })
}

/**
 * Start a detached helper that waits for this server process to exit and then
 * runs `npm start` in the same root. Returns false when the helper command
 * could not be spawned.
 */
export function launchRestartHelper(
  options: RuntimeRestartOptions & { pid?: number; logPath?: string },
): boolean {
  const { root, env = process.env } = options
  const logPath =
    options.logPath ?? (env.MAGICHAND_RESTART_LOG || restartLogPath(root))
  const helper = path.join(HERE, 'restart-helper.mjs')
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true })
    const child = spawn(
      process.execPath,
      [
        helper,
        '--wait-pid',
        String(options.pid ?? process.pid),
        '--cwd',
        root,
        '--log',
        logPath,
      ],
      { cwd: root, env, detached: true, stdio: 'ignore' },
    )
    child.unref()
    return true
  } catch (error) {
    console.error('[magichand] could not launch restart helper:', error)
    return false
  }
}
