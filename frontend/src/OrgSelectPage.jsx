import { useCallback, useEffect, useMemo, useState } from 'react'
import { Typography, Input, Table, Button, Spin, Alert, Popover } from 'antd'
import { DownOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons'
import iconLogo from './assets/automatisor-logo-short.png'
import wordmarkLogo from './assets/automatisor-wordmark.png'
import AddOrgTeamModal from './components/AddOrgTeamModal.jsx'
import SignupRequestsPage from './SignupRequestsPage.jsx'
import { listOrgsForSuperAdmin, listTeamsForOrg } from './api/workspace.js'
import { setSelectedWorkspace } from './lib/workspaceContext.js'
import { clearTeamIdCache } from './lib/teamId.js'
import { capture } from './lib/analytics.js'

const { Title, Text } = Typography

function teamMembersLabel(members) {
  return members?.length ? members.join(', ') : 'No members'
}

const teamPickerTableColumns = [
  {
    title: 'Team',
    dataIndex: 'name',
    width: 140,
    ellipsis: true,
    render: (name) => name || '(unnamed team)',
  },
  {
    title: 'Members',
    key: 'members',
    render: (_, row) => (
      <span className="org-team-picker__members">{teamMembersLabel(row.members)}</span>
    ),
  },
]

function OrgTeamPicker({ teams, loading, value, onChange, onOpen }) {
  const [open, setOpen] = useState(false)
  const selectedTeam = teams.find((team) => team.team_id === value)
  const triggerLabel =
    loading && !teams.length ? 'Loading teams…' : selectedTeam?.name || 'Choose team'

  const handleOpenChange = (nextOpen) => {
    setOpen(nextOpen)
    if (nextOpen) onOpen?.()
  }

  const panel = (
    <div className="org-team-picker__panel">
      {loading && !teams.length ? (
        <div className="org-team-picker__state">
          <Spin size="small" />
        </div>
      ) : teams.length === 0 ? (
        <div className="org-team-picker__state">No teams</div>
      ) : (
        <Table
          className="org-team-picker__table"
          size="small"
          pagination={false}
          showHeader
          columns={teamPickerTableColumns}
          dataSource={teams}
          rowKey="team_id"
          scroll={{ y: 280 }}
          onRow={(record) => ({
            onClick: () => {
              onChange(record.team_id)
              setOpen(false)
            },
          })}
          rowClassName={(record) =>
            record.team_id === value ? 'org-team-picker__row--selected' : ''
          }
        />
      )}
    </div>
  )

  return (
    <Popover
      content={panel}
      trigger="click"
      open={open}
      onOpenChange={handleOpenChange}
      placement="bottomLeft"
      arrow={false}
      overlayClassName="org-team-picker-popover"
    >
      <button
        type="button"
        className={`org-team-picker__trigger${open ? ' org-team-picker__trigger--open' : ''}`}
        disabled={loading && !teams.length}
      >
        <span
          className={
            selectedTeam?.name
              ? 'org-team-picker__trigger-label'
              : 'org-team-picker__trigger-label org-team-picker__trigger-label--placeholder'
          }
        >
          {triggerLabel}
        </span>
        <DownOutlined className="org-team-picker__trigger-icon" />
      </button>
    </Popover>
  )
}

function OrgSelectPage({ onSelected }) {
  const [orgs, setOrgs] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [query, setQuery] = useState('')
  const [teamsByOrgId, setTeamsByOrgId] = useState({})
  const [teamsLoadingOrgId, setTeamsLoadingOrgId] = useState(null)
  const [selectedTeamByOrgId, setSelectedTeamByOrgId] = useState({})
  const [selectingKey, setSelectingKey] = useState(null)
  const [addModalOpen, setAddModalOpen] = useState(false)
  const [showUsers, setShowUsers] = useState(false)

  const reloadOrgs = useCallback(async () => {
    const rows = await listOrgsForSuperAdmin()
    setOrgs(rows)
    return rows
  }, [])

  useEffect(() => {
    let cancelled = false
    reloadOrgs()
      .catch((err) => {
        if (!cancelled) setError(err.message || 'Failed to load organizations')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [reloadOrgs])

  const filteredOrgs = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return orgs
    return orgs.filter((org) => {
      const name = String(org.company_name || '').toLowerCase()
      const domain = String(org.company_domain || '').toLowerCase()
      return name.includes(q) || domain.includes(q)
    })
  }, [orgs, query])

  const loadTeamsForOrg = useCallback(
    async (orgId, { force = false } = {}) => {
      if (!orgId) return []
      if (!force && teamsByOrgId[orgId]) return teamsByOrgId[orgId]
      setTeamsLoadingOrgId(orgId)
      setError(null)
      try {
        const rows = await listTeamsForOrg(orgId)
        setTeamsByOrgId((prev) => ({ ...prev, [orgId]: rows }))
        setSelectedTeamByOrgId((prev) => {
          if (prev[orgId] || !rows.length) return prev
          return { ...prev, [orgId]: rows[0].team_id }
        })
        return rows
      } catch (err) {
        setError(err.message || 'Failed to load teams')
        return []
      } finally {
        setTeamsLoadingOrgId((current) => (current === orgId ? null : current))
      }
    },
    [teamsByOrgId],
  )

  const handleProvisionSuccess = async (result) => {
    const orgId = result?.org_id
    const teamId = result?.team_id
    try {
      await reloadOrgs()
      if (orgId) {
        setTeamsByOrgId((prev) => {
          const next = { ...prev }
          delete next[orgId]
          return next
        })
        await loadTeamsForOrg(orgId, { force: true })
        if (teamId) {
          setSelectedTeamByOrgId((prev) => ({ ...prev, [orgId]: teamId }))
        }
      }
    } catch (err) {
      setError(err.message || 'Workspace created but the list failed to refresh')
    }
  }

  const handleSelectWorkspace = async (org) => {
    const orgId = org.org_id
    setSelectingKey(orgId)
    setError(null)
    try {
      let teams = teamsByOrgId[orgId]
      if (!teams) teams = await loadTeamsForOrg(orgId)
      const teamId = selectedTeamByOrgId[orgId] || teams?.[0]?.team_id
      if (!teamId) {
        setError('No teams found for this organization.')
        return
      }
      const team = teams.find((row) => row.team_id === teamId) || teams[0]
      setSelectedWorkspace({
        orgId,
        teamId: team.team_id,
        orgName: org.company_name,
        teamName: team.name,
      })
      clearTeamIdCache()
      capture('workspace selected', { org_id: orgId, team_id: team.team_id })
      onSelected?.()
    } catch (err) {
      setError(err.message || 'Failed to select team')
    } finally {
      setSelectingKey(null)
    }
  }

  const columns = [
    {
      title: 'Organization',
      key: 'company_name',
      render: (_, row) => {
        const name = row.company_name || '(unnamed org)'
        const domain = String(row.company_domain || '').trim()
        return (
          <div className="org-select-page__org">
            <span className="org-select-page__org-name">{name}</span>
            {domain ? <span className="org-select-page__org-domain">{domain}</span> : null}
          </div>
        )
      },
    },
    {
      title: 'Team',
      key: 'team',
      width: '42%',
      ellipsis: true,
      render: (_, row) => {
        const orgId = row.org_id
        const teams = teamsByOrgId[orgId] || []
        const loadingTeams = teamsLoadingOrgId === orgId
        return (
          <OrgTeamPicker
            teams={teams}
            loading={loadingTeams}
            value={selectedTeamByOrgId[orgId]}
            onOpen={() => void loadTeamsForOrg(orgId)}
            onChange={(teamId) => {
              setSelectedTeamByOrgId((prev) => ({ ...prev, [orgId]: teamId }))
            }}
          />
        )
      },
    },
    {
      title: '',
      key: 'action',
      width: 128,
      align: 'right',
      render: (_, row) => (
        <Button
          type="primary"
          className="org-select-page__select-btn"
          loading={selectingKey === row.org_id}
          disabled={!!selectingKey && selectingKey !== row.org_id}
          onClick={() => handleSelectWorkspace(row)}
        >
          Select
        </Button>
      ),
    },
  ]

  return (
    <div className="org-select-page">
      <div className="org-select-page__card">
        <header className="org-select-page__header">
          <div className="org-select-page__brand">
            <img src={iconLogo} alt="Automatisor" className="org-select-page__brand-icon" />
            <img src={wordmarkLogo} alt="automatisor" className="org-select-page__brand-wordmark" />
          </div>
          <Title level={3} className="org-select-page__title">
            {showUsers ? 'Users' : 'Select organization'}
          </Title>
          <Text type="secondary" className="org-select-page__subtitle">
            {showUsers
              ? 'Approve people who have signed up. Verified accounts get an access-ready email. Others get a link to set a password.'
              : 'Pick a team for the workspace you want to open, then click Select. You can switch later from Profile.'}
          </Text>
        </header>

        <div className="org-select-page__body">
          <div className="org-select-page__toolbar">
            {showUsers ? (
              <Button size="large" className="org-select-page__add-btn" onClick={() => setShowUsers(false)}>
                Back to organizations
              </Button>
            ) : (
              <>
                <Input
                  size="large"
                  className="org-select-page__search"
                  prefix={<SearchOutlined className="org-select-page__search-icon" />}
                  placeholder="Search by company name or domain"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  allowClear
                />
                <Button
                  size="large"
                  className="org-select-page__add-btn"
                  onClick={() => setShowUsers(true)}
                >
                  Users
                </Button>
                <Button
                  type="default"
                  size="large"
                  icon={<PlusOutlined />}
                  className="org-select-page__add-btn"
                  onClick={() => setAddModalOpen(true)}
                >
                  Add organization
                </Button>
              </>
            )}
          </div>
          <AddOrgTeamModal
            open={addModalOpen}
            onClose={() => setAddModalOpen(false)}
            onSuccess={handleProvisionSuccess}
          />
          {error && <Alert type="error" showIcon title={error} style={{ marginBottom: 16 }} />}
          {showUsers ? (
            <SignupRequestsPage isActive={showUsers} embedded />
          ) : loading ? (
            <div className="org-select-page__loading">
              <Spin />
            </div>
          ) : (
            <Table
              className="app-table-bordered org-select-page__table"
              columns={columns}
              dataSource={filteredOrgs}
              rowKey="org_id"
              pagination={{ pageSize: 10, showSizeChanger: false }}
              bordered
              tableLayout="fixed"
              locale={{
                emptyText: query ? 'No organizations match your search.' : 'No organizations found.',
              }}
            />
          )}
        </div>
      </div>
    </div>
  )
}

export default OrgSelectPage
