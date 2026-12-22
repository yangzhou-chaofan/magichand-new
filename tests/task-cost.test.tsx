import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ForestStore } from '../server/store'
import type { RuntimeInfo } from '../shared/types'
import { TaskCost, taskCostText } from '../src/components/TaskCost'
import { TaskSummary } from '../src/components/TaskSummary'

const runtime: RuntimeInfo = {
  mode: 'live', status: 'ready', provider: 'cohub', model: 'gpt-6.3-astra',
  label: 'Test', error: null, cwd: '/tmp', pendingApprovals: [],
}
let dir: string
let store: ForestStore
let id: string
const settled = { turnId: 'one', usd: 0.13365520000000003 }
const history = {
  ...settled, prompt: 'Review', startedAt: '2026-12-22T01:30:27.756Z', completedAt: '2026-12-22T01:30:48.747Z',
}
const done = {
  status: 'done' as const, startedAt: '2026-12-22T01:30:27.018Z',
  completedAt: '2026-12-22T01:30:48.915Z', execDshSessionId: 'chat-a',
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-turn-cost-'))
  store = new ForestStore(path.join(dir, 'state.json'), runtime)
  id = store.createTask({ prompt: 'Review', mode: 'new' }).node.id
})
afterEach(() => {
  store.persist()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('todo model cost', () => {
  it('shows two decimal places below duration and in detail', () => {
    store.updateNode(id, done)
    store.recordTurnCost(id, settled)
    const node = store.nodeById(id)!
    const card = renderToStaticMarkup(<TaskSummary node={node} index={0} />)
    expect(card).toMatch(/DURATION.*task-cost.*COST.*>\$0\.13<\/span>/)
    expect(card.split('task-summary__prompt')[0]).not.toContain('task-cost')
    expect(renderToStaticMarkup(<TaskCost node={node} detail />)).toContain('>Est. cost $0.13</span>')
    expect(taskCostText({ ...node, turnCosts: [{ ...settled, usd: 1.2 }] })).toBe('$1.20')
    expect(taskCostText({ ...node, turnCosts: [{ ...settled, usd: 0.135 }] })).toBe('$0.14')
  })

  it('keeps unknown distinct from free and sub-cent totals', () => {
    store.recordTurnCost(id, undefined)
    for (const usd of [-1, NaN, Infinity]) store.recordTurnCost(id, { turnId: 'bad', usd })
    expect(taskCostText(store.nodeById(id)!)).toBe('')
    store.recordTurnCost(id, { turnId: 'free', usd: 0 })
    expect(taskCostText(store.nodeById(id)!)).toBe('$0.00')
    store.recordTurnCost(id, { turnId: 'tiny', usd: 0.0000002 })
    expect(taskCostText(store.nodeById(id)!)).toBe('$0.00')
    expect(taskCostText(store.nodeById(id)!, true)).toBe('<$0.000001')
  })

  it('counts a turn once, including after a retry, late completion and reload', () => {
    store.updateNode(id, { status: 'error' })
    store.recordTurnCost(id, settled)
    store.retryFailedNode(id)
    store.updateNode(id, { status: 'running' })
    const stopped = store.stopNode(id).node
    store.recordTurnCost(id, { turnId: 'two', usd: 0.2 })
    store.persist()
    const restored = new ForestStore(path.join(dir, 'state.json'), runtime)
    restored.recordTurnCost(id, settled)
    const node = restored.nodeById(id)!
    expect(node.status).toBe('cancelled')
    expect(node.updatedAt).toBe(stopped.updatedAt)
    expect(taskCostText(node)).toBe('$0.33')
    expect(node.turnCosts).toHaveLength(2)
    expect(renderToStaticMarkup(<TaskCost node={node} detail />)).toContain('2 settled turns')
  })

  it('restores only matching historical input, session and time without storing input again', () => {
    store.updateNode(id, done)
    store.restoreTurnCosts('chat-b', [history])
    store.restoreTurnCosts('chat-a', [{ ...history, prompt: 'Other' }, { ...history, startedAt: '2025-01-01' }])
    expect(store.nodeById(id)?.turnCosts).toBeUndefined()
    store.restoreTurnCosts('chat-a', [history, history])
    expect(store.nodeById(id)?.turnCosts).toEqual([settled])
  })

  it('skips ambiguous matches and never attributes inherited copies twice', () => {
    store.updateNode(id, done)
    const other = store.createTask({ prompt: 'Review', mode: 'new' }).node
    store.updateNode(other.id, done)
    store.restoreTurnCosts('chat-a', [history])
    expect(store.state.nodes.every((n) => !n.turnCosts)).toBe(true)
    store.recordTurnCost(id, settled)
    store.recordTurnCost(other.id, settled)
    expect(store.nodeById(other.id)?.turnCosts).toBeUndefined()
  })
})
