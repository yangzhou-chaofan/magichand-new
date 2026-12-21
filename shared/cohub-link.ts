/**
 * Parse a Cohub chat reference: a raw chat id or any Cohub session link.
 *
 * Supported shapes include:
 *   - 6d7fc4a1-4f76-4c37-bba0-766e9385921a
 *   - https://cohub.live/sessions/6d7fc4a1-4f76-4c37-bba0-766e9385921a
 *   - https://cohub.live/<username>/<space>/sessions/<chatId>?tab=1
 *   - cohub.live/sessions/<chatId>
 */
const CHAT_ID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i
const BARE_CHAT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export interface ParsedCohubChatLink {
  chatId: string
  /** `<username>/<space>` when the link carries a Space path; null for short links. */
  spaceRef: string | null
}

function parseUrl(raw: string): URL | null {
  let candidate = raw
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {
    if (!/^(?:www\.)?cohub\.live\//i.test(candidate)) return null
    candidate = `https://${candidate}`
  }
  try {
    return new URL(candidate)
  } catch {
    return null
  }
}

export function parseCohubChatLink(input: string): ParsedCohubChatLink | null {
  const raw = input.trim()
  if (!raw) return null
  if (BARE_CHAT_ID_RE.test(raw)) return { chatId: raw.toLowerCase(), spaceRef: null }

  const url = parseUrl(raw)
  if (url) {
    const segments = url.pathname
      .split('/')
      .filter(Boolean)
      .map((part) => {
        try {
          return decodeURIComponent(part)
        } catch {
          return part
        }
      })
    const sessionsIndex = segments.findIndex((part) => part.toLowerCase() === 'sessions')
    if (sessionsIndex >= 0) {
      const id = segments[sessionsIndex + 1] ?? ''
      if (BARE_CHAT_ID_RE.test(id)) {
        const before = segments.slice(0, sessionsIndex)
        return {
          chatId: id.toLowerCase(),
          spaceRef: before.length >= 2 ? `${before.at(-2)}/${before.at(-1)}` : null,
        }
      }
      return null
    }
  }

  // Keep accepting a chat id embedded in surrounding text (for example a
  // copied mention) as long as it is a valid UUID.
  const match = raw.match(CHAT_ID_RE)
  return match ? { chatId: match[0].toLowerCase(), spaceRef: null } : null
}

/** Normalize any supported Cohub chat reference to its lowercase chat id. */
export function normalizeCohubChatRef(input: string): string | null {
  return parseCohubChatLink(input)?.chatId ?? null
}
