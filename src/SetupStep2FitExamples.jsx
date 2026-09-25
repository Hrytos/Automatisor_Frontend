import { useEffect, useMemo, useRef, useState } from 'react'
import { App, Typography, Input, Button, Alert } from 'antd'
import { LoadingOutlined, PlusOutlined } from '@ant-design/icons'
import { isOnboardingResearchApiAvailable } from './lib/onboardingApi.js'
import { buildFitProfile } from './services/onboarding/fit.js'
import { saveOnboardingSolution } from './services/onboarding/persist.js'
import { kickPortfolioResearchPipelineInBackground } from './services/onboarding/researchKick.js'
import {
  countFitLines,
  fitSideTextFromDraft,
  fitSideTextFromResult,
  isManualOffering,
  offeringContentKey,
} from './lib/onboardingDraft.js'
import { borderGray } from './tagStyles.js'
import { setWizardStepBusy } from './lib/wizardBusy.js'

const { Title, Text } = Typography

function fitLinesFromText(text) {
  return String(text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

function parseFitEditorLines(text) {
  const raw = String(text ?? '')
  if (!raw) return ['']
  const parts = raw.split('\n')
  while (parts.length > 1 && parts[parts.length - 1] === '' && parts[parts.length - 2] === '') {
    parts.pop()
  }
  return parts.length ? parts : ['']
}

function serializeFitEditorLines(lines) {
  return lines.join('\n')
}

function normalizeFitText(text) {
  return fitLinesFromText(text).filter(Boolean).join('\n')
}

/** Turn pasted clipboard text (newlines, bullets, numbered lists) into separate points. */
function splitPastedFitLines(text) {
  const normalized = String(text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u2022/g, '•')

  const stripBulletPrefix = (line) =>
    String(line ?? '')
      .replace(/^\s*[-•*·]\s+/, '')
      .replace(/^\s*\d+[.)]\s+/, '')
      .trimEnd()

  const nonEmpty = (rows) => rows.map(stripBulletPrefix).filter((line) => line.trim().length > 0)

  if (normalized.includes('\n')) {
    return nonEmpty(normalized.split('\n'))
  }

  // Same-line bullet lists, e.g. "• a • b" or "- a - b"
  if (/[-•*·]/.test(normalized)) {
    const parts = nonEmpty(normalized.split(/\s*(?:[-•*·])\s+/))
    if (parts.length > 1) return parts
  }

  return nonEmpty([normalized])
}

function FitCard({ title, value, onChange }) {
  const lineRefs = useRef([])

  const lines = useMemo(() => parseFitEditorLines(value), [value])

  const focusLine = (index) => {
    requestAnimationFrame(() => {
      const el = lineRefs.current[index]
      if (!el) return
      el.focus()
      const len = el.value?.length ?? 0
      el.setSelectionRange(len, len)
    })
  }

  const commitLines = (nextLines) => {
    onChange(serializeFitEditorLines(nextLines))
  }

  const updateLine = (index, text) => {
    const next = [...lines]
    next[index] = text
    commitLines(next)
  }

  const insertLineAfter = (index) => {
    const next = [...lines]
    next.splice(index + 1, 0, '')
    commitLines(next)
    focusLine(index + 1)
  }

  const removeLine = (index) => {
    if (lines.length <= 1) {
      commitLines([''])
      focusLine(0)
      return
    }
    const next = lines.filter((_, i) => i !== index)
    commitLines(next.length ? next : [''])
    focusLine(Math.max(0, index - 1))
  }

  const addLine = () => {
    insertLineAfter(lines.length - 1)
  }

  const handleLineEnter = (index, event) => {
    event.preventDefault()
    insertLineAfter(index)
  }

  const handleLineKeyDown = (index, event) => {
    if (event.key !== 'Backspace' || event.nativeEvent.isComposing) return
    if (String(lines[index] ?? '').length > 0) return
    if (lines.length <= 1) return
    event.preventDefault()
    removeLine(index)
  }

  const handleLinePaste = (index, event) => {
    const pasted = event.clipboardData?.getData('text') ?? ''
    if (!pasted || (!pasted.includes('\n') && !pasted.includes('\r'))) return

    const parts = splitPastedFitLines(pasted)
    if (!parts.length) return

    event.preventDefault()

    const next = [...lines]
    if (parts.length === 1) {
      next[index] = parts[0]
      commitLines(next)
      focusLine(index)
      return
    }

    next[index] = parts[0]
    next.splice(index + 1, 0, ...parts.slice(1))
    commitLines(next)
    focusLine(index + parts.length - 1)
  }

  return (
    <div className="setup-fit-card" style={{ border: `1px solid ${borderGray}` }}>
      <Text strong className="setup-fit-card-title">
        {title}
      </Text>
      <ul className="setup-fit-list">
        {lines.map((line, index) => (
          <li key={index}>
            <Input
              ref={(node) => {
                lineRefs.current[index] = node?.input ?? node
              }}
              className="setup-fit-line-input"
              variant="borderless"
              value={line}
              onChange={(e) => updateLine(index, e.target.value)}
              onPaste={(e) => handleLinePaste(index, e)}
              onPressEnter={(e) => handleLineEnter(index, e)}
              onKeyDown={(e) => handleLineKeyDown(index, e)}
              placeholder={index === lines.length - 1 && !line ? 'Type a criterion…' : undefined}
            />
          </li>
        ))}
      </ul>
      <Button type="link" className="setup-fit-add" icon={<PlusOutlined />} onClick={addLine}>
        Add point
      </Button>
    </div>
  )
}

function SetupStep2FitExamples({ active, vendorDomain, companyName, offering, solutions, fit, onFit, onProceed }) {
  const { message } = App.useApp()
  const isManual = isManualOffering(offering)
  const offeringKey = offering?.key
  const offeringContent = offeringContentKey(offering)
  const fitMatchesOffering = fit?.offeringKey === offeringKey
  const fetchGenRef = useRef(0)
  const onFitRef = useRef(onFit)

  useEffect(() => {
    onFitRef.current = onFit
  }, [onFit])

  const [phase, setPhase] = useState(() => {
    if (fitMatchesOffering) return 'ready'
    if (isManual) return 'ready'
    return 'pending'
  })
  const [fetchKick, setFetchKick] = useState(0)
  const [status, setStatus] = useState('Researching good and bad fit examples…')
  const [error, setError] = useState(null)
  const [partialAi, setPartialAi] = useState(false)
  const [goodFit, setGoodFit] = useState(() =>
    fitMatchesOffering ? fitSideTextFromDraft(fit, 'good') : '',
  )
  const [badFit, setBadFit] = useState(() =>
    fitMatchesOffering ? fitSideTextFromDraft(fit, 'bad') : '',
  )
  const [saving, setSaving] = useState(false)

  // Report busy even when Step 2 is hidden so Step 1 can lock solution switching.
  useEffect(() => {
    setWizardStepBusy(2, phase === 'loading' || saving)
    return () => setWizardStepBusy(2, false)
  }, [phase, saving])

  // Re-sync from draft only when the selected offering changes — not on every fit field edit.
  useEffect(() => {
    if (!fitMatchesOffering || !fit) return
    setGoodFit(fitSideTextFromDraft(fit, 'good'))
    setBadFit(fitSideTextFromDraft(fit, 'bad'))
    setPhase('ready')
  }, [fitMatchesOffering, fit?.offeringKey])

  useEffect(() => {
    if (fitMatchesOffering) return
    setGoodFit('')
    setBadFit('')
    setError(null)
    setPartialAi(false)
    setPhase(isManual ? 'ready' : 'pending')
    setFetchKick(0)
  }, [offeringKey, fitMatchesOffering, isManual])

  // Start fit research only when Step 2 is the visible step.
  useEffect(() => {
    if (!active) return undefined
    if (!offering?.title || isManual || fitMatchesOffering || !vendorDomain) return undefined
    if (!isOnboardingResearchApiAvailable()) return undefined
    setFetchKick((k) => k + 1)
    return undefined
  }, [active, offering?.title, isManual, fitMatchesOffering, vendorDomain, offeringContent])

  useEffect(() => {
    if (!offering?.title) return undefined
    if (isManual) {
      if (!fitMatchesOffering) {
        setGoodFit('')
        setBadFit('')
      }
      setPhase('ready')
      return undefined
    }
    if (fitMatchesOffering || !vendorDomain) return undefined
    if (!isOnboardingResearchApiAvailable()) {
      setPhase('ready')
      setGoodFit('')
      setBadFit('')
      return undefined
    }
    if (!fetchKick) return undefined

    const generation = ++fetchGenRef.current
    let cancelled = false
    ;(async () => {
      try {
        setPhase('loading')
        setStatus('Researching good and bad fit examples…')
        setError(null)
        setPartialAi(false)
        const researchOffering = offering?.offering || {
          name: offering?.title,
          description: offering?.description,
          source_url: '',
          citations: [],
          proof_points: [],
        }
        const siblings = (solutions || [])
          .map((row) => row?.offering?.name || row?.title)
          .filter(Boolean)
        const result = await buildFitProfile(
          {
            domain: vendorDomain,
            vendor: companyName || '',
            offering: researchOffering,
            siblings,
          },
          {
            onProgress: ({ phase: p, detail }) => {
              if (generation !== fetchGenRef.current) return
              setStatus(`${p}${detail ? ` — ${detail}` : ''}`)
            },
          },
        )
        if (cancelled || generation !== fetchGenRef.current) return
        if (result.error) throw new Error(result.error)

        const goodFitText = fitSideTextFromResult(result, 'good')
        const badFitText = fitSideTextFromResult(result, 'bad')
        const hasGood = countFitLines(goodFitText) > 0
        const hasBad = countFitLines(badFitText) > 0

        if (!hasGood && !hasBad) {
          throw new Error(result.note || 'No fit lines returned')
        }

        setPartialAi(hasGood !== hasBad)
        setGoodFit(goodFitText)
        setBadFit(badFitText)
        onFitRef.current({
          name: offering.title,
          description: offering.description,
          goodFitText,
          badFitText,
          goodFit: result.goodFit,
          badFit: result.badFit,
          source: 'ai',
          offeringKey: offering.key,
        })
        setPhase('ready')
      } catch (err) {
        if (!cancelled && generation === fetchGenRef.current) {
          setError(err.message)
          setPhase('ready')
          setGoodFit('')
          setBadFit('')
          setPartialAi(false)
        }
      }
    })()
    return () => {
      cancelled = true
      fetchGenRef.current += 1
    }
  }, [fetchKick, vendorDomain, companyName, offeringContent, isManual, fitMatchesOffering, offering?.title, offering?.key])

  const handleProceed = async () => {
    if (saving) return
    const normalizedGood = normalizeFitText(goodFit)
    const normalizedBad = normalizeFitText(badFit)
    if (countFitLines(normalizedGood) < 1 || countFitLines(normalizedBad) < 1) {
      message.warning('Add at least one good fit and one bad fit point before proceeding')
      return
    }

    setSaving(true)
    try {
      const fitPayload = {
        name: offering?.title,
        description: offering?.description,
        goodFitText: normalizedGood,
        badFitText: normalizedBad,
        source: isManual ? 'manual' : fit?.source || 'ai',
        offeringKey: offering?.key,
      }
      onFit(fitPayload)
      await saveOnboardingSolution({
        name: offering?.title,
        description: offering?.description,
        goodFitText: normalizedGood,
        badFitText: normalizedBad,
      })
      kickPortfolioResearchPipelineInBackground()
      onProceed(fitPayload)
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  if (phase === 'loading' && active) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, padding: '60px 0' }}>
        <LoadingOutlined spin style={{ fontSize: 28 }} />
        <Text type="secondary">{status}</Text>
      </div>
    )
  }

  return (
    <div>
      <Title level={4} style={{ marginBottom: 4 }}>
        {isManual
          ? 'Describe what good and bad fit facilities look like for your solution'
          : 'Automatisor recommends what good and bad fit facilities could look like for your solution'}
      </Title>
      <Text type="secondary" style={{ display: 'block', marginBottom: 24 }}>
        {isManual
          ? 'Add at least one point in each column. Confirm to proceed. You can always change this later.'
          : 'Review or edit. Confirm to proceed. You can always change this later.'}
      </Text>
      {error ? (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          title="Could not auto-research fit examples"
          description={`${error} Add good and bad fit points manually below.`}
        />
      ) : null}
      {partialAi ? (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          title="Partial fit profile"
          description={
            countFitLines(goodFit) === 0
              ? 'Automatisor found bad-fit signals but no published good-fit criteria for this offering. Add good fit points manually before proceeding.'
              : 'Automatisor found good-fit signals but no bad-fit criteria. Add bad fit points manually before proceeding.'
          }
        />
      ) : null}
      <div className="setup-fit-columns">
        <FitCard title="What does a good fit facility look like?" value={goodFit} onChange={setGoodFit} />
        <FitCard title="What does a bad fit facility look like?" value={badFit} onChange={setBadFit} />
      </div>
      <Button type="primary" className="force-orange-btn" loading={saving} onClick={() => void handleProceed()}>
        Proceed to Step 3: Choose ideal facility profiles
      </Button>
    </div>
  )
}

export default SetupStep2FitExamples
