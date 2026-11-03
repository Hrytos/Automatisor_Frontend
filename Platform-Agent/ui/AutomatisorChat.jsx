import { useState } from 'react'
import { orchestrator } from '../core/orchestrator.js'

const panelStyle = {
  display: 'flex',
  flexDirection: 'column',
  width: '100%',
  maxWidth: 860,
  height: 'calc(100vh - 72px)',
  margin: '0 auto',
  padding: '32px 40px 48px',
}

function planDetails(plan) {
  return (plan.toolCalls || []).map((call) => ({
    tool: call.toolName,
    input: call.input,
    preview: call.preview,
  }))
}

function executionContextText(result) {
  return `The previous approved action finished. Here is the exact tool result; use it to answer any follow-up about whether the action succeeded:\n${JSON.stringify(result.results || [], null, 2)}`
}

function PlanCard({ plan, onApprove, busy }) {
  const calls = planDetails(plan)
  return (
    <div style={{ marginTop: 14, border: '1px solid #dfe4ec', borderRadius: 12, background: '#fff', overflow: 'hidden' }}>
      <div style={{ padding: '12px 14px', borderBottom: '1px solid #edf0f5', fontSize: 13, fontWeight: 700 }}>
        Proposed action
      </div>
      {calls.map((call, index) => (
        <div key={`${call.tool}-${index}`} style={{ padding: '14px', borderBottom: index === calls.length - 1 ? 0 : '1px solid #edf0f5' }}>
          <div style={{ fontWeight: 700, color: '#263d9f' }}>
            {call.tool === 'add_accounts' ? 'Add account' : 'Add facility'}
          </div>
          <pre style={{ margin: '10px 0 0', whiteSpace: 'pre-wrap', font: '12px ui-monospace, SFMono-Regular, Menlo, monospace', color: '#526075' }}>
            {JSON.stringify(call.input, null, 2)}
          </pre>
          {call.preview?.account ? (
            <div style={{ marginTop: 10, color: '#526075', fontSize: 12 }}>
              Account: {call.preview.account.name || call.input.accountName} · {call.preview.account.action || 'will be ensured'}
            </div>
          ) : null}
          {call.preview?.warnings?.length ? (
            <div style={{ marginTop: 10, color: '#8a5a00', fontSize: 12 }}>{call.preview.warnings.join(' ')}</div>
          ) : null}
        </div>
      ))}
      {plan.user ? (
        <div style={{ padding: '10px 14px', background: '#fafbfc', color: '#69778a', fontSize: 12 }}>
          {plan.user.email || plan.user.userId} · active team {plan.user.teamId}
        </div>
      ) : null}
      <button type="button" onClick={onApprove} disabled={busy} style={{ margin: 14, padding: '10px 14px', border: 0, borderRadius: 8, background: '#263d9f', color: '#fff', fontWeight: 700 }}>
        {busy ? 'Running…' : 'Approve and add'}
      </button>
    </div>
  )
}

export default function AutomatisorChat() {
  const [prompt, setPrompt] = useState('')
  const [plan, setPlan] = useState(null)
  const [messages, setMessages] = useState([
    {
      role: 'assistant',
      text: 'Hi! I can add accounts and facilities to your active team. What would you like to add?',
    },
  ])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const suggestions = ['What can you do?', 'Add Batory Foods (batoryfoods.com)', 'Add a facility for Batory Foods']

  async function preview() {
    const userText = prompt.trim()
    if (!userText) return

    setMessages((current) => [...current, { role: 'user', text: userText }])
    setPrompt('')
    setBusy(true)
    setError('')
    try {
      const nextPlan = await orchestrator.planPrompt(userText, { history: messages })
      setPlan(nextPlan)
      setMessages((current) => [
        ...current,
        {
          role: 'assistant',
          text:
            nextPlan.status === 'awaiting_approval'
              ? 'I prepared this action for your approval:'
              : nextPlan.question || nextPlan.message,
          plan: nextPlan.status === 'awaiting_approval' ? nextPlan : null,
        },
      ])
    } catch (err) {
      setPlan(null)
      setError(err.message)
      setMessages((current) => [...current, { role: 'assistant', text: err.message }])
    } finally {
      setBusy(false)
    }
  }

  async function approve() {
    const approvedPlan = plan
    if (!approvedPlan?.planId) return

    setMessages((current) => [
      ...current,
      { role: 'assistant', text: `Running ${approvedPlan.toolCalls.map((call) => call.toolName).join(', ')}…` },
    ])
    setBusy(true)
    setError('')
    try {
      const result = await orchestrator.runPrompt(approvedPlan.prompt || '', {
        approved: true,
        planId: approvedPlan.planId,
      })
      setPlan(result)
      setMessages((current) => [
        ...current,
        {
          role: 'assistant',
          text: `Completed ${result.toolCalls?.map((call) => call.toolName).join(', ') || 'action'}.`,
          contextText: executionContextText(result),
          result,
        },
      ])
    } catch (err) {
      setError(err.message)
      setMessages((current) => [...current, { role: 'assistant', text: err.message }])
    } finally {
      setBusy(false)
    }
  }

  return (
    <main style={panelStyle} aria-label="Automatisor AI">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
        <div>
          <div style={{ color: '#4c63d2', fontSize: 12, fontWeight: 700, letterSpacing: '0.08em' }}>AUTOMATISOR AI</div>
          <h1 style={{ margin: '8px 0 0', fontSize: 30, color: '#1f2d45', letterSpacing: '-0.03em' }}>How can I help?</h1>
        </div>
        <div style={{ color: '#6f7c8f', fontSize: 12 }}>Account & facility actions</div>
      </div>

      <div
        style={{
          flex: 1,
          width: '100%',
          maxWidth: 760,
          margin: '24px auto 16px',
          overflowY: 'auto',
          padding: '4px 8px',
        }}
      >
        {messages.map((message, index) => (
          <div
            key={`${message.role}-${index}`}
            style={{
              display: 'flex',
              justifyContent: message.role === 'user' ? 'flex-end' : 'flex-start',
              marginBottom: 16,
            }}
          >
            <div
              style={{
                maxWidth: message.role === 'user' ? '72%' : '88%',
                padding: message.role === 'user' ? '10px 14px' : '14px 16px',
                borderRadius:
                  message.role === 'user' ? '16px 16px 4px 16px' : '16px 16px 16px 4px',
                background: message.role === 'user' ? '#e9edff' : '#f5f7fb',
                color: '#26334a',
                whiteSpace: 'pre-wrap',
                lineHeight: 1.5,
                boxShadow: message.role === 'user' ? 'none' : '0 2px 10px rgba(35, 48, 70, 0.04)',
              }}
            >
              <div>{message.text}</div>
              {message.plan ? <PlanCard plan={message.plan} onApprove={() => void approve()} busy={busy} /> : null}
              {message.result ? (
                <pre style={{ margin: '12px 0 0', padding: 12, borderRadius: 8, background: '#fff', fontSize: 12, whiteSpace: 'pre-wrap' }}>
                  {JSON.stringify(message.result.results, null, 2)}
                </pre>
              ) : null}
            </div>
          </div>
        ))}
      </div>

      {error ? <p style={{ color: '#c0392b', fontSize: 13 }}>{error}</p> : null}

      <div style={{ width: '100%', maxWidth: 760, margin: '0 auto' }}>
        {messages.length === 1 ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
            {suggestions.map((suggestion) => (
              <button key={suggestion} type="button" onClick={() => setPrompt(suggestion)} style={{ padding: '8px 10px', border: '1px solid #d9dfe8', borderRadius: 999, background: '#fff', color: '#526075', fontSize: 12, cursor: 'pointer' }}>
                {suggestion}
              </button>
            ))}
          </div>
        ) : null}
        <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end' }}>
        <textarea
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              void preview()
            }
          }}
          placeholder="Message Automatisor AI…"
          rows={2}
          style={{
            flex: 1,
            resize: 'none',
            padding: 12,
            border: '1px solid #d9dfe8',
            borderRadius: 10,
            font: 'inherit',
          }}
        />
        <button
          type="button"
          onClick={() => void preview()}
          disabled={busy || !prompt.trim()}
          style={{
            alignSelf: 'stretch',
            padding: '10px 18px',
            border: 0,
            borderRadius: 10,
            background: '#263d9f',
            color: '#fff',
            fontWeight: 700,
          }}
        >
          {busy ? '…' : 'Send'}
        </button>
        </div>
        <div style={{ marginTop: 8, color: '#8994a5', fontSize: 11 }}>Enter to send · Shift+Enter for a new line</div>
      </div>
    </main>
  )
}
