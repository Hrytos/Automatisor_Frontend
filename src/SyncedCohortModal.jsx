import { useEffect, useMemo, useState } from 'react'
import { Modal, Checkbox, Button, Space, Typography, Tag } from 'antd'
import { icpFitmentCounts } from './api/icp.js'

const { Text } = Typography

const FITMENTS = ['High', 'Medium', 'Low']
const FITMENT_COLOR = { High: 'green', Medium: 'gold', Low: 'red' }

function defaultSelection(counts) {
  if (counts.High > 0) return ['High']
  return FITMENTS.filter((fitment) => counts[fitment] > 0)
}

function SyncedCohortModal({ open, segment, creating, onCancel, onCreate }) {
  const counts = useMemo(() => icpFitmentCounts(segment?.matches), [segment])
  const [selected, setSelected] = useState([])

  useEffect(() => {
    if (open) setSelected(defaultSelection(counts))
  }, [open, counts])

  const toggle = (fitment, checked) => {
    setSelected((prev) => {
      if (checked) return FITMENTS.filter((value) => value === fitment || prev.includes(value))
      return prev.filter((value) => value !== fitment)
    })
  }

  const includedSites = selected.reduce((sum, fitment) => sum + (counts[fitment] || 0), 0)
  const canCreate = includedSites > 0 && !creating

  return (
    <Modal
      title={null}
      open={open}
      onCancel={onCancel}
      footer={[
        <Button key="cancel" onClick={onCancel}>
          Cancel
        </Button>,
        <Button key="create" type="primary" loading={creating} disabled={!canCreate} onClick={() => onCreate(selected)}>
          Create Campaign
        </Button>,
      ]}
    >
      <Text style={{ display: 'block', marginBottom: 16 }}>Add sites by fitment</Text>
      <Space orientation="vertical" size={12} style={{ width: '100%' }}>
        {FITMENTS.map((fitment) => (
          <Checkbox
            key={fitment}
            checked={selected.includes(fitment)}
            disabled={counts[fitment] === 0}
            onChange={(event) => toggle(fitment, event.target.checked)}
          >
            <Space size={8}>
              <Tag color={FITMENT_COLOR[fitment]}>{fitment}</Tag>
              <span>
                {counts[fitment]} site{counts[fitment] === 1 ? '' : 's'}
              </span>
            </Space>
          </Checkbox>
        ))}
      </Space>
      <Text type="secondary" style={{ display: 'block', marginTop: 16 }}>
        {includedSites} site{includedSites === 1 ? '' : 's'} in scope
      </Text>
    </Modal>
  )
}

export default SyncedCohortModal
