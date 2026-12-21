#!/usr/bin/env node
/**
 * Read one Magic Hand node's full context on demand.
 *
 *   node scripts/read-context.mjs --store <storeDir> <nodeId|prefix> [--json]
 *
 * Reads the local state and Cohub session map only (no network, no mutation).
 * Use it when the live tree board summary is not enough: full prompt, result,
 * outcome, todos, recent activity and the node's Cohub chat id.
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

function usage() {
  console.log(
    'Usage: node scripts/read-context.mjs --store <storeDir> <nodeId|prefix> [--json]',
  )
}

function parseArgs(argv) {
  let store = process.env.MAGICHAND_STORE_DIR || path.resolve(process.cwd(), '.magichand')
  let json = false
  let query = ''
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--store') {
      store = path.resolve(argv[++i] || '')
    } else if (arg === '--json') {
      json = true
    } else if (arg === '-h' || arg === '--help') {
      usage()
      process.exit(0)
    } else if (!arg.startsWith('-')) {
      query = arg
    }
  }
  return { store, json, query }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function pickNode(nodes, query) {
  const items = Array.isArray(nodes) ? nodes : []
  if (!query) return { node: null, candidates: [] }
  const exact = items.find((item) => item.id === query)
  if (exact) return { node: exact, candidates: [] }
  const matches = items.filter((item) => item.id.startsWith(query) || item.id.includes(query))
  if (matches.length === 1) return { node: matches[0], candidates: [] }
  return { node: null, candidates: matches.slice(0, 10) }
}

const { store, json, query } = parseArgs(process.argv.slice(2))
if (!query) {
  usage()
  process.exit(1)
}
const stateFile = ['state.live.json', 'state.demo.json']
  .map((name) => path.join(store, name))
  .find((file) => fs.existsSync(file))
if (!stateFile) {
  console.error(`Magic Hand state not found in ${store}`)
  process.exit(1)
}
const state = readJson(stateFile)
const { node, candidates } = pickNode(state?.nodes, query)
if (!node) {
  if (candidates.length > 1) {
    console.error('Multiple nodes match; pass a longer prefix:')
    for (const item of candidates) console.error(`  ${item.id}  ${item.title || item.prompt || ''}`)
  } else {
    console.error(`Node not found: ${query}`)
  }
  process.exit(1)
}
const session = (state.sessions || []).find((item) => item.id === node.sessionId) || null
const map = readJson(path.join(store, 'cohub-session-map.json')) || {}
const rawEntry = node.execDshSessionId ? map[node.execDshSessionId] : null
const entry = typeof rawEntry === 'string' ? { cohubId: rawEntry } : rawEntry
const chat = entry && typeof entry.cohubId === 'string'
  ? { ...entry, dshSessionId: node.execDshSessionId }
  : null
const payload = {
  node,
  session: session
    ? { id: session.id, title: session.title, dshSessionId: session.dshSessionId }
    : null,
  chat,
  boardPath: path.join(store, 'boards', `${node.sessionId}.md`),
}
if (json) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
  process.exit(0)
}

const out = []
out.push(`# Node context: ${node.id}`)
out.push('')
out.push(`- tree: ${session ? `${session.title} (${session.id})` : node.sessionId}`)
out.push(`- kind / status: ${node.kind || 'task'} · ${node.status}`)
out.push(`- parent: ${node.parentId ? `\`${node.parentId}\`` : 'root'}`)
out.push(`- exec DSH session: ${node.execDshSessionId ? `\`${node.execDshSessionId}\`` : '(pending)'}`)
out.push(
  `- Cohub chat: ${chat ? `\`${chat.cohubId}\`${chat.title ? ` — ${String(chat.title).replace(/\s+/g, ' ').trim()}` : ''}` : '(not mapped yet)'}`,
)
if (chat) {
  out.push('  - read chat turns on demand: `cohub spaces sessions turns ls ' + chat.cohubId + ' --json`')
}
if (session) out.push(`- live tree board: ${payload.boardPath}`)
if (node.title) out.push(`- title: ${node.title}`)
if (node.forked) out.push('- fork session: yes')
out.push('', '## Prompt', '', node.prompt || '(empty)', '')
if (node.summary) out.push('## Intent', '', node.summary, '')
if (node.outcome) out.push('## Outcome', '', node.outcome, '')
if (node.error) out.push('## Error', '', node.error, '')
out.push('## Full result', '', (node.result || '').trim() || '(no result yet)', '')
if (Array.isArray(node.todos) && node.todos.length > 0) {
  out.push('## Todos', '')
  for (const todo of node.todos) out.push(`- [${todo.status}] ${todo.content}`)
  out.push('')
}
if (Array.isArray(node.activity) && node.activity.length > 0) {
  out.push('## Recent activity', '')
  for (const item of node.activity.slice(-10)) {
    out.push(`- ${item.name}${item.detail ? `: ${item.detail}` : ''}`)
  }
  out.push('')
}
process.stdout.write(out.join('\n'))
