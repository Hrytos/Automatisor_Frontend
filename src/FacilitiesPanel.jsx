import { useEffect, useState } from 'react'
import { Table, Tag, Input, Tooltip, Spin, Alert } from 'antd'
import { LoadingOutlined, CaretRightFilled, EyeOutlined } from '@ant-design/icons'
import { pillTagStyle } from './tagStyles.js'
import { listFacilities, updateFacility } from './api/facilities.js'

const { TextArea } = Input

const clickableTagStyle = { ...pillTagStyle, cursor: 'pointer' }
const preAssessmentTagStyle = {
  ...clickableTagStyle,
  width: 108,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
}
const cohortTagStyle = { ...clickableTagStyle, width: 72, textAlign: 'center' }

function FacilitiesPanel({ accountId }) {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  useEffect(() => {
    listFacilities(accountId)
      .then(setRows)
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false))
  }, [accountId])

  const updateRow = async (key, patch) => {
    setRows((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)))
    try {
      await updateFacility(accountId, key, patch)
    } catch (err) {
      console.error('Failed to update facility', err)
    }
  }

  const columns = [
    {
      title: 'Address',
      dataIndex: 'address',
      key: 'address',
      render: (address, row) => (
        <a
          href={row.google_map_url || '#'}
          target={row.google_map_url ? '_blank' : undefined}
          rel={row.google_map_url ? 'noopener noreferrer' : undefined}
          onClick={row.google_map_url ? undefined : (e) => e.preventDefault()}
        >
          {address}
        </a>
      ),
    },
    {
      title: 'Notes',
      dataIndex: 'notes',
      key: 'notes',
      render: (notes, row) => (
        <TextArea
          placeholder="Add notes"
          autoSize={{ minRows: 1, maxRows: 4 }}
          value={notes}
          onChange={(e) => updateRow(row.key, { notes: e.target.value })}
        />
      ),
    },
    {
      title: 'Pre-Assessment',
      dataIndex: 'preAssessmentStatus',
      key: 'preAssessment',
      render: (status, row) => {
        if (status === 'done') {
          return (
            <Tooltip title="View Pre-Assessment">
              <Tag style={preAssessmentTagStyle}>
                <EyeOutlined />
                View
              </Tag>
            </Tooltip>
          )
        }
        if (status === 'running') {
          return (
            <Tag style={{ ...preAssessmentTagStyle, cursor: 'default' }}>
              <LoadingOutlined spin />
              Running
            </Tag>
          )
        }
        return (
          <Tag style={preAssessmentTagStyle} onClick={() => updateRow(row.key, { preAssessmentStatus: 'running' })}>
            <CaretRightFilled />
            Request
          </Tag>
        )
      },
    },
    {
      title: 'Cohort',
      dataIndex: 'inCohort',
      key: 'cohort',
      render: (inCohort, row) => {
        const canAdd = row.preAssessmentStatus === 'done'
        if (!inCohort && !canAdd) {
          return (
            <Tooltip title="Complete pre-assessment before adding to cohort">
              <Tag style={{ ...cohortTagStyle, cursor: 'not-allowed', opacity: 0.45 }}>Add</Tag>
            </Tooltip>
          )
        }
        return (
          <Tag
            style={cohortTagStyle}
            onClick={() => {
              if (!inCohort && row.preAssessmentStatus !== 'done') return
              updateRow(row.key, { inCohort: !inCohort })
            }}
          >
            {inCohort ? 'Remove' : 'Add'}
          </Tag>
        )
      },
    },
  ]

  if (loading) return <Spin />
  if (error) return <Alert type="error" message={error} />

  return <Table columns={columns} dataSource={rows} rowKey="key" pagination={false} size="small" />
}

export default FacilitiesPanel
