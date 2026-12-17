import { useEffect, useState } from 'react'
import { CheckCircleFilled, LoadingOutlined, MinusCircleOutlined } from '@ant-design/icons'

/**
 * The Add account steps, shown in place of the button while they run.
 * steps: [{ key, label, status: 'waiting' | 'running' | 'done' | 'skipped', note?, verbs?, detail? }]
 * A running step with `verbs` cycles through them, so a long search shows what it is doing.
 * `detail` is a live line under it (for example "5 sites found · 2 of 5 checked").
 */
export default function AddAccountProgress({ steps }) {
  const [tick, setTick] = useState(0)
  const running = steps.find((step) => step.status === 'running')
  const verbs = running?.verbs || []

  useEffect(() => {
    setTick(0)
    if (verbs.length < 2) return undefined
    const timer = setInterval(() => setTick((t) => t + 1), 2600)
    return () => clearInterval(timer)
  }, [running?.key, verbs.length])

  return (
    <ol className="add-account-progress" aria-live="polite">
      {steps.map((step) => (
        <li key={step.key} className={`add-account-progress-step is-${step.status}`}>
          <span className="add-account-progress-icon">
            {step.status === 'done' ? (
              <CheckCircleFilled />
            ) : step.status === 'running' ? (
              <LoadingOutlined />
            ) : step.status === 'skipped' ? (
              <MinusCircleOutlined />
            ) : (
              <span className="add-account-progress-dot" />
            )}
          </span>
          <span className="add-account-progress-text">
            <span>{step.label}</span>
            {step.status === 'running' && verbs.length ? (
              <span key={tick} className="add-account-progress-verb">
                {verbs[tick % verbs.length]}…
              </span>
            ) : step.note ? (
              <span className="add-account-progress-note">{step.note}</span>
            ) : null}
            {step.status === 'running' && step.detail ? (
              <span className="add-account-progress-detail">{step.detail}</span>
            ) : null}
          </span>
        </li>
      ))}
    </ol>
  )
}
