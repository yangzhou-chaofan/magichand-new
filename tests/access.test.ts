import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AccessGate,
  hostIsLoopback,
  normalizeOrigin,
  parsePublicOrigins,
} from '../server/access'
import {
  PasswordService,
  passwordProblem,
  type ScryptParams,
} from '../server/password'

const TEST_PARAMS: ScryptParams = { n: 1024, r: 8, p: 1, keylen: 32 }
const PASSWORD = 'correct horse battery staple'

const servers: Server[] = []
const directories: string[] = []

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve())
        }),
    ),
  )
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

function temporaryPasswordFile(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'magichand-auth-'))
  directories.push(directory)
  return path.join(directory, 'auth.json')
}

function newPasswordService(configured = false): PasswordService {
  const service = new PasswordService(temporaryPasswordFile(), TEST_PARAMS)
  if (configured) service.setPassword(PASSWORD)
  return service
}

async function startHarness(
  passwords: PasswordService,
  options: { publicOrigins?: string[]; sessionTtlMs?: number; rememberTtlMs?: number } = {},
): Promise<{ base: string; gate: AccessGate }> {
  const gate = new AccessGate({
    passwords,
    publicOrigins: options.publicOrigins,
    sessionTtlMs: options.sessionTtlMs,
    rememberTtlMs: options.rememberTtlMs,
  })
  const app = express()
  app.use(express.urlencoded({ extended: false }))
  app.use(gate.middleware)
  app.use((request, response, next) => {
    if (request.path.startsWith('/api') && !gate.isOriginAllowed(request)) {
      response.status(403).json({ error: 'origin rejected' })
      return
    }
    next()
  })
  app.get('/api/ping', (_request, response) => response.json({ ok: true }))
  app.get('/', (_request, response) => response.type('html').send('APP'))

  const server = await new Promise<Server>((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener))
  })
  servers.push(server)
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    gate,
  }
}

function fakeRequest(headers: Record<string, string>): any {
  return { headers, secure: false }
}

function form(fields: Record<string, string>): {
  body: string
  headers: Record<string, string>
} {
  return {
    body: new URLSearchParams(fields).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  }
}

function sessionCookie(response: Response): string {
  const cookie = response.headers.getSetCookie()[0]
  expect(cookie).toBeTruthy()
  return cookie.split(';')[0]
}

async function setup(base: string, password = PASSWORD): Promise<Response> {
  const encoded = form({ password, confirm: password })
  return fetch(`${base}/__gate`, {
    method: 'POST',
    headers: encoded.headers,
    body: encoded.body,
    redirect: 'manual',
  })
}

async function signIn(base: string, password = PASSWORD): Promise<Response> {
  const encoded = form({ password })
  return fetch(`${base}/__gate`, {
    method: 'POST',
    headers: encoded.headers,
    body: encoded.body,
    redirect: 'manual',
  })
}

describe('origin helpers', () => {
  it('normalizes and de-duplicates public origins', () => {
    expect(normalizeOrigin('HTTPS://Example.com/path?q=1')).toBe('https://example.com')
    expect(normalizeOrigin('ftp://example.com')).toBeNull()
    expect(normalizeOrigin('not an origin')).toBeNull()
    expect(
      parsePublicOrigins('https://one.example/, https://TWO.example, https://one.example'),
    ).toEqual(['https://one.example', 'https://two.example'])
  })

  it('recognizes loopback hosts', () => {
    expect(hostIsLoopback('localhost:4318')).toBe(true)
    expect(hostIsLoopback('127.0.0.1:4318')).toBe(true)
    expect(hostIsLoopback('[::1]:4318')).toBe(true)
    expect(hostIsLoopback('www.example.com')).toBe(false)
    expect(hostIsLoopback('192.168.1.20:4318')).toBe(false)
    expect(hostIsLoopback(null)).toBe(false)
  })
})

describe('password storage', () => {
  it('enforces the password length policy', () => {
    expect(passwordProblem('too-short')).toMatch(/at least 12/)
    expect(passwordProblem('x'.repeat(257))).toMatch(/at most 256/)
    expect(passwordProblem('x'.repeat(12))).toBeNull()
  })

  it('stores only a fresh salted hash and verifies it after reload', () => {
    const file = temporaryPasswordFile()
    const service = new PasswordService(file, TEST_PARAMS)
    service.setPassword(PASSWORD)
    const first = fs.readFileSync(file, 'utf8')
    expect(first).not.toContain(PASSWORD)
    expect(first).toContain('"algorithm": "scrypt"')
    expect(service.verify(PASSWORD)).toBe(true)
    expect(service.verify('wrong password')).toBe(false)

    service.setPassword(PASSWORD)
    expect(fs.readFileSync(file, 'utf8')).not.toBe(first)
    expect(new PasswordService(file, TEST_PARAMS).verify(PASSWORD)).toBe(true)
    expect(fs.statSync(file).mode & 0o077).toBe(0)
  })

  it('removes the password record', () => {
    const file = temporaryPasswordFile()
    const service = new PasswordService(file, TEST_PARAMS)
    service.setPassword(PASSWORD)
    service.remove()
    expect(service.configured).toBe(false)
    expect(fs.existsSync(file)).toBe(false)
  })

  it('fails closed rather than throwing on a corrupt file', () => {
    const file = temporaryPasswordFile()
    fs.writeFileSync(file, '{nope')
    const service = new PasswordService(file, TEST_PARAMS)
    expect(service.configured).toBe(false)
    expect(service.error).toBeTruthy()
    expect(service.verify(PASSWORD)).toBe(false)
  })
})

describe('AccessGate origin policy', () => {
  it('allows only loopback browser origins while local access is open', () => {
    const gate = new AccessGate({
      passwords: newPasswordService(false),
      publicOrigins: ['https://public.example'],
    })
    expect(gate.enabled).toBe(false)
    expect(gate.isOriginAllowed(fakeRequest({}))).toBe(true)
    expect(gate.isOriginAllowed(fakeRequest({ origin: 'http://localhost:5173' }))).toBe(true)
    expect(gate.isOriginAllowed(fakeRequest({ origin: 'http://192.168.1.20:4318' }))).toBe(false)
    expect(gate.isOriginAllowed(fakeRequest({ origin: 'https://public.example' }))).toBe(false)
  })

  it('accepts configured or same-tunnel public origins when a password is set', () => {
    const gate = new AccessGate({
      passwords: newPasswordService(true),
      publicOrigins: ['https://public.example', 'https://other.example'],
    })
    expect(gate.isOriginAllowed(fakeRequest({ origin: 'https://public.example' }))).toBe(true)
    expect(
      gate.isOriginAllowed(
        fakeRequest({
          origin: 'https://tunnel.example',
          host: 'tunnel.example',
          'x-forwarded-proto': 'https',
        }),
      ),
    ).toBe(true)
    expect(
      gate.isOriginAllowed(
        fakeRequest({
          origin: 'https://tunnel.example',
          'x-forwarded-host': 'tunnel.example',
          'x-forwarded-proto': 'https, http',
        }),
      ),
    ).toBe(true)
    expect(gate.isOriginAllowed(fakeRequest({ origin: 'https://evil.example' }))).toBe(false)
  })

  it('distinguishes public and loopback forwarded hosts', () => {
    const gate = new AccessGate({ passwords: newPasswordService(false) })
    expect(gate.isPublicHost(fakeRequest({ host: '127.0.0.1:4318' }))).toBe(false)
    expect(gate.isPublicHost(fakeRequest({ host: 'tunnel.example' }))).toBe(true)
    expect(
      gate.isPublicHost(
        fakeRequest({ host: '127.0.0.1:4318', 'x-forwarded-host': 'tunnel.example' }),
      ),
    ).toBe(true)
  })
})

describe('password gate over HTTP', () => {
  it('blocks public hosts until a password is configured', async () => {
    const { base } = await startHarness(newPasswordService(false), {
      publicOrigins: ['https://public.example'],
    })
    const local = await fetch(`${base}/`)
    expect(local.status).toBe(200)

    const publicPage = await fetch(`${base}/`, {
      headers: { 'x-forwarded-host': 'public.example' },
    })
    expect(publicPage.status).toBe(403)
    expect(await publicPage.text()).toMatch(/No access password configured/)

    const attemptedSetup = form({ password: PASSWORD, confirm: PASSWORD })
    const blockedSetup = await fetch(`${base}/__gate`, {
      method: 'POST',
      headers: { ...attemptedSetup.headers, 'x-forwarded-host': 'public.example' },
      body: attemptedSetup.body,
      redirect: 'manual',
    })
    expect(blockedSetup.status).toBe(403)
    expect(blockedSetup.headers.get('set-cookie')).toBeNull()
  })

  it('runs first-run setup only from localhost, then protects pages and APIs', async () => {
    const passwords = newPasswordService(false)
    const { base } = await startHarness(passwords)

    const setupPage = await fetch(`${base}/__gate`)
    expect(setupPage.status).toBe(200)
    const setupPageHtml = await setupPage.text()
    expect(setupPageHtml).toContain('Set an access password.')
    expect(setupPageHtml).toContain('Remember this device for 90 days')

    const short = await setup(base, 'short')
    expect(short.status).toBe(400)
    expect(short.headers.get('set-cookie')).toBeNull()

    const mismatchEncoded = form({ password: PASSWORD, confirm: 'different password' })
    const mismatch = await fetch(`${base}/__gate`, {
      method: 'POST',
      headers: mismatchEncoded.headers,
      body: mismatchEncoded.body,
      redirect: 'manual',
    })
    expect(mismatch.status).toBe(400)

    const ok = await setup(base)
    expect(ok.status).toBe(303)
    expect(ok.headers.get('location')).toBe('/')
    const cookie = sessionCookie(ok)
    expect(cookie).toContain('magichand_gate=')

    const apiWithoutCookie = await fetch(`${base}/api/ping`)
    expect(apiWithoutCookie.status).toBe(401)

    const apiWithCookie = await fetch(`${base}/api/ping`, { headers: { cookie } })
    expect(apiWithCookie.status).toBe(200)

    const pageWithoutCookie = await fetch(`${base}/`)
    expect(pageWithoutCookie.status).toBe(200)
    const loginPage = await pageWithoutCookie.text()
    expect(loginPage).toContain('Sign in to this workspace.')
    expect(loginPage).toContain('Remember this device for 90 days')

    const manage = await fetch(`${base}/__gate`, { headers: { cookie } })
    expect(manage.status).toBe(200)
    expect(await manage.text()).toContain('Change password')
  })

  it('uses Secure cookies when TLS terminates at a proxy', async () => {
    const { base } = await startHarness(newPasswordService(false))
    const response = await fetch(`${base}/__gate`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-forwarded-proto': 'https',
      },
      body: new URLSearchParams({ password: PASSWORD, confirm: PASSWORD }).toString(),
      redirect: 'manual',
    })
    const cookie = response.headers.getSetCookie()[0]
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('SameSite=Lax')
    expect(cookie).toContain('Secure')
  })

  it('lets a tunneled host sign in and use the API after a password exists', async () => {
    const { base } = await startHarness(newPasswordService(true))
    const encoded = form({ password: PASSWORD })
    const login = await fetch(`${base}/__gate`, {
      method: 'POST',
      headers: {
        ...encoded.headers,
        'x-forwarded-host': 'public.example',
        'x-forwarded-proto': 'http',
      },
      body: encoded.body,
      redirect: 'manual',
    })
    expect(login.status).toBe(303)
    const cookie = sessionCookie(login)

    const page = await fetch(`${base}/`, {
      headers: { cookie, 'x-forwarded-host': 'public.example', 'x-forwarded-proto': 'http' },
    })
    expect(page.status).toBe(200)
    expect(await page.text()).toBe('APP')

    const api = await fetch(`${base}/api/ping`, {
      headers: {
        cookie,
        'x-forwarded-host': 'public.example',
        'x-forwarded-proto': 'http',
        origin: 'http://public.example',
      },
    })
    expect(api.status).toBe(200)
  })

  it('logs in, throttles repeated failures, and logs out', async () => {
    const { base } = await startHarness(newPasswordService(true))

    const wrong = await signIn(base, 'not the right password')
    expect(wrong.status).toBe(401)
    expect(wrong.headers.get('set-cookie')).toBeNull()

    const login = await signIn(base)
    expect(login.status).toBe(303)
    expect(login.headers.get('location')).toBe('/')
    const cookie = sessionCookie(login)

    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await signIn(base, 'still wrong')).status).toBe(401)
    }
    const limited = await signIn(base, 'still wrong')
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toBeTruthy()
    expect(await limited.text()).toContain('Too many attempts')

    const logout = await fetch(`${base}/__gate/logout`, {
      method: 'POST',
      headers: { cookie },
      redirect: 'manual',
    })
    expect(logout.status).toBe(303)
    expect(logout.headers.get('set-cookie')).toMatch(/magichand_gate=;/)

    const afterLogout = await fetch(`${base}/api/ping`, { headers: { cookie } })
    expect(afterLogout.status).toBe(401)
  })

  it('changes the password only from localhost and invalidates other sessions', async () => {
    const { base } = await startHarness(newPasswordService(true))
    const firstLogin = await signIn(base)
    const firstCookie = sessionCookie(firstLogin)
    const secondLogin = await signIn(base)
    const secondCookie = sessionCookie(secondLogin)

    const blockedRemote = await fetch(`${base}/__gate/password`, {
      method: 'POST',
      headers: {
        ...form({ current: PASSWORD, next: 'another long password', confirm: 'another long password' }).headers,
        cookie: firstCookie,
        'x-forwarded-host': 'public.example',
      },
      body: form({ current: PASSWORD, next: 'another long password', confirm: 'another long password' }).body,
      redirect: 'manual',
    })
    expect(blockedRemote.status).toBe(403)

    const wrongCurrent = await fetch(`${base}/__gate/password`, {
      method: 'POST',
      headers: { ...form({ current: 'wrong current', next: 'another long password', confirm: 'another long password' }).headers, cookie: firstCookie },
      body: form({ current: 'wrong current', next: 'another long password', confirm: 'another long password' }).body,
      redirect: 'manual',
    })
    expect(wrongCurrent.status).toBe(400)

    const nextEncoded = form({
      current: PASSWORD,
      next: 'another long password',
      confirm: 'another long password',
    })
    const changed = await fetch(`${base}/__gate/password`, {
      method: 'POST',
      headers: { ...nextEncoded.headers, cookie: firstCookie },
      body: nextEncoded.body,
      redirect: 'manual',
    })
    expect(changed.status).toBe(303)
    expect(changed.headers.get('location')).toBe('/__gate?updated=1')
    const newCookie = sessionCookie(changed)

    expect((await fetch(`${base}/api/ping`, { headers: { cookie: firstCookie } })).status).toBe(401)
    expect((await fetch(`${base}/api/ping`, { headers: { cookie: secondCookie } })).status).toBe(401)
    expect((await fetch(`${base}/api/ping`, { headers: { cookie: newCookie } })).status).toBe(200)

    expect((await signIn(base, PASSWORD)).status).toBe(401)
    const relogin = await signIn(base, 'another long password')
    expect(relogin.status).toBe(303)
  })

  it('remembers a device across restarts and forgets it on logout', async () => {
    const passwordFile = temporaryPasswordFile()
    const passwords = new PasswordService(passwordFile, TEST_PARAMS)
    passwords.setPassword(PASSWORD)
    const { base } = await startHarness(passwords)

    const loginBody = form({ password: PASSWORD, remember: '1' })
    const login = await fetch(`${base}/__gate`, {
      method: 'POST',
      headers: loginBody.headers,
      body: loginBody.body,
      redirect: 'manual',
    })
    expect(login.status).toBe(303)
    const cookie = sessionCookie(login)
    const rawToken = cookie.slice(cookie.indexOf('=') + 1)
    const setCookie = login.headers.get('set-cookie') ?? ''
    expect(setCookie).toContain('Max-Age=7776000')
    expect(setCookie).toContain('HttpOnly')
    expect((await fetch(`${base}/api/ping`, { headers: { cookie } })).status).toBe(200)

    const sessionFile = path.join(path.dirname(passwordFile), 'auth-sessions.json')
    expect(fs.existsSync(sessionFile)).toBe(true)
    const stored = JSON.parse(fs.readFileSync(sessionFile, 'utf8'))
    expect(Object.keys(stored.sessions)).toHaveLength(1)
    expect(fs.readFileSync(sessionFile, 'utf8')).not.toContain(rawToken)

    const restarted = await startHarness(new PasswordService(passwordFile, TEST_PARAMS))
    expect((await fetch(`${restarted.base}/api/ping`, { headers: { cookie } })).status).toBe(200)

    const logout = await fetch(`${restarted.base}/__gate/logout`, {
      method: 'POST',
      headers: { cookie },
      redirect: 'manual',
    })
    expect(logout.status).toBe(303)
    expect((await fetch(`${restarted.base}/api/ping`, { headers: { cookie } })).status).toBe(401)

    const restartedAgain = await startHarness(new PasswordService(passwordFile, TEST_PARAMS))
    expect((await fetch(`${restartedAgain.base}/api/ping`, { headers: { cookie } })).status).toBe(401)
  })

  it('does not restore an unremembered session after a restart', async () => {
    const passwordFile = temporaryPasswordFile()
    const passwords = new PasswordService(passwordFile, TEST_PARAMS)
    passwords.setPassword(PASSWORD)
    const { base } = await startHarness(passwords)
    const login = await signIn(base)
    expect(login.headers.get('set-cookie')).toContain('Max-Age=43200')
    const cookie = sessionCookie(login)

    const restarted = await startHarness(new PasswordService(passwordFile, TEST_PARAMS))
    expect((await fetch(`${restarted.base}/api/ping`, { headers: { cookie } })).status).toBe(401)
  })

  it('revokes remembered devices on password change across restarts', async () => {
    const passwordFile = temporaryPasswordFile()
    const passwords = new PasswordService(passwordFile, TEST_PARAMS)
    passwords.setPassword(PASSWORD)
    const { base } = await startHarness(passwords)
    const login = await fetch(`${base}/__gate`, {
      method: 'POST',
      headers: form({ password: PASSWORD, remember: '1' }).headers,
      body: form({ password: PASSWORD, remember: '1' }).body,
      redirect: 'manual',
    })
    const cookie = sessionCookie(login)

    const nextPassword = 'another long remembered password'
    const changeBody = form({ current: PASSWORD, next: nextPassword, confirm: nextPassword })
    const changed = await fetch(`${base}/__gate/password`, {
      method: 'POST',
      headers: { ...changeBody.headers, cookie },
      body: changeBody.body,
      redirect: 'manual',
    })
    expect(changed.status).toBe(303)
    const newCookie = sessionCookie(changed)

    const restarted = await startHarness(new PasswordService(passwordFile, TEST_PARAMS))
    expect((await fetch(`${restarted.base}/api/ping`, { headers: { cookie } })).status).toBe(401)
    expect((await fetch(`${restarted.base}/api/ping`, { headers: { cookie: newCookie } })).status).toBe(200)
  })

  it('expires sessions', async () => {
    const { base } = await startHarness(newPasswordService(true), { sessionTtlMs: 30 })
    const login = await signIn(base)
    const cookie = sessionCookie(login)
    await new Promise((resolve) => setTimeout(resolve, 70))
    expect((await fetch(`${base}/api/ping`, { headers: { cookie } })).status).toBe(401)
  })

  it('enforces same-origin / allowed public origins on authenticated APIs', async () => {
    const { base } = await startHarness(newPasswordService(true), {
      publicOrigins: ['https://public.example'],
    })
    const login = await signIn(base)
    const cookie = sessionCookie(login)

    const allowed = await fetch(`${base}/api/ping`, {
      headers: { cookie, origin: 'https://public.example' },
    })
    expect(allowed.status).toBe(200)

    const blocked = await fetch(`${base}/api/ping`, {
      headers: { cookie, origin: 'https://evil.example' },
    })
    expect(blocked.status).toBe(403)

    const tunnel = await fetch(`${base}/api/ping`, {
      headers: {
        cookie,
        origin: 'https://tunnel.example',
        'x-forwarded-host': 'tunnel.example',
        'x-forwarded-proto': 'https',
      },
    })
    expect(tunnel.status).toBe(200)
  })
})
