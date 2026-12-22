import { useEffect } from 'react'
import { useModalDismiss } from '../hooks/useModalDismiss'
import type { ForestState } from '../../shared/types'
import {
  BROWSER_TIME_ZONE,
  listFilterTimeZones,
} from '../lib/node-filter'
import type { CardSizeRange } from '../lib/card-size'
import type { Theme, ThemePreference } from '../lib/theme'
import { BloomDensityControl } from './BloomDensityControl'
import { CardSizeControl } from './CardSizeControl'
import { CohubIdentitySection } from './CohubIdentitySection'
import { CohubLineageSection } from './CohubLineagePanel'
import { CloseIcon } from './Icons'
import { RuntimeRestartSection } from './RuntimeRestartSection'
import { TextSizeControl } from './TextSizeControl'
import { ThemeToggle } from './ThemeToggle'
import '../analytics.css'

interface RuntimePopoverProps {
  state: ForestState
  connection: 'connecting' | 'connected' | 'reconnecting'
  selectedSessionId: string | null
  onClose: () => void
  onOpenAnalytics: () => void
  textScale: number
  canDecreaseTextSize: boolean
  canIncreaseTextSize: boolean
  onTextScaleStep: (direction: -1 | 1) => void
  onTextScaleChange: (scale: number) => void
  bloomDensity: number
  canDecreaseBloomDensity: boolean
  canIncreaseBloomDensity: boolean
  onBloomDensityStep: (direction: -1 | 1) => void
  onBloomDensityChange: (density: number) => void
  cardSizeRange: CardSizeRange
  onCardMinWidthChange: (width: number) => void
  onCardMaxWidthChange: (width: number) => void
  onCardMinHeightChange: (height: number) => void
  onCardMaxHeightChange: (height: number) => void
  theme: Theme
  themePreference: ThemePreference
  onThemePreferenceChange: (preference: ThemePreference) => void
  timeZone: string
  timeZonePreference: string
  onTimeZoneChange: (next: string) => void
}

function shortenHome(value: string): string {
  return value.replace(/^\/home\/[^/]+/, '~')
}

export function RuntimePopover({
  state,
  connection,
  selectedSessionId,
  onClose,
  onOpenAnalytics,
  textScale,
  canDecreaseTextSize,
  canIncreaseTextSize,
  onTextScaleStep,
  onTextScaleChange,
  bloomDensity,
  canDecreaseBloomDensity,
  canIncreaseBloomDensity,
  onBloomDensityStep,
  onBloomDensityChange,
  cardSizeRange,
  onCardMinWidthChange,
  onCardMaxWidthChange,
  onCardMinHeightChange,
  onCardMaxHeightChange,
  theme,
  themePreference,
  onThemePreferenceChange,
  timeZone,
  timeZonePreference,
  onTimeZoneChange,
}: RuntimePopoverProps) {
  const { runtime } = state
  const selectedSession = selectedSessionId
    ? state.sessions.find((session) => session.id === selectedSessionId)
    : undefined
  const timeZones = listFilterTimeZones()
  const zoneOptions =
    timeZonePreference !== BROWSER_TIME_ZONE && !timeZones.includes(timeZonePreference)
      ? [timeZonePreference, ...timeZones]
      : timeZones
  const live = runtime.mode === 'live'
  const { closing, requestClose } = useModalDismiss(onClose)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') requestClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [requestClose])

  return (
    <div className={`runtime-layer${closing ? ' is-closing' : ''}`}>
      <button
        type="button"
        className="runtime-catcher"
        aria-label="Close runtime information"
        onClick={requestClose}
      />
      <aside className="runtime-card" role="dialog" aria-modal="false" aria-label="Runtime">
        <header className="runtime-card__head">
          <div>
            <div className="eyebrow">RUNTIME</div>
            <div className="runtime-card__title">
              <span
                className={`status-dot ${
                  runtime.status === 'error'
                    ? 'is-error'
                    : live
                      ? 'is-live'
                      : 'is-demo'
                }`}
              />
              {runtime.label}
            </div>
          </div>
          <button type="button" className="icon-button" onClick={requestClose} aria-label="Close">
            <CloseIcon size={16} />
          </button>
        </header>

        <dl className="runtime-grid">
          <div>
            <dt>Mode</dt>
            <dd>{live ? 'Live DSH SDK' : 'Local demo'}</dd>
          </div>
          <div>
            <dt>Connection</dt>
            <dd>
              {connection === 'reconnecting' ? 'Reconnecting' : runtime.status === 'error' ? 'Offline' : 'Ready'}
            </dd>
          </div>
          <div>
            <dt>Model</dt>
            <dd>
              {runtime.provider} / {runtime.model}
            </dd>
          </div>
          <div>
            <dt>Sessions</dt>
            <dd>
              {state.sessions.length} trees · {state.nodes.length} nodes
            </dd>
          </div>
          <div className="runtime-grid__wide">
            <dt>Workspace</dt>
            <dd title={runtime.cwd}>{shortenHome(runtime.cwd)}</dd>
          </div>
          {live && runtime.pendingApprovals.length > 0 && (
            <div className="runtime-grid__wide">
              <dt>Waiting for approval</dt>
              <dd>{runtime.pendingApprovals.length} request(s)</dd>
            </div>
          )}
        </dl>

        <CohubIdentitySection mode={runtime.mode} />
        {selectedSession && (
          <CohubLineageSection session={selectedSession} nodes={state.nodes} />
        )}

        <div className="runtime-analytics">
          <div>
            <div className="eyebrow">USAGE</div>
            <p className="runtime-analytics__hint">
              Prompt activity by hour, day, and tree.
            </p>
          </div>
          <button
            type="button"
            className="runtime-analytics__button"
            onClick={onOpenAnalytics}
          >
            Analytics <span aria-hidden="true">→</span>
          </button>
        </div>

        <div className="runtime-timezone">
          <div>
            <div className="eyebrow">TIME ZONE</div>
            <p className="runtime-timezone__hint">
              Used for time filters such as Today.
            </p>
          </div>
          <select
            className="runtime-timezone__select"
            value={timeZonePreference}
            onChange={(event) => onTimeZoneChange(event.target.value)}
            aria-label="Time zone for time filters"
          >
            <option value={BROWSER_TIME_ZONE}>Browser default ({timeZone})</option>
            {zoneOptions.map((zone) => (
              <option key={zone} value={zone}>
                {zone}
              </option>
            ))}
          </select>
        </div>

        <div className="runtime-theme">
          <div>
            <div className="eyebrow">APPEARANCE</div>
            <p className="runtime-theme__hint">
              Follow your system or pick a day or night palette.
            </p>
          </div>
          <ThemeToggle
            theme={theme}
            preference={themePreference}
            onPreferenceChange={onThemePreferenceChange}
            className="theme-toggle--runtime"
          />
        </div>

        <div className="runtime-text-size">
          <div>
            <div className="eyebrow">TEXT SIZE</div>
            <p className="runtime-text-size__hint">
              70%–200% · text and interface scale together.
            </p>
          </div>
          <TextSizeControl
            scale={textScale}
            canDecrease={canDecreaseTextSize}
            canIncrease={canIncreaseTextSize}
            onStep={onTextScaleStep}
            onChange={onTextScaleChange}
            showValue
            showSlider
          />
        </div>

        <div className="runtime-density">
          <div>
            <div className="eyebrow">FLOW DENSITY</div>
            <p className="runtime-density__hint">
              Lower spreads cards out · higher packs them tighter. 100% is the default.
            </p>
          </div>
          <BloomDensityControl
            density={bloomDensity}
            canDecrease={canDecreaseBloomDensity}
            canIncrease={canIncreaseBloomDensity}
            onStep={onBloomDensityStep}
            onChange={onBloomDensityChange}
          />
        </div>

        <div className="runtime-density runtime-card-size">
          <div>
            <div className="eyebrow">CARD SIZE</div>
            <p className="runtime-density__hint">
              Random card widths and heights stay between these bounds.
            </p>
          </div>
          <CardSizeControl
            range={cardSizeRange}
            onMinWidthChange={onCardMinWidthChange}
            onMaxWidthChange={onCardMaxWidthChange}
            onMinHeightChange={onCardMinHeightChange}
            onMaxHeightChange={onCardMaxHeightChange}
          />
        </div>

        {runtime.error && <p className="runtime-card__note is-error">{runtime.error}</p>}
        <p className="runtime-card__note">
          {live
            ? 'A tree is a shared map of prompts, human notes, and agent results in one DSH session. Continuing a tree keeps the session; a new tree starts a separate DSH session.'
            : 'Prompts are simulated locally. Set MAGICHAND_MODE=live and restart to send tasks to the local DSH SDK.'}
        </p>
        <RuntimeRestartSection />
        <a className="runtime-card__manage" href="/__gate">
          <span>Password &amp; access</span>
          <span aria-hidden="true">→</span>
        </a>
      </aside>
    </div>
  )
}
