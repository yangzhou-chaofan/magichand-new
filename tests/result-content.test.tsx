import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { ResultContent } from '../src/components/ResultContent'
import type { NodeArtifact } from '../shared/types'

const table: NodeArtifact = { kind: 'table', title: '候选', columns: ['标题'], rows: [['甲']] }
const file: NodeArtifact = { kind: 'link', title: '下载', url: '/workspace/report.csv' }
function render(source: string, artifacts: NodeArtifact[]) {
  return renderToStaticMarkup(<ResultContent source={source} artifacts={artifacts} onOpenLink={() => {}} />)
}

it('places child outputs at their own markers in the parent result', () => {
  const html = render('**分析**\n[Result node: 候选]\n正文\n[Result node: 下载 1]\n结论', [file, table])
  expect(html).toMatch(/<strong>分析<\/strong>.*标题.*甲.*正文.*report.csv.*结论/s)
  expect(html).not.toContain('[Result node:')
})

it('respects numbered tables, fenced examples, missing outputs and markerless links', () => {
  const html = render('```\n[Result node: 候选]\n```\n[Result node: 已删除]\n[Result node: 候选]\n[Result node: 候选 2]',
    [table, { ...table, rows: [['乙']] }, file])
  expect(html).toMatch(/<code>\[Result node: 候选\].*已删除.*甲.*乙.*report.csv/s)
  expect(html.match(/role="img"/g)).toHaveLength(2)
})

it('expands printed note groups in place without taking human or unrelated notes', () => {
  const sessionNodes = [
    { id: 'a', parentId: 'root', title: 'First' },
    { id: 'b', parentId: 'a', title: 'Nested' },
    { id: 'c', parentId: 'other', title: 'Unrelated' },
    { id: 'd', parentId: 'root', title: 'Last' },
  ].map(item => ({ ...item, kind: 'note' as const, author: 'agent' as const }))
  const source = '```\n[Printed 1 note]\n```\n[Printed 2 notes]\n[Result node: 候选]\n[Printed 1 note]\nEnd'
  const html = renderToStaticMarkup(<ResultContent source={source} artifacts={[table]} parentId="root"
    sessionNodes={[{ id: 'h', parentId: 'root', kind: 'note', author: 'human', title: 'Human' }, ...sessionNodes]}
    onOpenLink={() => {}} />)
  expect(html).toMatch(/<code>\[Printed 1 note\].*First<ul><li>Nested.*甲.*Last.*End/s)
  expect(html).not.toMatch(/Unrelated|Human|Printed 2 notes/)
  expect(html.match(/Printed 1 note/g)).toHaveLength(1)
})
