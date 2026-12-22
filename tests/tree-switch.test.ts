import { describe, expect, it } from 'vitest'
import type { SessionRecord } from '../shared/types'
import { nextTreeId } from '../src/lib/tree-switch'

const now = '2026-01-01T00:00:00.000Z'
function session(id: string, archived = false): SessionRecord {
  return {
    id,
    dshSessionId: `dsh-${id}`,
    title: id,
    createdAt: now,
    updatedAt: now,
    ...(archived ? { archivedAt: now } : {}),
  }
}

const sessions = [session('a'), session('b'), session('c')]

describe('tree switching order', () => {
  it('moves down and up through active trees with wrap-around', () => {
    expect(nextTreeId(sessions, 'a', 'down')).toBe('b')
    expect(nextTreeId(sessions, 'b', 'down')).toBe('c')
    expect(nextTreeId(sessions, 'c', 'down')).toBe('a')
    expect(nextTreeId(sessions, 'a', 'up')).toBe('c')
    expect(nextTreeId(sessions, 'b', 'up')).toBe('a')
  })

  it('enters from the matching end when starting at the forest index', () => {
    expect(nextTreeId(sessions, null, 'down')).toBe('a')
    expect(nextTreeId(sessions, null, 'up')).toBe('c')
  })

  it('ignores archived trees and handles empty forests', () => {
    const mixed = [session('a'), session('old', true), session('b')]
    expect(nextTreeId(mixed, 'a', 'down')).toBe('b')
    expect(nextTreeId(mixed, 'b', 'up')).toBe('a')
    expect(nextTreeId([], null, 'down')).toBeNull()
  })
})
