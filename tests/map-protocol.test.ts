import { describe, expect, it } from 'vitest'
import { parseLooseTables, parseMapResult } from '../server/map-protocol'

describe('map result protocol', () => {
  it('leaves ordinary answers unchanged', () => {
    expect(parseMapResult('The build passed.\n\n```ts\nconst x = 1\n```')).toEqual({
      text: 'The build passed.\n\n```ts\nconst x = 1\n```',
      artifacts: [],
    })
  })

  it('extracts intent/outcome and removes the metadata block', () => {
    const parsed = parseMapResult(
      'Found the requested count.\n\n```magic-meta\nintent: 查询最新用户数量\noutcome: 读取快照，确认当前用户数\n```',
    )
    expect(parsed.text).toBe('Found the requested count.')
    expect(parsed.intent).toBe('查询最新用户数量')
    expect(parsed.outcome).toBe('读取快照，确认当前用户数')
  })

  it('lifts a marked table into a result node and keeps its position', () => {
    const parsed = parseMapResult(
      [
        'Here is the comparison:',
        '',
        '```magic-table title="Data sources"',
        '| Source | Rows |',
        '| --- | ---: |',
        '| Snapshots | 128 |',
        '| Sessions | 42 |',
        '```',
        '',
        'The snapshot is newer.',
      ].join('\n'),
    )
    expect(parsed.text).toContain('[Result node: Data sources]')
    expect(parsed.text).toContain('The snapshot is newer.')
    expect(parsed.artifacts).toEqual([
      {
        kind: 'table',
        title: 'Data sources',
        columns: ['Source', 'Rows'],
        rows: [
          ['Snapshots', '128'],
          ['Sessions', '42'],
        ],
      },
    ])
  })

  it('lifts a magic-link block into a clickable link result node', () => {
    const parsed = parseMapResult(
      [
        'Exported the dashboard:',
        '',
        '```magic-link title="Dashboard preview"',
        'url: /workspace/exports/dashboard.html',
        '```',
        '',
        'Done.',
      ].join('\n'),
    )
    expect(parsed.text).toContain('[Result node: Dashboard preview]')
    expect(parsed.text).toContain('Done.')
    expect(parsed.artifacts).toEqual([
      {
        kind: 'link',
        title: 'Dashboard preview',
        url: '/workspace/exports/dashboard.html',
      },
    ])
  })

  it('parses multiple links, markdown labels and file URLs in a magic-link block', () => {
    const parsed = parseMapResult(
      [
        '```magic-link',
        '- [Live app](https://cohub.live/demo/app)',
        '- Report | /workspace/reports/summary.pdf',
        '- Internal | file:///workspace/out/index.html',
        '```',
      ].join('\n'),
    )
    expect(parsed.artifacts).toEqual([
      { kind: 'link', title: 'Live app', url: 'https://cohub.live/demo/app' },
      { kind: 'link', title: 'Report', url: '/workspace/reports/summary.pdf' },
      { kind: 'link', title: 'Internal', url: '/workspace/out/index.html' },
    ])
  })

  it('keeps a magic-link block unchanged when it has no usable link', () => {
    const source = '```magic-link title="Notes"\nnot a link\n```'
    const parsed = parseMapResult(source)
    expect(parsed.artifacts).toEqual([])
    expect(parsed.text).toBe(source)
  })

  it('lifts interaction-json link components into result nodes and removes the envelope from detail text', () => {
    const parsed = parseMapResult(
      [
        'Exported the dashboard.',
        '',
        '<interaction-json>',
        JSON.stringify(
          {
            version: 1,
            fallback: '[dashboard.html](/workspace/exports/dashboard.html)',
            component: {
              kind: 'link',
              target: { type: 'world-file', path: 'exports/dashboard.html' },
              presentation: { name: 'Dashboard preview', subtitle: 'Open in browser' },
            },
          },
          null,
          2,
        ),
        '</interaction-json>',
      ].join('\n'),
    )
    expect(parsed.text).toBe('Exported the dashboard.')
    expect(parsed.text).not.toContain('interaction-json')
    expect(parsed.artifacts).toEqual([
      {
        kind: 'link',
        title: 'Dashboard preview',
        url: '/workspace/exports/dashboard.html',
        description: 'Open in browser',
      },
    ])
  })

  it('lifts external-url and fallback-backed interaction link components', () => {
    const block = (payload: object) =>
      `<interaction-json>\n${JSON.stringify(payload)}\n</interaction-json>`
    const parsed = parseMapResult(
      [
        'Two links:',
        block({
          component: {
            kind: 'link',
            target: { type: 'external-url', url: 'https://example.com/app' },
            presentation: { name: 'Live app' },
          },
        }),
        block({
          fallback: '[Community Lab](https://neta.art/w/demo/community-lab)',
          component: {
            kind: 'link',
            target: { type: 'work', workId: 'work-1' },
            presentation: { name: 'Community Lab', subtitle: 'Internal review' },
          },
        }),
      ].join('\n'),
    )
    expect(parsed.text).toBe('Two links:')
    expect(parsed.artifacts).toEqual([
      {
        kind: 'link',
        title: 'Live app',
        url: 'https://example.com/app',
      },
      {
        kind: 'link',
        title: 'Community Lab',
        url: 'https://neta.art/w/demo/community-lab',
        description: 'Internal review',
      },
    ])
  })

  it('keeps non-link interaction blocks and fenced examples untouched', () => {
    const button =
      '<interaction-json>\n{"component":{"kind":"button","label":"Open billing","action":{"type":"billing.open"}}}\n</interaction-json>'
    const fenced =
      '```text\n<interaction-json>\n{"component":{"kind":"link","target":{"type":"external-url","url":"https://example.com/x"}}}\n</interaction-json>\n```'
    const parsed = parseMapResult([button, fenced].join('\n\n'))
    expect(parsed.artifacts).toEqual([])
    expect(parsed.text).toContain('Open billing')
    expect(parsed.text).toContain('https://example.com/x')
  })

  it('does not duplicate a link already lifted from a magic-link block', () => {
    const parsed = parseMapResult(
      [
        '```magic-link title="Dashboard"',
        'url: /workspace/exports/dashboard.html',
        '```',
        '',
        '<interaction-json>',
        JSON.stringify({
          fallback: '[dashboard](/workspace/exports/dashboard.html)',
          component: {
            kind: 'link',
            target: { type: 'world-file', path: 'exports/dashboard.html' },
            presentation: { name: 'Dashboard' },
          },
        }),
        '</interaction-json>',
      ].join('\n'),
    )
    expect(parsed.artifacts).toHaveLength(1)
    expect(parsed.text).not.toContain('interaction-json')
  })

  it('does not treat ordinary fenced code as a result table', () => {
    const parsed = parseMapResult(
      'Example:\n\n```\n| a | b |\n| --- | --- |\n| 1 | 2 |\n```',
    )
    expect(parsed.artifacts).toEqual([])
    expect(parsed.text).toContain('| a | b |')
    expect(parseLooseTables(parsed.text)).toEqual([])
  })

  it('parses loose tables outside fences for the fallback path', () => {
    expect(
      parseLooseTables('| Name | Value |\n| --- | --- |\n| one | 1 |'),
    ).toEqual([
      {
        kind: 'table',
        title: 'Table 1',
        columns: ['Name', 'Value'],
        rows: [['one', '1']],
      },
    ])
  })
})
