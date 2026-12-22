import type { TaskNodeAuthor, TaskNodeKind } from '../../shared/types'
import { isPrintedNote } from '../../shared/node-kind'
import { clampBloomDensity } from './bloom-density'
import {
  DEFAULT_CARD_SIZE_RANGE,
  cardSizeRangeKey,
  isDefaultCardSizeRange,
  normalizeCardSizeRange,
  type CardSizeRange,
} from './card-size'

/**
 * Node geometry is the part the live site computes at runtime.
 *
 * Flow cards occupy the next slot of the organic bloom cloud in creation order,
 * so existing cards never move when a new one arrives while the cloud keeps its
 * irregular shape. The motion is layered on top: every node starts at its
 * family pill and springs into its slot.
 */
export interface BloomSlot {
  x: number
  y: number
  w: number
  h: number
}

export const SESSION_X_GAP = 72
export const SESSION_Y_GAP = 58
export const ROOT_ORIGIN = { x: 0, y: 0 }

/** Fraction of the usable canvas height where a tree's origin pill sits. */
export const TREE_CAMERA_ORIGIN_Y = 0.491
/** Breathing room kept between the top bar and the topmost card. */
export const TREE_TOP_MARGIN = 16

/**
 * Vertical camera translation for the Flow view.
 *
 * The top bar is fixed over the canvas, so the tree is centred in the space
 * below it instead of the full viewport. Without subtracting the top inset,
 * the upper cards of a bloom start underneath the top bar on shorter iPad
 * viewports.
 */
export function treeCameraY(
  viewportHeight: number,
  topInset: number,
  sessionY = 0,
): number {
  const safeTop = Math.min(Math.max(0, topInset), Math.max(0, viewportHeight))
  const usableHeight = Math.max(0, viewportHeight - safeTop)
  return safeTop + usableHeight * TREE_CAMERA_ORIGIN_Y - sessionY
}

/**
 * Minimum unscaled plate width for Flow cards. Working cards show their todo
 * progress pill next to the ordinal in the header, so narrower slots clipped
 * labels such as "Working 14/20". Keeping every slot at least this wide leaves
 * room for that progress badge at the default text size while still letting
 * wider cards keep their bloom variety.
 */
export const BLOOM_MIN_CARD_WIDTH = 173

/**
 * Minimum unscaled plate height for Flow cards. Short slots used to dip to
 * 104px, where a status pill and footer could leave the todo title with no
 * readable line at all. Keeping every slot at least this tall preserves a
 * full line of the todo while the cloud keeps its organic proportions.
 */
export const BLOOM_MIN_CARD_HEIGHT = 120

/**
 * The first twenty slots form a balanced bloom around a family at y=0.
 * Slot 10 sits a little further right so the 173px minimum width never touches
 * slot 0, slot 19 is shifted left to clear slot 5, and every slot is tall
 * enough for at least one todo line, while the cloud keeps its organic,
 * non-grid arrangement.
 */
export const BLOOM_SLOTS: BloomSlot[] = [
  { x: 560, y: 36, w: 182, h: 134 },
  { x: 792, y: -214, w: 173, h: 120 },
  { x: 1014, y: 42, w: 211, h: 152 },
  { x: 676, y: 268, w: 173, h: 128 },
  { x: 1185, y: -246, w: 173, h: 122 },
  { x: 1240, y: -80, w: 173, h: 128 },
  { x: 1302, y: 88, w: 182, h: 134 },
  { x: 528, y: -270, w: 173, h: 120 },
  { x: 820, y: 90, w: 173, h: 120 },
  { x: 1192, y: 222, w: 173, h: 120 },
  { x: 740, y: -64, w: 173, h: 120 },
  { x: 1464, y: -150, w: 180, h: 132 },
  { x: 1500, y: 252, w: 173, h: 120 },
  { x: 934, y: -386, w: 173, h: 120 },
  { x: 1214, y: 412, w: 173, h: 120 },
  { x: 770, y: 472, w: 173, h: 120 },
  { x: 1410, y: -360, w: 173, h: 120 },
  { x: 1580, y: -10, w: 173, h: 124 },
  { x: 610, y: -470, w: 173, h: 120 },
  { x: 1060, y: -110, w: 173, h: 120 },
]

// Small breathing gap kept between outer cards so the packed cloud still reads
// as separate plates instead of touching or overlapping.
const OUTER_SLOT_CLEARANCE = 1.04
// Deterministic organic scatter: a golden-angle spiral of candidate points
// around the bloom centre with per-candidate jitter. Instead of consuming each
// rejected candidate forever, every new card rescans from the innermost free
// spot, so cards fill gaps around the fixed bloom and each other before the
// cloud grows outward. Positions still only depend on earlier cards, so later
// nodes never move existing ones and the result stays irregular, not a grid.
const OUTER_CENTER_X = 1150
const OUTER_RADIUS_UNIT = 24
const OUTER_RADIUS_START = 1
const OUTER_RADIUS_JITTER = 0.04
const OUTER_X_STRETCH = 1.32
const OUTER_Y_STRETCH = 0.92
const OUTER_MIN_X = 480
const GOLDEN_ANGLE = 2.399963229728653

function slotsOverlap(a: BloomSlot, b: BloomSlot, clearance = 1): boolean {
  return (
    Math.abs(a.x - b.x) < ((a.w + b.w) / 2) * clearance &&
    Math.abs(a.y - b.y) < ((a.h + b.h) / 2) * clearance
  )
}

function unitHash(seed: number): number {
  let value = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b)
  value ^= value >>> 13
  value = Math.imul(value, 0xc2b2ae35)
  value ^= value >>> 16
  return (value >>> 0) / 4294967296
}

const outerCandidateCache: { x: number; y: number }[] = []

function outerCandidate(cursor: number): { x: number; y: number } {
  const cached = outerCandidateCache[cursor]
  if (cached) return cached
  const angle = cursor * GOLDEN_ANGLE + (unitHash(cursor * 4 + 1) - 0.5) * 0.6
  const radius =
    OUTER_RADIUS_UNIT *
    Math.sqrt(cursor + OUTER_RADIUS_START) *
    (1 -
      OUTER_RADIUS_JITTER +
      2 * OUTER_RADIUS_JITTER * unitHash(cursor * 4 + 2))
  const x =
    OUTER_CENTER_X +
    Math.cos(angle) * radius * OUTER_X_STRETCH +
    (unitHash(cursor * 4 + 3) - 0.5) * 16
  const y =
    Math.sin(angle) * radius * OUTER_Y_STRETCH +
    (unitHash(cursor * 4 + 4) - 0.5) * 12
  const point = { x: Math.round(x), y: Math.round(y) }
  outerCandidateCache[cursor] = point
  return point
}

// Spatial hash of placed slot centers. The cell is wide enough that any two
// slots that could overlap under the clearance factor fall in the same or an
// adjacent cell, so checking the 3x3 neighbourhood is exact and keeps dense
// rescans fast for large forests.
const OUTER_GRID_CELL =
  Math.ceil(
    Math.max(...BLOOM_SLOTS.map((slot) => Math.max(slot.w, slot.h))) *
      OUTER_SLOT_CLEARANCE,
  ) + 2
const outerGrid = new Map<string, BloomSlot[]>()

function outerGridKey(x: number, y: number): string {
  return `${Math.floor(x / OUTER_GRID_CELL)},${Math.floor(y / OUTER_GRID_CELL)}`
}

function addToOuterGrid(slot: BloomSlot): void {
  const key = outerGridKey(slot.x, slot.y)
  const bucket = outerGrid.get(key)
  if (bucket) bucket.push(slot)
  else outerGrid.set(key, [slot])
}

function gridHasOverlap(slot: BloomSlot): boolean {
  const cellX = Math.floor(slot.x / OUTER_GRID_CELL)
  const cellY = Math.floor(slot.y / OUTER_GRID_CELL)
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      const bucket = outerGrid.get(`${cellX + dx},${cellY + dy}`)
      if (!bucket) continue
      for (const existing of bucket) {
        if (slotsOverlap(slot, existing, OUTER_SLOT_CLEARANCE)) return true
      }
    }
  }
  return false
}

const outerSlots: BloomSlot[] = []
// Each of the twenty card shapes remembers the last candidate cursor it used.
// Any earlier candidate already overlapped an existing card for that shape and
// can never become free again, so resuming from there finds the same innermost
// free spot as rescanning from zero while keeping large forests fast.
const outerShapeCursors = BLOOM_SLOTS.map(() => 0)
for (const slot of BLOOM_SLOTS) addToOuterGrid(slot)

function generateNextOuterSlot(): BloomSlot {
  const index = BLOOM_SLOTS.length + outerSlots.length
  const shapeIndex = index % BLOOM_SLOTS.length
  const base = BLOOM_SLOTS[shapeIndex]
  let cursor = outerShapeCursors[shapeIndex]
  for (;; cursor += 1) {
    const candidate = outerCandidate(cursor)
    if (candidate.x < OUTER_MIN_X) continue
    const slot = { x: candidate.x, y: candidate.y, w: base.w, h: base.h }
    if (gridHasOverlap(slot)) continue
    outerShapeCursors[shapeIndex] = cursor + 1
    addToOuterGrid(slot)
    outerSlots.push(slot)
    return slot
  }
}

// Runtime density scales the whole cloud around its left edge (so cards never
// slide into the hidden pill column) and its vertical centre. Loose densities
// simply spread the base cloud apart, which can never introduce overlaps.
// Dense densities compress the target positions and let each new card spiral
// out to the nearest free spot; because a slot only depends on earlier slots,
// adding a node never moves cards that are already on screen.
const DENSITY_ANCHOR_X = OUTER_MIN_X
const DENSITY_ANCHOR_Y = 0
const DENSITY_CLEARANCE = 1.01
const DENSITY_ESCAPE_STEP = 10
const DENSITY_ESCAPE_X_STRETCH = 1.15
const DENSITY_CACHE_LIMIT = 8
const DENSITY_GRID_CELL =
  Math.ceil(
    Math.max(...BLOOM_SLOTS.map((slot) => Math.max(slot.w, slot.h))) *
      DENSITY_CLEARANCE,
  ) + 2

interface DensityEngine {
  slots: BloomSlot[]
  grid: Map<string, BloomSlot[]>
}

const densityEngines = new Map<number, DensityEngine>()

function densityGridKey(x: number, y: number): string {
  return `${Math.floor(x / DENSITY_GRID_CELL)},${Math.floor(y / DENSITY_GRID_CELL)}`
}

function densityEngineFor(density: number): DensityEngine {
  const cached = densityEngines.get(density)
  if (cached) return cached
  if (densityEngines.size >= DENSITY_CACHE_LIMIT) {
    const oldest = densityEngines.keys().next().value
    if (oldest !== undefined) densityEngines.delete(oldest)
  }
  const engine: DensityEngine = { slots: [], grid: new Map() }
  densityEngines.set(density, engine)
  return engine
}

function addToDensityGrid(engine: DensityEngine, slot: BloomSlot): void {
  const key = densityGridKey(slot.x, slot.y)
  const bucket = engine.grid.get(key)
  if (bucket) bucket.push(slot)
  else engine.grid.set(key, [slot])
}

function densityGridHasOverlap(engine: DensityEngine, slot: BloomSlot): boolean {
  const cellX = Math.floor(slot.x / DENSITY_GRID_CELL)
  const cellY = Math.floor(slot.y / DENSITY_GRID_CELL)
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      const bucket = engine.grid.get(`${cellX + dx},${cellY + dy}`)
      if (!bucket) continue
      for (const existing of bucket) {
        if (slotsOverlap(slot, existing, DENSITY_CLEARANCE)) return true
      }
    }
  }
  return false
}

function generateDensitySlot(engine: DensityEngine, density: number): BloomSlot {
  const index = engine.slots.length
  const base = defaultSlotFor(index)
  const scale = 1 / Math.sqrt(density)
  const targetX = DENSITY_ANCHOR_X + (base.x - DENSITY_ANCHOR_X) * scale
  const targetY = DENSITY_ANCHOR_Y + (base.y - DENSITY_ANCHOR_Y) * scale

  if (density <= 1) {
    const slot = {
      x: Math.max(OUTER_MIN_X, Math.round(targetX)),
      y: Math.round(targetY),
      w: base.w,
      h: base.h,
    }
    engine.slots.push(slot)
    return slot
  }

  let slot = {
    x: Math.max(OUTER_MIN_X, Math.round(targetX)),
    y: Math.round(targetY),
    w: base.w,
    h: base.h,
  }
  if (densityGridHasOverlap(engine, slot)) {
    const seed = unitHash(index * 4 + 1)
    for (let cursor = 0; ; cursor += 1) {
      const radius = DENSITY_ESCAPE_STEP * Math.sqrt(cursor + 1)
      const angle = cursor * GOLDEN_ANGLE + (seed - 0.5) * 0.6
      const candidate = {
        x: Math.max(
          OUTER_MIN_X,
          Math.round(
            targetX + Math.cos(angle) * radius * DENSITY_ESCAPE_X_STRETCH,
          ),
        ),
        y: Math.round(targetY + Math.sin(angle) * radius),
        w: base.w,
        h: base.h,
      }
      if (!densityGridHasOverlap(engine, candidate)) {
        slot = candidate
        break
      }
    }
  }
  addToDensityGrid(engine, slot)
  engine.slots.push(slot)
  return slot
}

function defaultSlotFor(index: number, density = 1): BloomSlot {
  const normalized = clampBloomDensity(density)
  if (normalized !== 1) {
    const engine = densityEngineFor(normalized)
    while (engine.slots.length <= index) generateDensitySlot(engine, normalized)
    return engine.slots[index]
  }
  if (index < BLOOM_SLOTS.length) return BLOOM_SLOTS[index]
  const outerIndex = index - BLOOM_SLOTS.length
  while (outerSlots.length <= outerIndex) generateNextOuterSlot()
  return outerSlots[outerIndex]
}

// Runtime card-size bounds remap the twenty hand-tuned shapes instead of
// replacing them with a second layout. A shape's width is interpolated between
// the requested width bounds using its original position between 173px and
// 211px; its height is interpolated independently between the requested height
// bounds using its original position between 120px and 152px. At the default
// bounds this remap is an exact identity, so the historical cloud is untouched.
const SHAPE_REFERENCE_MIN_WIDTH = 173
const SHAPE_REFERENCE_MAX_WIDTH = 211
const SHAPE_WIDTH_SPAN =
  SHAPE_REFERENCE_MAX_WIDTH - SHAPE_REFERENCE_MIN_WIDTH
const SHAPE_REFERENCE_MIN_HEIGHT = 120
const SHAPE_REFERENCE_MAX_HEIGHT = 152
const SHAPE_HEIGHT_SPAN =
  SHAPE_REFERENCE_MAX_HEIGHT - SHAPE_REFERENCE_MIN_HEIGHT

function shapeForCardIndex(
  index: number,
  range: CardSizeRange,
): { w: number; h: number } {
  const base = BLOOM_SLOTS[index % BLOOM_SLOTS.length]
  if (isDefaultCardSizeRange(range)) return { w: base.w, h: base.h }
  const widthRatio = Math.min(
    1,
    Math.max(0, (base.w - SHAPE_REFERENCE_MIN_WIDTH) / SHAPE_WIDTH_SPAN),
  )
  const heightRatio = Math.min(
    1,
    Math.max(0, (base.h - SHAPE_REFERENCE_MIN_HEIGHT) / SHAPE_HEIGHT_SPAN),
  )
  const width = Math.max(
    1,
    Math.round(
      range.minWidth + widthRatio * (range.maxWidth - range.minWidth),
    ),
  )
  const height = Math.max(
    1,
    Math.round(
      range.minHeight + heightRatio * (range.maxHeight - range.minHeight),
    ),
  )
  return { w: width, h: height }
}

interface CardSizeEngine {
  slots: BloomSlot[]
  grid: Map<string, BloomSlot[]>
  cellSize: number
  shapes: { w: number; h: number }[]
}

const CARD_SIZE_CACHE_LIMIT = 16
const cardSizeEngines = new Map<string, CardSizeEngine>()

function cardSizeEngineFor(
  density: number,
  range: CardSizeRange,
): CardSizeEngine {
  const key = `${density}|${cardSizeRangeKey(range)}`
  const cached = cardSizeEngines.get(key)
  if (cached) return cached
  if (cardSizeEngines.size >= CARD_SIZE_CACHE_LIMIT) {
    const oldest = cardSizeEngines.keys().next().value
    if (oldest !== undefined) cardSizeEngines.delete(oldest)
  }
  const shapes = BLOOM_SLOTS.map((_, index) => shapeForCardIndex(index, range))
  const maxDimension = Math.max(
    ...shapes.map((shape) => Math.max(shape.w, shape.h)),
  )
  const engine: CardSizeEngine = {
    slots: [],
    grid: new Map(),
    cellSize: Math.ceil(maxDimension * DENSITY_CLEARANCE) + 2,
    shapes,
  }
  cardSizeEngines.set(key, engine)
  return engine
}

function cardSizeGridKey(engine: CardSizeEngine, x: number, y: number): string {
  return `${Math.floor(x / engine.cellSize)},${Math.floor(y / engine.cellSize)}`
}

function addToCardSizeGrid(engine: CardSizeEngine, slot: BloomSlot): void {
  const key = cardSizeGridKey(engine, slot.x, slot.y)
  const bucket = engine.grid.get(key)
  if (bucket) bucket.push(slot)
  else engine.grid.set(key, [slot])
}

function cardSizeGridHasOverlap(
  engine: CardSizeEngine,
  slot: BloomSlot,
): boolean {
  const cellX = Math.floor(slot.x / engine.cellSize)
  const cellY = Math.floor(slot.y / engine.cellSize)
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      const bucket = engine.grid.get(`${cellX + dx},${cellY + dy}`)
      if (!bucket) continue
      for (const existing of bucket) {
        if (slotsOverlap(slot, existing, DENSITY_CLEARANCE)) return true
      }
    }
  }
  return false
}

function generateCardSizeSlot(
  engine: CardSizeEngine,
  density: number,
): BloomSlot {
  const index = engine.slots.length
  const base = defaultSlotFor(index)
  const shape = engine.shapes[index % engine.shapes.length]
  const scale = 1 / Math.sqrt(density)
  const targetX =
    density === 1
      ? base.x
      : Math.max(
          OUTER_MIN_X,
          Math.round(DENSITY_ANCHOR_X + (base.x - DENSITY_ANCHOR_X) * scale),
        )
  const targetY =
    density === 1
      ? base.y
      : Math.round(DENSITY_ANCHOR_Y + (base.y - DENSITY_ANCHOR_Y) * scale)
  let slot: BloomSlot = { x: targetX, y: targetY, w: shape.w, h: shape.h }

  if (cardSizeGridHasOverlap(engine, slot)) {
    const seed = unitHash(index * 4 + 1)
    for (let cursor = 0; ; cursor += 1) {
      const radius = DENSITY_ESCAPE_STEP * Math.sqrt(cursor + 1)
      const angle = cursor * GOLDEN_ANGLE + (seed - 0.5) * 0.6
      const candidate: BloomSlot = {
        x: Math.max(
          OUTER_MIN_X,
          Math.round(
            targetX + Math.cos(angle) * radius * DENSITY_ESCAPE_X_STRETCH,
          ),
        ),
        y: Math.round(targetY + Math.sin(angle) * radius),
        w: shape.w,
        h: shape.h,
      }
      if (!cardSizeGridHasOverlap(engine, candidate)) {
        slot = candidate
        break
      }
    }
  }

  addToCardSizeGrid(engine, slot)
  engine.slots.push(slot)
  return slot
}

export function slotFor(
  index: number,
  density = 1,
  cardSize: Partial<CardSizeRange> | null = DEFAULT_CARD_SIZE_RANGE,
): BloomSlot {
  const normalizedDensity = clampBloomDensity(density)
  const normalizedSize = normalizeCardSizeRange(cardSize)
  if (isDefaultCardSizeRange(normalizedSize)) {
    return defaultSlotFor(index, normalizedDensity)
  }
  const engine = cardSizeEngineFor(normalizedDensity, normalizedSize)
  while (engine.slots.length <= index) {
    generateCardSizeSlot(engine, normalizedDensity)
  }
  return engine.slots[index]
}

/**
 * Flow layout keeps the original bloom-cloud arrangement.
 *
 * Every node claims the next slot of the organic cloud in creation order:
 * the first twenty use the hand-placed BLOOM_SLOTS, and later nodes extend
 * into deterministic outer slots. Positions never shift when another node
 * arrives, and the irregular cloud keeps flow from collapsing into a grid.
 * The motion is layered on top: every node starts at its family pill and
 * springs into its slot.
 */
export interface BloomNodeRef {
  id: string
  parentId: string | null
  kind?: TaskNodeKind
  author?: TaskNodeAuthor
}

export interface BloomPlacement extends BloomSlot {
  id: string
  parentId: string | null
}

export interface BloomLayoutBounds {
  minX: number
  maxX: number
  minY: number
  maxY: number
}

export interface BloomLayout {
  placements: BloomPlacement[]
  byId: Map<string, BloomPlacement>
  bounds: BloomLayoutBounds
}

export const BASE_WORLD_WIDTH = 2600
export const BASE_WORLD_HEIGHT = 2000
const WORLD_CONTENT_MARGIN = 480

/**
 * World/SVG size for a Flow layout. The base canvas stays at its historical
 * size for small trees, and grows outward as the bloom cloud spreads so big
 * trees have room instead of being squeezed into the old box.
 */
export function worldSizeForBounds(
  bounds: BloomLayoutBounds | null,
  scale = 1,
  offsetY = 0,
): { width: number; height: number } {
  const factor = Math.max(1, scale)
  const width = Math.round(BASE_WORLD_WIDTH * factor)
  const height = Math.round(BASE_WORLD_HEIGHT * factor)
  if (!bounds) return { width, height }
  const margin = WORLD_CONTENT_MARGIN * factor
  return {
    width: Math.max(width, Math.ceil(bounds.maxX * factor + margin)),
    height: Math.max(height, Math.ceil(offsetY + bounds.maxY * factor + margin)),
  }
}

export function layoutBloomNodes(
  nodes: BloomNodeRef[],
  density = 1,
  cardSize: Partial<CardSizeRange> | null = DEFAULT_CARD_SIZE_RANGE,
): BloomLayout {
  const normalizedDensity = clampBloomDensity(density)
  const normalizedSize = normalizeCardSizeRange(cardSize)
  const placements: BloomPlacement[] = nodes.map((node, index) => {
    const slot = slotFor(index, normalizedDensity, normalizedSize)
    if (!isPrintedNote(node)) {
      return {
        id: node.id,
        parentId: node.parentId,
        ...slot,
      }
    }
    // Printed bullet notes can be numerous, so they take compact plates in
    // the same bloom slot while keeping the slot centre and link anchors.
    return {
      id: node.id,
      parentId: node.parentId,
      ...slot,
      w: Math.max(118, Math.round(slot.w * 0.64)),
      h: Math.max(54, Math.round(slot.h * 0.58)),
    }
  })
  const byId = new Map(placements.map((placement) => [placement.id, placement]))

  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const placement of placements) {
    minX = Math.min(minX, placement.x - placement.w / 2)
    maxX = Math.max(maxX, placement.x + placement.w / 2)
    minY = Math.min(minY, placement.y - placement.h / 2)
    maxY = Math.max(maxY, placement.y + placement.h / 2)
  }
  if (!placements.length) {
    minX = 0
    maxX = 0
    minY = 0
    maxY = 0
  }

  return { placements, byId, bounds: { minX, maxX, minY, maxY } }
}

/**
 * Positions are assigned by creation order and never shifted when a new tree
 * is added: 0, −58, +58, −116, +116, … This keeps an existing forest stable.
 */
export function sessionPillY(index: number, scale = 1): number {
  if (index === 0) return 0
  const ring = Math.ceil(index / 2)
  return (index % 2 === 1 ? -1 : 1) * ring * SESSION_Y_GAP * scale
}

/** Distance rank, matching the reference's `rank = distance order from pill`. */
export function rankNodesByDistance(
  nodes: { id: string }[],
  positions: Record<string, { x: number; y: number }>,
  origin: { x: number; y: number },
): Record<string, number> {
  const ordered = [...nodes].sort((a, b) => {
    const pa = positions[a.id]
    const pb = positions[b.id]
    const da = (pa.x - origin.x) ** 2 + (pa.y - origin.y) ** 2
    const db = (pb.x - origin.x) ** 2 + (pb.y - origin.y) ** 2
    return da - db
  })
  return Object.fromEntries(ordered.map((node, index) => [node.id, index]))
}

export function descendantsOf(
  nodes: { id: string; parentId: string | null }[],
  rootId: string,
): Set<string> {
  const found = new Set<string>([rootId])
  let grew = true
  while (grew) {
    grew = false
    for (const node of nodes) {
      if (node.parentId && found.has(node.parentId) && !found.has(node.id)) {
        found.add(node.id)
        grew = true
      }
    }
  }
  return found
}

export function ancestorsOf(
  nodes: { id: string; parentId: string | null }[],
  id: string,
): Set<string> {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const result = new Set<string>()
  let current = byId.get(id)
  while (current) {
    result.add(current.id)
    current = current.parentId ? byId.get(current.parentId) : undefined
  }
  return result
}
