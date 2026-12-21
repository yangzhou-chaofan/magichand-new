import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { NextFunction, Request, Response } from 'express'
import { PasswordService, passwordProblem } from './password'

export const GATE_COOKIE = 'magichand_gate'
export const GATE_PATH = '/__gate'
const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000
const DEFAULT_REMEMBER_TTL_MS = 90 * 24 * 60 * 60 * 1000
const MAX_SESSIONS = 100
const MAX_FAILURES = 5
const FAILURE_WINDOW_MS = 10 * 60 * 1000
const FAILURE_BLOCK_MS = 5 * 60 * 1000

interface GateOptions {
  passwords: PasswordService
  publicOrigins?: string[]
  sessionTtlMs?: number
  rememberTtlMs?: number
  /** Where remembered-device sessions are stored. Defaults beside the password file. */
  sessionFile?: string
}

interface RememberedSession {
  createdAt: number
  expiresAt: number
  remembered: boolean
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function defaultSessionFile(passwords: PasswordService): string {
  const directory = path.dirname(passwords.filePath)
  const base = path.basename(passwords.filePath, path.extname(passwords.filePath))
  return path.join(directory, `${base}-sessions.json`)
}

interface FailureRecord {
  count: number
  firstAt: number
  blockedUntil: number
}

function firstHeader(value: string | string[] | undefined): string | null {
  if (!value) return null
  const first = Array.isArray(value) ? value[0] : value
  return first.split(',')[0]?.trim() || null
}

export function normalizeOrigin(value: string): string | null {
  try {
    const url = new URL(value.trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.origin.toLowerCase()
  } catch {
    return null
  }
}

export function parsePublicOrigins(value: string | undefined): string[] {
  if (!value) return []
  const seen = new Set<string>()
  for (const part of value.split(',')) {
    const origin = normalizeOrigin(part)
    if (origin) seen.add(origin)
  }
  return [...seen]
}

function requestHost(request: { headers: Request['headers'] }): string | null {
  return firstHeader(request.headers['x-forwarded-host']) ?? firstHeader(request.headers.host)
}

function requestProtocol(request: { headers: Request['headers']; secure?: boolean }): string {
  const forwarded = firstHeader(request.headers['x-forwarded-proto'])
  if (forwarded === 'https' || forwarded === 'http') return forwarded
  return request.secure ? 'https' : 'http'
}

export function hostIsLoopback(host: string | null): boolean {
  if (!host) return false
  try {
    const hostname = new URL(`http://${host}`).hostname.replace(/^\[|\]$/g, '')
    return hostname === 'localhost' || hostname === '::1' || hostname.startsWith('127.')
  } catch {
    return false
  }
}

function originIsLoopback(origin: string): boolean {
  try {
    const hostname = new URL(origin).hostname.replace(/^\[|\]$/g, '')
    return hostname === 'localhost' || hostname === '::1' || hostname.startsWith('127.')
  } catch {
    return false
  }
}

function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {}
  if (!header) return result
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    const name = part.slice(0, index).trim()
    const value = part.slice(index + 1).trim()
    if (!name) continue
    try {
      result[name] = decodeURIComponent(value)
    } catch {
      result[name] = value
    }
  }
  return result
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

type AuthPageKind = 'login' | 'setup' | 'manage' | 'notice'

interface AuthPageInput {
  kind: AuthPageKind
  heading: string
  lede: string
  body: string
  error?: string | null
  success?: boolean
}

function authPage({ kind, heading, lede, body, error, success }: AuthPageInput): string {
  const errorBlock = error
    ? `<p class="alert alert--error" role="alert">${escapeHtml(error)}</p>`
    : ''
  const successBlock = success
    ? '<p class="alert alert--ok" role="status">Password updated. Other signed-in browsers have been signed out.</p>'
    : ''

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#ffffff">
<script>
  (function () {
    try {
      var stored = localStorage.getItem('magichand.theme')
      var theme = stored === 'dark' || stored === 'light' ? stored : window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
      document.documentElement.dataset.theme = theme
      document.documentElement.style.colorScheme = theme
      var meta = document.querySelector('meta[name="theme-color"]')
      if (meta) meta.setAttribute('content', theme === 'dark' ? '#000000' : '#ffffff')
    } catch (error) {}
  })()
</script>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<title>Magic Hand — ${kind === 'login' ? 'sign in' : kind === 'setup' ? 'set password' : kind === 'manage' ? 'password &amp; access' : 'access'}</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  html, body { min-height: 100%; margin: 0; }
  body { display: grid; place-items: center; padding: 28px; background: #fff; color: #000; font: 14px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans SC", "Noto Sans CJK SC", sans-serif; }
  main { width: min(380px, 100%); }
  main.manage { width: min(420px, 100%); }
  .brand { margin-bottom: 34px; text-align: center; }
  .brand strong { display: block; font-size: 22px; line-height: 1.05; font-weight: 550; letter-spacing: -.035em; }
  .brand span { display: block; margin-top: 2px; font-size: 18px; line-height: 1.05; font-weight: 550; letter-spacing: -.035em; }
  h1 { margin: 0 0 8px; font-size: 16px; line-height: 22px; font-weight: 550; letter-spacing: .005em; }
  .lede { margin: 0 0 20px; color: rgba(0,0,0,.48); font-size: 11px; line-height: 1.55; }
  form { margin: 0; }
  label { display: block; margin: 0 0 5px; color: rgba(0,0,0,.55); font-size: 9.5px; line-height: 13px; letter-spacing: .1em; text-transform: uppercase; }
  input[type=password] { display: block; width: 100%; height: 42px; margin-bottom: 13px; padding: 0 12px; border: 1px solid rgba(0,0,0,.18); border-radius: 11px; background: #fff; color: #000; font: inherit; font-size: 14px; outline: none; }
  input[type=password]:focus { border-color: rgba(0,0,0,.65); }
  button { height: 42px; padding: 0 17px; border: 0; border-radius: 11px; background: #111110; color: #fff; font: inherit; font-size: 12px; cursor: pointer; }
  button:hover { background: #2c2c29; }
  button.ghost { width: 100%; background: transparent; color: rgba(0,0,0,.55); border: 1px solid rgba(0,0,0,.12); }
  button.ghost:hover { background: rgba(0,0,0,.04); color: #000; }
  button.inline { height: 38px; margin-top: 4px; }
  .alert { margin: 0 0 14px; padding: 9px 11px; border-radius: 9px; font-size: 11px; line-height: 1.45; }
  .alert--error { color: #7d3d08; background: #fff6e8; border: 1px solid #f0ddc2; }
  .alert--ok { color: #175c38; background: #eef7f1; border: 1px solid #d7e8dc; }
  .rule { height: 1px; margin: 24px 0; background: rgba(0,0,0,.1); }
  .section-title { margin: 0 0 10px; font-size: 11px; line-height: 16px; font-weight: 550; letter-spacing: .01em; }
  .note { margin: 10px 0 0; color: rgba(0,0,0,.42); font-size: 10px; line-height: 1.5; }
  .back { display: inline-block; margin-top: 22px; color: rgba(0,0,0,.5); font-size: 11px; text-decoration: underline; text-underline-offset: 3px; }
  .back:hover { color: #000; }
  .meta { margin: 0 0 18px; color: rgba(0,0,0,.4); font-size: 10px; line-height: 15px; }
  .remember { display: flex; align-items: center; gap: 7px; margin: 0 0 15px; color: rgba(0,0,0,.62); font-size: 11px; line-height: 1.3; letter-spacing: 0; text-transform: none; cursor: pointer; }
  .remember input { width: 14px; height: 14px; margin: 0; accent-color: #111110; }
  .hidden { display: none; }
  :root[data-theme="dark"] { color-scheme: dark; }
  :root[data-theme="dark"] .remember { color: rgba(242,239,231,.64); }
  :root[data-theme="dark"] .remember input { accent-color: #efebe2; }
  :root[data-theme="dark"] body { background: #000; color: #f2efe7; }
  :root[data-theme="dark"] .lede { color: rgba(242,239,231,.52); }
  :root[data-theme="dark"] label { color: rgba(242,239,231,.58); }
  :root[data-theme="dark"] input[type=password] { border-color: rgba(242,239,231,.2); background: #1b1b19; color: #f2efe7; }
  :root[data-theme="dark"] input[type=password]:focus { border-color: rgba(242,239,231,.68); }
  :root[data-theme="dark"] button { background: #efebe2; color: #151514; }
  :root[data-theme="dark"] button:hover { background: #fff; }
  :root[data-theme="dark"] button.ghost { background: transparent; color: rgba(242,239,231,.6); border-color: rgba(242,239,231,.16); }
  :root[data-theme="dark"] button.ghost:hover { background: rgba(242,239,231,.06); color: #f2efe7; }
  :root[data-theme="dark"] .alert--error { color: #f0b080; background: rgba(163,80,10,.18); border-color: rgba(224,160,92,.3); }
  :root[data-theme="dark"] .alert--ok { color: #8fe0b0; background: rgba(49,143,90,.16); border-color: rgba(79,172,118,.3); }
  :root[data-theme="dark"] .rule { background: rgba(242,239,231,.1); }
  :root[data-theme="dark"] .note, :root[data-theme="dark"] .meta { color: rgba(242,239,231,.48); }
  :root[data-theme="dark"] .back { color: rgba(242,239,231,.56); }
  :root[data-theme="dark"] .back:hover { color: #f2efe7; }
</style>
</head>
<body>
<main class="${kind === 'manage' ? 'manage' : ''}">
  <div class="brand"><strong>Magic Hand</strong><span>prompt forest</span></div>
  <h1>${heading}</h1>
  <p class="lede">${lede}</p>
  ${successBlock}
  ${errorBlock}
  ${body}
  ${kind === 'setup' || kind === 'manage' ? '<a class="back" href="/">← Back to Magic Hand</a>' : ''}
</main>
</body>
</html>`
}

function rememberField(): string {
  return `<label class="remember"><input type="checkbox" name="remember" value="1" checked> Remember this device for 90 days</label>`
}

function loginBody(): string {
  return `<form method="post" action="${GATE_PATH}">
  <label for="password">Password</label>
  <input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
  ${rememberField()}
  <button type="submit">Sign in</button>
</form>`
}

function setupBody(): string {
  return `<form method="post" action="${GATE_PATH}">
  <label for="password">New password</label>
  <input id="password" name="password" type="password" autocomplete="new-password" minlength="12" required autofocus>
  <label for="confirm">Confirm password</label>
  <input id="confirm" name="confirm" type="password" autocomplete="new-password" minlength="12" required>
  ${rememberField()}
  <button type="submit">Set password</button>
</form>
<p class="note">At least 12 characters. The password is stored as a salted scrypt hash, never as plaintext. After it is set, every browser must sign in.</p>`
}

function manageBody(canManage: boolean): string {
  if (!canManage) {
    return `<form method="post" action="${GATE_PATH}/logout" class="signout">
  <button type="submit" class="ghost">Sign out</button>
</form>`
  }

  return `<form method="post" action="${GATE_PATH}/password" class="password-form">
  <div class="section-title">Change password</div>
  <label for="current">Current password</label>
  <input id="current" name="current" type="password" autocomplete="current-password" required>
  <label for="next">New password</label>
  <input id="next" name="next" type="password" autocomplete="new-password" minlength="12" required>
  <label for="confirm">Confirm new password</label>
  <input id="confirm" name="confirm" type="password" autocomplete="new-password" minlength="12" required>
  <button type="submit">Update password</button>
</form>
<p class="note">Changing the password signs out every other browser.</p>
<div class="rule"></div>
<form method="post" action="${GATE_PATH}/logout" class="signout">
  <button type="submit" class="ghost">Sign out</button>
</form>`
}

function noticeBody(): string {
  return `<p class="note">This server is reachable from a public host but has no access password. No pages or APIs are available until an administrator creates one from localhost on the server machine: open <code>http://127.0.0.1:4318/__gate</code> after starting the server.</p>`
}

function rememberRequested(request: Request): boolean {
  const value = request.body?.remember
  return value === '1' || value === 'on' || value === 'true'
}

/**
 * Single-administrator password gate.
 *
 * Localhost is open until an admin sets a password. A public Host is never
 * served without one. Once a password exists, all pages and APIs require a
 * signed-in session cookie, apart from the /__gate sign-in page and favicon.
 * The password file is separate from the API state and never stores plaintext.
 */
export class AccessGate {
  readonly publicOrigins: string[]
  private readonly passwords: PasswordService
  /** Keyed by sha256(cookie token); raw tokens are never written to disk. */
  private readonly sessions = new Map<string, RememberedSession>()
  private readonly failures = new Map<string, FailureRecord>()
  private readonly ttlMs: number
  private readonly rememberTtlMs: number
  private readonly sessionFile: string

  constructor(options: GateOptions) {
    this.passwords = options.passwords
    this.publicOrigins = (options.publicOrigins ?? [])
      .map((origin) => normalizeOrigin(origin))
      .filter((origin): origin is string => origin !== null)
    this.ttlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS
    this.rememberTtlMs = options.rememberTtlMs ?? DEFAULT_REMEMBER_TTL_MS
    this.sessionFile = options.sessionFile ?? defaultSessionFile(options.passwords)
    this.loadSessions()
  }

  get enabled(): boolean {
    return this.passwords.configured
  }

  /**
   * Localhost is trusted while no password is configured. Once a password
   * exists, a tunnel host is the same origin if Host / X-Forwarded-Host and
   * X-Forwarded-Proto line up with the browser Origin.
   */
  isOriginAllowed(request: { headers: Request['headers']; secure?: boolean }): boolean {
    const originHeader = firstHeader(request.headers.origin)
    if (!originHeader) return true
    const origin = normalizeOrigin(originHeader)
    if (!origin) return false
    if (originIsLoopback(origin)) return true
    if (!this.enabled) return false
    if (this.publicOrigins.includes(origin)) return true

    const host = requestHost(request)
    if (!host) return false
    const sameHost = normalizeOrigin(`${requestProtocol(request)}://${host}`)
    return sameHost === origin
  }

  isPublicHost(request: { headers: Request['headers'] }): boolean {
    const host = requestHost(request)
    return host !== null && !hostIsLoopback(host)
  }

  private loadSessions(): void {
    this.sessions.clear()
    try {
      if (!fs.existsSync(this.sessionFile)) return
      const parsed = JSON.parse(fs.readFileSync(this.sessionFile, 'utf8')) as {
        sessions?: Record<string, Partial<RememberedSession>>
      }
      const entries = parsed?.sessions
      if (!entries || typeof entries !== 'object') return
      const now = Date.now()
      for (const [key, value] of Object.entries(entries)) {
        if (!/^[a-f0-9]{64}$/.test(key)) continue
        if (!value || !Number.isFinite(value.expiresAt) || !Number.isFinite(value.createdAt)) continue
        if ((value.expiresAt as number) <= now) continue
        this.sessions.set(key, {
          createdAt: value.createdAt as number,
          expiresAt: value.expiresAt as number,
          remembered: value.remembered === true,
        })
      }
      this.pruneSessions(now)
    } catch (error) {
      console.warn(
        `[magichand] could not read remembered sessions ${this.sessionFile}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }

  private persistSessions(): void {
    try {
      fs.mkdirSync(path.dirname(this.sessionFile), { recursive: true })
      const sessions: Record<string, RememberedSession> = {}
      for (const [key, value] of this.sessions) {
        if (value.remembered) sessions[key] = value
      }
      const temp = `${this.sessionFile}.${process.pid}.tmp`
      fs.writeFileSync(
        temp,
        `${JSON.stringify({ version: 1, sessions }, null, 2)}\n`,
        { mode: 0o600 },
      )
      fs.renameSync(temp, this.sessionFile)
      try {
        fs.chmodSync(this.sessionFile, 0o600)
      } catch {
        // Best-effort on filesystems without POSIX mode bits.
      }
    } catch (error) {
      console.warn(
        `[magichand] could not save remembered sessions ${this.sessionFile}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }

  private pruneSessions(now: number): void {
    for (const [key, record] of this.sessions) {
      if (record.expiresAt <= now) this.sessions.delete(key)
    }
    if (this.sessions.size <= MAX_SESSIONS) return
    const newest = [...this.sessions.entries()]
      .sort((a, b) => b[1].createdAt - a[1].createdAt)
      .slice(0, MAX_SESSIONS)
    this.sessions.clear()
    for (const [key, record] of newest) this.sessions.set(key, record)
  }

  private findSession(
    request: Request,
  ): { key: string; token: string; record: RememberedSession } | null {
    const token = parseCookies(firstHeader(request.headers.cookie) ?? undefined)[GATE_COOKIE]
    if (!token) return null
    const key = hashToken(token)
    const record = this.sessions.get(key)
    if (!record) return null
    if (record.expiresAt <= Date.now()) {
      this.sessions.delete(key)
      this.persistSessions()
      return null
    }
    return { key, token, record }
  }

  private isAuthenticated(request: Request): boolean {
    return this.findSession(request) !== null
  }

  /** Keep an actively used remembered device signed in (sliding half-life renewal). */
  private renewRememberedSession(
    request: Request,
    response: Response,
    session: { key: string; token: string; record: RememberedSession },
  ): void {
    if (!session.record.remembered) return
    const now = Date.now()
    if (session.record.expiresAt - now > this.rememberTtlMs / 2) return
    session.record.expiresAt = now + this.rememberTtlMs
    this.persistSessions()
    response.cookie(GATE_COOKIE, session.token, this.cookieOptions(request, this.rememberTtlMs))
  }

  private createSession(remembered: boolean, expiresAt: number): string {
    const token = randomBytes(32).toString('base64url')
    this.sessions.set(hashToken(token), {
      createdAt: Date.now(),
      expiresAt,
      remembered,
    })
    this.pruneSessions(Date.now())
    this.persistSessions()
    return token
  }

  private cookieOptions(
    request: Request,
    maxAge: number,
  ): {
    httpOnly: true
    sameSite: 'lax'
    secure: boolean
    path: '/'
    maxAge: number
  } {
    return {
      httpOnly: true,
      sameSite: 'lax',
      secure: request.secure || firstHeader(request.headers['x-forwarded-proto']) === 'https',
      path: '/',
      maxAge,
    }
  }

  private setSessionCookie(request: Request, response: Response, remember = false): void {
    const ttlMs = remember ? this.rememberTtlMs : this.ttlMs
    const id = this.createSession(remember, Date.now() + ttlMs)
    response.cookie(GATE_COOKIE, id, this.cookieOptions(request, ttlMs))
  }

  private clearSessionCookie(request: Request, response: Response): void {
    response.clearCookie(GATE_COOKIE, {
      httpOnly: true,
      sameSite: 'lax',
      secure: request.secure || firstHeader(request.headers['x-forwarded-proto']) === 'https',
      path: '/',
    })
  }

  private clientKey(request: Request): string {
    return (
      firstHeader(request.headers['cf-connecting-ip']) ??
      firstHeader(request.headers['x-forwarded-for']) ??
      request.ip ??
      request.socket.remoteAddress ??
      'unknown'
    )
  }

  private blockedFor(key: string): number {
    const record = this.failures.get(key)
    if (!record) return 0
    const now = Date.now()
    if (record.blockedUntil > now) return Math.ceil((record.blockedUntil - now) / 1000)
    if (now - record.firstAt > FAILURE_WINDOW_MS) this.failures.delete(key)
    return 0
  }

  private recordFailure(key: string): void {
    const now = Date.now()
    const record = this.failures.get(key)
    if (!record || now - record.firstAt > FAILURE_WINDOW_MS) {
      this.failures.set(key, { count: 1, firstAt: now, blockedUntil: 0 })
      return
    }
    record.count += 1
    if (record.count >= MAX_FAILURES) record.blockedUntil = now + FAILURE_BLOCK_MS
  }

  private clearFailures(key: string): void {
    this.failures.delete(key)
  }

  private sendAuthPage(
    request: Request,
    response: Response,
    kind: AuthPageKind,
    status: number,
    options: {
      heading?: string
      lede?: string
      body?: string
      error?: string | null
      success?: boolean
      canManage?: boolean
    } = {},
  ): void {
    void request
    const heading =
      options.heading ??
      (kind === 'login'
        ? 'Sign in to this workspace.'
        : kind === 'setup'
          ? 'Set an access password.'
          : kind === 'manage'
            ? 'Password & access.'
            : 'No access password configured.')
    const lede =
      options.lede ??
      (kind === 'login'
        ? 'This Magic Hand instance is password protected. Enter the administrator password to continue.'
        : kind === 'setup'
          ? 'Create the single administrator password for this Magic Hand instance.'
          : kind === 'manage'
            ? 'Manage the password for this instance.'
            : '')
    const body =
      options.body ??
      (kind === 'login'
        ? loginBody()
        : kind === 'setup'
          ? setupBody()
          : kind === 'manage'
            ? manageBody(options.canManage ?? true)
            : noticeBody())

    response
      .status(status)
      .setHeader('Cache-Control', 'no-store')
      .setHeader('Referrer-Policy', 'no-referrer')
      .type('html')
      .send(
        authPage({
          kind,
          heading,
          lede,
          body,
          error: options.error,
          success: options.success,
        }),
      )
  }

  private showGate(request: Request, response: Response): void {
    if (!this.enabled) {
      if (this.isPublicHost(request)) {
        this.sendAuthPage(request, response, 'notice', 403)
        return
      }
      this.sendAuthPage(request, response, 'setup', 200)
      return
    }
    if (this.isAuthenticated(request)) {
      const canManage = !this.isPublicHost(request)
      this.sendAuthPage(request, response, 'manage', 200, {
        success: request.query.updated === '1',
        canManage,
        ...(canManage
          ? {}
          : {
              heading: 'You are signed in.',
              lede:
                'Password changes are available from localhost on the machine running Magic Hand.',
            }),
      })
      return
    }
    this.sendAuthPage(request, response, 'login', 200)
  }

  private submitGate(request: Request, response: Response): void {
    if (!this.enabled) {
      if (this.isPublicHost(request)) {
        this.sendAuthPage(request, response, 'notice', 403)
        return
      }
      const password = typeof request.body?.password === 'string' ? request.body.password : ''
      const confirm = typeof request.body?.confirm === 'string' ? request.body.confirm : ''
      const problem = passwordProblem(password) ?? (password === confirm ? null : 'The two passwords do not match.')
      if (problem) {
        this.sendAuthPage(request, response, 'setup', 400, { error: problem })
        return
      }
      try {
        this.passwords.setPassword(password)
      } catch (error) {
        this.sendAuthPage(request, response, 'setup', 500, {
          error: `Could not save the password: ${error instanceof Error ? error.message : String(error)}`,
        })
        return
      }
      this.clearFailures(this.clientKey(request))
      this.setSessionCookie(request, response, rememberRequested(request))
      response.redirect(303, '/')
      return
    }

    const key = this.clientKey(request)
    const blocked = this.blockedFor(key)
    if (blocked > 0) {
      response.setHeader('Retry-After', String(blocked))
      this.sendAuthPage(request, response, 'login', 429, {
        error: `Too many attempts. Try again in ${blocked} seconds.`,
      })
      return
    }

    const password = typeof request.body?.password === 'string' ? request.body.password : ''
    if (!password || !this.passwords.verify(password)) {
      this.recordFailure(key)
      this.sendAuthPage(request, response, 'login', 401, { error: 'That password is not correct.' })
      return
    }

    this.clearFailures(key)
    this.setSessionCookie(request, response, rememberRequested(request))
    response.redirect(303, '/')
  }

  private changePassword(request: Request, response: Response): void {
    if (!this.enabled) {
      this.sendAuthPage(request, response, 'notice', 403)
      return
    }
    const currentSession = this.findSession(request)
    if (!currentSession) {
      this.sendAuthPage(request, response, 'login', 401, {
        error: 'Sign in before changing the password.',
      })
      return
    }
    if (this.isPublicHost(request)) {
      this.sendAuthPage(request, response, 'manage', 403, {
        canManage: false,
        heading: 'Password changes need localhost.',
        error: 'For safety, change the password from localhost on the machine running Magic Hand.',
      })
      return
    }

    const current = typeof request.body?.current === 'string' ? request.body.current : ''
    const next = typeof request.body?.next === 'string' ? request.body.next : ''
    const confirm = typeof request.body?.confirm === 'string' ? request.body.confirm : ''
    const problem = passwordProblem(next) ?? (next === confirm ? null : 'The two new passwords do not match.')
    if (problem) {
      this.sendAuthPage(request, response, 'manage', 400, { error: problem, canManage: true })
      return
    }
    if (!current || !this.passwords.verify(current)) {
      this.sendAuthPage(request, response, 'manage', 400, {
        error: 'The current password is not correct.',
        canManage: true,
      })
      return
    }
    try {
      this.passwords.setPassword(next)
    } catch (error) {
      this.sendAuthPage(request, response, 'manage', 500, {
        error: `Could not update the password: ${error instanceof Error ? error.message : String(error)}`,
        canManage: true,
      })
      return
    }
    this.sessions.clear()
    this.persistSessions()
    this.clearFailures(this.clientKey(request))
    this.setSessionCookie(request, response, currentSession.record.remembered)
    response.redirect(303, `${GATE_PATH}?updated=1`)
  }

  private logout(request: Request, response: Response): void {
    const session = this.findSession(request)
    if (session) {
      this.sessions.delete(session.key)
      this.persistSessions()
    }
    this.clearSessionCookie(request, response)
    response.redirect(303, GATE_PATH)
  }

  private handleGate(request: Request, response: Response): void {
    const path = request.path.length > 1 && request.path.endsWith('/')
      ? request.path.slice(0, -1)
      : request.path

    if (path === GATE_PATH) {
      if (request.method === 'GET') {
        this.showGate(request, response)
        return
      }
      if (request.method === 'POST') {
        this.submitGate(request, response)
        return
      }
      response.status(405).type('text/plain').send('Method not allowed.')
      return
    }

    if (path === `${GATE_PATH}/password`) {
      if (request.method !== 'POST') {
        response.redirect(303, GATE_PATH)
        return
      }
      this.changePassword(request, response)
      return
    }

    if (path === `${GATE_PATH}/logout`) {
      if (request.method !== 'POST') {
        response.redirect(303, GATE_PATH)
        return
      }
      this.logout(request, response)
      return
    }

    response.status(404).type('text/plain').send('Not found.')
  }

  readonly middleware = (request: Request, response: Response, next: NextFunction): void => {
    const gatePath = request.path === GATE_PATH || request.path.startsWith(`${GATE_PATH}/`)

    if (!this.enabled) {
      if (this.isPublicHost(request)) {
        this.sendAuthPage(request, response, 'notice', 403)
        return
      }
      if (gatePath) {
        this.handleGate(request, response)
        return
      }
      next()
      return
    }

    if (request.method === 'GET' && request.path === '/favicon.svg') {
      next()
      return
    }

    if (gatePath) {
      this.handleGate(request, response)
      return
    }

    const session = this.findSession(request)
    if (session) {
      this.renewRememberedSession(request, response, session)
      next()
      return
    }

    if (request.path.startsWith('/api')) {
      response.setHeader('Cache-Control', 'no-store')
      response.status(401).json({
        error: 'This Magic Hand instance requires a password. Open /__gate and sign in.',
      })
      return
    }

    this.sendAuthPage(request, response, 'login', 200)
  }
}
