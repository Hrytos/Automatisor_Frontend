import { useEffect, useMemo, useRef, useState } from 'react'
import { App, Typography, Button, Space, Alert } from 'antd'
import { LoadingOutlined } from '@ant-design/icons'
import SetupIcpSegmentBox from './SetupIcpSegmentBox.jsx'
import { recommendIcpFromProfile } from './services/onboarding/icpRecommend.js'
import { buildIcpInputFromDraft, countFitLines, fitSideTextFromDraft } from './lib/onboardingDraft.js'
import { setWizardStepBusy } from './lib/wizardBusy.js'
import { loadTeamCorpus } from './services/onboarding/discoverBatch.js'

const { Title, Text } = Typography

function SetupStep3IcpSegments({ active, vendorDomain, companyName, offering, fit, segments, onSegments, onProceed }) {
  const { message } = App.useApp()
  const offeringKey = offering?.key
  const goodFitText = fitSideTextFromDraft(fit, 'good')
  const badFitText = fitSideTextFromDraft(fit, 'bad')
  const fitReady =
    fit?.offeringKey === offeringKey && countFitLines(goodFitText) > 0 && countFitLines(badFitText) > 0
  const segmentsReady = segments?.length && fitReady
  const fetchKey = `${offeringKey || ''}:${goodFitText}:${badFitText}`
  const [retryToken, setRetryToken] = useState(0)
  const [proceeding, setProceeding] = useState(false)

  const [phase, setPhase] = useState(segmentsReady ? 'ready' : 'pending')
  const [fetchKick, setFetchKick] = useState(0)
  const [status, setStatus] = useState('Researching an ideal facility profile for your solution…')
  const [error, setError] = useState(null)
  const [localSegments, setLocalSegments] = useState(segments || [])
  const fetchGenRef = useRef(0)
  const retryBusyRef = useRef(false)
  const generatedForFetchKeyRef = useRef(null)
  const initialFetchKickedRef = useRef(false)
  const onSegmentsRef = useRef(onSegments)

  useEffect(() => {
    onSegmentsRef.current = onSegments
  }, [onSegments])

  // Report busy even when Step 3 is hidden so Step 1 can lock solution switching.
  useEffect(() => {
    setWizardStepBusy(3, phase === 'loading' || proceeding)
    return () => setWizardStepBusy(3, false)
  }, [phase, proceeding])

  useEffect(() => {
    if (segmentsReady) {
      setLocalSegments(segments)
      setPhase('ready')
      setError(null)
      if (!generatedForFetchKeyRef.current) {
        generatedForFetchKeyRef.current = fetchKey
      }
    }
  }, [segmentsReady, segments, fetchKey])

  // Fit or offering changed — drop stale ICP segments so the fetch effect can re-run.
  useEffect(() => {
    if (!fitReady || !segments?.length) return undefined
    if (!generatedForFetchKeyRef.current) {
      generatedForFetchKeyRef.current = fetchKey
      return undefined
    }
    if (generatedForFetchKeyRef.current === fetchKey) return undefined
    generatedForFetchKeyRef.current = null
    initialFetchKickedRef.current = false
    onSegmentsRef.current([])
    setLocalSegments([])
    return undefined
  }, [fetchKey, fitReady, segments?.length])

  useEffect(() => {
    if (segmentsReady) return undefined
    initialFetchKickedRef.current = false
  }, [fetchKey, segmentsReady])

  // Start ICP research once when Step 3 is first opened — not again on return visits.
  useEffect(() => {
    if (!active) return undefined
    if (segmentsReady || !fitReady) return undefined
    if (initialFetchKickedRef.current) return undefined
    initialFetchKickedRef.current = true
    setFetchKick((k) => k + 1)
    return undefined
  }, [active, segmentsReady, fitReady, fetchKey])

  useEffect(() => {
    if (segmentsReady) return undefined
    if (!fitReady) {
      if (active) {
        setError('Complete Step 2 with at least one good fit and one bad fit point first.')
        setPhase('error')
      }
      return undefined
    }
    if (!fetchKick) return undefined

    const generation = ++fetchGenRef.current
    let cancelled = false

    ;(async () => {
      try {
        setPhase('loading')
        setStatus('Researching an ideal facility profile for your solution…')
        setError(null)
        const profile = buildIcpInputFromDraft({ vendorDomain, companyName, selectedOffering: offering, fit })
        const result = await recommendIcpFromProfile(profile, {
          onProgress: ({ phase: p, detail }) => {
            if (generation !== fetchGenRef.current) return
            setStatus(`${p}${detail ? ` — ${detail}` : ''}`)
          },
        })
        if (cancelled || generation !== fetchGenRef.current) return
        if (result.error) throw new Error(result.error)
        const rows = (result.segments || []).map((row) => ({
          rank: row.rank,
          name: row.name,
          axis: row.axis,
          criteria: row.criteria,
          why: row.why,
        }))
        if (!rows.length) throw new Error('No ideal facility profile returned')
        generatedForFetchKeyRef.current = fetchKey
        setLocalSegments(rows)
        onSegmentsRef.current(rows)
        setPhase('ready')
      } catch (err) {
        if (!cancelled && generation === fetchGenRef.current) {
          setError(err.message)
          setPhase('error')
        }
      }
    })()

    return () => {
      cancelled = true
      fetchGenRef.current += 1
    }
  }, [fetchKick, vendorDomain, companyName, offeringKey, fitReady, segmentsReady, fetchKey, retryToken])

  const handleRetry = () => {
    if (phase === 'loading' || retryBusyRef.current) return
    retryBusyRef.current = true
    generatedForFetchKeyRef.current = null
    onSegments([])
    setRetryToken((n) => n + 1)
    setPhase('loading')
    setError(null)
    queueMicrotask(() => {
      retryBusyRef.current = false
    })
  }

  const patchCriteria = (index, criteria) => {
    setLocalSegments((prev) => prev.map((row, i) => (i === index ? { ...row, criteria } : row)))
  }

  const handleProceed = async () => {
    if (phase !== 'ready' || proceeding) return
    if (!localSegments.length) {
      message.warning('Wait for the ideal facility profile to finish generating')
      return
    }

    setProceeding(true)
    try {
      const corpus = await loadTeamCorpus()
      if (!corpus.sites.length) {
        message.warning(
          'No facilities with research are ready yet. Step 4 needs researched sites in your portfolio — you can still proceed, but ranking will fail until research completes.',
        )
      }
      onSegments(localSegments)
      onProceed(localSegments)
    } catch (err) {
      message.error(err.message || 'Could not check facility research')
    } finally {
      setProceeding(false)
    }
  }

  if (phase === 'loading' && (active || !segmentsReady)) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, padding: '60px 0' }}>
        <LoadingOutlined spin style={{ fontSize: 28 }} />
        <Text type="secondary">{status}</Text>
        {!active ? (
          <Text type="secondary" style={{ fontSize: 12 }}>
            Still running in the background — return here to view progress.
          </Text>
        ) : null}
      </div>
    )
  }

  if (phase === 'error') {
    return (
      <div>
        <Alert
          type="error"
          showIcon
          title="Ideal facility profile recommendations failed"
          description={error}
          style={{ marginBottom: 16 }}
        />
        <Button onClick={handleRetry} disabled={phase === 'loading'}>
          Try again
        </Button>
      </div>
    )
  }

  return (
    <div>
      <Title level={4} style={{ marginBottom: 4 }}>
        Automatisor recommends an ideal facility profile to qualify your target accounts and facilities against.
      </Title>
      <Text type="secondary" style={{ display: 'block', marginBottom: 24 }}>
        Review or edit. Confirm to proceed. You can always add more or change this later.
      </Text>
      <div className="setup-icp-segment-list">
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          {localSegments.map((row, index) => (
            <SetupIcpSegmentBox
              key={row.rank}
              index={index}
              value={row.criteria}
              onChange={(e) => patchCriteria(index, e.target.value)}
            />
          ))}
        </Space>
      </div>
      <Button
        type="primary"
        className="force-orange-btn"
        loading={proceeding}
        onClick={() => void handleProceed()}
      >
        Proceed to Step 4: Answer clarifying questions for your ideal facility profile
      </Button>
    </div>
  )
}

export default SetupStep3IcpSegments
