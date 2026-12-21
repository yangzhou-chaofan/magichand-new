#!/usr/bin/env node
/**
 * Detached restart helper.
 *
 * Waits for the old Magic Hand server PID to exit, then starts a fresh
 * `npm start` in the same working directory, appending its output to the
 * restart log. Started by server/runtime-restart.ts.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

function arg(name, fallback) {
  const index = process.argv.indexOf(name)
  if (index >= 0 && process.argv[index + 1]) return process.argv[index + 1]
  return fallback
}

const waitPid = Number(arg('--wait-pid', '0'))
const cwd = arg('--cwd', process.cwd())
const logPath = arg('--log', path.join(cwd, '.magichand', 'logs', 'restart.log'))
const npm = process.env.MAGICHAND_NPM_BIN || (process.platform === 'win32' ? 'npm.cmd' : 'npm')
const WAIT_LIMIT_MS = Number(process.env.MAGICHAND_RESTART_WAIT_MS || 30_000)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function alive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

async function main() {
  const started = Date.now()
  while (alive(waitPid) && Date.now() - started < WAIT_LIMIT_MS) {
    await sleep(200)
  }
  // Give the OS a moment to release the listening port.
  await sleep(350)
  fs.mkdirSync(path.dirname(logPath), { recursive: true })
  const fd = fs.openSync(logPath, 'a')
  fs.writeSync(
    fd,
    `\n[restart-helper] ${new Date().toISOString()} starting fresh server (old pid ${waitPid} exited)\n`,
  )
  const child = spawn(npm, ['start'], {
    cwd,
    env: process.env,
    detached: true,
    stdio: ['ignore', fd, fd],
  })
  child.on('error', (error) => {
    try {
      fs.writeSync(fd, `[restart-helper] failed to spawn npm start: ${error.message}\n`)
    } catch {
      // ignore
    }
  })
  child.unref()
  try {
    fs.writeSync(fd, `[restart-helper] spawned npm start pid ${child.pid}\n`)
    fs.closeSync(fd)
  } catch {
    // ignore
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    try {
      fs.mkdirSync(path.dirname(logPath), { recursive: true })
      fs.appendFileSync(
        logPath,
        `[restart-helper] error: ${error instanceof Error ? error.message : String(error)}\n`,
      )
    } catch {
      // ignore
    }
    process.exit(1)
  })
