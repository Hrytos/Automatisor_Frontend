import { useEffect, useMemo, useRef, useState } from 'react'
import { App, Typography, Input, Button, Modal, Radio, Space, Alert } from 'antd'
import { PlusOutlined, LoadingOutlined } from '@ant-design/icons'
import { isOnboardingResearchApiAvailable } from './lib/onboardingApi.js'
import { researchVendor } from './services/onboarding/research.js'
import { solutionsFromResearch } from './lib/onboardingDraft.js'
import { setWizardStepBusy, useUpstreamSolutionLocked, useWizardStepBusy } from './lib/wizardBusy.js'
import { borderGray, brandNavy, accentTint } from './tagStyles.js'

const { Title, Text } = Typography
const { TextArea } = Input

const CARD_HEIGHT = 240

function SolutionCard({ solution, selected, switchLocked, onSelect, onChange }) {
  const cardLocked = switchLocked && !selected

  return (
    <div
      onClick={cardLocked ? undefined : onSelect}
      style={{
        border: `1px solid ${selected ? brandNavy : borderGray}`,
        borderRadius: 8,
        padding: 20,
        cursor: cardLocked ? 'not-allowed' : 'pointer',
        background: selected ? accentTint : '#fff',
        height: CARD_HEIGHT,
        display: 'flex',
        flexDirection: 'column',
        boxSizing: 'border-box',
        opacity: cardLocked ? 0.55 : 1,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8, marginBottom: 8, flexShrink: 0 }}>
        <Input
          value={solution.title}
          onChange={(e) => onChange({ title: e.target.value })}
          variant="borderless"
          disabled={cardLocked}
          style={{ fontWeight: 600, fontSize: 16, padding: 0 }}
        />
        <Radio
          className="setup-solution-radio"
          checked={selected}
          disabled={cardLocked}
          onClick={(e) => e.stopPropagation()}
          onChange={onSelect}
        />
      </div>
      <TextArea
        className="no-scrollbar setup-solution-textarea"
        variant="borderless"
        value={solution.description}
        onChange={(e) => onChange({ description: e.target.value })}
        disabled={cardLocked}
        style={{ flex: 1, resize: 'none' }}
      />
    </div>
  )
}

function SetupStep1Solutions({
  vendorDomain,
  companyName,
  research,
  solutions: draftSolutions,
  selectedOffering,
  onResearch,
  onSolutions,
  onSelectOffering,
  onRegisterCommit,
  onProceed,
  hideVisualUI = false,
  onResearchSettled,
  freezeResearchRetry = false,
  persistedResearchError = null,
}) {
  const { message } = App.useApp()
  const [phase, setPhase] = useState(() =>
    research || draftSolutions?.length || freezeResearchRetry ? 'ready' : 'loading',
  )
  const [status, setStatus] = useState('Researching your company offerings…')
  const [error, setError] = useState(() => persistedResearchError || null)
  const [selectedKey, setSelectedKey] = useState(selectedOffering?.key || null)
  const [addModalOpen, setAddModalOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [newDescription, setNewDescription] = useState('')

  const researchApiAvailable = isOnboardingResearchApiAvailable()
  const offeringsFromResearch = useMemo(() => solutionsFromResearch(research), [research])
  const fetchGenRef = useRef(0)
  const onResearchRef = useRef(onResearch)
  const onSolutionsRef = useRef(onSolutions)
  const onResearchSettledRef = useRef(onResearchSettled)
  const fitResearchBusy = useWizardStepBusy(2)
  const icpBusy = useUpstreamSolutionLocked()
  const solutionLocked = fitResearchBusy || icpBusy
  const committedKey = selectedOffering?.key ?? null

  const solutions = draftSolutions?.length ? draftSolutions : offeringsFromResearch

  useEffect(() => {
    onResearchRef.current = onResearch
    onSolutionsRef.current = onSolutions
    onResearchSettledRef.current = onResearchSettled
  }, [onResearch, onSolutions, onResearchSettled])

  useEffect(() => {
    if (solutionLocked && committedKey) {
      setSelectedKey(committedKey)
      return
    }
    if (selectedOffering?.key) setSelectedKey(selectedOffering.key)
  }, [selectedOffering?.key, solutionLocked, committedKey])

  useEffect(() => {
    if (!onRegisterCommit) return undefined
    onRegisterCommit(() => {
      const row = solutions.find((s) => s.key === selectedKey)
      if (row) onSelectOffering(row)
    })
    return () => onRegisterCommit(null)
  }, [onRegisterCommit, solutions, selectedKey, onSelectOffering])

  useEffect(() => {
    setWizardStepBusy(1, phase === 'loading')
    return () => setWizardStepBusy(1, false)
  }, [phase])

  useEffect(() => {
    if (persistedResearchError) setError(persistedResearchError)
  }, [persistedResearchError])

  useEffect(() => {
    if (research || !vendorDomain || draftSolutions?.length || freezeResearchRetry) return undefined
    if (!isOnboardingResearchApiAvailable()) {
      setPhase('ready')
      onResearchSettledRef.current?.({
        ok: false,
        error: 'Offering research is not configured for this environment.',
      })
      return undefined
    }

    const generation = ++fetchGenRef.current
    const startedAt = Date.now()
    const tick = setInterval(() => {
      if (generation !== fetchGenRef.current) return
      const secs = Math.floor((Date.now() - startedAt) / 1000)
      setStatus((prev) => {
        const base = prev.split(' · ')[0]
        return `${base} · ${secs}s (web search can take 1–3 min)`
      })
    }, 1000)

    ;(async () => {
      try {
        setPhase('loading')
        setStatus('researching — searching vendor offerings…')
        setError(null)
        const result = await researchVendor(vendorDomain, companyName, {
          onProgress: ({ phase: p, detail }) => {
            if (generation !== fetchGenRef.current) return
            const secs = Math.floor((Date.now() - startedAt) / 1000)
            setStatus(`${p}${detail ? ` — ${detail}` : ''} · ${secs}s`)
          },
        })
        if (generation !== fetchGenRef.current) return
        if (result.error) throw new Error(result.error)
        onResearchRef.current(result)
        const rows = solutionsFromResearch(result)
        if (rows.length) onSolutionsRef.current(rows)
        setPhase('ready')
        setError(null)
        onResearchSettledRef.current?.({ ok: true })
      } catch (err) {
        if (generation === fetchGenRef.current) {
          setError(err.message)
          setPhase('ready')
          onResearchSettledRef.current?.({ ok: false, error: err.message })
        }
      } finally {
        clearInterval(tick)
      }
    })()

    return () => {
      clearInterval(tick)
      fetchGenRef.current += 1
    }
  }, [vendorDomain, companyName, research, draftSolutions?.length, freezeResearchRetry])

  useEffect(() => {
    if (research && offeringsFromResearch.length && !draftSolutions?.length) {
      onSolutionsRef.current(offeringsFromResearch)
    }
  }, [research, offeringsFromResearch, draftSolutions?.length])

  const patchSolution = (key, patch) => {
    const next = solutions.map((s) => (s.key === key ? { ...s, ...patch } : s))
    onSolutions(next)
  }

  const handleSelect = (key) => {
    if (solutionLocked && key !== committedKey) {
      message.info(
        fitResearchBusy
          ? 'Fit research is still running. Wait for it to finish before switching solutions.'
          : 'Ideal facility profile setup is still running. Wait for Steps 3 or 4 to finish before switching solutions.',
      )
      return
    }
    setSelectedKey(key)
  }

  const handleAddSolution = () => {
    if (solutionLocked) {
      message.info('Wait for the current research step to finish before adding another solution.')
      return
    }
    if (!newName.trim()) return
    const key = `s-${Date.now()}`
    const row = {
      key,
      title: newName.trim(),
      description: newDescription.trim(),
      source: 'manual',
      offering: null,
    }
    onSolutions([...solutions, row])
    setSelectedKey(key)
    setNewName('')
    setNewDescription('')
    setAddModalOpen(false)
    setPhase('ready')
  }

  const handleProceed = () => {
    const row = solutions.find((s) => s.key === selectedKey)
    if (!row) return
    onSelectOffering(row)
    onProceed()
  }

  if (hideVisualUI) {
    return null
  }

  if (phase === 'loading') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, padding: '60px 0' }}>
        <LoadingOutlined spin style={{ fontSize: 28 }} />
        <Text type="secondary">{status}</Text>
        <Text type="secondary">{vendorDomain}</Text>
        <Text type="secondary" style={{ fontSize: 12 }}>
          Searching the web for vendor offerings — usually 1–3 minutes, no console output while waiting.
        </Text>
      </div>
    )
  }

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, marginBottom: 24 }}>
        <div style={{ maxWidth: 640 }}>
          <Title level={4} style={{ marginBottom: 4 }}>
            {researchApiAvailable
              ? "Automatisor auto detected your company's solution portfolio"
              : 'Add your company solution'}
          </Title>
          <Text type="secondary">
            {researchApiAvailable
              ? 'Review, edit or add a new one. Choose one, then click Proceed to start fit research.'
              : 'Describe your offering, choose it, then click Proceed to continue.'}
          </Text>
        </div>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          disabled={solutionLocked}
          onClick={() => setAddModalOpen(true)}
          style={{ flexShrink: 0 }}
        >
          Add Solution
        </Button>
      </div>

      {solutionLocked ? (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          title={
            fitResearchBusy
              ? 'Fit research in progress'
              : icpBusy
                ? 'Ideal facility profile setup in progress'
                : 'Setup in progress'
          }
          description={
            fitResearchBusy
              ? 'Wait for Step 2 fit research to finish before switching solutions. You can still edit the selected solution text below, or click Proceed to view progress on Step 2.'
              : 'Wait for Step 3 or 4 to finish before switching solutions. You can still edit the selected solution text below, or return to that step to view progress.'
          }
        />
      ) : null}

      {error ? (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message="Research unavailable"
          description={`${error} Add your solution manually to continue.`}
        />
      ) : null}

      {solutions.length ? (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 32 }}>
          {solutions.map((solution) => (
            <SolutionCard
              key={solution.key}
              solution={solution}
              selected={selectedKey === solution.key}
              switchLocked={solutionLocked && solution.key !== committedKey}
              onSelect={() => handleSelect(solution.key)}
              onChange={(patch) => patchSolution(solution.key, patch)}
            />
          ))}
        </div>
      ) : (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 32 }}
          message="No solutions yet"
          description="Click Add Solution to describe your offering and continue setup."
        />
      )}

      <Button type="primary" className="force-orange-btn" disabled={!selectedKey} onClick={handleProceed}>
        Proceed to Step 2: Decide good &amp; bad fit facility examples
      </Button>

      <Modal className="setup-wizard-scope" title="Add your solution" open={addModalOpen} onCancel={() => setAddModalOpen(false)} footer={null}>
        <Text type="secondary" style={{ display: 'block', marginBottom: 6 }}>
          Solution
        </Text>
        <Input value={newName} onChange={(e) => setNewName(e.target.value)} style={{ marginBottom: 16 }} />
        <Text type="secondary" style={{ display: 'block', marginBottom: 6 }}>
          Describe your solution. Provide as many details as possible to allow Automatisor make the best recommendations for you.
        </Text>
        <TextArea value={newDescription} onChange={(e) => setNewDescription(e.target.value)} autoSize={{ minRows: 4, maxRows: 10 }} style={{ marginBottom: 16 }} />
        <Space size={12}>
          <Button type="primary" onClick={handleAddSolution} disabled={!newName.trim()}>
            Add Solution
          </Button>
          <Button onClick={() => setAddModalOpen(false)}>Cancel</Button>
        </Space>
      </Modal>
    </div>
  )
}

export default SetupStep1Solutions
