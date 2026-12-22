import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  MODEL_PRESETS,
  readModelPreference,
  resolveModelChoice,
  writeModelPreference,
} from '../server/model-settings'
import type { ExternalModelSummary } from '../shared/types'

const dirs: string[] = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magichand-model-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const MODELS: ExternalModelSummary[] = [
  { id: 'deepseek-flash', provider: 'cohub', contextWindow: 1_000_000 },
  { id: 'gpt-6.3-astra', provider: 'cohub', contextWindow: 200_000 },
  { id: 'glm-5.4', provider: 'other' },
]

describe('Cohub model settings', () => {
  it('round-trips a saved model preference', () => {
    const dir = tempDir()
    expect(readModelPreference(dir)).toBeNull()
    writeModelPreference(dir, { provider: 'cohub', model: 'gpt-6.3-astra' })
    expect(readModelPreference(dir)).toEqual({ provider: 'cohub', model: 'gpt-6.3-astra' })
    expect(fs.readdirSync(dir)).toEqual(['model.json'])
  })

  it('ignores malformed or incomplete preference files', () => {
    const dir = tempDir()
    fs.writeFileSync(path.join(dir, 'model.json'), '{not json')
    expect(readModelPreference(dir)).toBeNull()
    fs.writeFileSync(path.join(dir, 'model.json'), JSON.stringify({ provider: 'cohub' }))
    expect(readModelPreference(dir)).toBeNull()
  })

  it('resolves the daily and fast quick-switch presets', () => {
    expect(MODEL_PRESETS.map((preset) => preset.id)).toEqual(['daily', 'fast'])
    expect(resolveModelChoice({ preset: 'daily' }, MODELS)).toEqual({
      provider: 'cohub',
      model: 'deepseek-flash',
    })
    expect(resolveModelChoice({ preset: 'fast' }, MODELS)).toEqual({
      provider: 'cohub',
      model: 'gpt-6.3-astra',
    })
    expect(resolveModelChoice({ preset: 'unknown' }, MODELS)).toBeNull()
  })

  it('accepts a listed model and rejects unknown ids once the catalog is known', () => {
    expect(resolveModelChoice({ model: 'glm-5.4', provider: 'other' }, MODELS)).toEqual({
      provider: 'other',
      model: 'glm-5.4',
    })
    expect(resolveModelChoice({ model: 'glm-5.4' }, MODELS)).toEqual({
      provider: 'other',
      model: 'glm-5.4',
    })
    expect(resolveModelChoice({ model: 'glm-5.4', provider: 'cohub' }, MODELS)).toBeNull()
    expect(resolveModelChoice({ model: 'missing-model' }, MODELS)).toBeNull()
    expect(resolveModelChoice({ model: '   ' }, MODELS)).toBeNull()
  })

  it('allows a concrete model when the catalog could not be listed', () => {
    expect(resolveModelChoice({ model: 'custom-model' }, [])).toEqual({
      provider: 'cohub',
      model: 'custom-model',
    })
    expect(
      resolveModelChoice({ model: 'custom-model', provider: 'acme' }, []),
    ).toEqual({ provider: 'acme', model: 'custom-model' })
  })
})
