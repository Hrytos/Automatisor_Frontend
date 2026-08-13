import { useState } from 'react'
import { Typography, Button, Input, Space, Tooltip } from 'antd'
import { DeleteOutlined } from '@ant-design/icons'
import { borderGray } from './tagStyles.js'

const { Title, Text } = Typography
const { TextArea } = Input

function SettingsPage() {
  const [solutions, setSolutions] = useState([{ key: 1 }])

  const addSolution = () => {
    setSolutions((prev) => [...prev, { key: (prev[prev.length - 1]?.key || 0) + 1 }])
  }

  const removeSolution = (key) => {
    setSolutions((prev) => prev.filter((solution) => solution.key !== key))
  }

  return (
    <div>
      <Title level={3} style={{ marginBottom: 24 }}>
        Settings
      </Title>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
        <Title level={4} style={{ margin: 0 }}>
          Describe the solutions your company offers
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
              <TextArea
                placeholder="Describe your solution in detail. The more details you add, the better Automatisor can personalise recommendations"
                autoSize={{ minRows: 4, maxRows: 8 }}
              />
              <TextArea
                placeholder="Describe warehouses and facilities that are a good fit for the solution"
                autoSize={{ minRows: 4, maxRows: 8 }}
              />
              <TextArea
                placeholder="Describe warehouses and facilities that are a bad fit for the solution"
                autoSize={{ minRows: 4, maxRows: 8 }}
              />
            </Space>
          </div>
        ))}
      </Space>
    </div>
  )
}

export default SettingsPage
