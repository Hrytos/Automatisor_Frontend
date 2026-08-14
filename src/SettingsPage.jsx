import { useState } from 'react'
import { Typography, Button, Input, Space, Tooltip } from 'antd'
import { DeleteOutlined } from '@ant-design/icons'
import { borderGray } from './tagStyles.js'

const { Title, Text } = Typography
const { TextArea } = Input

function SettingsPage() {
  const [solutions, setSolutions] = useState([{ key: 1, name: '' }])

  const addSolution = () => {
    setSolutions((prev) => [...prev, { key: (prev[prev.length - 1]?.key || 0) + 1, name: '' }])
  }

  const removeSolution = (key) => {
    setSolutions((prev) => prev.filter((solution) => solution.key !== key))
  }

  const updateSolutionName = (key, name) => {
    setSolutions((prev) => prev.map((solution) => (solution.key === key ? { ...solution, name } : solution)))
  }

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
              <Tooltip title="Delete">
                <DeleteOutlined style={{ cursor: 'pointer' }} onClick={() => removeSolution(solution.key)} />
              </Tooltip>
            </div>
            <Space orientation="vertical" size={12} style={{ width: '100%' }}>
              <div>
                <Text strong style={{ display: 'block', marginBottom: 8 }}>
                  What's your solution called?
                </Text>
                <Input
                  value={solution.name}
                  onChange={(e) => updateSolutionName(solution.key, e.target.value)}
                  placeholder="Name your solution"
                />
              </div>
              <div>
                <Text strong style={{ display: 'block', marginBottom: 8 }}>
                  Describe it in detail
                </Text>
                <TextArea
                  placeholder="Describe your solution in detail. The more details you add, the better Automatisor can personalise recommendations"
                  autoSize={{ minRows: 4, maxRows: 8 }}
                />
              </div>
              <div>
                <Text strong style={{ display: 'block', marginBottom: 8 }}>
                  What does a good fit facility look like?
                </Text>
                <TextArea
                  placeholder="Describe warehouses and facilities that are a good fit for the solution"
                  autoSize={{ minRows: 4, maxRows: 8 }}
                />
              </div>
              <div>
                <Text strong style={{ display: 'block', marginBottom: 8 }}>
                  What does a bad fit facility look like?
                </Text>
                <TextArea
                  placeholder="Describe warehouses and facilities that are a bad fit for the solution"
                  autoSize={{ minRows: 4, maxRows: 8 }}
                />
              </div>
            </Space>
          </div>
        ))}
      </Space>

      <Button type="primary" style={{ marginTop: 24 }}>
        Save changes
      </Button>
    </div>
  )
}

export default SettingsPage
