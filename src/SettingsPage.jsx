import { useCallback, useEffect, useRef, useState } from 'react'
import { Typography, Button, Input, Space, Tooltip, Spin, Alert } from 'antd'
import { CheckCircleOutlined, DeleteOutlined, SyncOutlined } from '@ant-design/icons'
import { borderGray } from './tagStyles.js'
import { getTeamSolutions, saveTeamSolutions } from './api/solution.js'

const { Title, Text } = Typography
const { TextArea } = Input

const EMPTY_SOLUTION = { key: 1, name: '', description: '', goodFit: '', badFit: '' }

function SettingsPage() {
  const saveTimer = useRef(null)
  const syncPopTimer = useRef(null)
  const [solutions, setSolutions] = useState([EMPTY_SOLUTION])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [saving, setSaving] = useState(false)
  const [synced, setSynced] = useState(false)
  const [syncPop, setSyncPop] = useState(false)

  const markSynced = useCallback(() => {
    setSynced(true)
    setSyncPop(true)
    clearTimeout(syncPopTimer.current)
    syncPopTimer.current = setTimeout(() => setSyncPop(false), 550)
  }, [])

  useEffect(() => {
    getTeamSolutions()
      .then(({ solutions: loaded, updatedAt }) => {
        if (loaded?.length) setSolutions(loaded)
        if (updatedAt) setSynced(true)
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false))
  }, [])

  const persistSolutions = useCallback(
    (next) => {
      clearTimeout(saveTimer.current)
      saveTimer.current = setTimeout(() => {
        setSaving(true)
        saveTeamSolutions(next)
          .then(() => markSynced())
          .catch((err) => console.error('Failed to save solution', err))
          .finally(() => setSaving(false))
      }, 800)
    },
    [markSynced],
  )

  useEffect(
    () => () => {
      clearTimeout(saveTimer.current)
      clearTimeout(syncPopTimer.current)
    },
    [],
  )

  const updateSolutionField = (key, field, value) => {
    setSolutions((prev) => {
      const next = prev.map((solution) =>
        solution.key === key ? { ...solution, [field]: value } : solution,
      )
      persistSolutions(next)
      return next
    })
  }

  const addSolution = () => {
    setSolutions((prev) => {
      const nextKey = (prev[prev.length - 1]?.key || 0) + 1
      const next = [...prev, { ...EMPTY_SOLUTION, key: nextKey }]
      persistSolutions(next)
      return next
    })
  }

  const removeSolution = (key) => {
    setSolutions((prev) => {
      const next = prev.filter((solution) => solution.key !== key)
      const safe = next.length ? next : [{ ...EMPTY_SOLUTION }]
      persistSolutions(safe)
      return safe
    })
  }

  const syncLabel = saving ? 'Saving…' : synced ? 'Synced' : ''
  const syncTooltip = saving ? 'Saving…' : synced ? 'Synced' : 'Not synced yet'

  if (loading) return <Spin />
  if (error) return <Alert type="error" title={error} />

  return (
    <div>
      <Title level={3} style={{ marginBottom: 24 }}>
        Settings
      </Title>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
        <Title level={4} style={{ margin: 0 }}>
          Section 1: Describe the solutions your company offers
        </Title>
        <Space size={12}>
          <Tooltip title={syncTooltip}>
            <span
              className={[
                'settings-sync-indicator',
                saving ? 'is-saving' : '',
                synced && !saving ? 'is-synced' : '',
                syncPop ? 'is-synced-pop' : '',
              ]
                .filter(Boolean)
                .join(' ')}
            >
              <span className="settings-sync-icon">
                {saving ? <SyncOutlined /> : synced ? <CheckCircleOutlined /> : <SyncOutlined />}
              </span>
              {syncLabel ? <span className="settings-sync-label">{syncLabel}</span> : null}
            </span>
          </Tooltip>
          <Button type="primary" onClick={addSolution}>
            + Add Solution
          </Button>
        </Space>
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
                  <DeleteOutlined style={{ cursor: 'pointer' }} onClick={() => removeSolution(solution.key)} />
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
                />
              </div>
            </Space>
          </div>
        ))}
      </Space>
    </div>
  )
}

export default SettingsPage
