// Production only. Vite's development server already handles hot updates.
;(() => {
  const assets = html => [...html.matchAll(/(?:src|href)="(\/assets\/index-[\w-]+\.(?:js|css))"/g)]
    .map(match => match[1]).sort().join('|')
  const current = assets(document.head.innerHTML)
  if (!current.includes('.js')) return

  let checking = false
  let lastInput = 0
  const busy = () => document.hidden || Date.now() - lastInput < 5000 ||
    document.querySelector('[role="dialog"], .composer__refs, .composer__send.is-loading, [contenteditable="true"], :active:not(html):not(body)') ||
    document.activeElement?.matches('input, textarea, select') ||
    [...document.querySelectorAll('textarea')].some(field => field.value.length > 0)

  async function check() {
    if (checking || busy()) return
    checking = true
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 8000)
    try {
      const response = await fetch('/index.html', { cache: 'no-store', signal: controller.signal })
      if (!response.ok || response.redirected) return
      const html = await response.text()
      if (!html.includes('id="root"')) return
      const next = assets(html)
      if (next === current) {
        sessionStorage.removeItem('magichand.reloadTarget')
        return
      }
      if (!next.includes('.js') || !next.includes('.css') || busy()) return
      // A stale shell served by a proxy must not cause a reload loop.
      if (sessionStorage.getItem('magichand.reloadTarget') === next) return
      sessionStorage.setItem('magichand.reloadTarget', next)
      location.reload()
    } catch {
      // Offline, partial deployment or storage disabled: leave the open tree intact.
    } finally {
      clearTimeout(timeout)
      checking = false
    }
  }

  for (const event of ['keydown', 'input', 'pointerdown', 'wheel']) {
    window.addEventListener(event, () => { lastInput = Date.now() }, { passive: true, capture: true })
  }
  document.addEventListener('visibilitychange', check)
  window.addEventListener('online', check)
  setInterval(check, 30000)
})()
