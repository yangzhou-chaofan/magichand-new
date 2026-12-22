#!/usr/bin/env node
/**
 * Small persistent supervisor for the local Magic Hand server.
 *
 * Why: Magic Hand is started as a plain `npm start`. When the process crashes,
 * is killed, or the sandbox restarts, nothing brings it back and the public
 * port URL answers 503 "no available server". This supervisor keeps one
 * `npm start` child alive with capped exponential backoff, writes combined
 * logs under `.magichand/logs/`, and uses a PID file so duplicate supervisors
 * cannot fight each other.
 *
 * It also sets MAGICHAND_RESTART_MODE=exit for the child. The in-app
 * "restart & update" button then exits the server after rebuilding instead of
 * spawning its own one-shot restart helper, and this supervisor starts the
 * new process — so manual restarts and crash recovery share one path.
 *
 * Usage (detached):
 *   setsid env PORT=3000 MAGICHAND_HOST=0.0.0.0 ... \
 *     node scripts/magichand-supervisor.mjs >/dev/null 2>&1 < /dev/null &
 *
 * Logs:
 *   .magichand/logs/supervisor.log  — supervisor lifecycle + child exits
 *   .magichand/logs/server.log      — server stdout/stderr
 * PID file:
 *   .magichand/supervisor.pid
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const STORE_DIR = process.env.MAGICHAND_STORE_DIR
  ? path.resolve(process.env.MAGICHAND_STORE_DIR)
  : path.join(ROOT, '.magichand')
const LOG_DIR = path.join(STORE_DIR, 'logs')
const SUPERVISOR_LOG = process.env.MAGICHAND_SUPERVISOR_LOG || path.join(LOG_DIR, 'supervisor.log')
const SERVER_LOG = process.env.MAGICHAND_SERVER_LOG || path.join(LOG_DIR, 'server.log')
const PID_FILE = process.env.MAGICHAND_SUPERVISOR_PID || path.join(STORE_DIR, 'supervisor.pid')
const PORT = Number(process.env.PORT || 3000)
const NPM = process.env.MAGICHAND_NPM_BIN || (process.platform === 'win32' ? 'npm.cmd' : 'npm')
const MAX_BACKOFF_MS = 30_000
const STABLE_RUN_MS = 15_000

fs.mkdirSync(LOG_DIR, { recursive: true })

function stamp() {
  return new Date().toISOString()
}

function log(message) {
  try {
    fs.appendFileSync(SUPERVISOR_LOG, `[supervisor ${stamp()}] ${message}\n`)
  } catch {
    // logging must never take the supervisor down
  }
}

function pidAlive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

/** True when pid looks like another copy of this supervisor. */
function isSupervisorPid(pid) {
  if (!pidAlive(pid)) return false
  try {
    const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ')
    return cmdline.includes('magichand-supervisor')
  } catch {
    return false
  }
}

function readPidFile() {
  try {
    return Number(fs.readFileSync(PID_FILE, 'utf8').trim())
  } catch {
    return 0
  }
}

function removeOwnPidFile() {
  try {
    if (readPidFile() === process.pid) fs.unlinkSync(PID_FILE)
  } catch {
    // ignore
  }
}

const previous = readPidFile()
if (previous !== process.pid && isSupervisorPid(previous)) {
  log(`already running (pid ${previous}); exiting duplicate ${process.pid}`)
  process.exit(0)
}
fs.writeFileSync(PID_FILE, `${process.pid}\n`)

// --------------------------------------------------------------- port probe
function portInUse(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    const finish = (value) => {
      socket.removeAllListeners()
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(800)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

// --------------------------------------------------------------- lifecycle
let child = null
let stopping = false
let restartTimer = null
let backoffMs = 1_000

function sleep(ms) {
  return new Promise((resolve) => {
    restartTimer = setTimeout(resolve, ms)
  })
}

function killChild(signal) {
  if (!child || child.exitCode !== null) return
  try {
    child.kill(signal)
  } catch {
    // ignore
  }
}

function requestStop(signal) {
  if (stopping) return
  stopping = true
  log(`received ${signal}; stopping server ${child?.pid ?? '(none)'}`)
  if (restartTimer) {
    clearTimeout(restartTimer)
    restartTimer = null
  }
  killChild('SIGTERM')
  const killer = setTimeout(() => {
    if (child && child.exitCode === null) {
      log(`server ${child.pid} did not exit after SIGTERM; sending SIGKILL`)
      killChild('SIGKILL')
    }
  }, 10_000)
  killer.unref()
}

process.on('SIGTERM', () => requestStop('SIGTERM'))
process.on('SIGINT', () => requestStop('SIGINT'))
process.on('SIGHUP', () => requestStop('SIGHUP'))
process.on('exit', () => {
  removeOwnPidFile()
})
process.on('uncaughtException', (error) => {
  log(`uncaught exception: ${error?.stack || error}`)
})
process.on('unhandledRejection', (error) => {
  log(`unhandled rejection: ${error?.stack || error}`)
})

async function main() {
  log(`started (pid ${process.pid}, root ${ROOT}, port ${PORT})`)
  while (!stopping) {
    if (await portInUse(PORT)) {
      // Someone else already serves this port (for example a manual start
      // outside this supervisor). Do not fight over the port; wait and watch.
      log(`port ${PORT} is already in use by another process; waiting`)
      await sleep(3_000)
      continue
    }
    if (stopping) break

    fs.appendFileSync(
      SERVER_LOG,
      `\n[supervisor ${stamp()}] starting npm start (pid will be reported below)\n`,
    )
    const serverFd = fs.openSync(SERVER_LOG, 'a')
    const startedAt = Date.now()
    try {
      child = spawn(NPM, ['start'], {
        cwd: ROOT,
        env: { ...process.env, MAGICHAND_RESTART_MODE: 'exit' },
        stdio: ['ignore', serverFd, serverFd],
      })
    } catch (error) {
      fs.closeSync(serverFd)
      log(`could not spawn npm start: ${error?.message || error}`)
      await sleep(backoffMs)
      backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS)
      continue
    }
    // Parent's copy of the fd is no longer needed once the child inherited it.
    try {
      fs.closeSync(serverFd)
    } catch {
      // ignore
    }
    log(`spawned npm start pid ${child.pid}`)

    const exit = await new Promise((resolve) => {
      child.once('error', (error) => resolve({ code: null, signal: null, error }))
      child.once('close', (code, signal) => resolve({ code, signal }))
    })
    const ranMs = Date.now() - startedAt
    child = null
    if (stopping) {
      log(`server exited during shutdown (${exit.error?.message || exit.signal || `code ${exit.code}`})`)
      break
    }
    if (exit.error) log(`server spawn error: ${exit.error.message}`)
    log(
      `server exited (code ${exit.code ?? 'null'}, signal ${exit.signal ?? 'none'}) after ${Math.round(ranMs / 100) / 10}s; restarting in ${backoffMs}ms`,
    )
    if (ranMs >= STABLE_RUN_MS) backoffMs = 1_000
    await sleep(backoffMs)
    if (ranMs < STABLE_RUN_MS) backoffMs = Math.min(Math.max(backoffMs * 2, 1_000), MAX_BACKOFF_MS)
  }
  log('stopped')
  removeOwnPidFile()
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    log(`fatal: ${error?.stack || error}`)
    removeOwnPidFile()
    process.exit(1)
  })
