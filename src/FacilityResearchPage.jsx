import { useEffect, useState } from 'react'
import { Typography, Breadcrumb, Table, Switch, Space, Tag, Spin, Alert } from 'antd'
import { reportMetadataToFields } from './facilityResearch.js'
import {
  findResearchRowByAddress,
  listCustomerSiteResearch,
} from './api/customerSitesResearch.js'
import AskButton from './AskButton.jsx'
import AskAutomatisorPanel from './AskAutomatisorPanel.jsx'

const { Title, Text } = Typography

const confidenceColor = { High: 'green', All: 'default', Medium: 'gold', Low: 'red' }

function FacilityResearchPage({ accountId, accountName, address, onBackToFacilities }) {
  const [confidenceHighOnly, setConfidenceHighOnly] = useState(false)
  const [scopeIsSite, setScopeIsSite] = useState(false)
  const [reportMetadata, setReportMetadata] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [askOpen, setAskOpen] = useState(false)

  useEffect(() => {
    let cancelled = false
    if (!accountId || !address) {
      setReportMetadata(null)
      setLoading(false)
      setError(null)
      return undefined
    }

    setLoading(true)
    setError(null)
    listCustomerSiteResearch(accountId)
      .then((rows) => {
        if (cancelled) return
        const row = findResearchRowByAddress(rows, address)
        const meta = row?.report_metadata
        setReportMetadata(meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : null)
      })
      .catch((err) => {
        if (cancelled) return
        console.error('Failed to load report metadata', err)
        setError(err.message || 'Failed to load research report')
        setReportMetadata(null)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [accountId, address])

  const filteredFields = reportMetadataToFields(reportMetadata, {
    scopeIsSite,
    confidenceHighOnly,
  })

  const tableRows = []
  let lastGroup = null
  filteredFields.forEach((row, index) => {
    if (row.group !== lastGroup) {
      tableRows.push({ key: `group-${row.group}`, isGroupHeader: true, group: row.group })
      lastGroup = row.group
    }
    tableRows.push({ key: `${row.group}-${row.field}-${index}`, ...row })
  })

  const groupHeaderCell = (row) => (row.isGroupHeader ? { colSpan: 0 } : {})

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
      render: (confidence) => <Tag color={confidenceColor[confidence] || 'default'}>{confidence}</Tag>,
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

      {loading ? (
        <Spin />
      ) : error ? (
        <Alert type="error" showIcon title={error} />
      ) : !reportMetadata || !Object.keys(reportMetadata).length ? (
        <Alert type="info" showIcon title="No report metadata for this facility yet." />
      ) : (
        <Table
          className="app-table-bordered"
          columns={columns}
          dataSource={tableRows}
          rowKey="key"
          pagination={false}
          bordered
          rowClassName={(row) => (row.isGroupHeader ? 'research-group-header-row' : '')}
          locale={{ emptyText: 'No fields match the selected scope / confidence.' }}
        />
      )}
      <AskAutomatisorPanel
        open={askOpen}
        onClose={() => setAskOpen(false)}
        titleSuffix={address}
        showChatControls
      />
    </div>
  )
}

export default FacilityResearchPage
