import path from 'node:path'

/** Quote one shell argument only when it needs it. */
export function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:=+-]+$/.test(value)) return value
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/**
 * Command the agents can run to read one node's full prompt/result/todos from
 * the shared store, on demand. The node id defaults to a readable placeholder
 * for prompts that describe other nodes.
 */
export function readContextCommand(
  storeDir: string,
  helperPath: string,
  nodeId = '<nodeId>',
): string {
  return `node ${shellQuote(helperPath)} --store ${shellQuote(storeDir)} ${shellQuote(nodeId)}`
}

export function defaultContextHelper(root: string): string {
  return path.join(root, 'scripts', 'read-context.mjs')
}
