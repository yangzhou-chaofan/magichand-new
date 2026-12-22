import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ForestStore } from '../server/store'
import { resolveModelChoice } from '../server/model-settings'
import { usesFastModel } from '../shared/task-model'
import type { RuntimeInfo } from '../shared/types'
import { TaskSummary } from '../src/components/TaskSummary'
import { FastModelBadge } from '../src/components/FastModelBadge'

const fast = resolveModelChoice({ preset: 'fast' }, [])!
const daily = resolveModelChoice({ preset: 'daily' }, [])!
const runtime: RuntimeInfo = {
  mode: 'live', status: 'ready', label: 'Test', error: null, cwd: '/tmp', pendingApprovals: [], ...daily,
}
let dir: string
let store: ForestStore
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-task-model-'))
  store = new ForestStore(path.join(dir, 'state.json'), runtime)
})
afterEach(() => {
  store.persist()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('per-run Fast label', () => {
  it('shows the model on the card and detail, independently of Runtime and chat reuse', () => {
    const { node } = store.createTask({ prompt: 'Review', mode: 'new' })
    store.setRuntime(fast)
    expect(usesFastModel(node)).toBe(false)
    const running = store.updateNode(node.id, { status: 'running', execModel: fast.model })
    store.setRuntime(daily)
    const card = renderToStaticMarkup(<TaskSummary node={running} index={0} />)
    expect(card).toContain('>F</span>')
    expect(card).not.toContain('>FAST<')
    expect(card).toContain('Fast · gpt-6.3-astra')
    store.updateNode(node.id, { status: 'done', result: 'OK' })
    store.persist()
    const restored = new ForestStore(path.join(dir, 'state.json'), runtime).nodeById(node.id)!
    expect(renderToStaticMarkup(<FastModelBadge node={restored} detail />)).toContain('>gpt-6.3-astra<')
    for (const execModel of [daily.model, undefined, 'another-fast-model']) {
      const other = { ...restored, execModel }
      expect(renderToStaticMarkup(<TaskSummary node={other} index={1} />)).not.toContain('fast-model')
      expect(renderToStaticMarkup(<FastModelBadge node={other} detail />)).toBe('')
    }
  })

  it('does not advertise the previous run while waiting for a restart slot', () => {
    const { node } = store.createTask({ prompt: 'Continue', mode: 'new' })
    store.updateNode(node.id, { status: 'running', execModel: fast.model, result: 'partial' })
    store.persist()
    const restored = new ForestStore(path.join(dir, 'state.json'), runtime).nodeById(node.id)!
    expect(restored).toMatchObject({ status: 'queued', result: 'partial', resumeRequested: true })
    expect(restored.execModel).toBeUndefined()
  })

  it('keeps the original label on edit, but clears it on a fresh attempt', () => {
    const { node } = store.createTask({ prompt: 'Draft', mode: 'new' })
    store.updateNode(node.id, { status: 'done', execModel: fast.model })
    expect(usesFastModel(store.updateNodeContent(node.id, { content: 'Edited' }).node)).toBe(true)
    expect(store.updateNodeContent(node.id, { content: 'Edited', reevaluate: true }).node.execModel).toBeUndefined()
    store.updateNode(node.id, { status: 'error', execModel: fast.model })
    expect(store.retryFailedNode(node.id).node.execModel).toBeUndefined()
    store.updateNode(node.id, { status: 'running', execModel: fast.model, execDshSessionId: 'worker' })
    expect(usesFastModel(store.stopNode(node.id).node)).toBe(true)
    expect(store.resumeNode(node.id).node.execModel).toBeUndefined()
  })
})
