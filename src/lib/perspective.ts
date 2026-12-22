import type { TaskNode, TaskStatus } from '../../shared/types'
import { clip, stripMarkdown } from '../../shared/title'

export type PerspectiveId = 'flow' | 'workstreams' | 'progress'

export interface PerspectiveOption {
  id: PerspectiveId
  name: string
  hint: string
}

function isPerspectiveId(value: unknown): value is PerspectiveId {
  return value === 'flow' || value === 'workstreams' || value === 'progress'
}

export { isPerspectiveId }

export const PERSPECTIVE_IDS: PerspectiveId[] = ['flow', 'workstreams', 'progress']

export const PERSPECTIVES: PerspectiveOption[] = [
  {
    id: 'flow',
    name: 'Flow',
    hint: 'Default perspective — tree order and branches',
  },
  {
    id: 'workstreams',
    name: 'Workstreams',
    hint: 'Grouped by what the nodes are actually about',
  },
  {
    id: 'progress',
    name: 'Progress',
    hint: 'Grouped by where each node stands right now',
  },
]

export function perspectiveOption(id: PerspectiveId): PerspectiveOption {
  return PERSPECTIVES.find((option) => option.id === id) ?? PERSPECTIVES[0]
}

export interface PerspectiveGroup {
  /** Stable within one generated perspective. */
  id: string
  label: string
  /** Short supporting line: top keywords or a status explanation. */
  hint: string
  nodeIds: string[]
  /** 0-5, mapped to a muted accent in CSS. */
  tone: number
}

export interface BuiltPerspective extends PerspectiveOption {
  /** True for the original tree view; it has no generated groups. */
  isDefault: boolean
  groups: PerspectiveGroup[]
}

export const PERSPECTIVE_TONE_COUNT = 6

const MIN_MERGE_SIMILARITY = 0.02

/* -------------------------------------------------------------- tokenizing */

const ENGLISH_STOP_WORDS = new Set(
  (
    'the a an and or of to in on for with is are be as at by from this that it its into then ' +
    'than so not no do does did can could should would will just also more most new use used ' +
    'using make made get got have has had if when while what which who how why where there ' +
    'here about over under after before between through per via vs etc our your their they ' +
    'them we you i me my'
  ).split(' '),
)

const CJK_STOP_WORDS = new Set([
  '什么', '怎么', '这个', '那个', '我们', '你们', '他们', '以及', '然后', '还是', '就是', '不是',
  '没有', '现在', '已经', '如果', '因为', '所以', '但是', '而且', '或者', '这样', '那样', '一下',
  '进行', '使用', '通过', '关于', '对于', '里面', '之间', '之后', '之前', '时候', '问题', '功能',
  '能力', '支持', '实现', '增加', '修改', '修复', '调整', '解决', '确认', '解释', '检查', '看一下',
  '似乎', '目前', '直接', '自动', '重新', '继续', '同时', '另外', '并且', '的话', '可能', '应该',
  '用户', '任务', '节点', '当前', '状态', '一项', '所有', '这些', '那些', '这种', '如何', '是否',
  '能够', '需要', '可以', '一个', '也会', '还会', '只是', '要求', '希望', '觉得', '发现', '出现',
  '作为', '其中', '基于', '用于', '比如', '例如', '其实', '由于', '因此', '于是', '此外', '那么',
  '这么', '怎样', '为什么', '有没有', '能不能', '是不是', '成了', '做的', '面的', '的问', '的是',
  '种方', '方式', '部分', '内容', '东西', '情况',
])

/** Function characters that make a CJK bigram a poor topic label. */
const CJK_PARTICLES = new Set(
  '的了是在和与及把被就也都很最没个这那我们你他们吗呢吧啊呀嘛之其于并且如若则即便却又再才只已曾正仍未非无该应使着过要可会能使让给为以'.split(
    '',
  ),
)

const LABEL_STOP_WORDS = new Set([
  ...ENGLISH_STOP_WORDS,
  'node', 'nodes', 'task', 'tasks', 'tree', 'trees', 'magichand', 'prompt', 'prompts', 'note',
  'notes', 'thought', 'thoughts', 'run', 'runs', 'build', 'test', 'tests', 'typecheck', 'api',
  'src', 'ts', 'tsx', 'jsx', 'css', 'html', 'json', 'app', 'new', 'add', 'file', 'files', 'code',
  'work', 'done', 'todo', 'todos', 'use', 'using', 'used', 'based', 'make', 'made',
])

const WORD_DISPLAY: Record<string, string> = {
  dsh: 'DSH',
  ui: 'UI',
  ux: 'UX',
  api: 'API',
  css: 'CSS',
  html: 'HTML',
  json: 'JSON',
  url: 'URL',
  id: 'ID',
  ai: 'AI',
  pm2: 'PM2',
  ts: 'TS',
  js: 'JS',
  activitypanel: 'Activity',
  tasksummary: 'Card summary',
  mindmap: 'Mindmap',
  overlay: 'Overlay',
  hovering: 'Hover',
  hover: 'Hover',
  failed: 'Failed',
  restart: 'Restart',
  retry: 'Retry',
  focus: 'Focus',
  modal: 'Modal',
  session: 'Sessions',
  agent: 'Agent',
  input: 'Input',
  button: 'Button',
  camera: 'Camera',
  layout: 'Layout',
}

function stemEnglish(word: string): string {
  if (word.length > 3 && word.endsWith('ies')) return `${word.slice(0, -3)}y`
  if (word.length > 3 && word.endsWith('s') && !/(ss|us|is)$/.test(word)) return word.slice(0, -1)
  return word
}

const CJK_SEGMENTER =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('zh', { granularity: 'word' })
    : null

function cjkWordAllowed(word: string): boolean {
  if (word.length < 2) return false
  if (CJK_STOP_WORDS.has(word)) return false
  for (const character of word) {
    if (CJK_PARTICLES.has(character)) return false
  }
  return true
}

/**
 * English words plus Chinese dictionary words. Intl.Segmenter keeps Chinese
 * labels readable ("修复", "界面") instead of producing cross-word bigrams.
 * A bigram fallback covers engines without the segmenter.
 */
function tokenize(text: string): string[] {
  const tokens: string[] = []
  const lower = stripMarkdown(text).toLowerCase()
  for (const match of lower.matchAll(/[a-z][a-z0-9_-]{1,}/g)) {
    for (const part of match[0].split(/[_-]+/)) {
      const word = stemEnglish(part)
      if (word.length < 2 || ENGLISH_STOP_WORDS.has(word)) continue
      tokens.push(`e:${word}`)
    }
  }
  for (const match of lower.matchAll(/[\u3400-\u9fff]+/g)) {
    const run = match[0]
    if (CJK_SEGMENTER) {
      for (const segment of CJK_SEGMENTER.segment(run)) {
        if (!segment.isWordLike) continue
        const word = segment.segment
        if (!cjkWordAllowed(word)) continue
        tokens.push(`c:${word}`)
      }
      continue
    }
    for (let index = 0; index < run.length - 1; index += 1) {
      const pair = run.slice(index, index + 2)
      if (pair[0] === pair[1]) continue
      if (!cjkWordAllowed(pair)) continue
      tokens.push(`c:${pair}`)
    }
  }
  return tokens
}

type WeightedTokens = Map<string, number>

function addTokens(target: WeightedTokens, text: string | undefined, weight: number): void {
  if (!text) return
  for (const token of tokenize(text)) {
    target.set(token, (target.get(token) ?? 0) + weight)
  }
}

function nodeVector(node: TaskNode): WeightedTokens {
  const vector: WeightedTokens = new Map()
  addTokens(vector, node.title, 2.6)
  addTokens(vector, node.summary, 3.6)
  addTokens(vector, node.prompt, 1.8)
  addTokens(vector, node.outcome, 0.7)
  addTokens(vector, node.result.slice(0, 1_400), 0.15)
  addTokens(vector, node.artifact?.title, 2.5)
  if (node.artifact?.kind === 'table') {
    for (const column of node.artifact.columns) addTokens(vector, column, 0.3)
  }
  for (const todo of node.todos) addTokens(vector, todo.content, 0.2)
  return vector
}

/** Intent-focused tokens used to name a cluster; results are noisy for labels. */
function nodeLabelVector(node: TaskNode): WeightedTokens {
  const vector: WeightedTokens = new Map()
  addTokens(vector, node.title, 2.1)
  addTokens(vector, node.summary, 3.4)
  addTokens(vector, node.prompt, 1.5)
  addTokens(vector, node.outcome, 2.2)
  addTokens(vector, node.artifact?.title, 3)
  return vector
}

function documentFrequencies(vectors: WeightedTokens[]): Map<string, number> {
  const frequencies = new Map<string, number>()
  for (const vector of vectors) {
    for (const token of vector.keys()) {
      frequencies.set(token, (frequencies.get(token) ?? 0) + 1)
    }
  }
  return frequencies
}

function tfidfVector(
  vector: WeightedTokens,
  frequencies: Map<string, number>,
  total: number,
): WeightedTokens {
  const weighted: WeightedTokens = new Map()
  // A term in more than ~45% of the tree describes the project, not one piece
  // of work; dropping it keeps every cluster from collapsing together.
  const maxDf = Math.max(2, Math.floor(total * 0.45))
  for (const [token, frequency] of vector) {
    const df = frequencies.get(token) ?? 0
    if (df < 2 || df > maxDf) continue
    const idf = Math.log((total + 1) / (df + 1)) + 1
    weighted.set(token, (1 + Math.log(frequency)) * idf)
  }
  return weighted
}

function vectorNorm(vector: WeightedTokens): number {
  let sum = 0
  for (const value of vector.values()) sum += value * value
  return Math.sqrt(sum) || 1
}

function cosine(a: WeightedTokens, b: WeightedTokens, normA: number, normB: number): number {
  const [small, large] = a.size < b.size ? [a, b] : [b, a]
  let dot = 0
  for (const [token, value] of small) {
    const other = large.get(token)
    if (other) dot += value * other
  }
  return dot / (normA * normB)
}

/* --------------------------------------------------------------- clustering */

function targetClusterCount(count: number): number {
  if (count <= 1) return 1
  return Math.min(count, Math.min(9, Math.max(2, Math.round(Math.sqrt(count) * 1.55))))
}

function clusterIndices(nodes: TaskNode[]): number[][] {
  const count = nodes.length
  if (count === 0) return []
  if (count === 1) return [[0]]

  const rawVectors = nodes.map(nodeVector)
  const frequencies = documentFrequencies(rawVectors)
  const vectors = rawVectors.map((vector) => tfidfVector(vector, frequencies, count))
  const norms = vectors.map(vectorNorm)

  const pairSimilarity = Array.from({ length: count }, () => new Array<number>(count).fill(0))
  for (let a = 0; a < count; a += 1) {
    for (let b = a + 1; b < count; b += 1) {
      const similarity = cosine(vectors[a], vectors[b], norms[a], norms[b])
      pairSimilarity[a][b] = similarity
      pairSimilarity[b][a] = similarity
    }
  }

  let clusters: number[][] = nodes.map((_, index) => [index])
  const target = targetClusterCount(count)

  const averageSimilarity = (a: number[], b: number[]): number => {
    let sum = 0
    for (const left of a) {
      for (const right of b) sum += pairSimilarity[left][right]
    }
    return sum / (a.length * b.length)
  }

  while (clusters.length > target) {
    let best = -1
    let left = -1
    let right = -1
    for (let a = 0; a < clusters.length; a += 1) {
      for (let b = a + 1; b < clusters.length; b += 1) {
        const similarity = averageSimilarity(clusters[a], clusters[b])
        if (similarity > best) {
          best = similarity
          left = a
          right = b
        }
      }
    }
    if (best < MIN_MERGE_SIMILARITY || left < 0) break
    clusters[left] = [...clusters[left], ...clusters[right]]
    clusters.splice(right, 1)
  }

  // If most nodes share no vocabulary at all, keep the cohesive clusters and
  // collect the singletons into one explicit "Other work" bucket.
  if (clusters.length > target) {
    const singletons = clusters.filter((cluster) => cluster.length === 1)
    if (singletons.length > 1) {
      const multi = clusters.filter((cluster) => cluster.length > 1)
      clusters = [...multi, singletons.flat()]
    }
  }

  for (const cluster of clusters) cluster.sort((a, b) => a - b)
  clusters.sort((a, b) => b.length - a.length || (a[0] ?? 0) - (b[0] ?? 0))
  return clusters
}

/* ------------------------------------------------------------------ labels */

function displayToken(token: string): string {
  const value = token.slice(2)
  if (token.startsWith('c:')) return value
  const override = WORD_DISPLAY[value]
  if (override) return override
  return value.charAt(0).toUpperCase() + value.slice(1)
}

interface Keyword {
  token: string
  display: string
  score: number
  english: boolean
}

function clusterKeywords(
  indices: number[],
  labelVectors: WeightedTokens[],
  labelFrequencies: Map<string, number>,
): Keyword[] {
  const counts = new Map<string, number>()
  for (const index of indices) {
    for (const token of labelVectors[index].keys()) {
      counts.set(token, (counts.get(token) ?? 0) + 1)
    }
  }
  const multiNode = indices.length > 1
  const keywords: Keyword[] = []
  for (const [token, docs] of counts) {
    const english = token.startsWith('e:')
    const word = token.slice(2)
    if (english && LABEL_STOP_WORDS.has(word)) continue
    if (multiNode && docs < 2) continue
    const df = labelFrequencies.get(token) ?? docs
    const share = docs / indices.length
    const exclusivity = docs / Math.max(1, df)
    const score =
      share * exclusivity * Math.log(2 + df) * (docs >= 2 ? 1.3 : 1) * (english ? 1.25 : 1)
    keywords.push({ token, display: displayToken(token), score, english })
  }
  keywords.sort((a, b) => b.score - a.score || a.token.localeCompare(b.token))
  return keywords
}

function pickKeywords(keywords: Keyword[]): { label: string; hint: string } {
  if (keywords.length === 0) return { label: 'Other work', hint: 'No clear shared topic yet' }
  const topEnglish = keywords.find((keyword) => keyword.english)
  let pool = keywords
  if (topEnglish) {
    const floor = topEnglish.score * 0.22
    pool = keywords.filter((keyword) => keyword.english && keyword.score >= floor)
  }
  const selected: Keyword[] = []
  for (const keyword of pool) {
    if (selected.some((item) => item.token === keyword.token)) continue
    if (keyword.english) {
      const normalized = keyword.token.slice(2)
      if (
        selected.some(
          (item) =>
            item.english &&
            (item.token.slice(2).includes(normalized) || normalized.includes(item.token.slice(2))),
        )
      ) {
        continue
      }
    } else {
      const word = keyword.token.slice(2)
      if (
        selected.some((item) => {
          if (item.english) return false
          const other = item.token.slice(2)
          return other.includes(word) || word.includes(other)
        })
      ) {
        continue
      }
    }
    selected.push(keyword)
    if (selected.length >= 3) break
  }
  const displays = selected.map((keyword) => keyword.display)
  if (displays.length === 0) return { label: 'Other work', hint: 'No clear shared topic yet' }
  const label = displays.slice(0, 2).join(' · ')
  const extra = displays.slice(2)
  const hint = extra.length > 0 ? `Also ${extra.join(' · ')}` : ''
  return { label, hint }
}

function fallbackTitle(nodes: TaskNode[], indices: number[]): string {
  const node = nodes[indices[0]]
  if (!node) return 'Other work'
  return clip(stripMarkdown(node.title || node.summary || node.prompt) || 'Untitled node', 26)
}

function uniqueLabel(label: string, used: Set<string>): string {
  if (!used.has(label)) {
    used.add(label)
    return label
  }
  let suffix = 2
  while (used.has(`${label} ${suffix}`)) suffix += 1
  const unique = `${label} ${suffix}`
  used.add(unique)
  return unique
}

/* --------------------------------------------------------------- builders */

function buildWorkstreams(nodes: TaskNode[]): PerspectiveGroup[] {
  if (nodes.length === 0) return []
  const clusters = clusterIndices(nodes)
  const labelVectors = nodes.map(nodeLabelVector)
  const labelFrequencies = documentFrequencies(labelVectors)
  const usedLabels = new Set<string>()

  return clusters.map((indices, index) => {
    const keywords = clusterKeywords(indices, labelVectors, labelFrequencies)
    const picked = pickKeywords(keywords)
    const single = indices.length === 1
    const label = single ? fallbackTitle(nodes, indices) : picked.label
    const hint = single
      ? ''
      : picked.hint || keywords.slice(0, 3).map((keyword) => keyword.display).join(' · ')
    return {
      id: `workstream-${index}`,
      label: uniqueLabel(label, usedLabels),
      hint,
      nodeIds: indices.map((nodeIndex) => nodes[nodeIndex].id),
      tone: index % PERSPECTIVE_TONE_COUNT,
    }
  })
}

const PROGRESS_GROUPS: Array<{
  statuses: TaskStatus[]
  label: string
  hint: string
  tone: number
}> = [
  {
    statuses: ['running'],
    label: 'In flight',
    hint: 'Running right now',
    tone: 1,
  },
  {
    statuses: ['queued'],
    label: 'Up next',
    hint: 'Queued and waiting for a turn',
    tone: 2,
  },
  {
    statuses: ['done'],
    label: 'Done',
    hint: 'Finished work, notes, and results',
    tone: 0,
  },
  {
    statuses: ['error', 'cancelled'],
    label: 'Needs attention',
    hint: 'Failed or stopped — worth another look',
    tone: 3,
  },
]

function buildProgress(nodes: TaskNode[]): PerspectiveGroup[] {
  const groups: PerspectiveGroup[] = []
  for (const definition of PROGRESS_GROUPS) {
    const nodeIds = nodes
      .filter((node) => definition.statuses.includes(node.status))
      .map((node) => node.id)
    if (nodeIds.length === 0) continue
    groups.push({
      id: `progress-${definition.statuses[0]}`,
      label: definition.label,
      hint: definition.hint,
      nodeIds,
      tone: definition.tone,
    })
  }
  return groups
}

export function buildPerspective(id: PerspectiveId, nodes: TaskNode[]): BuiltPerspective {
  const option = perspectiveOption(id)
  if (id === 'flow') {
    return { ...option, isDefault: true, groups: [] }
  }
  return {
    ...option,
    isDefault: false,
    groups: id === 'workstreams' ? buildWorkstreams(nodes) : buildProgress(nodes),
  }
}

/** Plain-text outline for the current perspective, used by Mindmap's copy action. */
export function formatPerspectiveOutline(perspective: BuiltPerspective, nodes: TaskNode[]): string {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  return perspective.groups
    .map((group) => {
      const lines = group.nodeIds
        .map((id) => byId.get(id))
        .filter((node): node is TaskNode => Boolean(node))
        .map((node) => {
          const title = clip(stripMarkdown(node.summary || node.title || node.prompt), 90)
          const outcome = node.outcome ? ` — ${clip(stripMarkdown(node.outcome), 100)}` : ''
          return `- ${title}${outcome}`
        })
      return [`## ${group.label} (${group.nodeIds.length})`, ...lines].join('\n')
    })
    .join('\n\n')
}