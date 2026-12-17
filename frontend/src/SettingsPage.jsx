import { useCallback, useEffect, useMemo, useState } from 'react'

import { Typography, Button, Input, Space, Tooltip, Spin, Alert, Modal, Progress, message } from 'antd'

import { DeleteOutlined } from '@ant-design/icons'

import { borderGray } from './tagStyles.js'

import { getTeamSolutions, hasUsableSolution, saveTeamSolutions } from './api/solution.js'

import { archiveSolutionStaleChatSessions } from './api/abmChat.js'

import { solutionsMaterialSignature } from './lib/solutionChange.js'

import { regenerateTeamPortfolioAfterSolutionChange } from './services/researchPipeline.js'

import { canAddMore, getTeamPlanContext } from './plans/index.js'
import { capture } from './lib/analytics.js'
import EmailSettingsSection from './EmailSettingsSection.jsx'



const { Title, Text } = Typography

const { TextArea } = Input



const EMPTY_SOLUTION = { key: 1, name: '', description: '', goodFit: '', badFit: '' }



function SettingsPage() {

  const [solutions, setSolutions] = useState([EMPTY_SOLUTION])

  const [savedSignature, setSavedSignature] = useState('')

  const [loading, setLoading] = useState(true)

  const [error, setError] = useState(null)

  const [saveModalPhase, setSaveModalPhase] = useState(null) // null | 'regen-confirm' | 'progress'

  const [savePending, setSavePending] = useState(false)

  const [progressLabel, setProgressLabel] = useState('')

  const [progressPercent, setProgressPercent] = useState(0)
  const [planContext, setPlanContext] = useState(null)
  const regenConfirmOpen = saveModalPhase === 'regen-confirm'

  const progressOpen = saveModalPhase === 'progress'

  const regenRunning = progressOpen



  const dirty = useMemo(

    () => !!savedSignature && solutionsMaterialSignature(solutions) !== savedSignature,

    [solutions, savedSignature],

  )


  // Signals, insights and Solution Fit only run for a fully described solution.

  const solutionUsable = useMemo(() => hasUsableSolution(solutions), [solutions])



  useEffect(() => {
    getTeamPlanContext()
      .then(setPlanContext)
      .catch((err) => console.error('Failed to load team plan', err))
  }, [])

  useEffect(() => {

    getTeamSolutions()

      .then(({ solutions: loaded }) => {

        const next = loaded?.length ? loaded : [EMPTY_SOLUTION]

        setSolutions(next)

        setSavedSignature(solutionsMaterialSignature(next))

      })

      .catch((err) => setError(err.message))

      .finally(() => setLoading(false))

  }, [])



  const updateSolutionField = (key, field, value) => {

    setSolutions((prev) =>

      prev.map((solution) => (solution.key === key ? { ...solution, [field]: value } : solution)),

    )

  }



  const solutionLimit = planContext?.limits?.solutions
  const canAddSolution = solutionLimit == null || canAddMore(solutions.length, 1, solutionLimit)

  const addSolution = () => {
    if (!canAddSolution) {
      capture('plan limit blocked', { feature: 'solutions', plan_id: planContext?.planId })
      message.info(
        `Your ${planContext?.planName || 'plan'} allows ${solutionLimit} solution${solutionLimit === 1 ? '' : 's'}. Upgrade to add more.`,
      )
      return
    }
    setSolutions((prev) => {
      const nextKey = (prev[prev.length - 1]?.key || 0) + 1
      return [...prev, { ...EMPTY_SOLUTION, key: nextKey }]
    })
  }



  const removeSolution = (key) => {

    setSolutions((prev) => {

      const next = prev.filter((solution) => solution.key !== key)

      return next.length ? next : [{ ...EMPTY_SOLUTION }]

    })

  }



  const performRegenerate = useCallback(async () => {

    setSaveModalPhase('progress')

    setProgressLabel('Archiving previous conversations…')

    setProgressPercent(5)



    try {

      const archiveResult = await archiveSolutionStaleChatSessions()

      if (archiveResult.archivedCount > 0) {

        window.dispatchEvent(

          new CustomEvent('abm:chat-sessions-archived', {

            detail: { count: archiveResult.archivedCount },

          }),

        )

      }



      await regenerateTeamPortfolioAfterSolutionChange(undefined, {

        onProgress: ({ phase, current, total, address }) => {

          const phaseCount = Math.max(total, 1)

          const withinPhase = Math.min(current / phaseCount, 1)

          const base = phase === 'account' ? 10 : 50

          const span = phase === 'account' ? 40 : 45

          setProgressPercent(Math.round(base + withinPhase * span))

          if (phase === 'account') {

            setProgressLabel(`Regenerating account signals (${current}/${phaseCount})…`)

          } else {

            const label = address || `site ${current}/${phaseCount}`

            setProgressLabel(`Regenerating site signals & solution fit (${label})…`)

          }

        },

      })



      setProgressPercent(100)

      setProgressLabel('Done')

      capture('portfolio recalculated')

      message.success('Portfolio recalculated.')

      setTimeout(() => setSaveModalPhase(null), 600)

    } catch (err) {

      console.error('Portfolio recalculation failed', err)

      message.error(err.message || 'Failed to recalculate portfolio')

      setSaveModalPhase(null)

    }

  }, [])



  const showFloatingSave = dirty && !savePending && !regenRunning && !regenConfirmOpen



  const handleSaveClick = useCallback(async () => {

    const hadMaterialChanges = dirty

    setSavePending(true)

    try {

      await saveTeamSolutions(solutions)

      setSavedSignature(solutionsMaterialSignature(solutions))

      capture('solution saved')

      message.success('Solution saved.')

      if (hadMaterialChanges && solutionUsable) {

        setSaveModalPhase('regen-confirm')

      } else if (hadMaterialChanges) {

        message.info(
          'Add a description, a good fit and a bad fit to at least one solution to generate signals, insights and Solution Fit.',
        )

      }

    } catch (err) {

      console.error('Save solution failed', err)

      message.error(err.message || 'Failed to save solution')

    } finally {

      setSavePending(false)

    }

  }, [dirty, solutionUsable, solutions])



  const handleConfirmRegen = useCallback(() => {

    void performRegenerate()

  }, [performRegenerate])



  const closeSaveModal = useCallback(() => {

    if (!regenRunning) setSaveModalPhase(null)

  }, [regenRunning])



  const formDisabled = savePending || regenRunning



  if (loading) return <Spin />

  if (error) return <Alert type="error" title={error} />



  return (

    <div style={{ paddingBottom: showFloatingSave ? 88 : 0 }}>

      <Title level={3} style={{ marginBottom: 24 }}>

        Settings

      </Title>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>

        <Title level={4} style={{ margin: 0 }}>

          Section 1: Describe the solutions your company offers

        </Title>

        <Button
          type="default"
          onClick={addSolution}
          disabled={formDisabled}
        >
          + Add Solution
        </Button>

      </div>



      {!solutionUsable && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          title="Signals, insights and Solution Fit are paused"
          description="Fill in the description, the good fit and the bad fit for at least one solution. Research and profile scoring keep running in the meantime."
        />
      )}


      <Space orientation="vertical" size={16} style={{ width: '100%' }}>

        {solutions.map((solution, index) => (

          <div key={solution.key} style={{ border: `1px solid ${borderGray}`, borderRadius: 8, padding: 20 }}>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>

              <Input

                value={solution.name}

                onChange={(e) => updateSolutionField(solution.key, 'name', e.target.value)}

                placeholder={`Solution ${index + 1}`}

                variant="borderless"

                disabled={formDisabled}

                style={{

                  fontWeight: 600,

                  fontSize: 16,

                  padding: 0,

                  maxWidth: 420,

                  color: '#030149',

                }}

              />

              {solutions.length > 1 && (

                <Tooltip title="Delete">

                  <DeleteOutlined

                    style={{ cursor: formDisabled ? 'not-allowed' : 'pointer', opacity: formDisabled ? 0.4 : 1 }}

                    onClick={() => !formDisabled && removeSolution(solution.key)}

                  />

                </Tooltip>

              )}

            </div>

            <Space orientation="vertical" size={12} style={{ width: '100%' }}>

              <div>

                <Text strong style={{ display: 'block', marginBottom: 8 }}>

                  Describe it in detail

                </Text>

                <TextArea

                  value={solution.description}

                  onChange={(e) => updateSolutionField(solution.key, 'description', e.target.value)}

                  placeholder="Describe your solution in detail. The more details you add, the better Automatisor can personalise recommendations"

                  autoSize={{ minRows: 4, maxRows: 8 }}

                  disabled={formDisabled}

                />

              </div>

              <div>

                <Text strong style={{ display: 'block', marginBottom: 8 }}>

                  What does a good fit facility look like?

                </Text>

                <TextArea

                  value={solution.goodFit}

                  onChange={(e) => updateSolutionField(solution.key, 'goodFit', e.target.value)}

                  placeholder="Describe warehouses and facilities that are a good fit for the solution"

                  autoSize={{ minRows: 4, maxRows: 8 }}

                  disabled={formDisabled}

                />

              </div>

              <div>

                <Text strong style={{ display: 'block', marginBottom: 8 }}>

                  What does a bad fit facility look like?

                </Text>

                <TextArea

                  value={solution.badFit}

                  onChange={(e) => updateSolutionField(solution.key, 'badFit', e.target.value)}

                  placeholder="Describe warehouses and facilities that are a bad fit for the solution"

                  autoSize={{ minRows: 4, maxRows: 8 }}

                  disabled={formDisabled}

                />

              </div>

            </Space>

          </div>

        ))}

      </Space>

      <EmailSettingsSection />

      {showFloatingSave ? (

        <div className="settings-floating-save" role="status">

          <span className="settings-floating-save-label">Unsaved changes</span>

          <Button

            type="primary"

            className="force-primary-btn settings-floating-save-btn"

            onClick={() => void handleSaveClick()}

            loading={savePending}

          >

            Save

          </Button>

        </div>

      ) : null}



      <Modal

        open={regenConfirmOpen || progressOpen}

        title={progressOpen ? 'Updating portfolio' : 'Update target accounts?'}

        closable={!regenRunning}

        mask={{ closable: !regenRunning }}

        onCancel={closeSaveModal}

        destroyOnHidden

        footer={

          progressOpen

            ? null

            : [

                <Button key="later" onClick={closeSaveModal}>

                  Do not Update

                </Button>,

                <Button key="regen" type="primary" onClick={handleConfirmRegen}>

                  Yes, Update.

                </Button>,

              ]

        }

      >

        {progressOpen ? (

          <>

            <Text style={{ display: 'block', marginBottom: 12 }}>{progressLabel}</Text>

            <Progress percent={progressPercent} status={regenRunning ? 'active' : 'success'} />

          </>

        ) : (

          <Space orientation="vertical" size={12}>
            <Text>
              Your changes to Solutions are saved.
            </Text>
            <Text>
              Updating your solution impacts which buying signals are relevant and how fitment is
              assessed. Do you also want to update your buying signals and solution fitment across all
              of your target accounts now? You can choose not to do so too, if you think it does not
              meaningfully impact it.
            </Text>
            <Text>
              This action will archive all of your open conversations with &apos;Ask Automatisor&apos;
              about fitment, signals, messaging, facility reports, and the Facilities page. New
              conversation sessions will be created. Ideal facility profile conversations, however,
              are not affected.
            </Text>
          </Space>

        )}

      </Modal>

    </div>

  )

}



export default SettingsPage


