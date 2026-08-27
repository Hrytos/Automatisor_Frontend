import { useState } from 'react'
import { Input, Typography, Table, Tag, Avatar, Space, Button, Tooltip, Spin, Alert, message } from 'antd'
import { CloseOutlined } from '@ant-design/icons'
import Drawer from './AppDrawer.jsx'
import AskButton from './AskButton.jsx'
import AskTag from './AskTag.jsx'
import AskAutomatisorPanel from './AskAutomatisorPanel.jsx'
import PeopleCountCell from './PeopleCountCell.jsx'
import {
  patchIcpDraftSession,
  resetIcpDraftSession,
  useIcpDraftSession,
} from './lib/icpDraftSession.js'
import { CHAT_TOPIC, ICP_ASK_INITIAL_QUESTION } from './services/askAutomatisorChat.js'
import { findIcpMatches, saveIcpSegment } from './services/icpSegments.js'
import { capture } from './lib/analytics.js'

const { Text } = Typography

const fitmentColor = { High: 'green', Medium: 'gold', Low: 'red' }

function draftMatchRow(row) {
  return {
    abm_account_id: row.abm_account_id,
    facility_key: row.facility_key,
    facility_address: row.facility_address || row.facility,
    fitment: row.fitment,
    account_name: row.account_name || row.account?.name,
  }
}

function AddIcpSegmentPanel({ open, onClose, onCreated }) {
  const {
    segmentName,
    criteria,
    showResults,
    matchingResults,
    matching,
    matchError,
    saving,
  } = useIcpDraftSession()
  const [chatKey, setChatKey] = useState(null)
  const chatRow = matchingResults.find((row) => row.key === chatKey) || null
  const criteriaLocked = showResults

  const removeResult = (key) =>
    patchIcpDraftSession({
      matchingResults: matchingResults.filter((row) => row.key !== key),
    })

  const handleMatch = async () => {
    patchIcpDraftSession({
      matching: true,
      matchError: null,
      showResults: true,
    })
    try {
      const rows = await findIcpMatches(criteria)
      patchIcpDraftSession({ matchingResults: rows })
      const failed = rows.scoringFailures
      if (failed) {
        message.warning(`${failed} facilities could not be scored (proxy busy). Showing partial results.`)
      }
      if (!rows.length) {
        message.info('No sites with account and site research data matched this ICP criteria')
      }
    } catch (err) {
      console.error('ICP match failed', err)
      patchIcpDraftSession({
        matchError: err.message || 'Failed to match ICP criteria',
        matchingResults: [],
      })
    } finally {
      patchIcpDraftSession({ matching: false })
    }
  }

  const handleDiscard = () => {
    setChatKey(null)
    resetIcpDraftSession()
    onClose()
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

    patchIcpDraftSession({ saving: true })
    try {
      await saveIcpSegment({
        segmentName,
        criteria,
        matches: matchingResults,
      })
      capture('icp segment saved', { match_count: matchingResults.length })
      resetIcpDraftSession()
      onClose()
      await onCreated?.()
    } catch (err) {
      console.error('Failed to create ICP segment', err)
      message.error(err.message || 'Failed to create ICP segment')
    } finally {
      patchIcpDraftSession({ saving: false })
    }
  }

  const resultColumns = [
    {
      title: 'ICP Fitment',
      dataIndex: 'fitment',
      key: 'fitment',
      render: (fitment, row) => (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <Tag color={fitmentColor[fitment]}>{fitment}</Tag>
          <AskTag onClick={() => setChatKey(row.key)} />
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
      render: (_, row) => (
        <PeopleCountCell>
          {row.peopleActive} of {row.peopleTotal}
        </PeopleCountCell>
      ),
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
    <>
      <Drawer title="Create new Segment" open={open} onClose={onClose}>
        <div style={{ marginBottom: 24 }}>
          <Text strong style={{ display: 'block', marginBottom: 8 }}>
            Segment Name
          </Text>
          <Input
            className="segment-name-input"
            value={segmentName}
            onChange={(e) => patchIcpDraftSession({ segmentName: e.target.value })}
            placeholder="Site leaders at F500 retail with acute peak picking pressure"
            disabled={matching}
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
              onChange={(e) => patchIcpDraftSession({ criteria: e.target.value })}
              style={{ minHeight: 100 }}
              disabled={matching || criteriaLocked}
              readOnly={criteriaLocked}
            />
            {!criteriaLocked && (
              <div className="ask-automatisor-input-footer">
                <div style={{ marginLeft: 'auto' }}>
                  <AskButton
                    trackEvent="icp match started"
                    onClick={handleMatch}
                    disabled={matching || !criteria.trim()}
                  />
                </div>
              </div>
            )}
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
              <>
                <Alert type="error" showIcon title={matchError} />
                <Button style={{ marginTop: 16 }} onClick={handleDiscard} disabled={matching || saving}>
                  Discard
                </Button>
              </>
            ) : (
              <>
                <Table
                  className="app-table-bordered"
                  columns={resultColumns}
                  dataSource={matchingResults}
                  rowKey="key"
                  pagination={false}
                  bordered
                  locale={{ emptyText: 'No matching sites with account and site research data.' }}
                />
                <Space style={{ marginTop: 16 }}>
                  <Button
                    type="primary"
                    loading={saving}
                    disabled={!matchingResults.length}
                    onClick={handleCreate}
                  >
                    Create Segment
                  </Button>
                  <Button onClick={handleDiscard} disabled={matching || saving}>
                    Discard
                  </Button>
                </Space>
              </>
            )}
          </div>
        )}
      </Drawer>
      <AskAutomatisorPanel
        key={chatKey}
        open={!!chatRow}
        onClose={() => setChatKey(null)}
        accountId={chatRow?.abm_account_id}
        contextScope={chatRow?.facility_key || ''}
        topic={CHAT_TOPIC.FACILITY_ICP}
        siteRef={chatRow?.facility_key || ''}
        persist={false}
        signalMeta={
          chatRow
            ? {
                icpCriteria: criteria,
                segmentName: segmentName.trim() || 'Draft segment',
                segmentFitment: chatRow.fitment,
                matches: [draftMatchRow(chatRow)],
                siteIdFilter: chatRow.facility_key,
              }
            : undefined
        }
        initialQuestion={ICP_ASK_INITIAL_QUESTION}
        titleSuffix="ICP match"
        decision={
          chatRow && (
            <Space orientation="vertical" size={12} style={{ width: '100%' }}>
              <div>
                <Text strong style={{ display: 'block', marginBottom: 4 }}>
                  Facility
                </Text>
                <Text>{chatRow.facility}</Text>
              </div>
              <div>
                <Text strong style={{ display: 'block', marginBottom: 4 }}>
                  ICP Criteria
                </Text>
                <Text>{criteria}</Text>
              </div>
              <div>
                <Text strong style={{ display: 'block', marginBottom: 4 }}>
                  ICP fit
                </Text>
                <Text>{chatRow.fitment}</Text>
              </div>
            </Space>
          )
        }
      />
    </>
  )
}

export default AddIcpSegmentPanel
