import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { App, Typography, Radio, Input, Button, Space, Alert } from 'antd'
import { LoadingOutlined } from '@ant-design/icons'
import DiscoverCriteriaBlock from './components/DiscoverCriteriaBlock.jsx'
import IcpClarifyQuestionCard from './components/IcpClarifyQuestionCard.jsx'
import { formatCriteriaDisplay } from './services/icpCriteriaDisplay.js'
import {
  batchAmbiguity,
  batchConflicts,
  batchRank,
  batchSynthesize,
  collectAnswersPrefixed,
} from './services/onboarding/discoverBatch.js'
import { saveOnboardingIcpSegments } from './services/onboarding/persist.js'
import { kickPortfolioResearchPipelineInBackground } from './services/onboarding/researchKick.js'
import { segmentsKeyFromList } from './lib/onboardingDraft.js'
import {
  formatRankProgressMessage,
  ONBOARDING_SEED_ACCOUNTS_HEADLINE,
} from './lib/icpProgressMessage.js'
import { setWizardStepBusy } from './lib/wizardBusy.js'
import { reportError, wasErrorReported } from './lib/sentry.js'

const { Title, Text } = Typography

function displayCorpusSites(corpusOrSites) {
  const sites = Array.isArray(corpusOrSites) ? corpusOrSites : corpusOrSites?.sites
  const list = sites || []
  const seen = new Set()
  return list.filter((site) => {
    const id = site?.siteId || `${site?.accountName}|${site?.address}`
    if (seen.has(id)) return false
    seen.add(id)
    return Boolean(site?.address || site?.accountName)
  })
}

function applyCollectedAnswers(rows, answers) {
  return rows.map((row) => {
    if (!row.ambiguity?.ambiguous) {
      return { ...row, collectedAnswers: [] }
    }
    const prefix = String(row.segment.rank)
    const collected = collectAnswersPrefixed(row.ambiguity.questions, answers, prefix)
    return { ...row, collectedAnswers: collected }
  })
}

function answerKey(rank, question) {
  return `${rank}:${question.id}`
}

function SetupStep4Discover({ active, segments, discover, onDiscoverChange, onComplete }) {
  const { message } = App.useApp()
  const [phase, setPhase] = useState(() => {
    const saved = discover?.phase
    // Legacy persisted phase name for post-rank screen
    if (saved === 'summary') return 'results'
    if ((discover?.rows?.length ?? 0) > 0 && (!saved || saved === 'loading')) return 'clarifying'
    return saved || 'pending'
  })
  const [rows, setRows] = useState(() => discover?.rows || [])
  const [corpus, setCorpus] = useState(() => discover?.corpus ?? null)
  const [answers, setAnswers] = useState(() => discover?.answers || {})
  const [segmentIndex, setSegmentIndex] = useState(() => discover?.segmentIndex ?? 0)
  const [conflictRows, setConflictRows] = useState(() => discover?.conflictRows || [])
  const [rankResults, setRankResults] = useState(() => discover?.rankResults || [])
  const [error, setError] = useState(() => discover?.error ?? null)
  const [status, setStatus] = useState(() => discover?.status || '')
  const [loadingSites, setLoadingSites] = useState(() => displayCorpusSites(discover?.corpus))
  const [finishing, setFinishing] = useState(false)
  const [processing, setProcessing] = useState(false)
  const [ambiguitySegmentsKey, setAmbiguitySegmentsKey] = useState(
    () => discover?.ambiguitySegmentsKey || '',
  )
  const [retryToken, setRetryToken] = useState(0)
  const [fetchKick, setFetchKick] = useState(0)
  const finishingRef = useRef(false)
  const fetchGenRef = useRef(0)
  const processBusyRef = useRef(false)
  const initialBatchKickedRef = useRef(false)
  const onDiscoverChangeRef = useRef(onDiscoverChange)

  const runProcess = async (fn) => {
    if (processBusyRef.current) return
    processBusyRef.current = true
    setProcessing(true)
    try {
      await fn()
    } finally {
      processBusyRef.current = false
      setProcessing(false)
    }
  }

  // Report busy even when Step 4 is hidden so Step 1 can lock solution switching.
  useEffect(() => {
    setWizardStepBusy(4, phase === 'loading' || finishing || processing)
    return () => setWizardStepBusy(4, false)
  }, [phase, finishing, processing])

  useEffect(() => {
    onDiscoverChangeRef.current = onDiscoverChange
  }, [onDiscoverChange])

  // Corpus stays in component state only — it is large and can exceed sessionStorage quota.
  useEffect(() => {
    onDiscoverChangeRef.current?.({
      phase,
      rows,
      answers,
      segmentIndex,
      conflictRows,
      rankResults,
      error,
      status,
      ambiguitySegmentsKey,
    })
  }, [phase, rows, answers, segmentIndex, conflictRows, rankResults, error, status, ambiguitySegmentsKey])

  useEffect(() => {
    if (rows.length && segmentIndex >= rows.length) {
      setSegmentIndex(rows.length - 1)
    }
  }, [rows.length, segmentIndex])

  useEffect(() => {
    if (phase !== 'results' || !rankResults.length || finishing) return undefined
    void finishOnboarding(rankResults)
    return undefined
    // Resume interrupted save (e.g. refresh on legacy results phase)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const segmentsKey = useMemo(() => segmentsKeyFromList(segments), [segments])

  useEffect(() => {
    initialBatchKickedRef.current = false
  }, [segmentsKey])

  // Parent cleared discover (step 3 committed new criteria) — reset local progress.
  useEffect(() => {
    if (discover !== null) return undefined
    if (rows.length === 0 && !corpus) return undefined

    initialBatchKickedRef.current = false
    fetchGenRef.current += 1
    processBusyRef.current = false
    finishingRef.current = false
    setFinishing(false)
    setRows([])
    setCorpus(null)
    setLoadingSites([])
    setAnswers({})
    setSegmentIndex(0)
    setConflictRows([])
    setRankResults([])
    setAmbiguitySegmentsKey('')
    setError(null)
    setPhase('pending')
    setStatus('')
    setFetchKick(0)
    return undefined
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [discover])

  // Start discover batch once when Step 4 is first opened — not again on return visits.
  useEffect(() => {
    if (!active) return undefined
    if (rows.length > 0 || corpus) return undefined
    if (!(segments?.length > 0)) return undefined
    if (initialBatchKickedRef.current) return undefined
    initialBatchKickedRef.current = true
    setFetchKick((k) => k + 1)
    return undefined
  }, [active, rows.length, corpus, segments?.length, segmentsKey])

  useEffect(() => {
    if (rows.length > 0) return undefined
    if (corpus) return undefined
    if (!fetchKick) return undefined

    const generation = ++fetchGenRef.current
    processBusyRef.current = true

    ;(async () => {
      try {
        setPhase('loading')
        setError(null)
        setStatus('')
        setLoadingSites([])
        const batch = await batchAmbiguity(segments, null, {
          onCorpusLoaded: (data) => {
            if (generation !== fetchGenRef.current) return
            setLoadingSites(displayCorpusSites(data))
          },
        })
        if (generation !== fetchGenRef.current) return
        setCorpus(batch.corpus)
        const ok = batch.segments.filter((row) => row.ok)
        const failed = batch.segments.filter((row) => !row.ok)
        if (!ok.length) {
          setError(failed[0]?.error || 'Ambiguity check failed for all segments')
          setPhase('error')
          return
        }
        setRows(ok)
        setAmbiguitySegmentsKey(segmentsKey)
        if (failed.length) {
          message.warning(`${failed.length} segment(s) skipped during ambiguity check`)
        }
        setPhase('clarifying')
      } catch (err) {
        if (generation === fetchGenRef.current) {
          setError(err.message)
          setPhase('error')
        }
      } finally {
        if (generation === fetchGenRef.current) {
          processBusyRef.current = false
        }
      }
    })()

    return () => {
      fetchGenRef.current += 1
      processBusyRef.current = false
    }
  }, [fetchKick, segments, segmentsKey, rows.length, corpus, retryToken])

  const validateSegmentAnswers = (row) => {
    if (!row?.ambiguity?.ambiguous) return true
    const prefix = String(row.segment.rank)
    const collected = collectAnswersPrefixed(row.ambiguity.questions, answers, prefix)
    if (collected.length < row.ambiguity.questions.length) {
      message.warning(`Answer every question for "${row.segment.name}"`)
      return false
    }
    return true
  }

  const validateAllSegmentAnswers = () => {
    for (const row of rows) {
      if (!validateSegmentAnswers(row)) return false
    }
    return true
  }

  const handleNextSegment = () => {
    const row = rows[segmentIndex]
    if (!validateSegmentAnswers(row)) return
    setSegmentIndex((prev) => Math.min(prev + 1, rows.length - 1))
  }

  const handleViewFinalised = () => {
    if (!validateAllSegmentAnswers()) return
    void runProcess(async () => {
      const withAnswers = applyCollectedAnswers(rows, answers)
      try {
        setPhase('loading')
        setStatus('Folding your answers into finalised criteria…')
        const items = withAnswers.map((row) => ({
          segment: row.segment,
          criteria: row.criteria,
          answers: row.collectedAnswers || [],
        }))
        const batch = await batchSynthesize(items)
        const failed = batch.segments.find((row) => !row.ok)
        if (failed) {
          throw new Error(failed.error || `Failed to finalise "${failed.segment?.name}"`)
        }
        const baseRows = withAnswers.map((row, i) => ({
          ...row,
          resolvedCriteria: batch.segments[i].resolvedCriteria || row.criteria,
          collectedAnswers: batch.segments[i].clarifications ?? row.collectedAnswers,
        }))
        setRows(baseRows)
        setPhase('finalised')
        void Promise.all(
          baseRows.map((row) => formatCriteriaDisplay(row.resolvedCriteria || row.criteria)),
        ).then((displays) => {
          setRows((prev) =>
            prev.map((row, i) => ({
              ...row,
              criteriaDisplay: displays[i] ?? row.criteriaDisplay,
            })),
          )
        })
      } catch (err) {
        setError(err.message)
        setPhase('error')
      }
    })
  }

  const handleConfirmAndProceed = () => {
    void proceedAll()
  }

  const proceedAll = async () => {
    if (!validateAllSegmentAnswers()) return

    await runProcess(async () => {
      setError(null)
      const workingRows = rows.every((row) => row.collectedAnswers !== undefined)
        ? rows.map((row) => ({ ...row }))
        : applyCollectedAnswers(rows, answers)

      try {
        setPhase('loading')
        setStatus('Checking answers…')
        const items = workingRows.map((row) => ({
          segment: row.segment,
          criteria: row.criteria,
          answers: row.collectedAnswers || [],
          resolvedCriteria: row.resolvedCriteria,
        }))
        const check = await batchConflicts(items)
        const kept = []
        const conflicted = []
        for (let i = 0; i < check.segments.length; i++) {
          const result = check.segments[i]
          const row = workingRows[i]
          if (!result.ok) {
            message.error(result.error || `Conflict check failed for ${row.segment.name}`)
            continue
          }
          row.conflict = result.conflict
          if (result.conflict?.conflict) conflicted.push(row)
          kept.push(row)
        }
        setRows(kept)
        if (conflicted.length) {
          setConflictRows(conflicted)
          setPhase('conflicts')
          return
        }
        await runRank(kept, corpus)
      } catch (err) {
        setError(err.message)
        setPhase('error')
      }
    })
  }

  const settleConflicts = () => {
    void runProcess(async () => {
      for (const row of conflictRows) {
        const q = row.conflict.questions[0]
        const entry = row.conflictAnswer || {}
        const chosen = q?.options?.find((opt) => opt.label === entry.selected)
        const answer = chosen?.freeText ? String(entry.customText || '').trim() : entry.selected
        if (!answer) {
          message.warning(`Pick a rule for "${row.segment.name}"`)
          return
        }
        row.settlement = [{ id: q.id, question: q.question, answer }]
        row.collidingIndexes = row.conflict.collidingIndexes
        row.originalAnswers = row.collectedAnswers
        row.resolvedCriteria = undefined
      }
      await runRank(rows, corpus)
    })
  }

  const finishOnboarding = async (results) => {
    if (finishingRef.current || finishing) return
    finishingRef.current = true
    setFinishing(true)
    setPhase('loading')
    setStatus('Saving ideal facility profiles…')
    try {
      const saved = await saveOnboardingIcpSegments(results)
      if (!saved.length) {
        throw new Error('No segments could be saved — check rankings')
      }
      kickPortfolioResearchPipelineInBackground()
      await onComplete?.()
    } catch (err) {
      const exception = err instanceof Error ? err : new Error(err?.message || 'Failed to save segments')
      if (!wasErrorReported(exception)) {
        reportError(exception, { area: 'onboarding.step4.finish' })
      }
      setError(exception.message || 'Failed to save segments')
      setPhase('error')
      finishingRef.current = false
      setFinishing(false)
    }
  }

  const handleRetry = () => {
    if (phase === 'loading' || finishing || processing) return

    if (rankResults.length > 0) {
      void finishOnboarding(rankResults)
      return
    }

    fetchGenRef.current += 1
    processBusyRef.current = false
    finishingRef.current = false
    setFinishing(false)
    setRows([])
    setCorpus(null)
    setLoadingSites([])
    setAnswers({})
    setSegmentIndex(0)
    setConflictRows([])
    setRankResults([])
    setAmbiguitySegmentsKey('')
    setError(null)
    setPhase('loading')
    setStatus('')
    setRetryToken((n) => n + 1)
  }

  const runRank = async (readyRows, data = corpus) => {
    try {
      setPhase('loading')
      setStatus('Preparing to score facilities…')
      const items = readyRows.map((row) => ({
        segment: row.segment,
        criteria: row.criteria,
        answers: row.collectedAnswers || [],
        resolvedCriteria: row.resolvedCriteria,
        settlement: row.settlement,
        collidingIndexes: row.collidingIndexes,
        originalAnswers: row.originalAnswers,
      }))
      const batch = await batchRank(items, data, {
        onProgress: (detail) => setStatus(detail),
        onRankProgress: (p) => setStatus(formatRankProgressMessage(p)),
      })
      const enriched = batch.segments.map((seg, i) => ({
        ...seg,
        criteriaDisplay: readyRows[i]?.criteriaDisplay ?? null,
        resolvedCriteria: readyRows[i]?.resolvedCriteria ?? seg.criteria,
      }))
      setRankResults(enriched)
      await finishOnboarding(enriched)
    } catch (err) {
      const exception = err instanceof Error ? err : new Error(err?.message || 'Ranking failed')
      if (!wasErrorReported(exception)) {
        reportError(exception, { area: 'onboarding.step4.rank' })
      }
      setError(exception.message)
      setPhase('error')
    }
  }

  const showInitialBatchLoading = phase === 'loading' && !rows.length && !corpus
  if (showInitialBatchLoading) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16, padding: '60px 0' }}>
        <LoadingOutlined spin style={{ fontSize: 28 }} />
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 12,
            width: '100%',
            maxWidth: 480,
            padding: '0 16px',
            boxSizing: 'border-box',
          }}
        >
          <Text type="secondary" style={{ textAlign: 'center', width: '100%' }}>
            {ONBOARDING_SEED_ACCOUNTS_HEADLINE}
          </Text>
          {loadingSites.length ? (
            <div
              style={{
                display: 'inline-grid',
                gridTemplateColumns: 'max-content auto max-content',
                columnGap: 8,
                rowGap: 10,
                alignItems: 'baseline',
                maxWidth: '100%',
              }}
            >
              {loadingSites.map((site) => {
                const name = site.accountName || 'Account'
                const address = site.address || '—'
                const key = site.siteId || `${name}-${address}`
                return (
                  <Fragment key={key}>
                    <Text type="secondary">{name}</Text>
                    <Text type="secondary">-</Text>
                    <Text type="secondary">{address}</Text>
                  </Fragment>
                )
              })}
            </div>
          ) : null}
        </div>
        {!active ? (
          <Text type="secondary" style={{ fontSize: 12 }}>
            Still running in the background — return here to view progress.
          </Text>
        ) : null}
      </div>
    )
  }

  if (phase === 'loading' && active) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, padding: '60px 0' }}>
        <LoadingOutlined spin style={{ fontSize: 28 }} />
        <Text type="secondary">{status || 'Working…'}</Text>
      </div>
    )
  }

  if (phase === 'error' && active) {
    return (
      <div>
        <Alert type="error" showIcon title="Qualification failed" description={error} style={{ marginBottom: 16 }} />
        <Button onClick={handleRetry} disabled={finishing || processing}>
          Try again
        </Button>
      </div>
    )
  }

  if (phase === 'conflicts') {
    return (
      <div>
        <Title level={4}>Resolve conflicts</Title>
        {conflictRows.map((row) => {
          const q = row.conflict.questions[0]
          const key = `conflict:${row.segment.rank}`
          return (
            <div key={row.segment.rank} className="batch-segment" style={{ marginBottom: 24 }}>
              <Text strong>
                {row.segment.rank}. {row.segment.name}
              </Text>
              {row.conflict.why ? <Text type="secondary" style={{ display: 'block', margin: '8px 0' }}>{row.conflict.why}</Text> : null}
              {q ? (
                <IcpClarifyQuestionCard
                  index={0}
                  question={q}
                  answer={row.conflictAnswer || {}}
                  defaultOpen
                  onChange={(value) => {
                    row.conflictAnswer = value
                    setConflictRows([...conflictRows])
                  }}
                  inputName={key}
                />
              ) : null}
            </div>
          )
        })}
        <Button
          type="primary"
          className="force-orange-btn"
          disabled={processing}
          loading={processing}
          onClick={() => void settleConflicts()}
        >
          Use these rules — rank all
        </Button>
      </div>
    )
  }

  if (phase === 'finalised') {
    return (
      <div>
        <Title level={4} style={{ marginBottom: 24 }}>
          Finalised ideal facility profiles
        </Title>
        <div className="setup-icp-segment-list">
          <Space orientation="vertical" size={12} style={{ width: '100%' }}>
            {rows.map((row) => (
              <DiscoverCriteriaBlock
                key={row.segment.rank}
                criteriaText={row.resolvedCriteria || row.criteria}
                display={row.criteriaDisplay}
                onDisplay={(display) =>
                  setRows((prev) =>
                    prev.map((item) =>
                      item.segment.rank === row.segment.rank ? { ...item, criteriaDisplay: display } : item,
                    ),
                  )
                }
                showFullCriteriaCollapse
                title="Finalised criteria"
              />
            ))}
          </Space>
        </div>
        <Space size={12}>
          <Button
            disabled={processing}
            onClick={() => {
              setRows((prev) => prev.map((row) => ({ ...row, resolvedCriteria: undefined })))
              setPhase('clarifying')
            }}
          >
            Previous
          </Button>
          <Button
            type="primary"
            className="force-orange-btn"
            disabled={processing}
            loading={processing}
            onClick={handleConfirmAndProceed}
          >
            Confirm and Proceed
          </Button>
        </Space>
      </div>
    )
  }

  if (phase === 'results') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, padding: '60px 0' }}>
        <LoadingOutlined spin style={{ fontSize: 28 }} />
        <Text type="secondary">Saving ideal facility profiles…</Text>
      </div>
    )
  }

  const row = rows[segmentIndex]
  if (!row) {
    return <Alert type="warning" showIcon title="No segments to clarify" />
  }

  const isLast = segmentIndex >= rows.length - 1
  const canGoBack = segmentIndex > 0

  return (
    <div>
      <div className="setup-icp-segment-list" style={{ marginBottom: 24 }}>
        <DiscoverCriteriaBlock
          criteriaText={row.criteria}
          display={row.criteriaDisplay}
          fetchDisplay={false}
          onDisplay={(display) =>
            setRows((prev) =>
              prev.map((item) =>
                item.segment.rank === row.segment.rank ? { ...item, criteriaDisplay: display } : item,
              ),
            )
          }
          title="Criteria"
        />
      </div>

      {row.ambiguity?.reading ? (
        <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
          {row.ambiguity.reading}
        </Text>
      ) : null}

      {row.ambiguity?.ambiguous ? (
        row.ambiguity.questions.map((q, i) => {
          const key = answerKey(row.segment.rank, q)
          return (
            <IcpClarifyQuestionCard
              key={key}
              index={i}
              question={q}
              answer={answers[key] || {}}
              defaultOpen={i === 0}
              onChange={(value) => setAnswers((prev) => ({ ...prev, [key]: value }))}
              inputName={key}
            />
          )
        })
      ) : (
        <Text type="secondary" style={{ display: 'block', marginBottom: 24 }}>
          Criteria is clear — no questions for this segment.
        </Text>
      )}

      <Space size={12}>
        {canGoBack ? (
          <Button disabled={processing} onClick={() => setSegmentIndex((prev) => prev - 1)}>
            Previous
          </Button>
        ) : null}
        <Button
          type="primary"
          className="force-orange-btn"
          disabled={processing}
          loading={processing}
          onClick={() => (isLast ? void handleViewFinalised() : handleNextSegment())}
        >
          {isLast ? 'View finalised ideal facility profiles' : 'Next ideal facility profile'}
        </Button>
      </Space>
    </div>
  )
}

export default SetupStep4Discover
