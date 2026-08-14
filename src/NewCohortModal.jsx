import { useState } from 'react'
import { Modal, Steps, Input, Button, Typography, Table, Space, Avatar, Tag, Progress, Alert, ConfigProvider } from 'antd'
import { CloseOutlined } from '@ant-design/icons'
import { primaryTagStyle, circleTagStyle, brandOrange, borderGray } from './tagStyles.js'
import { accountsDirectory } from './accountsDirectory.js'

const MODAL_WIDTH = 900
const MODAL_BODY_MAX_HEIGHT = 560

const { Text } = Typography
const { TextArea } = Input

function EmptyCell() {
  return <span>-</span>
}

function SignalTags({ tags }) {
  if (!tags?.length) return <EmptyCell />
  const visible = tags.slice(0, 2)
  const overflow = tags.length - visible.length
  return (
    <Space orientation="vertical" size={6} style={{ alignItems: 'flex-start', width: '100%' }}>
      {visible.map((tag, i) => (
        <Tag
          key={`${i}-${tag}`}
          style={{
            ...primaryTagStyle,
            whiteSpace: 'normal',
            wordBreak: 'break-word',
            maxWidth: '100%',
            margin: 0,
            fontWeight: 400,
          }}
        >
          {tag}
        </Tag>
      ))}
      {overflow > 0 && <Tag style={circleTagStyle}>+{overflow}</Tag>}
    </Space>
  )
}

function facilitiesLabel(row) {
  if (row.facilitiesState === 'found') return `${row.facilitiesCount ?? 3} found`
  if (row.facilitiesState === 'finding') return 'Finding'
  return 'Find'
}

const accountColumns = [
  {
    title: 'Account',
    dataIndex: 'name',
    key: 'account',
    width: 180,
    render: (name, row) => (
      <Space size={8} align="center" style={{ whiteSpace: 'nowrap' }}>
        {row.logo ? (
          <Avatar src={row.logo} shape="square" size={24} />
        ) : (
          <Avatar shape="square" size={24}>
            {name.charAt(0)}
          </Avatar>
        )}
        <span>{name}</span>
      </Space>
    ),
  },
  {
    title: 'Facilities',
    key: 'facilities',
    width: 90,
    render: (_, row) => facilitiesLabel(row),
  },
  {
    title: 'Account level Signals',
    dataIndex: 'accountLevelSignals',
    key: 'accountLevelSignals',
    width: 260,
    render: (tags) => <SignalTags tags={tags} />,
  },
  {
    title: 'ICP-Fit',
    dataIndex: 'icpFit',
    key: 'icpFit',
    width: 130,
    render: (icpFit) => (
      <Space size={8} align="center" style={{ whiteSpace: 'nowrap' }}>
        <Progress percent={icpFit} steps={5} strokeColor={brandOrange} showInfo={false} style={{ width: 70 }} />
        <Text>{icpFit}%</Text>
      </Space>
    ),
  },
  { title: 'People', dataIndex: 'people', key: 'people', width: 90 },
]

function NewCohortModal({ open, onClose, onCreate }) {
  const [step, setStep] = useState(0)
  const [name, setName] = useState('')
  const [selectedKeys, setSelectedKeys] = useState([])

  const reset = () => {
    setStep(0)
    setName('')
    setSelectedKeys([])
  }

  const handleClose = () => {
    onClose()
    reset()
  }

  const selectedAccounts = accountsDirectory.filter((account) => selectedKeys.includes(account.key))

  const removeAccount = (key) => setSelectedKeys((prev) => prev.filter((k) => k !== key))

  const handleCreate = () => {
    onCreate({ name, accounts: selectedAccounts })
    handleClose()
  }

  return (
    <Modal
      title="New Cohort"
      open={open}
      onCancel={handleClose}
      footer={null}
      width={MODAL_WIDTH}
      destroyOnHidden
      styles={{ body: { maxHeight: MODAL_BODY_MAX_HEIGHT, overflowY: 'auto' } }}
    >
      <ConfigProvider theme={{ components: { Steps: { colorPrimary: brandOrange } } }}>
        <Steps
          current={step}
          items={[{ title: 'Name the Cohort' }, { title: 'Select Accounts' }, { title: 'Review' }]}
          style={{ marginBottom: 32 }}
        />
      </ConfigProvider>

      {step === 0 && (
        <div>
          <Text strong style={{ display: 'block', marginBottom: 8 }}>
            Name
          </Text>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Modex 2026 Target list"
            style={{ marginBottom: 24 }}
          />
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button type="primary" disabled={!name.trim()} onClick={() => setStep(1)}>
              Select Accounts
            </Button>
          </div>
        </div>
      )}

      {step === 1 && (
        <div>
          <Alert type="info" showIcon title={`Select accounts for Cohort: ${name}`} style={{ marginBottom: 16 }} />
          <Table
            className="app-table-bordered"
            size="middle"
            tableLayout="fixed"
            columns={accountColumns}
            dataSource={accountsDirectory}
            rowKey="key"
            rowSelection={{ selectedRowKeys: selectedKeys, onChange: setSelectedKeys }}
            pagination={false}
            bordered
            scroll={{ y: 320 }}
          />
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
            <Button type="primary" onClick={() => setStep(2)}>
              Select Accounts
            </Button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div>
          <Text strong style={{ display: 'block', marginBottom: 8 }}>
            Name
          </Text>
          <TextArea
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoSize={{ minRows: 2, maxRows: 4 }}
            style={{ marginBottom: 24 }}
          />
          <Text strong style={{ display: 'block', marginBottom: 8 }}>
            Accounts
          </Text>
          <Space orientation="vertical" size={10} style={{ width: '100%', marginBottom: 24 }}>
            {selectedAccounts.map((account) => (
              <div
                key={account.key}
                style={{
                  border: `1px solid ${borderGray}`,
                  borderRadius: 8,
                  padding: 12,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <Space size={10} align="center">
                  {account.logo ? (
                    <Avatar src={account.logo} shape="square" size={24} />
                  ) : (
                    <Avatar shape="square" size={24}>
                      {account.name.charAt(0)}
                    </Avatar>
                  )}
                  <Text>{account.name}</Text>
                </Space>
                <CloseOutlined style={{ cursor: 'pointer' }} onClick={() => removeAccount(account.key)} />
              </div>
            ))}
          </Space>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button type="primary" onClick={handleCreate}>
              Create Cohort
            </Button>
          </div>
        </div>
      )}
    </Modal>
  )
}

export default NewCohortModal
