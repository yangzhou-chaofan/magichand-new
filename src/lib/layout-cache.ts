import { clampBloomDensity } from './bloom-density'
import {
  DEFAULT_CARD_SIZE_RANGE,
  cardSizeRangeKey,
  normalizeCardSizeRange,
  type CardSizeRange,
} from './card-size'
import { layoutBloomNodes, type BloomLayout, type BloomNodeRef } from './layout'

export interface BloomLayoutCache {
  get(
    nodes: readonly BloomNodeRef[],
    density?: number,
    cardSize?: Partial<CardSizeRange> | null,
  ): BloomLayout
}

/**
 * Small LRU for Flow layouts. Node updates that only change status, activity or
 * text keep the same ids/order, so the cloud geometry can be reused instead of
 * rebuilding every placement and bounds box on each SSE frame.
 */
export function createBloomLayoutCache(limit = 4): BloomLayoutCache {
  const entries = new Map<string, BloomLayout>()
  return {
    get(nodes, density = 1, cardSize = DEFAULT_CARD_SIZE_RANGE) {
      const normalizedDensity = clampBloomDensity(density)
      const normalizedSize = normalizeCardSizeRange(cardSize)
      let key = `${normalizedDensity}|${cardSizeRangeKey(normalizedSize)}`
      for (const node of nodes) {
        key += `\u0000${node.id}\u0001${node.parentId ?? ''}\u0001${node.kind ?? ''}\u0001${node.author ?? ''}`
      }
      const cached = entries.get(key)
      if (cached) {
        // Refresh recency so the full and compact filtered layouts both stay hot.
        entries.delete(key)
        entries.set(key, cached)
        return cached
      }
      const layout = layoutBloomNodes(
        nodes as BloomNodeRef[],
        normalizedDensity,
        normalizedSize,
      )
      entries.set(key, layout)
      if (entries.size > limit) {
        const oldest = entries.keys().next().value
        if (oldest !== undefined) entries.delete(oldest)
      }
      return layout
    },
  }
}
