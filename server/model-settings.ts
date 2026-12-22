import fs from 'node:fs'
import path from 'node:path'
import { FAST_MODEL_ID } from '../shared/task-model'
import type { ExternalModelSummary, ModelPreset } from '../shared/types'

/** The two one-click presets shown in the Runtime model switcher. */
export const MODEL_PRESETS: ModelPreset[] = [
  {
    id: 'daily',
    label: 'Daily',
    hint: 'DeepSeek · everyday',
    provider: 'cohub',
    model: 'deepseek-flash',
  },
  {
    id: 'fast',
    label: 'Fast',
    hint: 'GPT 6.3 Astra · quick',
    provider: 'cohub',
    model: FAST_MODEL_ID,
  },
]

function preferenceFile(storeDir: string): string {
  return path.join(storeDir, 'model.json')
}

export function readModelPreference(storeDir: string): { provider: string; model: string } | null {
  try {
    const raw = JSON.parse(fs.readFileSync(preferenceFile(storeDir), 'utf8')) as Record<
      string,
      unknown
    >
    const provider = typeof raw.provider === 'string' ? raw.provider.trim() : ''
    const model = typeof raw.model === 'string' ? raw.model.trim() : ''
    return provider && model ? { provider, model } : null
  } catch {
    return null
  }
}

export function writeModelPreference(
  storeDir: string,
  preference: { provider: string; model: string },
): void {
  const file = preferenceFile(storeDir)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(
    temp,
    `${JSON.stringify({ provider: preference.provider, model: preference.model }, null, 2)}\n`,
  )
  fs.renameSync(temp, file)
}

export interface ModelChoiceInput {
  preset?: unknown
  model?: unknown
  provider?: unknown
}

/**
 * Resolve a preset id or a concrete model/provider pair. When the model list
 * is available the chosen id must exist in it, so a stale UI cannot save a
 * typo as the active model.
 */
export function resolveModelChoice(
  input: ModelChoiceInput,
  available: ExternalModelSummary[],
): { provider: string; model: string } | null {
  const presetId = typeof input.preset === 'string' ? input.preset.trim() : ''
  if (presetId) {
    const preset = MODEL_PRESETS.find((item) => item.id === presetId)
    return preset ? { provider: preset.provider, model: preset.model } : null
  }
  const model = typeof input.model === 'string' ? input.model.trim() : ''
  if (!model) return null
  const requestedProvider = typeof input.provider === 'string' ? input.provider.trim() : ''
  if (available.length > 0) {
    const match = available.find(
      (item) => item.id === model && (!requestedProvider || item.provider === requestedProvider),
    )
    return match ? { provider: match.provider, model: match.id } : null
  }
  return { provider: requestedProvider || 'cohub', model }
}
