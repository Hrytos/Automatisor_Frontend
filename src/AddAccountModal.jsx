import { useState } from 'react'
import { Modal, Tabs, Input, Button, Upload, Space, message } from 'antd'
import { PlusOutlined, InboxOutlined } from '@ant-design/icons'
import { addAccounts } from './api/accounts.js'

const emptyRow = () => ({ companyName: '', companyDomain: '' })

function parseCSV(text) {
  const lines = text.trim().split('\n')
  const rows = lines
    .map((line) => {
      const cols = line.split(',').map((c) => c.trim().replace(/^"|"$/g, ''))
      return { companyName: cols[0] ?? '', companyDomain: cols[1] ?? '' }
    })
    .filter((r) => r.companyName)
  return rows
}

function AddAccountModal({ open, onClose, onAdded }) {
  const [activeTab, setActiveTab] = useState('manual')
  const [rows, setRows] = useState([emptyRow()])
  const [file, setFile] = useState(null)
  const [submitting, setSubmitting] = useState(false)

  const updateRow = (index, field, value) => {
    setRows((prev) => prev.map((row, i) => (i === index ? { ...row, [field]: value } : row)))
  }

  const addRow = () => setRows((prev) => [...prev, emptyRow()])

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
      toInsert = rows.filter((r) => r.companyName.trim())
    } else if (activeTab === 'csv' && file) {
      try {
        const text = await file.text()
        toInsert = parseCSV(text)
      } catch {
        message.error('Failed to read CSV file')
        return
      }
    }

    if (!toInsert.length) {
      message.warning('Please enter at least one company name')
      return
    }

    setSubmitting(true)
    try {
      await addAccounts(toInsert.map((r) => ({ name: r.companyName, domain: r.companyDomain || undefined })))
      message.success(`Added ${toInsert.length} account${toInsert.length > 1 ? 's' : ''}`)
      onClose()
      reset()
      onAdded?.()
    } catch (err) {
      message.error(`Failed to add accounts: ${err.message}`)
    } finally {
      setSubmitting(false)
    }
  }

  const items = [
    {
      key: 'manual',
      label: 'Manually',
      children: (
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          {rows.map((row, i) => (
            <Space key={i} size={8}>
              <Input
                placeholder="Company name"
                value={row.companyName}
                onChange={(e) => updateRow(i, 'companyName', e.target.value)}
              />
              <Input
                placeholder="Company domain"
                value={row.companyDomain}
                onChange={(e) => updateRow(i, 'companyDomain', e.target.value)}
              />
            </Space>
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
      title="Add Account"
      open={open}
      onCancel={handleCancel}
      footer={[
        <Button key="submit" type="primary" loading={submitting} onClick={handleSubmit}>
          Add Accounts
        </Button>,
      ]}
    >
      <Tabs activeKey={activeTab} onChange={setActiveTab} items={items} />
    </Modal>
  )
}

export default AddAccountModal
