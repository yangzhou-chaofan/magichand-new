import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ActivityReason } from '../src/components/ActivityReason'

function render(reason: string, className = 'focus-activity__reason') {
  return renderToStaticMarkup(<ActivityReason reason={reason} className={className} />)
}

describe('Why inline formatting', () => {
  it.each(['focus-activity__reason', 'activity-row__now-why'])('renders bold in %s', (name) => {
    const html = render('**Inspecting server startup**', name)
    expect(html).toContain(`<span class="${name}-tag">why</span>`)
    expect(html).toContain('<strong>Inspecting server startup</strong>')
    expect(html).toContain('title="Inspecting server startup"')
    expect(html).not.toContain('**')
    expect(html).not.toContain('<p>')
  })

  it('formats mixed text without changing plain or unfinished messages', () => {
    const html = render('检查 **会话** 和 **调度**，再看 `index.ts`')
    expect(html).toContain('检查 <strong>会话</strong> 和 <strong>调度</strong>，再看 <code>index.ts</code>')
    expect(render('Testing session headers')).toContain('Testing session headers</span>')
    expect(render('**Checking')).toContain('**Checking</span>')
  })

  it('does not add interactive or block content inside activity rows', () => {
    const html = render('**Read** [docs](https://example.org) <b>now</b>')
    expect(html).toContain('<strong>Read</strong> docs now')
    expect(html).not.toMatch(/<(a|b|p|div)\b/)
  })
})
