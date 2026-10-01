import { useEffect, useMemo, useState } from 'react'
import { Typography, Input, Table, Button, Spin, Alert, Space } from 'antd'
import { SearchOutlined } from '@ant-design/icons'
import iconLogo from './assets/automatisor-logo-short.png'
import wordmarkLogo from './assets/automatisor-wordmark.png'
import { borderGray } from './tagStyles.js'
import { listOrgsForSuperAdmin, listTeamsForOrg } from './api/workspace.js'
import { setSelectedWorkspace } from './lib/workspaceContext.js'
import { clearTeamIdCache } from './lib/teamId.js'
import { capture } from './lib/analytics.js'

const { Title, Text } = Typography

function OrgSelectPage({ onSelected }) {
  const [orgs, setOrgs] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [query, setQuery] = useState('')
  const [selectedOrg, setSelectedOrg] = useState(null)
  const [teams, setTeams] = useState([])
  const [teamsLoading, setTeamsLoading] = useState(false)
  const [selectingTeamId, setSelectingTeamId] = useState(null)

  useEffect(() => {
    let cancelled = false
    listOrgsForSuperAdmin()
      .then((rows) => {
        if (!cancelled) setOrgs(rows)
      })
      .catch((err) => {
        if (!cancelled) setError(err.message || 'Failed to load organizations')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const filteredOrgs = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return orgs
    return orgs.filter((org) => {
      const name = String(org.company_name || '').toLowerCase()
      const domain = String(org.company_domain || '').toLowerCase()
      return name.includes(q) || domain.includes(q)
    })
  }, [orgs, query])

  useEffect(() => {
    if (!selectedOrg?.org_id) return undefined
    let cancelled = false
    setTeamsLoading(true)
    setError(null)
    listTeamsForOrg(selectedOrg.org_id)
      .then((rows) => {
        if (!cancelled) setTeams(rows)
      })
      .catch((err) => {
        if (!cancelled) setError(err.message || 'Failed to load teams')
      })
      .finally(() => {
        if (!cancelled) setTeamsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [selectedOrg])

  const handleSelectTeam = async (team) => {
    setSelectingTeamId(team.team_id)
    setError(null)
    try {
      setSelectedWorkspace({
        orgId: selectedOrg.org_id,
        teamId: team.team_id,
        orgName: selectedOrg.company_name,
        teamName: team.name,
      })
      clearTeamIdCache()
      capture('workspace selected', { org_id: selectedOrg.org_id, team_id: team.team_id })
      onSelected?.()
    } catch (err) {
      setError(err.message || 'Failed to select team')
    } finally {
      setSelectingTeamId(null)
    }
  }

  const columns = [
    {
      title: 'Organization',
      dataIndex: 'company_name',
      key: 'company_name',
      render: (name) => name || '(unnamed org)',
    },
    {
      title: 'Domain',
      dataIndex: 'company_domain',
      key: 'company_domain',
      render: (domain) => domain || '—',
    },
    {
      title: '',
      key: 'action',
      width: 120,
      render: (_, row) => (
        <Button
          type="primary"
          size="small"
          onClick={() => {
            setTeams([])
            setTeamsLoading(true)
            setError(null)
            setSelectedOrg(row)
          }}
        >
          Select
        </Button>
      ),
    },
  ]

  const teamColumns = [
    {
      title: 'Team',
      dataIndex: 'name',
      key: 'name',
      render: (name) => name || '(unnamed team)',
    },
    {
      title: 'Created by',
      dataIndex: 'created_by',
      key: 'created_by',
      render: (name) => name || '—',
    },
    {
      title: '',
      key: 'action',
      width: 120,
      render: (_, row) => (
        <Button
          type="primary"
          size="small"
          loading={selectingTeamId === row.team_id}
          disabled={!!selectingTeamId && selectingTeamId !== row.team_id}
          onClick={() => handleSelectTeam(row)}
        >
          Select
        </Button>
      ),
    },
  ]

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: '#FAFAF8',
        padding: 24,
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 720,
          background: '#fff',
          border: `1px solid ${borderGray}`,
          borderRadius: 16,
          padding: '36px 32px',
          boxShadow: '0 4px 24px rgba(0, 0, 0, 0.06)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 24 }}>
          <img src={iconLogo} alt="Automatisor" style={{ height: 28 }} />
          <img src={wordmarkLogo} alt="automatisor" style={{ height: 18 }} />
        </div>

        <Title level={4} style={{ marginBottom: 4 }}>
          {selectedOrg ? selectedOrg.company_name || '(unnamed org)' : 'Select organization'}
        </Title>
        <Text type="secondary" style={{ display: 'block', marginBottom: 20 }}>
          {selectedOrg
            ? 'Choose which team to open. You can switch later from Profile.'
            : 'Choose an organization, then the team to open. You can switch later from Profile.'}
        </Text>

        <Space orientation="vertical" size={16} style={{ width: '100%' }}>
          {selectedOrg ? (
            <Button
              type="link"
              onClick={() => {
                setSelectedOrg(null)
                setTeams([])
                setTeamsLoading(false)
                setError(null)
              }}
              style={{ paddingLeft: 0 }}
            >
              All organizations
            </Button>
          ) : (
            <Input
              size="large"
              prefix={<SearchOutlined style={{ color: 'rgba(0,0,0,0.35)' }} />}
              placeholder="Search by company name or domain"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              allowClear
            />
          )}
          {error && <Alert type="error" showIcon title={error} />}
          {loading || teamsLoading ? (
            <div style={{ display: 'flex', justifyContent: 'center', padding: 32 }}>
              <Spin />
            </div>
          ) : selectedOrg ? (
            <Table
              className="app-table-bordered"
              columns={teamColumns}
              dataSource={teams}
              rowKey="team_id"
              pagination={{ pageSize: 10, showSizeChanger: false }}
              bordered
              locale={{ emptyText: 'No teams found for this organization.' }}
            />
          ) : (
            <Table
              className="app-table-bordered"
              columns={columns}
              dataSource={filteredOrgs}
              rowKey="org_id"
              pagination={{ pageSize: 10, showSizeChanger: false }}
              bordered
              locale={{ emptyText: query ? 'No organizations match your search.' : 'No organizations found.' }}
            />
          )}
        </Space>
      </div>
    </div>
  )
}

export default OrgSelectPage
