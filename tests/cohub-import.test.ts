import { describe, expect, it } from 'vitest'
import { normalizeCohubChatRef, parseCohubChatLink } from '../shared/cohub-link'

const CHAT = '6d7fc4a1-4f76-4c37-bba0-766e9385921a'

describe('Cohub chat references', () => {
  it('accepts raw ids and cohub.live session links', () => {
    expect(normalizeCohubChatRef(CHAT)).toBe(CHAT)
    expect(normalizeCohubChatRef(`  ${CHAT.toUpperCase()}  `)).toBe(CHAT)
    expect(normalizeCohubChatRef(`https://cohub.live/sessions/${CHAT}`)).toBe(CHAT)
    expect(normalizeCohubChatRef(`https://cohub.live/foo/neta-seo/sessions/${CHAT}`)).toBe(CHAT)
    expect(normalizeCohubChatRef(`https://cohub.live/foo/neta-seo/sessions/${CHAT}?tab=1`)).toBe(CHAT)
  })

  it('accepts short links, scheme-less links and trailing slashes', () => {
    expect(normalizeCohubChatRef(`https://cohub.live/sessions/${CHAT}/`)).toBe(CHAT)
    expect(normalizeCohubChatRef(`https://www.cohub.live/sessions/${CHAT}#turns`)).toBe(CHAT)
    expect(normalizeCohubChatRef(`cohub.live/sessions/${CHAT}`)).toBe(CHAT)
    expect(normalizeCohubChatRef(`https://cohub.live/en/sessions/${CHAT}`)).toBe(CHAT)
  })

  it('extracts the Space path when present', () => {
    expect(parseCohubChatLink(`https://cohub.live/sessions/${CHAT}`)).toEqual({
      chatId: CHAT,
      spaceRef: null,
    })
    expect(parseCohubChatLink(`https://cohub.live/foo/neta-seo/sessions/${CHAT}`)).toEqual({
      chatId: CHAT,
      spaceRef: 'foo/neta-seo',
    })
  })

  it('rejects empty or unrelated text', () => {
    expect(normalizeCohubChatRef('')).toBeNull()
    expect(normalizeCohubChatRef('not a chat link')).toBeNull()
    expect(normalizeCohubChatRef('https://cohub.live/foo/neta-seo/sessions/')).toBeNull()
    expect(normalizeCohubChatRef('https://cohub.live/foo/neta-seo/sessions/not-a-chat')).toBeNull()
  })
})
