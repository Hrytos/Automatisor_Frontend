import { useEffect, useState } from 'react'
import { Input, Typography, Table, Tag, Avatar, Space, Button, Tooltip, Spin, Alert, message } from 'antd'
import { CloseOutlined } from '@ant-design/icons'
import Drawer from './AppDrawer.jsx'
import AskButton from './AskButton.jsx'
import AskTag from './AskTag.jsx'
import { findIcpMatches, saveIcpSegment } from './services/icpSegments.js'

const { Text } = Typography

const fitmentColor = { High: 'green', Medium: 'gold', Low: 'red' }

function AddIcpSegmentPanel({ open, onClose, onCreated }) {
  const [segmentName, setSegmentName] = useState('')
  const [criteria, setCriteria] = useState('')
  const [showResults, setShowResults] = useState(false)
  const [matchingResults, setMatchingResults] = useState([])
  const [matching, setMatching] = useState(false)
  const [matchError, setMatchError] = useState(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open) return
    setSegmentName('')
    setCriteria('')
    setShowResults(false)
    setMatchingResults([])
    setMatching(false)
    setMatchError(null)
    setSaving(false)
  }, [open])

  const removeResult = (key) => setMatchingResults((prev) => prev.filter((row) => row.key !== key))

  const handleMatch = async () => {
    setMatching(true)
    setMatchError(null)
    setShowResults(true)
    try {
      const rows = await findIcpMatches(criteria)
      setMatchingResults(rows)
      const failed = rows.scoringFailures
      if (failed) {
        message.warning(`${failed} facilities could not be scored (proxy busy). Showing partial results.`)
      }
      if (!rows.length) {
        message.info('No facilities with research data matched this ICP criteria')
      }
    } catch (err) {
      console.error('ICP match failed', err)
      setMatchError(err.message || 'Failed to match ICP criteria')
      setMatchingResults([])
    } finally {
      setMatching(false)
    }
  }

  const handleCreate = async () => {
    if (!segmentName.trim()) {
      message.warning('Enter a segment name')
      return
    }
    if (!matchingResults.length) {
      message.warning('Add at least one matching facility before creating the segment')
      return
    }

    setSaving(true)
    try {
      await saveIcpSegment({
        segmentName,
        criteria,
        matches: matchingResults,
      })
      onClose()
      await onCreated?.()
    } catch (err) {
      console.error('Failed to create ICP segment', err)
      message.error(err.message || 'Failed to create ICP segment')
    } finally {
      setSaving(false)
    }
  }

  const resultColumns = [
    {
      title: 'ICP Fitment',
      dataIndex: 'fitment',
      key: 'fitment',
      render: (fitment) => (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <Tag color={fitmentColor[fitment]}>{fitment}</Tag>
          <AskTag />
        </div>
      ),
    },
    { title: 'Facility', dataIndex: 'facility', key: 'facility' },
    {
      title: 'Account',
      dataIndex: 'account',
      key: 'account',
      render: (account) => (
        <Space size={8} align="center">
          {account.logo ? (
            <Avatar src={account.logo} shape="square" size={24} />
          ) : (
            <Avatar shape="square" size={24}>
              {(account.name || '?').charAt(0)}
            </Avatar>
          )}
          <span>{account.name}</span>
        </Space>
      ),
    },
    {
      title: 'People',
      key: 'people',
      render: (_, row) => `${row.peopleActive} of ${row.peopleTotal}`,
    },
    {
      title: '',
      key: 'actions',
      width: 48,
      render: (_, row) => (
        <Tooltip title="Remove">
          <CloseOutlined style={{ cursor: 'pointer' }} onClick={() => removeResult(row.key)} />
        </Tooltip>
      ),
    },
  ]

  return (
    <Drawer title="Create new Segment" open={open} onClose={onClose}>
      <div style={{ marginBottom: 24 }}>
        <Text strong style={{ display: 'block', marginBottom: 8 }}>
          Segment Name
        </Text>
        <Input
          className="segment-name-input"
          value={segmentName}
          onChange={(e) => setSegmentName(e.target.value)}
          placeholder="Site leaders at F500 retail with acute peak picking pressure"
        />
      </div>

      <div>
        <Text strong style={{ display: 'block', marginBottom: 8 }}>
          Describe ICP criteria
        </Text>
        <div className="ask-automatisor-input-box">
          <textarea
            className="ask-automatisor-textarea"
            placeholder="Identify facilities at fortune 500 retail companies in the US with more than 40% peak pressure in picking operations over the last 3 years"
            value={criteria}
            onChange={(e) => setCriteria(e.target.value)}
            style={{ minHeight: 100 }}
          />
          <div className="ask-automatisor-input-footer">
            <div style={{ marginLeft: 'auto' }}>
              <AskButton onClick={handleMatch} disabled={matching || !criteria.trim()} />
            </div>
          </div>
        </div>
      </div>

      {showResults && (
        <div style={{ marginTop: 24 }}>
          <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
            Here are the accounts and facilities that match your criteria
          </Text>
          {matching ? (
            <Spin tip="Scoring facilities with research data…" />
          ) : matchError ? (
            <Alert type="error" showIcon title={matchError} />
          ) : (
            <>
              <Table
                className="app-table-bordered"
                columns={resultColumns}
                dataSource={matchingResults}
                rowKey="key"
                pagination={false}
                bordered
                locale={{ emptyText: 'No matching facilities with research data.' }}
              />
              <Button
                type="primary"
                style={{ marginTop: 16 }}
                loading={saving}
                disabled={!matchingResults.length}
                onClick={handleCreate}
              >
                Create Segment
              </Button>
            </>
          )}
        </div>
      )}
    </Drawer>
  )
}

export default AddIcpSegmentPanel
