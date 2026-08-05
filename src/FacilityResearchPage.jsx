import { useState } from 'react'
import { Typography, Breadcrumb, Table, Switch, Space, Tag } from 'antd'
import { facilityResearchFields } from './facilityResearch.js'
import AskButton from './AskButton.jsx'
import AskAutomatisorPanel from './AskAutomatisorPanel.jsx'

const { Title, Text } = Typography

const confidenceColor = { High: 'green', Medium: 'gold', Low: 'red' }

function FacilityResearchPage({ accountName, address, onBackToFacilities }) {
  const [confidenceHighOnly, setConfidenceHighOnly] = useState(false)
  const [scopeIsSite, setScopeIsSite] = useState(false)
  const [askOpen, setAskOpen] = useState(false)

  const filteredFields = facilityResearchFields.filter((row) => {
    if (confidenceHighOnly && row.confidence !== 'High') return false
    if (row.scope !== (scopeIsSite ? 'Site' : 'Account')) return false
    return true
  })

  const tableRows = []
  let lastGroup = null
  filteredFields.forEach((row) => {
    if (row.group !== lastGroup) {
      tableRows.push({ key: `group-${row.group}`, isGroupHeader: true, group: row.group })
      lastGroup = row.group
    }
    tableRows.push({ key: row.field, ...row })
  })

  const groupHeaderCell = (row) =>
    row.isGroupHeader ? { colSpan: 0 } : {}

  const columns = [
    {
      title: 'Field',
      dataIndex: 'field',
      key: 'field',
      onCell: (row) => (row.isGroupHeader ? { colSpan: 4 } : {}),
      render: (field, row) =>
        row.isGroupHeader ? (
          <Text strong style={{ color: '#030149' }}>
            {row.group}
          </Text>
        ) : (
          field
        ),
    },
    { title: 'Value', dataIndex: 'value', key: 'value', onCell: groupHeaderCell },
    { title: 'Description', dataIndex: 'description', key: 'description', onCell: groupHeaderCell },
    {
      title: 'Confidence',
      dataIndex: 'confidence',
      key: 'confidence',
      onCell: groupHeaderCell,
      render: (confidence) => <Tag color={confidenceColor[confidence]}>{confidence}</Tag>,
    },
  ]

  return (
    <div>
      <Breadcrumb
        style={{ marginBottom: 12 }}
        items={[
          { title: <a onClick={onBackToFacilities}>Facilities</a> },
          { title: accountName },
          { title: address },
        ]}
      />
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 24, marginBottom: 24 }}>
        <div>
          <Title level={3} style={{ marginBottom: 4 }}>
            Research
          </Title>
          <Text type="secondary" style={{ display: 'block', maxWidth: 720 }}>
            Automatisor executes a deep research about the account and facility to identify insights related to
            various aspects - operations, labor, business, finance, customer, infra etc.
          </Text>
        </div>
        <div
          style={{
            position: 'fixed',
            top: 96,
            right: 36,
            zIndex: 1000,
            transform: 'scale(1)',
            transformOrigin: 'right center',
          }}
        >
          <AskButton onClick={() => setAskOpen(true)} />
        </div>
      </div>

      <Space size={24} style={{ marginBottom: 16 }}>
        <Space size={8} align="center">
          <Text strong>Confidence</Text>
          <Switch
            checkedChildren="High"
            unCheckedChildren="All"
            checked={confidenceHighOnly}
            onChange={setConfidenceHighOnly}
          />
        </Space>
        <Space size={8} align="center">
          <Text strong>Scope</Text>
          <Switch
            className="scope-switch"
            checkedChildren="Site"
            unCheckedChildren="Account"
            checked={scopeIsSite}
            onChange={setScopeIsSite}
          />
        </Space>
      </Space>

      <Table
        className="app-table-bordered"
        columns={columns}
        dataSource={tableRows}
        rowKey="key"
        pagination={false}
        bordered
        rowClassName={(row) => (row.isGroupHeader ? 'research-group-header-row' : '')}
      />
      <AskAutomatisorPanel
        open={askOpen}
        onClose={() => setAskOpen(false)}
        decision={
          <Text strong style={{ fontSize: 16 }}>
            {address}
          </Text>
        }
      />
    </div>
  )
}

export default FacilityResearchPage
