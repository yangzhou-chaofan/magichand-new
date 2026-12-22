import { describe, expect, it } from 'vitest'
import type { TaskNode } from '../shared/types'
import {
  isExternalLink,
  isLinkArtifact,
  isTableArtifact,
  linkArtifactOf,
  linkTargetLabel,
} from '../src/lib/artifacts'
import { cardTitle, taskPreview } from '../src/lib/format'

const base: TaskNode = {
  id: 'result_1',
  sessionId: 'sess_1',
  parentId: 'task_1',
  title: 'Dashboard preview',
  prompt: '',
  status: 'done',
  result: '',
  error: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  startedAt: null,
  completedAt: '2026-01-01T00:00:00.000Z',
  dshMessageId: null,
  finishReason: 'artifact',
  durationMs: null,
  todos: [],
  activity: [],
  kind: 'artifact',
  author: 'agent',
  summary: 'Dashboard preview',
  outcome: '/workspace/exports/dashboard.html',
  resultReadAt: null,
}

describe('link result artifacts', () => {
  const linkNode: TaskNode = {
    ...base,
    artifact: {
      kind: 'link',
      title: 'Dashboard preview',
      url: '/workspace/exports/dashboard.html',
      description: 'Open the exported page',
    },
  }

  it('identifies link artifacts and their targets', () => {
    expect(isLinkArtifact(linkNode.artifact)).toBe(true)
    expect(isTableArtifact(linkNode.artifact)).toBe(false)
    expect(linkArtifactOf(linkNode)).toMatchObject({
      kind: 'link',
      url: '/workspace/exports/dashboard.html',
    })
    expect(linkArtifactOf({ ...base, artifact: undefined })).toBeUndefined()
  })

  it('distinguishes external URLs from workspace files', () => {
    expect(isExternalLink('https://cohub.live/demo/app')).toBe(true)
    expect(isExternalLink('//cdn.example.com/file.pdf')).toBe(true)
    expect(isExternalLink('/workspace/out/index.html')).toBe(false)
    expect(linkTargetLabel('https://cohub.live/demo/app?x=1')).toBe('cohub.live/demo/app?x=1')
    expect(linkTargetLabel('/workspace/out/index.html')).toBe('/workspace/out/index.html')
  })

  it('shows link nodes as LINK in cards instead of table counts', () => {
    expect(cardTitle(linkNode)).toBe('Dashboard preview')
    expect(taskPreview(linkNode)).toMatchObject({
      label: 'LINK',
      text: '/workspace/exports/dashboard.html',
    })
  })
})
