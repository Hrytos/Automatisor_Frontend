import { useEffect, useMemo, useState } from 'react'
import { Typography, Table, Tag, Spin, Alert, Space, Tooltip } from 'antd'
import AskTag from './AskTag.jsx'
import AskAutomatisorPanel from './AskAutomatisorPanel.jsx'
import { icpFacilityContextScope } from './api/icpAskContext.js'
import { listIcpSiteRowsForAccount, normalizeSiteIdFilter } from './api/icp.js'
import { CHAT_TOPIC, ICP_ASK_SITE_INITIAL_QUESTION } from './services/askAutomatisorChat.js'
import { ICP_FIT_FILTERS } from './FitCountBars.jsx'
import { icpFitmentColumnSorter, sortRowsByIcpFitmentDesc } from './lib/fitSort.js'

const { Text } = Typography

const fitmentColor = { High: 'green', Medium: 'gold', Low: 'red' }

function AccountIcpFitPanel({
  accountId,
  siteId = '',
  onOpenFacilities,
  description = 'Evaluate fitment of Account against each ideal facility profile',
}) {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [chatKey, setChatKey] = useState(null)
  const sortedRows = useMemo(() => sortRowsByIcpFitmentDesc(rows), [rows])
  const chatRow = sortedRows.find((row) => row.key === chatKey) || null
  const scopedToSite = !!String(siteId || '').trim()

  useEffect(() => {
    let cancelled = false
    if (!accountId) {
      setRows([])
      setLoading(false)
      setError(null)
      return undefined
    }

    setLoading(true)
    setError(null)
    listIcpSiteRowsForAccount(accountId, siteId)
      .then((data) => {
        if (!cancelled) setRows(data)
      })
      .catch((err) => {
        if (cancelled) return
        console.error('Failed to load account ICP fit', err)
        setError(err.message || 'Failed to load fit')
        setRows([])
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [accountId, siteId])

  const columns = [
    {
      title: 'Ideal facility profile',
      dataIndex: 'segment',
      key: 'segment',
      width: scopedToSite ? 320 : 240,
      render: (segment) => <span className="wrap-cell">{segment}</span>,
    },
    !scopedToSite && {
      title: 'Facility',
      dataIndex: 'facility',
      key: 'facility',
      width: 240,
      render: (facility, row) => (
        <Tooltip title={facility}>
          <span
            className="ellipsis-cell"
            style={{ cursor: onOpenFacilities ? 'pointer' : undefined }}
            onClick={() => onOpenFacilities?.(row.segment)}
          >
            {facility}
          </span>
        </Tooltip>
      ),
    },
    {
      title: 'Fitment',
      dataIndex: 'fitment',
      key: 'fitment',
      width: 160,
      filters: ICP_FIT_FILTERS,
      onFilter: (value, row) => row.fitment === value,
      filterMultiple: true,
      ...icpFitmentColumnSorter,
      render: (fitment, row) => (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <Tag color={fitmentColor[fitment]}>{fitment}</Tag>
          <AskTag onClick={() => setChatKey(row.key)} />
        </div>
      ),
    },
  ].filter(Boolean)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <Text type="secondary" style={{ display: 'block', marginBottom: 20 }}>
        {description}
      </Text>
      {loading ? (
        <Spin />
      ) : error ? (
        <Alert type="error" showIcon title={error} />
      ) : (
        <Table
          className="app-table-bordered"
          size="middle"
          tableLayout="fixed"
          columns={columns}
          dataSource={sortedRows}
          rowKey="key"
          pagination={false}
          bordered
          style={{ flex: 1, minHeight: 0 }}
          scroll={{ y: 'calc(100vh - 220px)' }}
          locale={{
            emptyText: scopedToSite
              ? 'This facility is not linked to any ideal facility profiles yet.'
              : 'This account is not linked to any ideal facility profiles yet.',
          }}
        />
      )}
      <AskAutomatisorPanel
        key={chatKey}
        open={!!chatRow}
        onClose={() => setChatKey(null)}
        accountId={accountId}
        contextScope={chatRow ? icpFacilityContextScope(chatRow.icpId, chatRow.siteId) : ''}
        topic={CHAT_TOPIC.FACILITY_ICP}
        icpId={chatRow?.icpId || ''}
        siteRef={chatRow?.siteId || ''}
        signalMeta={
          chatRow
            ? {
                icpCriteria: chatRow.criteria,
                segmentName: chatRow.segment,
                segmentFitment: chatRow.fitment,
                matches: chatRow.matches,
                siteIdFilter: normalizeSiteIdFilter(chatRow.siteId),
              }
            : undefined
        }
        initialQuestion={ICP_ASK_SITE_INITIAL_QUESTION}
        titleSuffix="ideal facility profile"
        decision={
          chatRow && (
            <Space orientation="vertical" size={12} style={{ width: '100%' }}>
              <div>
                <Text strong style={{ display: 'block', marginBottom: 4 }}>
                  Ideal facility profile
                </Text>
                <Text>{chatRow.segment}</Text>
              </div>
              <div>
                <Text strong style={{ display: 'block', marginBottom: 4 }}>
                  Criteria
                </Text>
                <Text>{chatRow.criteria}</Text>
              </div>
              <div>
                <Text strong style={{ display: 'block', marginBottom: 4 }}>
                  Facility
                </Text>
                <Text>{chatRow.facility}</Text>
              </div>
              <div>
                <Text strong style={{ display: 'block', marginBottom: 4 }}>
                  Fitment
                </Text>
                <Text>{chatRow.fitment}</Text>
              </div>
            </Space>
          )
        }
      />
    </div>
  )
}

export default AccountIcpFitPanel
