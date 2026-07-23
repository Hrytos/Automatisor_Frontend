import { useState } from 'react'
import { Modal, Tabs, Input, Select, Button, Upload, Space, Tooltip, message } from 'antd'
import { PlusOutlined, InboxOutlined, DeleteOutlined } from '@ant-design/icons'
import { addPeople } from './api/people.js'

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
  email: '',
  designation: '',
  location: '',
  linkedinUrl: '',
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
    header.includes('name') ||
    header.includes('email') ||
    header.includes('designation') ||
    header.includes('department')
  const dataLines = looksLikeHeader ? lines.slice(1) : lines

  // Columns: Name, Email, Designation, Location, LinkedIn, Department, Seniority
  return dataLines
    .map((cols) => ({
      name: cols[0] ?? '',
      email: cols[1] ?? '',
      designation: cols[2] ?? '',
      location: cols[3] ?? '',
      linkedinUrl: cols[4] ?? '',
      department: cols[5] || undefined,
      seniority: cols[6] || undefined,
    }))
    .filter((r) => r.name)
}

function AddPeopleModal({ open, onClose, accountId, onAdded }) {
  const [activeTab, setActiveTab] = useState('manual')
  const [rows, setRows] = useState([emptyRow()])
  const [file, setFile] = useState(null)
  const [submitting, setSubmitting] = useState(false)

  const updateRow = (index, field, value) => {
    setRows((prev) => prev.map((row, i) => (i === index ? { ...row, [field]: value } : row)))
  }

  const addRow = () => setRows((prev) => [...prev, emptyRow()])

  const removeRow = (index) => setRows((prev) => prev.filter((_, i) => i !== index))

  const reset = () => {
    setRows([emptyRow()])
    setFile(null)
    setActiveTab('manual')
  }

  const handleCancel = () => {
    onClose()
    reset()
  }

  const handleSubmit = async () => {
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

    setSubmitting(true)
    try {
      const added = await addPeople(accountId, toInsert)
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
                  placeholder="Email"
                  value={row.email}
                  onChange={(e) => updateRow(i, 'email', e.target.value)}
                  style={{ width: 200 }}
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
      <Tabs activeKey={activeTab} onChange={setActiveTab} items={items} />
    </Modal>
  )
}

export default AddPeopleModal
