import { useCallback, useEffect, useMemo, useState } from 'react'
import { Typography, Button, Input, Space, Tooltip, Spin, Alert, Modal, Progress, message } from 'antd'
import { DeleteOutlined } from '@ant-design/icons'
import { borderGray } from './tagStyles.js'
import { getTeamSolutions, saveTeamSolutions } from './api/solution.js'
import { regenerateTeamPortfolioAfterSolutionChange } from './services/researchPipeline.js'

const { Title, Text } = Typography
const { TextArea } = Input

const EMPTY_SOLUTION = { key: 1, name: '', description: '', goodFit: '', badFit: '' }

function normalizeSolutions(list) {
  return (list || []).map((s) => ({
    key: s.key,
    name: s.name ?? '',
    description: s.description ?? '',
    goodFit: s.goodFit ?? '',
    badFit: s.badFit ?? '',
  }))
}

function solutionsSignature(list) {
  return JSON.stringify(normalizeSolutions(list))
}

function SettingsPage() {
  const [solutions, setSolutions] = useState([EMPTY_SOLUTION])
  const [savedSignature, setSavedSignature] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [saving, setSaving] = useState(false)
  const [progressOpen, setProgressOpen] = useState(false)
  const [progressLabel, setProgressLabel] = useState('')
  const [progressPercent, setProgressPercent] = useState(0)

  const dirty = useMemo(
    () => !!savedSignature && solutionsSignature(solutions) !== savedSignature,
    [solutions, savedSignature],
  )

  useEffect(() => {
    getTeamSolutions()
      .then(({ solutions: loaded }) => {
        const next = loaded?.length ? loaded : [EMPTY_SOLUTION]
        setSolutions(next)
        setSavedSignature(solutionsSignature(next))
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false))
  }, [])

  const updateSolutionField = (key, field, value) => {
    setSolutions((prev) =>
      prev.map((solution) => (solution.key === key ? { ...solution, [field]: value } : solution)),
    )
  }

  const addSolution = () => {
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

  const handleSaveAndRecalculate = useCallback(async () => {
    setSaving(true)
    setProgressOpen(true)
    setProgressLabel('Saving solution…')
    setProgressPercent(5)

    try {
      await saveTeamSolutions(solutions)
      setSavedSignature(solutionsSignature(solutions))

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
            setProgressLabel(`Regenerating site signals & fitment (${label})…`)
          }
        },
      })

      setProgressPercent(100)
      setProgressLabel('Done')
      message.success('Solution saved.')
    } catch (err) {
      console.error('Save & recalculate failed', err)
      message.error(err.message || 'Failed to save and recalculate')
    } finally {
      setSaving(false)
      setTimeout(() => setProgressOpen(false), 600)
    }
  }, [solutions])

  if (loading) return <Spin />
  if (error) return <Alert type="error" title={error} />

  return (
    <div style={{ paddingBottom: dirty || saving ? 88 : 0 }}>
      <Title level={3} style={{ marginBottom: 24 }}>
        Settings
      </Title>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
        <Title level={4} style={{ margin: 0 }}>
          Section 1: Describe the solutions your company offers
        </Title>
        <Button type="default" onClick={addSolution}>
          + Add Solution
        </Button>
      </div>

      <Space orientation="vertical" size={16} style={{ width: '100%' }}>
        {solutions.map((solution, index) => (
          <div key={solution.key} style={{ border: `1px solid ${borderGray}`, borderRadius: 8, padding: 20 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
              <Input
                value={solution.name}
                onChange={(e) => updateSolutionField(solution.key, 'name', e.target.value)}
                placeholder={`Solution ${index + 1}`}
                variant="borderless"
                disabled={saving}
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
                    style={{ cursor: saving ? 'not-allowed' : 'pointer', opacity: saving ? 0.4 : 1 }}
                    onClick={() => !saving && removeSolution(solution.key)}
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
                  disabled={saving}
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
                  disabled={saving}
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
                  disabled={saving}
                />
              </div>
            </Space>
          </div>
        ))}
      </Space>

      {dirty || saving ? (
        <div className="settings-floating-save" role="status">
          <span className="settings-floating-save-label">Unsaved changes</span>
          <Button
            type="primary"
            className="force-primary-btn settings-floating-save-btn"
            loading={saving}
            onClick={handleSaveAndRecalculate}
          >
            Save
          </Button>
        </div>
      ) : null}

      <Modal
        open={progressOpen}
        footer={null}
        closable={!saving}
        maskClosable={false}
        title="Updating portfolio"
      >
        <Text style={{ display: 'block', marginBottom: 12 }}>{progressLabel}</Text>
        <Progress percent={progressPercent} status={saving ? 'active' : 'success'} />
      </Modal>
    </div>
  )
}

export default SettingsPage
