import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RuntimeInfo, SessionRecord, TaskNode } from '../shared/types'
import { parseMapResult } from '../server/map-protocol'
import { ForestStore } from '../server/store'

const runtime: RuntimeInfo = {
  mode: 'demo',
  status: 'ready',
  label: 'Test runtime',
  error: null,
  provider: 'test-provider',
  model: 'test-model',
  cwd: '/tmp',
  pendingApprovals: [],
}

let directory: string
const stores: ForestStore[] = []

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'magichand-expand-'))
})

afterEach(() => {
  for (const forest of stores.splice(0)) {
    try {
      forest.persist()
    } catch {
      // ignore
    }
  }
  fs.rmSync(directory, { recursive: true, force: true })
})

function makeStore(): ForestStore {
  const forest = new ForestStore(path.join(directory, 'state.json'), runtime)
  stores.push(forest)
  return forest
}

function seedWeeklyTree(forest: ForestStore): {
  session: SessionRecord
  root: TaskNode
  ui: TaskNode
  sitemap: TaskNode
} {
  const { session } = forest.createEmptySession({ title: '周计划' })
  const { node: root } = forest.createMapNode({
    sessionId: session.id,
    parentId: null,
    content: '角色CTR优化',
    mode: 'thought',
  })
  const { node: ui } = forest.createMapNode({
    sessionId: session.id,
    parentId: root.id,
    content: '百科UI',
    mode: 'thought',
  })
  const { node: sitemap } = forest.createMapNode({
    sessionId: session.id,
    parentId: ui.id,
    content: 'Sitemap更新',
    mode: 'thought',
  })
  return { session, root, ui: ui, sitemap }
}

describe('magic-expand tree expansion', () => {
  it('lifts magic-expand blocks into tree expansion specs', () => {
    const parsed = parseMapResult(
      [
        'Expanded the weekly plan:',
        '',
        '```magic-expand tree="周计划"',
        '## 角色CTR优化 / 百科UI / Sitemap更新',
        '- 提交 sitemap.xml 并检查覆盖率',
        '  - 对比上周索引量',
        '- 清理失效 URL',
        '## 角色CTR优化 / 百科内容优化',
        '- 补百科词条模板',
        '```',
        '',
        'Done.',
      ].join('\n'),
    )
    expect(parsed.text).toContain('[Expanded tree: 周计划 (+4 nodes)]')
    expect(parsed.text).toContain('Done.')
    expect(parsed.text).not.toContain('magic-expand')
    expect(parsed.expansions).toEqual([
      {
        tree: '周计划',
        parentPath: ['角色CTR优化', '百科UI', 'Sitemap更新'],
        nodes: [
          {
            title: '提交 sitemap.xml 并检查覆盖率',
            children: [{ title: '对比上周索引量', children: [] }],
          },
          { title: '清理失效 URL', children: [] },
        ],
      },
      {
        tree: '周计划',
        parentPath: ['角色CTR优化', '百科内容优化'],
        nodes: [{ title: '补百科词条模板', children: [] }],
      },
    ])
  })

  it('keeps a magic-expand block unchanged when it has no tree or section', () => {
    const source = '```magic-expand\n## 角色CTR优化\n- no tree name\n```'
    const parsed = parseMapResult(source)
    expect(parsed.expansions).toBeUndefined()
    expect(parsed.text).toBe(source)
  })

  it('adds thought nodes under the named tree path without running tasks', () => {
    const forest = makeStore()
    const { session, sitemap } = seedWeeklyTree(forest)
    const parsed = parseMapResult(
      [
        '```magic-expand tree="周计划"',
        '## 角色CTR优化 / 百科UI / Sitemap更新',
        '- 提交 sitemap.xml',
        '  - 对比上周索引量',
        '```',
      ].join('\n'),
    )
    const added = forest.applyTreeExpansions(parsed.expansions ?? [])
    expect(added).toHaveLength(2)
    expect(added[0]).toMatchObject({
      sessionId: session.id,
      parentId: sitemap.id,
      kind: 'thought',
      author: 'agent',
      status: 'done',
      title: '提交 sitemap.xml',
    })
    expect(added[1].parentId).toBe(added[0].id)
    expect(added[1].title).toBe('对比上周索引量')

    const again = forest.applyTreeExpansions(parsed.expansions ?? [])
    expect(again).toHaveLength(0)
  })


  it('caps magic-expand output and groups overflow for the same target path', () => {
    const forest = makeStore()
    const { sitemap } = seedWeeklyTree(forest)
    const bullets = Array.from({ length: 12 }, (_, index) => `- Item ${index + 1}`)
    const parsed = parseMapResult(
      [
        '```magic-expand tree="周计划"',
        '## 角色CTR优化 / 百科UI / Sitemap更新',
        ...bullets,
        '```',
      ].join('\n'),
    )
    expect(parsed.expansions?.reduce((total, expansion) => total + expansion.nodes.length, 0)).toBe(9)
    expect(parsed.text).toContain('[Expanded tree: 周计划 (+9 nodes)]')
    const added = forest.applyTreeExpansions(parsed.expansions ?? [])
    expect(added).toHaveLength(9)
    expect(added.slice(0, 8).map((node) => node.title)).toEqual(
      Array.from({ length: 8 }, (_, index) => `Item ${index + 1}`),
    )
    expect(added[8]).toMatchObject({
      parentId: sitemap.id,
      title: 'More thoughts (4)',
      kind: 'note',
      author: 'agent',
    })
    expect(added[8].result).toContain('- Item 9')
    expect(added[8].result).toContain('- Item 12')
  })

  it('applies saved magic-expand blocks once on boot', () => {
    const now = '2026-01-01T00:00:00.000Z'
    const session: SessionRecord = {
      id: 'sess_weekly',
      dshSessionId: 'session-weekly',
      title: '周计划',
      createdAt: now,
      updatedAt: now,
    }
    const task: TaskNode = {
      id: 'task_expand',
      sessionId: 'sess_weekly',
      parentId: null,
      title: '角色CTR优化',
      prompt: '角色CTR优化',
      status: 'done',
      result: [
        'Expanded.',
        '',
        '```magic-expand tree="周计划"',
        '## 角色CTR优化',
        '- 补一个想法',
        '```',
      ].join('\n'),
      error: null,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      completedAt: now,
      dshMessageId: null,
      finishReason: 'completed',
      durationMs: 0,
      todos: [],
      activity: [],
      kind: 'task',
      author: 'human',
    }
    const file = path.join(directory, 'state.json')
    fs.writeFileSync(file, JSON.stringify({ revision: 1, sessions: [session], nodes: [task] }))
    const forest = new ForestStore(file, runtime)
    stores.push(forest)
    const expanded = forest.state.nodes.find((node) => node.title === '补一个想法')
    expect(expanded).toMatchObject({ sessionId: 'sess_weekly', kind: 'thought', parentId: 'task_expand' })
    expect(forest.nodeById('task_expand')?.result).toBe(
      'Expanded.\n\n[Expanded tree: 周计划 (+1 nodes)]',
    )
    expect(
      forest.state.nodes.filter((node) => node.title === '补一个想法'),
    ).toHaveLength(1)
  })
})
