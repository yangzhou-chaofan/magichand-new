import { expect, it } from 'vitest'
import { nodeHistory } from '../src/lib/node-history'

const a = { id: 'a', createdAt: '2026-01-01T00:00:00Z' }
const b = { id: 'b', createdAt: '2026-01-02T00:00:00Z' }
const c = { ...b, id: 'c' }

it('walks backward by creation time, preserving batch insertion order', () => {
  const nodes = [b, a, c]
  expect(nodeHistory(nodes, null)).toEqual({ latest: c, previous: b })
  expect(nodeHistory(nodes, 'c').previous).toBe(b)
  expect(nodeHistory(nodes, 'b').previous).toBe(a)
  expect(nodeHistory(nodes, 'a').previous).toBeUndefined()
  expect(nodes).toEqual([b, a, c])
})

it('keeps the cursor on new arrivals and falls back if filtered out', () => {
  expect(nodeHistory([a, b, c], 'b').previous).toBe(a)
  expect(nodeHistory([a, c], 'b').previous).toBe(a)
  expect(nodeHistory([c], null).previous).toBeUndefined()
  expect(nodeHistory([], null).latest).toBeUndefined()
})
