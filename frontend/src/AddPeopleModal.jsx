import { useEffect, useState } from 'react'
import { Modal, Tabs, Input, Select, Button, Upload, Space, Tooltip, message } from 'antd'
import { PlusOutlined, InboxOutlined, DeleteOutlined } from '@ant-design/icons'
import { addPeople } from './api/people.js'
import { isPlausibleEmail } from './components/PersonEmailCell.jsx'
import { listAccounts } from './api/accounts.js'
import { capture, useCaptureOpen } from './lib/analytics.js'

const DEPARTMENT_OPTIONS = [
  'Fulfillment',
  'Distribution',
  'Operations',
  'Supply Chain',
  'IT',
  'Transportation',
  'HR',
  'C-Suite',
  'Others',
]

const SENIORITY_OPTIONS = ['C-Suite', 'Functional Leadership', 'Mid-level Management', 'Execution']

const emptyRow = () => ({
  name: '',
  designation: '',
  location: '',
  linkedinUrl: '',
  email: '',
  department: undefined,
  seniority: undefined,
})

function parsePeopleCSV(text) {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split(',').map((c) => c.trim().replace(/^"|"$/g, '')))
    .filter((cols) => cols.some(Boolean))

  if (!lines.length) return []

  const header = lines[0].map((c) => c.toLowerCase())
  const looksLikeHeader =
    header.includes('name') || header.includes('designation') || header.includes('department') || header.includes('email')
  const dataLines = looksLikeHeader ? lines.slice(1) : lines
  const column = (name, index) => (looksLikeHeader && header.includes(name) ? header.indexOf(name) : index)

  return dataLines
    .map((cols) => ({
      name: cols[column('name', 0)] ?? '',
      designation: cols[column('designation', 1)] ?? '',
      location: cols[column('location', 2)] ?? '',
      linkedinUrl: cols[column('linkedin', 3)] ?? cols[column('linkedinurl', 3)] ?? '',
      email: cols[column('email', 6)] ?? '',
      department: cols[column('department', 4)] || undefined,
      seniority: cols[column('seniority', 5)] || undefined,
    }))
    .filter((r) => r.name)
}

function AddPeopleModal({ open, onClose, accountId, projectId, onAdded }) {
  useCaptureOpen(open, { name: 'Add People' })
  const [activeTab, setActiveTab] = useState('manual')
  const [rows, setRows] = useState([emptyRow()])
  const [file, setFile] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [accounts, setAccounts] = useState([])
  const [selectedAccountId, setSelectedAccountId] = useState(accountId || undefined)
  const needsAccountPicker = !accountId

  useEffect(() => {
    if (!open) return
    setSelectedAccountId(accountId || undefined)
    if (!accountId) {
      listAccounts()
        .then((rows) => setAccounts(rows.map((a) => ({ id: a.id, name: a.name }))))
        .catch((err) => {
          console.error('Failed to load accounts for Add People', err)
          message.error('Failed to load accounts')
        })
    }
  }, [open, accountId])

  const updateRow = (index, field, value) => {
    setRows((prev) => prev.map((row, i) => (i === index ? { ...row, [field]: value } : row)))
  }

  const addRow = () => setRows((prev) => [...prev, emptyRow()])

  const removeRow = (index) => setRows((prev) => prev.filter((_, i) => i !== index))

  const reset = () => {
    setRows([emptyRow()])
    setFile(null)
    setActiveTab('manual')
    setSelectedAccountId(accountId || undefined)
  }

  const handleCancel = () => {
    onClose()
    reset()
  }

  const handleSubmit = async () => {
    const targetAccountId = accountId || selectedAccountId
    if (!targetAccountId) {
      message.warning('Please select an account')
      return
    }

    let toInsert = []

    if (activeTab === 'manual') {
      toInsert = rows.filter((r) => r.name.trim())
    } else if (activeTab === 'csv' && file) {
      try {
        const text = await file.text()
        toInsert = parsePeopleCSV(text)
      } catch {
        message.error('Failed to read CSV file')
        return
      }
    }

    if (!toInsert.length) {
      message.warning('Please enter at least one person name')
      return
    }
    const invalidEmail = toInsert.find((row) => String(row.email || '').trim() && !isPlausibleEmail(row.email))
    if (invalidEmail) {
      message.warning(`Enter a valid email for ${invalidEmail.name || 'each person'}`)
      return
    }

    setSubmitting(true)
    try {
      const added = await addPeople(targetAccountId, toInsert, { projectId })
      capture('person added', {
        count: added.length,
        source: activeTab === 'csv' ? 'csv' : 'manual',
      })
      message.success(`Added ${added.length} ${added.length === 1 ? 'person' : 'people'}`)
      onClose()
      reset()
      onAdded?.(added)
    } catch (err) {
      message.error(`Failed to add people: ${err.message}`)
    } finally {
      setSubmitting(false)
    }
  }

  const items = [
    {
      key: 'manual',
      label: 'Manual',
      children: (
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          {rows.map((row, i) => (
            <div
              key={i}
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
                border: '1px solid #d9d9d9',
                borderRadius: 8,
                padding: 12,
              }}
            >
              <Space size={8} wrap style={{ flex: 1 }}>
                <Input
                  placeholder="Name"
                  value={row.name}
                  onChange={(e) => updateRow(i, 'name', e.target.value)}
                  style={{ width: 160 }}
                />
                <Input
                  placeholder="Designation"
                  value={row.designation}
                  onChange={(e) => updateRow(i, 'designation', e.target.value)}
                  style={{ width: 160 }}
                />
                <Input
                  placeholder="Location"
                  value={row.location}
                  onChange={(e) => updateRow(i, 'location', e.target.value)}
                  style={{ width: 180 }}
                />
                <Input
                  placeholder="LinkedIn profile"
                  value={row.linkedinUrl}
                  onChange={(e) => updateRow(i, 'linkedinUrl', e.target.value)}
                  style={{ width: 200 }}
                />
                <Input
                  placeholder="Email"
                  value={row.email}
                  onChange={(e) => updateRow(i, 'email', e.target.value)}
                  style={{ width: 200 }}
                />
                <Select
                  placeholder="Department"
                  value={row.department}
                  onChange={(value) => updateRow(i, 'department', value)}
                  style={{ width: 160 }}
                  options={DEPARTMENT_OPTIONS.map((option) => ({ value: option, label: option }))}
                />
                <Select
                  placeholder="Seniority"
                  value={row.seniority}
                  onChange={(value) => updateRow(i, 'seniority', value)}
                  style={{ width: 180 }}
                  options={SENIORITY_OPTIONS.map((option) => ({ value: option, label: option }))}
                />
              </Space>
              <Tooltip title="Remove">
                <Button
                  icon={<DeleteOutlined />}
                  danger
                  disabled={rows.length === 1}
                  onClick={() => removeRow(i)}
                />
              </Tooltip>
            </div>
          ))}
          <Button icon={<PlusOutlined />} onClick={addRow}>
            Add more
          </Button>
        </Space>
      ),
    },
    {
      key: 'csv',
      label: 'Upload CSV',
      children: (
        <Upload.Dragger
          accept=".csv"
          maxCount={1}
          fileList={file ? [file] : []}
          beforeUpload={(newFile) => {
            setFile(newFile)
            return false
          }}
          onRemove={() => setFile(null)}
        >
          <p className="ant-upload-drag-icon">
            <InboxOutlined />
          </p>
          <p>Click or drag a CSV file to this area to upload</p>
        </Upload.Dragger>
      ),
    },
  ]

  return (
    <Modal
      title="Add People"
      open={open}
      onCancel={handleCancel}
      width={840}
      footer={[
        <Button key="submit" type="primary" loading={submitting} onClick={handleSubmit}>
          Add People
        </Button>,
      ]}
    >
      {needsAccountPicker && (
        <div style={{ marginBottom: 16 }}>
          <Select
            placeholder="Select account"
            value={selectedAccountId}
            onChange={setSelectedAccountId}
            style={{ width: '100%' }}
            options={accounts.map((a) => ({ value: a.id, label: a.name }))}
            showSearch
            optionFilterProp="label"
          />
        </div>
      )}
      <Tabs activeKey={activeTab} onChange={setActiveTab} items={items} />
    </Modal>
  )
}

export default AddPeopleModal
