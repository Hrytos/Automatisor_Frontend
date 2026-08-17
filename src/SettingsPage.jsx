import { useCallback, useEffect, useRef, useState } from 'react'
import { Typography, Button, Input, Space, Tooltip, Spin, Alert } from 'antd'
import { DeleteOutlined } from '@ant-design/icons'
import { borderGray } from './tagStyles.js'
import { getTeamSolutions, saveTeamSolutions } from './api/solution.js'

const { Title, Text } = Typography
const { TextArea } = Input

function SettingsPage() {
  const saveTimer = useRef(null)
  const [solutions, setSolutions] = useState([{ key: 1, description: '', goodFit: '', badFit: '' }])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  useEffect(() => {
    getTeamSolutions()
      .then(({ solutions: loaded }) => {
        if (loaded?.length) setSolutions(loaded)
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false))
  }, [])

  const persistSolutions = useCallback((next) => {
    clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => {
      saveTeamSolutions(next).catch((err) => console.error('Failed to save solution', err))
    }, 800)
  }, [])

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
      const next = [...prev, { key: nextKey, description: '', goodFit: '', badFit: '' }]
      persistSolutions(next)
      return next
    })
  }

  const removeSolution = (key) => {
    setSolutions((prev) => {
      const next = prev.filter((solution) => solution.key !== key)
      const safe = next.length ? next : [{ key: 1, description: '', goodFit: '', badFit: '' }]
      persistSolutions(safe)
      return safe
    })
  }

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
        <Button type="primary" onClick={addSolution}>
          + Add Solution
        </Button>
      </div>

      <Space orientation="vertical" size={16} style={{ width: '100%' }}>
        {solutions.map((solution, index) => (
          <div key={solution.key} style={{ border: `1px solid ${borderGray}`, borderRadius: 8, padding: 20 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
              <Text strong style={{ fontSize: 16 }}>
                Solution {index + 1}
              </Text>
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
