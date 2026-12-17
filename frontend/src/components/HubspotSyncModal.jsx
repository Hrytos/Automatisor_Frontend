import { useEffect, useMemo, useState } from 'react'
import { Alert, Button, Input, Modal, Radio, Spin, Table, Typography, message } from 'antd'
import {
  importHubspotCompanies,
  listHubspotAvailableCompanies,
  setHubspotImportMode,
  syncHubspotNow,
} from '../api/hubspot.js'

const { Text } = Typography

/** Sync dialog: bring in every HubSpot company automatically, or pick which ones to import. */
export default function HubspotSyncModal({ open, onClose, currentMode, onDone }) {
  const [mode, setMode] = useState(currentMode || 'manual')
  const [companies, setCompanies] = useState([])
  const [selected, setSelected] = useState([])
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState('')

  useEffect(() => {
    if (!open) return
    setMode(currentMode || 'manual')
    setSelected([])
    setSearch('')
  }, [open, currentMode])

  useEffect(() => {
    if (!open || mode !== 'manual') return
    let cancelled = false
    setLoading(true)
    setLoadError('')
    listHubspotAvailableCompanies()
      .then((rows) => {
        if (!cancelled) setCompanies(rows)
      })
      .catch((error) => {
        if (!cancelled) setLoadError(error.message || 'Could not load HubSpot companies')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, mode])

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return companies
    return companies.filter((c) => `${c.name} ${c.domain} ${c.location}`.toLowerCase().includes(q))
  }, [companies, search])

  const confirm = async () => {
    setBusy(true)
    try {
      await setHubspotImportMode(mode)
      if (mode === 'auto') {
        const result = await syncHubspotNow()
        const total = (result?.pulledNew || 0) + (result?.pulledLinked || 0)
        message.success(`Synced. ${total} companies brought in from HubSpot. New ones will come in automatically.`)
      } else {
        const result = await importHubspotCompanies(selected)
        const total = (result?.imported || 0) + (result?.linked || 0)
        message.success(
          selected.length ? `${total} of ${selected.length} companies imported from HubSpot.` : 'Saved. Nothing imported.',
        )
      }
      onDone?.()
      onClose()
    } catch (error) {
      message.error(error.message || 'Sync failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onCancel={busy ? undefined : onClose}
      title="Sync HubSpot companies"
      width={720}
      destroyOnClose
      footer={[
        <Button key="cancel" onClick={onClose} disabled={busy}>
          Cancel
        </Button>,
        <Button key="go" type="primary" loading={busy} onClick={confirm} disabled={mode === 'manual' && !selected.length && !loading && companies.length > 0}>
          {mode === 'auto' ? 'Sync all companies' : `Import ${selected.length || ''} selected`.replace('  ', ' ')}
        </Button>,
      ]}
    >
      <Radio.Group value={mode} onChange={(e) => setMode(e.target.value)} style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 16 }}>
        <Radio value="auto">
          <b>Sync everything automatically.</b> Every HubSpot company is added to Automatisor, and new ones are added as
          they appear.
        </Radio>
        <Radio value="manual">
          <b>Let me choose.</b> Pick the companies to import. Nothing else comes in.
        </Radio>
      </Radio.Group>

      {mode === 'auto' ? (
        <Alert
          type="info"
          showIcon
          title="Each imported company uses an account slot on your plan and starts account research."
        />
      ) : (
        <>
          {loadError ? <Alert type="error" showIcon title={loadError} style={{ marginBottom: 12 }} /> : null}
          <Input.Search
            allowClear
            placeholder="Search by name, domain or location"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ marginBottom: 12 }}
          />
          {loading ? (
            <Spin />
          ) : (
            <Table
              size="small"
              rowKey="id"
              dataSource={visible}
              pagination={{ pageSize: 8, showSizeChanger: false }}
              locale={{ emptyText: 'No HubSpot companies waiting to be imported.' }}
              rowSelection={{
                selectedRowKeys: selected,
                onChange: (keys) => setSelected(keys),
                preserveSelectedRowKeys: true,
              }}
              columns={[
                { title: 'Company', dataIndex: 'name', render: (v, row) => v || <Text type="secondary">{row.domain}</Text> },
                { title: 'Domain', dataIndex: 'domain' },
                { title: 'Location', dataIndex: 'location' },
              ]}
            />
          )}
        </>
      )}
    </Modal>
  )
}
