import { useEffect, useState } from 'react'
import { Typography, Table, Tag, Tooltip, Space, Avatar, Button } from 'antd'
import {
  CaretRightFilled,
  LoadingOutlined,
  EyeOutlined,
  FileTextOutlined,
  ShareAltOutlined,
  UserAddOutlined,
  ClusterOutlined,
  ArrowUpOutlined,
  ArrowDownOutlined,
} from '@ant-design/icons'
import { pillTagStyle, brandOrange } from './tagStyles.js'
import AskTag from './AskTag.jsx'
import ShareFacilityModal from './ShareFacilityModal.jsx'
import NotesPanel from './NotesPanel.jsx'
import Drawer from './AppDrawer.jsx'
import AddFacilityPanel from './AddFacilityPanel.jsx'
import { listAccounts } from './api/accounts.js'
import { facilitiesDirectory } from './facilitiesDirectory.js'

const { Title, Text } = Typography

const clickableTagStyle = { ...pillTagStyle, cursor: 'pointer' }
const preAssessmentTagStyle = {
  ...clickableTagStyle,
  width: 108,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
}

const ownershipColor = {
  'Added by me': 'blue',
  'Shared with me': 'purple',
  Wishlist: 'gold',
}

function researchRank(status) {
  if (status === 'done') return 0
  if (status === 'running') return 1
  return 2
}

function fitmentRank(fitment) {
  if (fitment === 'Yes') return 0
  if (fitment === 'Maybe') return 1
  if (fitment === 'No') return 2
  return 3
}

function SortToggleIcon({ direction, onClick }) {
  const Icon = direction === 'asc' ? ArrowUpOutlined : ArrowDownOutlined
  return (
    <Icon
      style={{ cursor: 'pointer', marginLeft: 6, color: direction ? brandOrange : undefined }}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
    />
  )
}

function ResearchTag({ status }) {
  if (status === 'done') {
    return (
      <Tag style={preAssessmentTagStyle}>
        <EyeOutlined />
        View
      </Tag>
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
    <Tag style={preAssessmentTagStyle}>
      <CaretRightFilled />
      Request
    </Tag>
  )
}

function RowActions({ accountId }) {
  const [following, setFollowing] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [notesOpen, setNotesOpen] = useState(false)

  return (
    <>
      <Space size={14} style={{ fontSize: 16 }}>
        <Tooltip title="Notes">
          <FileTextOutlined style={{ cursor: 'pointer' }} onClick={() => setNotesOpen(true)} />
        </Tooltip>
        <Tooltip title="Share">
          <ShareAltOutlined style={{ cursor: 'pointer' }} onClick={() => setShareOpen(true)} />
        </Tooltip>
        <Tooltip title="Follow">
          <UserAddOutlined
            style={{ cursor: 'pointer', color: following ? brandOrange : undefined }}
            onClick={() => setFollowing((prev) => !prev)}
          />
        </Tooltip>
      </Space>
      <ShareFacilityModal open={shareOpen} onClose={() => setShareOpen(false)} />
      <Drawer title="Notes" open={notesOpen} onClose={() => setNotesOpen(false)}>
        {notesOpen && accountId && <NotesPanel accountId={accountId} />}
      </Drawer>
    </>
  )
}

function FacilitiesPage({ onOpenFacility }) {
  const [accounts, setAccounts] = useState([])
  const [facilities, setFacilities] = useState(facilitiesDirectory)
  const [addFacilityOpen, setAddFacilityOpen] = useState(false)
  const [groupByAccount, setGroupByAccount] = useState(false)
  const [researchSortDir, setResearchSortDir] = useState(null)
  const [fitmentSortDir, setFitmentSortDir] = useState(null)

  useEffect(() => {
    listAccounts()
      .then(setAccounts)
      .catch((err) => console.error('Failed to load accounts', err))
  }, [])

  const toggleSort = (setDir, resetOtherDir) => {
    resetOtherDir(null)
    setDir((prev) => (prev === 'desc' ? 'asc' : 'desc'))
  }

  let displayedFacilities = facilities
  if (researchSortDir) {
    const sign = researchSortDir === 'asc' ? -1 : 1
    displayedFacilities = [...displayedFacilities].sort(
      (a, b) => sign * (researchRank(a.preAssessmentStatus) - researchRank(b.preAssessmentStatus)),
    )
  }
  if (fitmentSortDir) {
    const sign = fitmentSortDir === 'asc' ? -1 : 1
    displayedFacilities = [...displayedFacilities].sort(
      (a, b) => sign * (fitmentRank(a.fitment) - fitmentRank(b.fitment)),
    )
  }
  if (groupByAccount) {
    displayedFacilities = [...displayedFacilities].sort((a, b) => a.account.name.localeCompare(b.account.name))
  }

  const columns = [
    {
      title: 'Facility',
      dataIndex: 'address',
      key: 'address',
      onCell: (row) => ({
        onClick: () => onOpenFacility?.(row),
        style: { cursor: 'pointer' },
      }),
      render: (address, row) => (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <Text>{address}</Text>
          <Tag color={ownershipColor[row.ownership]}>{row.ownership}</Tag>
        </div>
      ),
    },
    {
      title: (
        <span>
          Account
          <ClusterOutlined
            style={{ cursor: 'pointer', marginLeft: 6, color: groupByAccount ? brandOrange : undefined }}
            onClick={() => setGroupByAccount((prev) => !prev)}
          />
        </span>
      ),
      dataIndex: 'account',
      key: 'account',
      render: (account) => (
        <Space size={8} align="center">
          {account.logo ? (
            <Avatar src={account.logo} shape="square" size={24} />
          ) : (
            <Avatar shape="square" size={24}>
              {account.name.charAt(0)}
            </Avatar>
          )}
          <span>{account.name}</span>
        </Space>
      ),
    },
    {
      title: (
        <span>
          Research
          <SortToggleIcon
            direction={researchSortDir}
            onClick={() => toggleSort(setResearchSortDir, setFitmentSortDir)}
          />
        </span>
      ),
      dataIndex: 'preAssessmentStatus',
      key: 'research',
      render: (status) => <ResearchTag status={status} />,
    },
    {
      title: (
        <span>
          Fitment
          <SortToggleIcon
            direction={fitmentSortDir}
            onClick={() => toggleSort(setFitmentSortDir, setResearchSortDir)}
          />
        </span>
      ),
      dataIndex: 'fitment',
      key: 'fitment',
      render: (fitment) => (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <Text>{fitment || '-'}</Text>
          <AskTag />
        </div>
      ),
    },
    {
      title: 'Actions',
      key: 'actions',
      render: (_, row) => {
        const matchedAccount = accounts.find((a) => a.name === row.account.name)
        return <RowActions accountId={matchedAccount?.id} />
      },
    },
  ]

  return (
    <div>
      <Title level={3} style={{ marginBottom: 4 }}>
        Facilities
      </Title>
      <Text type="secondary" style={{ display: 'block', marginBottom: 24, maxWidth: 720 }}>
        Find all facilities you target at one place. You can research, evaluate fitment for the solutions you offer
        and take actions.
      </Text>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12 }}>
        <Button type="primary" onClick={() => setAddFacilityOpen(true)}>
          + Add Facility
        </Button>
      </div>
      <Table
        className="app-table-bordered"
        columns={columns}
        dataSource={displayedFacilities}
        rowKey="key"
        pagination={false}
        bordered
      />
      <AddFacilityPanel
        open={addFacilityOpen}
        onClose={() => setAddFacilityOpen(false)}
        onSubmit={(newFacility) => setFacilities((prev) => [newFacility, ...prev])}
      />
    </div>
  )
}

export default FacilitiesPage
