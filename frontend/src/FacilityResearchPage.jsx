import { useEffect, useState } from 'react'
import { Typography, Breadcrumb, Table, Switch, Space, Tag, Spin, Alert, Button, Tooltip } from 'antd'
import { FileTextOutlined } from '@ant-design/icons'
import { getReportUiMeta, reportMetadataToFields } from './facilityResearch.js'
import {
  getFacilityReportMetadata,
  listTeamResearch,
} from './api/teamResearch.js'
import AskButton from './AskButton.jsx'
import AskAutomatisorPanel from './AskAutomatisorPanel.jsx'
import Drawer from './AppDrawer.jsx'
import NotesPanel from './NotesPanel.jsx'
import { CHAT_TOPIC } from './services/askAutomatisorChat.js'
import { facilityAddressToScope } from './utils/contextSerialize.js'

const { Title, Text } = Typography

const confidenceColor = { High: 'green', All: 'default', Medium: 'gold', Low: 'red' }

const reportUi = getReportUiMeta()

function buildTableRows(filteredFields) {
  const tableRows = []
  let lastSection = null
  let lastGroup = null

  filteredFields.forEach((row, index) => {
    if (row.section && row.section !== lastSection) {
      tableRows.push({
        key: `section-${row.sectionId || row.section}`,
        isSectionHeader: true,
        section: row.section,
        sectionDescription: row.sectionDescription,
      })
      lastSection = row.section
      lastGroup = null
    }
    if (row.group !== lastGroup) {
      tableRows.push({
        key: `group-${row.sectionId || 'sec'}-${row.group}`,
        isGroupHeader: true,
        group: row.group,
      })
      lastGroup = row.group
    }
    tableRows.push({
      key: `${row.sectionId || 'sec'}-${row.group}-${row.field}-${index}`,
      ...row,
    })
  })

  return tableRows
}

function FacilityResearchPage({ accountId, accountName, address, siteId, onBackToFacilities }) {
  const [confidenceHighOnly, setConfidenceHighOnly] = useState(false)
  const [scopeIsSite, setScopeIsSite] = useState(true)
  const [reportMetadata, setReportMetadata] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [askOpen, setAskOpen] = useState(false)
  const [notesOpen, setNotesOpen] = useState(false)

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
    listTeamResearch(accountId)
      .then((rows) => {
        if (cancelled) return
        setReportMetadata(getFacilityReportMetadata(rows, address))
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

  const scopeLabel = scopeIsSite ? 'Site' : 'Account'
  const filteredFields = reportMetadataToFields(reportMetadata, { confidenceHighOnly }).filter(
    (row) => row.scope === scopeLabel,
  )
  const tableRows = buildTableRows(filteredFields)

  const hideValueCols = (row) => (row.isSectionHeader || row.isGroupHeader ? { colSpan: 0 } : {})

  const columns = [
    {
      title: 'Field',
      dataIndex: 'field',
      key: 'field',
      onCell: (row) => {
        if (row.isSectionHeader || row.isGroupHeader) return { colSpan: 4 }
        return {}
      },
      render: (field, row) => {
        if (row.isSectionHeader) {
          return (
            <div>
              <Text strong style={{ color: '#030149', fontSize: 15 }}>
                {row.section}
              </Text>
              {row.sectionDescription ? (
                <Text type="secondary" style={{ display: 'block', fontSize: 12, marginTop: 2 }}>
                  {row.sectionDescription}
                </Text>
              ) : null}
            </div>
          )
        }
        if (row.isGroupHeader) {
          return (
            <Text strong style={{ color: '#030149' }}>
              {row.group}
            </Text>
          )
        }
        return field
      },
    },
    { title: 'Value', dataIndex: 'value', key: 'value', onCell: hideValueCols },
    { title: 'Description', dataIndex: 'description', key: 'description', onCell: hideValueCols },
    {
      title: 'Confidence',
      dataIndex: 'confidence',
      key: 'confidence',
      onCell: hideValueCols,
      render: (confidence) =>
        confidence ? <Tag color={confidenceColor[confidence] || 'default'}>{confidence}</Tag> : null,
    },
  ]

  return (
    <div>
      <Breadcrumb
        style={{ marginBottom: 12 }}
        items={[
          { title: <a onClick={() => onBackToFacilities()}>Facilities</a> },
          {
            title: (
              <a onClick={() => onBackToFacilities(accountName)}>{accountName}</a>
            ),
          },
          { title: address },
        ]}
      />
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 24, marginBottom: 24 }}>
        <div>
          <Title level={3} style={{ marginBottom: 4 }}>
            {reportUi.report_title || 'Research'}
          </Title>
          <Text type="secondary" style={{ display: 'block', maxWidth: 720 }}>
            {reportUi.report_subtitle ||
              'Automatisor executes a deep research about the account and facility to identify insights related to various aspects - operations, labor, business, finance, customer, infra etc.'}
          </Text>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          <Tooltip title="Notes for this account">
            <Button icon={<FileTextOutlined />} disabled={!accountId} onClick={() => setNotesOpen(true)}>
              Notes
            </Button>
          </Tooltip>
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
          rowClassName={(row) => {
            if (row.isSectionHeader) return 'research-section-header-row'
            if (row.isGroupHeader) return 'research-group-header-row'
            return ''
          }}
          locale={{ emptyText: 'No fields match the selected scope / confidence.' }}
        />
      )}
      <Drawer title="Notes" open={notesOpen} onClose={() => setNotesOpen(false)}>
        {notesOpen && accountId ? <NotesPanel accountId={accountId} /> : null}
      </Drawer>
      <AskAutomatisorPanel
        open={askOpen}
        onClose={() => setAskOpen(false)}
        titleSuffix={address}
        accountId={accountId}
        contextScope={facilityAddressToScope(address) || address}
        topic={CHAT_TOPIC.FACILITY_REPORT}
        siteRef={siteId || ''}
        signalMeta={{
          signal: 'Facility research report',
          description: address,
          facilityAddress: address,
        }}
        showChatControls
      />
    </div>
  )
}

export default FacilityResearchPage
