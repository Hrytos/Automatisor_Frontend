import { useEffect, useMemo, useState } from 'react'
import { Checkbox, Button, Space, Typography, Tag, Input, Table, Avatar, Tooltip } from 'antd'
import { filterIcpMatchesByFitment, icpFitmentCounts, normalizeIcpMatch } from './api/icp.js'
import { logoUrlForDomain } from './utils/logo.js'
import Drawer from './AppDrawer.jsx'

const { Text, Title } = Typography

const FITMENTS = ['High', 'Medium', 'Low']
const FITMENT_COLOR = { High: 'green', Medium: 'gold', Low: 'red' }
const CAMPAIGN_NAME_MAX = 100

function defaultSelection(counts) {
  if (counts.High > 0) return ['High']
  return FITMENTS.filter((fitment) => counts[fitment] > 0)
}

/**
 * Right-side panel: create a Prospect campaign.
 * Qualify: synced to an IFP, with a fitment picker (`segment`).
 * Accounts and Facilities pages: a fixed list of sites (`fixedSites`), no fitment picker.
 * The campaign name is required and at most CAMPAIGN_NAME_MAX characters.
 */
function SyncedCohortModal({
  open,
  segment,
  creating,
  onCancel,
  onCreate,
  title = 'Create synced campaign',
  fixedSites = null,
  note = '',
}) {
  const fixed = Array.isArray(fixedSites)
  const counts = useMemo(() => icpFitmentCounts(segment?.matches), [segment])
  const [selected, setSelected] = useState([])
  const [campaignName, setCampaignName] = useState('')
  const [nameTouched, setNameTouched] = useState(false)

  useEffect(() => {
    if (!open) return
    setSelected(defaultSelection(counts))
    setNameTouched(false)
    setCampaignName('')
  }, [open, counts])

  const toggle = (fitment, checked) => {
    setSelected((prev) => {
      if (checked) return FITMENTS.filter((value) => value === fitment || prev.includes(value))
      return prev.filter((value) => value !== fitment)
    })
  }

  const scopedMatches = useMemo(
    () => (fixed ? [] : filterIcpMatchesByFitment(segment?.matches, selected)),
    [fixed, segment?.matches, selected],
  )

  const siteRows = useMemo(() => {
    if (fixed) {
      return fixedSites.map((site, index) => ({
        key: `${site.accountId}:${site.siteId || 'account'}:${index}`,
        accountName: site.accountName || '—',
        accountLogo: site.accountLogo || logoUrlForDomain(''),
        address: site.address || '—',
        fitment: site.fitment || '',
      }))
    }
    return scopedMatches.map((match, index) => {
      const m = normalizeIcpMatch(match)
      return {
        key: `${m.account_id}:${m.site_id}:${index}`,
        accountName: m.account_name || '—',
        accountLogo: m.account_logo || logoUrlForDomain(''),
        address: m.facility_address || '—',
        fitment: m.fitment || 'Medium',
      }
    })
  }, [fixed, fixedSites, scopedMatches])

  const includedSites = siteRows.length
  const nameOk = Boolean(campaignName.trim())
  const canCreate = includedSites > 0 && nameOk && !creating
  const segmentLabel = String(segment?.segment || '').trim()
  const showNameError = nameTouched && !nameOk

  const columns = [
    {
      title: 'Account',
      dataIndex: 'accountName',
      key: 'accountName',
      width: 200,
      render: (name, row) => (
        <Space size={8}>
          {row.accountLogo ? (
            <Avatar src={row.accountLogo} shape="square" size={22} />
          ) : (
            <Avatar shape="square" size={22}>
              {(name || '?').charAt(0)}
            </Avatar>
          )}
          <span className="ellipsis-cell">{name}</span>
        </Space>
      ),
    },
    {
      title: 'Facility',
      dataIndex: 'address',
      key: 'address',
      render: (address) => (
        <Tooltip title={address} placement="topLeft">
          <span className="ellipsis-cell">{address}</span>
        </Tooltip>
      ),
    },
    ...(fixed
      ? []
      : [
          {
            title: 'Fit',
            dataIndex: 'fitment',
            key: 'fitment',
            width: 88,
            render: (fitment) => <Tag color={FITMENT_COLOR[fitment]}>{fitment}</Tag>,
          },
        ]),
  ]

  return (
    <Drawer
      open={open}
      onClose={creating ? undefined : onCancel}
      destroyOnClose
      title={title}
      analyticsName={title}
      styles={{ body: { display: 'flex', flexDirection: 'column', paddingBottom: 8 } }}
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button disabled={creating} onClick={onCancel}>
            Cancel
          </Button>
          <Button
            type="primary"
            loading={creating}
            disabled={!canCreate}
            onClick={() =>
              onCreate(
                fixed
                  ? { name: campaignName.trim(), sites: fixedSites }
                  : { fitments: selected, name: campaignName.trim() },
              )
            }
          >
            Create Campaign
          </Button>
        </div>
      }
    >
      {!fixed && segmentLabel ? (
        <Text type="secondary" style={{ display: 'block', marginBottom: 16 }}>
          Ideal facility profile:{' '}
          <Text ellipsis style={{ maxWidth: 'min(480px, 100%)' }}>
            {segmentLabel}
          </Text>
        </Text>
      ) : null}
      <Text strong style={{ display: 'block', marginBottom: 8 }}>
        Campaign name <span style={{ color: '#ff4d4f' }}>*</span>
      </Text>
      <Input
        value={campaignName}
        onChange={(e) => {
          setNameTouched(true)
          setCampaignName(e.target.value)
        }}
        onBlur={() => setNameTouched(true)}
        placeholder="Name this campaign"
        maxLength={CAMPAIGN_NAME_MAX}
        showCount
        status={showNameError ? 'error' : undefined}
        style={{ maxWidth: 480 }}
      />
      <div style={{ minHeight: 22, marginBottom: 12, marginTop: 4 }}>
        {showNameError ? <Text type="danger">Campaign name is required.</Text> : null}
      </div>
      {fixed ? null : (
        <>
          <Title level={5} style={{ marginTop: 0, marginBottom: 12 }}>
            Add sites by fitment
          </Title>
          <Space orientation="vertical" size={12} style={{ width: '100%', marginBottom: 16 }}>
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
          <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
            {includedSites} site{includedSites === 1 ? '' : 's'} in scope
          </Text>
        </>
      )}
      {note ? (
        <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
          {note}
        </Text>
      ) : null}
      {siteRows.length > 0 ? (
        <Table
          className="app-table-bordered"
          size="small"
          bordered
          pagination={
            siteRows.length > 15 ? { pageSize: 15, showSizeChanger: true, pageSizeOptions: [15, 30, 50] } : false
          }
          dataSource={siteRows}
          rowKey="key"
          scroll={{ y: 'calc(100vh - 420px)' }}
          columns={columns}
        />
      ) : (
        <Text type="secondary">
          {fixed ? 'Nothing to add to this campaign.' : 'Select at least one fitment level with matching sites.'}
        </Text>
      )}
    </Drawer>
  )
}

export default SyncedCohortModal
