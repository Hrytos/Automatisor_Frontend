import { useEffect, useRef, useState } from 'react'
import {
  Typography,
  Radio,
  Input,
  Button,
  Space,
  message,
  Table,
  Tag,
  Avatar,
  Modal,
  Alert,
  Card,
} from 'antd'
import { borderGray } from './tagStyles.js'
import {
  LoadingOutlined,
  QuestionCircleOutlined,
  MinusCircleOutlined,
  CloseOutlined,
} from '@ant-design/icons'
import AskButton from './AskButton.jsx'
import {
  patchIcpDraftSession,
  resetIcpDraftSession,
  useIcpDraftSession,
} from './lib/icpDraftSession.js'
import { formatRankProgressMessage, startAmbiguityProgressTicker } from './lib/icpProgressMessage.js'
import { capture } from './lib/analytics.js'
import { saveIcpSegment } from './services/icpSegments.js'
import { assertCanCreateIdealFacilityProfile } from './plans/idealFacilityProfiles.js'
import { logIcpDiscovery } from './api/icpDiscoveryLog.js'
import { resizableTableComponents, useResizableColumns } from './lib/resizableColumns.jsx'
import {
  buildQuestionLog,
  collectAnswers,
  findAmbiguity,
  findAnswerConflicts,
  loadTeamCorpus,
  rankByAccount,
  settleConflict,
  synthesizeCriteria,
  toUiMatchRow,
} from './services/icpPipeline.js'

const { Title, Text } = Typography

const FITMENT_COLOR = { High: 'green', Medium: 'gold', Low: 'red', Unranked: 'default' }
const FITMENT_TEXT = { High: '#389e0d', Medium: '#d48806', Low: '#cf1322', Unranked: 'rgba(0,0,0,0.45)' }
import { icpFitmentColumnSorter, sortRowsByIcpFitmentDesc } from './lib/fitSort.js'
import IfpColumnTitle from './components/IfpColumnTitle.jsx'
import IcpCriteriaSummary from './components/IcpCriteriaSummary.jsx'
import IcpClarifyQuestionCard from './components/IcpClarifyQuestionCard.jsx'
import { formatCriteriaDisplay } from './services/icpCriteriaDisplay.js'

let cachedCorpus = null

function buildResultColumns(onRemove) {
  return [
    {
      title: 'Account',
      dataIndex: 'account',
      key: 'account',
      width: 220,
      render: (account) => (
        <Space size={8} align="center">
          {account?.logo ? (
            <Avatar src={account.logo} shape="square" size={24} />
          ) : (
            <Avatar shape="square" size={24}>
              {(account?.name || '?').charAt(0)}
            </Avatar>
          )}
          <span className="wrap-cell">{account?.name}</span>
        </Space>
      ),
    },
    {
      title: 'Facility',
      dataIndex: 'facility',
      key: 'facility',
      width: 360,
      render: (facility) => <span className="wrap-cell">{facility}</span>,
    },
    {
      title: <IfpColumnTitle />,
      dataIndex: 'fitment',
      key: 'fitment',
      width: 160,
      ...icpFitmentColumnSorter,
      render: (fit) => <Tag color={FITMENT_COLOR[fit]}>{fit}</Tag>,
    },
    {
      title: '',
      key: 'remove',
      width: 56,
      render: (_, row) => <CloseOutlined style={{ cursor: 'pointer' }} onClick={() => onRemove(row.key)} />,
    },
  ]
}

function AddIcpSegmentPanel({ onPhaseChange, onCreated, createBlocked = false }) {
  const draft = useIcpDraftSession()
  const {
    phase,
    criteria,
    answers,
    questions,
    reading,
    collectedAnswers,
    conflict,
    conflictAnswer,
    progressStatus,
    resolvedCriteria,
    criteriaDisplay,
    criteriaDisplayFor,
    criteriaDisplayLoading,
    matchingResults,
    matching,
    matchError,
    saving,
    corpusSites,
    corpusAccounts,
    activeFits,
  } = draft
  const [nameModalOpen, setNameModalOpen] = useState(false)
  const [segmentNameDraft, setSegmentNameDraft] = useState('')
  const [nameFieldTouched, setNameFieldTouched] = useState(false)
  const runId = useRef(0)

  useEffect(() => {
    onPhaseChange?.(phase)
  }, [phase, onPhaseChange])

  useEffect(() => {
    if (!nameModalOpen) return
    setSegmentNameDraft('')
    setNameFieldTouched(false)
  }, [nameModalOpen])

  useEffect(() => {
    if (activeFits.High && activeFits.Medium && activeFits.Low === false) {
      patchIcpDraftSession({ activeFits: { High: true, Medium: true, Low: true } })
    }
    // One-time migration: older drafts hid Low by default.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const criteriaSummaryText = (resolvedCriteria || criteria || '').trim()
  const displayForCurrent =
    criteriaDisplay && criteriaDisplayFor === criteriaSummaryText ? criteriaDisplay : null
  const displayLoading = Boolean(
    criteriaSummaryText &&
      criteriaDisplayFor === criteriaSummaryText &&
      criteriaDisplayLoading &&
      !displayForCurrent,
  )

  const resolvedText = (resolvedCriteria || '').trim()

  useEffect(() => {
    if (!resolvedText) return undefined
    if (criteriaDisplayFor === resolvedText && (criteriaDisplay || criteriaDisplayLoading)) {
      return undefined
    }

    let cancelled = false
    patchIcpDraftSession({
      criteriaDisplayLoading: true,
      criteriaDisplayFor: resolvedText,
      criteriaDisplay: null,
    })
    void formatCriteriaDisplay(resolvedText).then((display) => {
      if (cancelled) return
      patchIcpDraftSession({
        criteriaDisplay: display,
        criteriaDisplayLoading: false,
        criteriaDisplayFor: resolvedText,
      })
    })
    return () => {
      cancelled = true
    }
  }, [resolvedText, criteriaDisplay, criteriaDisplayFor, criteriaDisplayLoading])

  const criteriaSummary = (
    <IcpCriteriaSummary
      title={resolvedCriteria ? 'Finalised criteria' : 'Criteria'}
      criteriaText={criteriaSummaryText}
      display={resolvedText ? displayForCurrent : null}
      loading={Boolean(resolvedText && displayLoading)}
    />
  )

  const removeFacilityRow = (key) =>
    patchIcpDraftSession({ matchingResults: matchingResults.filter((row) => row.key !== key) })

  const resultColumns = useResizableColumns(buildResultColumns(removeFacilityRow))

  const toggleFit = (fit) =>
    patchIcpDraftSession({ activeFits: { ...activeFits, [fit]: !activeFits[fit] } })

  const resetAll = () => {
    runId.current += 1
    cachedCorpus = null
    setNameModalOpen(false)
    setSegmentNameDraft('')
    resetIcpDraftSession()
  }

  const runRanking = async (answerList, corpus) => {
    const id = runId.current
    const setProgressStatus = (label) => {
      if (runId.current !== id) return
      patchIcpDraftSession({ progressStatus: label })
    }

    patchIcpDraftSession({
      phase: 'progress',
      matching: true,
      matchError: null,
      progressStatus: 'Folding your answers into one criteria…',
      collectedAnswers: answerList,
    })

    const synthesis = await synthesizeCriteria(criteria, answerList)
    if (runId.current !== id) return
    const resolved = synthesis.resolved
    patchIcpDraftSession({
      resolvedCriteria: resolved,
      criteriaDisplay: null,
      criteriaDisplayFor: resolved,
      criteriaDisplayLoading: true,
    })
    setProgressStatus('Scoring facilities against your criteria…')

    void formatCriteriaDisplay(resolved).then((display) => {
      if (runId.current !== id) return
      patchIcpDraftSession({
        criteriaDisplay: display,
        criteriaDisplayLoading: false,
        criteriaDisplayFor: resolved,
      })
    })

    const ranking = await rankByAccount({
      resolved,
      data: corpus,
      onProgress: (p) => setProgressStatus(formatRankProgressMessage(p)),
    })
    if (runId.current !== id) return

    const rows = ranking.results.map(toUiMatchRow)
    patchIcpDraftSession({
      phase: 'results',
      matching: false,
      resolvedCriteria: resolved,
      matchingResults: rows,
      progressStatus: '',
    })
  }

  const startDiscovery = async () => {
    const trimmed = criteria.trim()
    if (!trimmed) return
    if (createBlocked) return
    try {
      await assertCanCreateIdealFacilityProfile()
    } catch (err) {
      message.error(err.message || 'This plan cannot add another ideal facility profile')
      return
    }
    const id = ++runId.current
    patchIcpDraftSession({
      phase: 'researching',
      matching: true,
      matchError: null,
      questions: [],
      reading: '',
      collectedAnswers: [],
      conflict: null,
      progressLog: [],
      progressStatus: '',
      matchingResults: [],
      resolvedCriteria: '',
      criteriaDisplay: null,
      criteriaDisplayFor: '',
      criteriaDisplayLoading: false,
    })

    try {
      cachedCorpus = await loadTeamCorpus()
      if (runId.current !== id) return
      if (!cachedCorpus.sites.length) {
        throw new Error('No sites with account and site research are ready to score yet.')
      }
      patchIcpDraftSession({
        corpusSites: cachedCorpus.sites.length,
        corpusAccounts: cachedCorpus.accounts.length,
      })
      const stopTicker = startAmbiguityProgressTicker(cachedCorpus.sites, {
        onTick: (message) => {
          if (runId.current !== id) return
          patchIcpDraftSession({ progressStatus: message })
        },
      })
      let ambiguity
      try {
        ambiguity = await findAmbiguity(trimmed, cachedCorpus)
      } finally {
        stopTicker()
      }
      if (runId.current !== id) return
      // Keep the reading even when nothing is ambiguous — "no questions needed,
      // and here is what I took it to mean" is the useful half of the log.
      patchIcpDraftSession({ reading: ambiguity.reading })

      if (ambiguity.ambiguous) {
        patchIcpDraftSession({
          phase: 'clarifying',
          matching: false,
          questions: ambiguity.questions,
          answers: {},
        })
        return
      }

      await runRanking([], cachedCorpus)
    } catch (err) {
      if (runId.current !== id) return
      console.error('ICP match failed', err)
      patchIcpDraftSession({
        phase: 'input',
        matching: false,
        matchError: err.message || 'Failed to match criteria',
      })
      message.error(err.message || 'Failed to match criteria')
    }
  }

  const proceedWithAnswers = async (answerList) => {
    const id = runId.current
    patchIcpDraftSession({ matching: true, matchError: null })
    try {
      const check = await findAnswerConflicts(criteria, answerList)
      if (runId.current !== id) return
      if (check.failed) {
        throw new Error(
          'The conflict check could not run, so these answers cannot be confirmed compatible. Try again in a moment.',
        )
      }
      if (check.conflict) {
        patchIcpDraftSession({
          phase: 'conflict',
          matching: false,
          collectedAnswers: answerList,
          conflict: check,
          conflictAnswer: {},
        })
        return
      }
      await runRanking(answerList, cachedCorpus || (cachedCorpus = await loadTeamCorpus()))
    } catch (err) {
      if (runId.current !== id) return
      console.error('ICP match failed', err)
      patchIcpDraftSession({ matching: false, matchError: err.message || 'Failed to continue' })
      message.error(err.message || 'Failed to continue')
    }
  }

  const handleProceedChoices = () => {
    const collected = collectAnswers(questions, answers)
    if (collected.length < questions.length) {
      message.warning('Answer every question before continuing')
      return
    }
    proceedWithAnswers(collected)
  }

  const handleSettleConflict = () => {
    const question = conflict?.questions?.[0]
    if (!question) return
    const collected = collectAnswers([question], conflictAnswer)
    if (!collected.length) {
      message.warning('Choose how to settle the conflict')
      return
    }
    // collidingIndexes point into collectedAnswers as it stands right now;
    // settleConflict rebuilds that list, so resolve them to text first.
    const colliding = (conflict.collidingIndexes || [])
      .map((index) => collectedAnswers[index])
      .filter(Boolean)
      .map((answer) => ({ question: answer.question, answer: answer.answer }))
    patchIcpDraftSession({ conflict: { ...conflict, colliding } })

    const next = settleConflict(collectedAnswers, collected, conflict.collidingIndexes)
    proceedWithAnswers(next)
  }

  const openNameModal = () => {
    setNameModalOpen(true)
  }

  const handleCreateSegment = async () => {
    const name = segmentNameDraft.trim()
    if (!name) {
      setNameFieldTouched(true)
      message.warning('Enter a name for this ideal facility profile')
      return
    }
    const savable = matchingResults.filter((row) => row.fitment !== 'Unranked')
    if (!savable.length) {
      message.warning('Add at least one ranked facility before creating the profile')
      return
    }

    patchIcpDraftSession({ saving: true })
    try {
      const segment = await saveIcpSegment({
        segmentName: name,
        criteria: resolvedCriteria || criteria,
        matches: savable,
        criteriaDisplay: displayForCurrent,
      })
      capture('icp segment saved', { match_count: savable.length })

      // Review log only — a failure here must not lose the saved segment.
      try {
        await logIcpDiscovery({
          icpId: segment.icpId,
          userCriteria: criteria,
          resolvedCriteria: resolvedCriteria || criteria,
          questionLogging: buildQuestionLog({
            reading,
            questions,
            answers,
            conflict,
            conflictAnswer,
          }),
          corpusSiteIds: (cachedCorpus?.sites || []).map((site) => site.siteId),
          corpusAccountIds: (cachedCorpus?.accounts || []).map((account) => account.accountId),
        })
      } catch (logErr) {
        console.error('Failed to log ICP discovery run', logErr)
      }
      onCreated?.()
      resetAll()
    } catch (err) {
      console.error('Failed to create ICP segment', err)
      message.error(err.message || 'Failed to create ideal facility profile')
      patchIcpDraftSession({ saving: false })
    }
  }

  if (phase === 'researching') {
    return (
      <div>
        {criteriaSummary}
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
          <LoadingOutlined spin style={{ marginTop: 4 }} />
          <Text style={{ color: 'rgba(0,0,0,0.7)', whiteSpace: 'normal' }}>
            {progressStatus ||
              (corpusSites
                ? `Loading facility research — ${corpusSites} facilities across ${corpusAccounts} accounts`
                : 'Loading the latest facility research…')}
          </Text>
        </div>
      </div>
    )
  }

  if (phase === 'clarifying') {
    return (
      <div>
        {criteriaSummary}
        <Title level={4} style={{ marginBottom: 4 }}>
          Need a few clarifications
        </Title>
        <Text style={{ display: 'block', marginBottom: 24, color: 'rgba(0,0,0,0.72)' }}>
          {reading || 'A few answers will change which facilities land in High / Medium / Low.'}
        </Text>
        {questions.map((q, index) => (
          <IcpClarifyQuestionCard
            key={q.id}
            index={index}
            question={q}
            answer={answers[q.id]}
            defaultOpen={index === 0}
            onChange={(value) => patchIcpDraftSession({ answers: { ...answers, [q.id]: value } })}
          />
        ))}
        <Space size={12} style={{ marginTop: 8 }} wrap>
          <Button type="primary" loading={matching} onClick={handleProceedChoices}>
            Proceed with my choices
          </Button>
          <Button onClick={resetAll} disabled={matching}>
            Discard
          </Button>
        </Space>
      </div>
    )
  }

  if (phase === 'conflict') {
    const question = conflict?.questions?.[0]
    return (
      <div>
        {criteriaSummary}
        <Title level={4} style={{ marginBottom: 8 }}>
          These answers pull against each other
        </Title>
        <Alert
          type="warning"
          showIcon
          title="Pick the rule that should win"
          description={conflict?.why || 'Two of your answers cannot both apply to the same site.'}
          style={{ marginBottom: 20 }}
        />
        {question ? (
          <IcpClarifyQuestionCard
            index={0}
            question={question}
            answer={conflictAnswer[question.id]}
            defaultOpen
            onChange={(value) => patchIcpDraftSession({ conflictAnswer: { [question.id]: value } })}
          />
        ) : null}
        <Space size={12} wrap>
          <Button type="primary" loading={matching} onClick={handleSettleConflict}>
            Use this rule
          </Button>
          <Button onClick={() => patchIcpDraftSession({ phase: 'clarifying', conflict: null })} disabled={matching}>
            Back to questions
          </Button>
        </Space>
      </div>
    )
  }

  if (phase === 'progress') {
    return (
      <div>
        <Title level={4} style={{ marginBottom: 16 }}>
          Qualifying facilities against your ideal facility profile
        </Title>
        {criteriaSummary}
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, minHeight: 28 }}>
          {matching ? <LoadingOutlined spin style={{ marginTop: 4 }} /> : null}
          <Text style={{ color: 'rgba(0,0,0,0.72)', whiteSpace: 'normal' }}>
            {progressStatus || 'Working…'}
          </Text>
        </div>
      </div>
    )
  }

  if (phase === 'results') {
    const visible = sortRowsByIcpFitmentDesc(
      matchingResults.filter((row) => row.fitment !== 'Unranked' && activeFits[row.fitment]),
    )
    return (
      <div>
        <Title level={4} style={{ marginBottom: 16 }}>
          Facilities which fit the criteria
        </Title>
        {criteriaSummary}
        <Space size={16} style={{ marginBottom: 12 }} wrap>
          {['High', 'Medium', 'Low'].map((fit) => (
            <Text
              key={fit}
              onClick={() => toggleFit(fit)}
              style={{
                color: FITMENT_TEXT[fit],
                cursor: 'pointer',
                fontWeight: 600,
                textDecoration: activeFits[fit] ? 'underline' : 'none',
              }}
            >
              <Text strong style={{ color: FITMENT_TEXT[fit] }}>
                {matchingResults.filter((row) => row.fitment === fit).length}
              </Text>{' '}
              {fit}
            </Text>
          ))}
        </Space>
        <Table
          className="app-table-bordered"
          size="middle"
          tableLayout="fixed"
          components={resizableTableComponents}
          columns={resultColumns}
          dataSource={visible}
          rowKey="key"
          bordered
          pagination={
            visible.length > 10
              ? { pageSize: 10, showSizeChanger: true, pageSizeOptions: ['10', '20', '50'] }
              : false
          }
          expandable={{
            expandIcon: ({ expanded, onExpand, record }) =>
              expanded ? (
                <MinusCircleOutlined style={{ cursor: 'pointer' }} onClick={(e) => onExpand(record, e)} />
              ) : (
                <QuestionCircleOutlined style={{ cursor: 'pointer' }} onClick={(e) => onExpand(record, e)} />
              ),
            expandedRowRender: (record) => (
              <div style={{ paddingLeft: 48 }}>
                <Text strong style={{ display: 'block' }}>
                  Why?
                </Text>
                <Text>{record.reason || 'No evidence returned for this site.'}</Text>
              </div>
            ),
          }}
        />
        <Space size={12} style={{ marginTop: 16 }} wrap>
          <Button type="primary" loading={saving} onClick={openNameModal}>
            Create ideal facility profile
          </Button>
          <Button onClick={() => patchIcpDraftSession({ phase: questions.length ? 'clarifying' : 'input' })}>
            Back
          </Button>
          <Button onClick={resetAll}>Discard</Button>
        </Space>
        <Modal
          title="Name your ideal facility profile"
          open={nameModalOpen}
          onCancel={() => setNameModalOpen(false)}
          footer={null}
          destroyOnClose
        >
          <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
            Give this profile a short label. Criteria stay as you finalised them below.
          </Text>
          <Text strong style={{ display: 'block', marginBottom: 8 }}>
            Profile name <Text type="danger">*</Text>
          </Text>
          <Input
            value={segmentNameDraft}
            onChange={(e) => {
              setSegmentNameDraft(e.target.value)
              if (nameFieldTouched) setNameFieldTouched(false)
            }}
            onBlur={() => setNameFieldTouched(true)}
            status={nameFieldTouched && !segmentNameDraft.trim() ? 'error' : undefined}
            placeholder="e.g. WMS-integrated 3PL fulfilment sites"
            maxLength={120}
            autoFocus
            onPressEnter={() => {
              if (segmentNameDraft.trim()) void handleCreateSegment()
            }}
            style={{ marginBottom: 16 }}
          />
          <Card
            size="small"
            title="Finalised criteria"
            style={{ borderColor: borderGray, marginBottom: 0, maxHeight: 220, overflow: 'auto' }}
          >
            <Text style={{ color: 'rgba(0,0,0,0.85)', whiteSpace: 'pre-wrap', display: 'block' }}>
              {criteriaSummaryText}
            </Text>
          </Card>
          <Space size={12} style={{ marginTop: 16 }}>
            <Button
              type="primary"
              loading={saving}
              disabled={!segmentNameDraft.trim()}
              onClick={() => void handleCreateSegment()}
            >
              Create ideal facility profile
            </Button>
            <Button onClick={() => setNameModalOpen(false)}>Go Back</Button>
          </Space>
        </Modal>
      </div>
    )
  }

  return (
    <div>
      {matchError ? (
        <Alert type="error" showIcon title={matchError} style={{ marginBottom: 16, textAlign: 'left' }} />
      ) : null}
      <div className="ask-automatisor-input-box">
        <textarea
          className="ask-automatisor-textarea"
          placeholder="Describe your ideal facility profile criteria in detail. For example: Identify facilities at fortune 500 retail companies in the US with more than 40% peak pressure in picking operations over the last 3 years"
          value={criteria}
          onChange={(e) => patchIcpDraftSession({ criteria: e.target.value, matchError: null })}
          style={{ minHeight: 100 }}
        />
        <div className="ask-automatisor-input-footer">
          <div style={{ marginLeft: 'auto' }}>
            <AskButton
              trackEvent="icp match started"
              onClick={startDiscovery}
              disabled={matching || !criteria.trim() || createBlocked}
            />
          </div>
        </div>
      </div>
    </div>
  )
}

export default AddIcpSegmentPanel
