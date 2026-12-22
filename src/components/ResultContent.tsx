import type { LinkArtifact, NodeArtifact, TaskNode } from '../../shared/types'
import { isPrintedNote } from '../../shared/node-kind'
import { isExternalLink, linkTargetLabel } from '../lib/artifacts'
import { ArtifactTable } from './ArtifactTable'
import { Markdown } from './Markdown'
import './result-content.css'

interface Props {
  source: string
  artifacts: NodeArtifact[]
  parentId?: string
  sessionNodes?: Pick<TaskNode, 'id' | 'parentId' | 'kind' | 'author' | 'title'>[]
  onOpenFile?: (path: string) => void
  onOpenLink: (link: LinkArtifact) => void
}

interface Bullet {
  id: string
  title: string
  children: Bullet[]
  size: number
}

function printedBullets(parentId: string, nodes: NonNullable<Props['sessionNodes']>) {
  const children = new Map<string, Bullet[]>()
  for (const node of nodes) {
    if (!node.parentId || !isPrintedNote(node)) continue
    const group = children.get(node.parentId) ?? []
    group.push({ id: node.id, title: node.title, children: [], size: 1 })
    children.set(node.parentId, group)
  }
  function collect(id: string): Bullet[] {
    const group = children.get(id) ?? []
    children.delete(id)
    for (const item of group) {
      item.children = collect(item.id)
      item.size += item.children.reduce((sum, child) => sum + child.size, 0)
    }
    return group
  }
  return collect(parentId)
}

function BulletList({ items }: { items: Bullet[] }) {
  return <ul>{items.map(item => (
    <li key={item.id}>
      {item.title}
      {item.children.length > 0 && <BulletList items={item.children} />}
    </li>
  ))}</ul>
}

// The protocol emits one marker per line. Match only the parent's own outputs;
// a deleted result must never shift the next table into its place.
function resultParts(source: string, artifacts: NodeArtifact[], notes: Bullet[]) {
  if (!artifacts.length && !notes.length) return [source]
  const remaining = [...artifacts]
  const parts: (string | NodeArtifact | Bullet[])[] = []
  let lines: string[] = []
  let fence = ''
  function flush() {
    const text = lines.join('\n')
    if (text.trim()) parts.push(text)
    lines = []
  }
  for (const line of source.split(/\r?\n/)) {
    const delimiter = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (delimiter) {
      if (!fence) fence = delimiter
      else if (delimiter.startsWith(fence) && line.trim() === delimiter) fence = ''
    }
    const printed = !fence && /^ {0,3}\[Printed (\d+) notes?\]\s*$/.exec(line)
    if (printed && notes.length) {
      // Marker counts include descendants. Keep each subtree intact.
      let left = Number(printed[1])
      const group: Bullet[] = []
      while (notes.length && notes[0].size <= left) {
        const item = notes.shift()!
        group.push(item)
        left -= item.size
      }
      if (group.length) {
        flush()
        parts.push(group)
        continue
      }
    }
    const title = !fence && /^ {0,3}\[Result node: (.+)\]\s*$/.exec(line)?.[1]
    if (title) {
      let index = remaining.findIndex(item => item.title === title)
      // Multi-output blocks can append a sequence number to just the marker.
      if (index < 0) index = remaining.findIndex(item => item.title === title.replace(/ \d+$/, ''))
      if (index >= 0) {
        flush()
        parts.push(remaining.splice(index, 1)[0])
        continue
      }
    }
    lines.push(line)
  }
  flush()
  // Older imported link results may not have a placeholder in the text.
  return [...parts, ...remaining]
}

export function ResultContent({ source, artifacts, parentId, sessionNodes, onOpenFile, onOpenLink }: Props) {
  const notes = parentId && sessionNodes && source.includes('[Printed ')
    ? printedBullets(parentId, sessionNodes) : []
  return resultParts(source, artifacts, notes).map((part, index) => {
    if (Array.isArray(part)) {
      return <div key={index} className="focus-result markdown"><BulletList items={part} /></div>
    }
    if (typeof part === 'string') {
      return <Markdown key={index} source={part} className="focus-result" onOpenFile={onOpenFile} />
    }
    return (
      <section key={index} className="inline-output" aria-label={part.title}>
        {part.kind === 'table' ? (
          <>
            <h4>{part.title}</h4>
            <ArtifactTable artifact={part} />
          </>
        ) : (
          <>
            <button type="button" className="focus-link__open" title={part.url} onClick={() => onOpenLink(part)}>
              <span className="focus-link__url">
                <strong>{part.title}</strong>
                <small>{linkTargetLabel(part.url)}</small>
              </span>
              <span className="focus-link__arrow" aria-hidden="true">{isExternalLink(part.url) ? '↗' : '→'}</span>
            </button>
            {part.description && <p className="focus-link__desc">{part.description}</p>}
          </>
        )}
      </section>
    )
  })
}
