import type { TaskNode } from '../../shared/types'
import '../task-cost.css'

const currency = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2,
})

const precise = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', maximumFractionDigits: 6,
})

export function taskCostText(node: TaskNode, fullPrecision = false): string {
  if (!node.turnCosts?.length || node.kind === 'thought' || node.kind === 'artifact') return ''
  const total = node.turnCosts.reduce((sum, cost) => sum + cost.usd, 0)
  if (!Number.isFinite(total) || total < 0) return ''
  if (!fullPrecision) return currency.format(total)
  const min = 0.000001
  return total > 0 && total < min ? `<${precise.format(min)}` : precise.format(total)
}

export function TaskCost({ node, detail = false }: { node: TaskNode; detail?: boolean }) {
  const amount = taskCostText(node)
  if (!amount) return null
  const count = node.turnCosts!.length
  const turns = `${count} settled turn${count === 1 ? '' : 's'}`
  return (
    <span className="task-cost" title={`Estimated model cost: ${taskCostText(node, true)} USD · ${turns}`}>
      {detail ? `Est. cost ${amount}` : (
        <>
          <span className="task-summary__timing-label">COST</span>
          <span className="task-summary__timing-value">{amount}</span>
        </>
      )}
    </span>
  )
}
