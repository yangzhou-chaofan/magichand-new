import { memo } from 'react'
import ReactMarkdown from 'react-markdown'
import { stripMarkdown } from '../../shared/title'

// Activity rows are buttons: keep formatting inline, without links or block elements.
const inlineElements = ['strong', 'em', 'code']

export const ActivityReason = memo(function ActivityReason({
  reason,
  className,
}: {
  reason: string
  className: string
}) {
  return (
    <span className={className} title={stripMarkdown(reason)}>
      <span className={`${className}-tag`}>why</span>
      {/[`*_]/.test(reason) ? (
        <ReactMarkdown allowedElements={inlineElements} unwrapDisallowed skipHtml>
          {reason}
        </ReactMarkdown>
      ) : reason}
    </span>
  )
})
