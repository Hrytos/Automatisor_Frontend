import { useRef, useState, useEffect } from 'react'
import { Breadcrumb, Spin } from 'antd'
import { useNavigate } from 'react-router-dom'
import AccountsTable from '../../AccountsTable.jsx'
import { PATH } from '../../appRoutes.js'
import {
  getCampaignPersonalisationLevel,
  hasAnyFailedCampaign,
  isAnyCampaignJobBusy,
  mergeCampaignMetadata,
} from '../../lib/campaignBuilderState.js'
import { ExclamationCircleOutlined, LoadingOutlined } from '@ant-design/icons'
import { brandNavy } from '../../tagStyles.js'
import CampaignHeader from './CampaignHeader.jsx'
import { CampaignCreateButton, CampaignSecondaryToolbar } from './CampaignAccountActions.jsx'
import { useCampaignDetail } from './useCampaignDetail.js'
import { listProjectAccounts } from '../../api/portfolio.js'

function CampaignDetailPage({
  projectId,
  refreshToken = 0,
  accountsRefreshToken = 0,
  onAccountsRefresh,
  onOpenFacilityResearch,
  isActive = true,
  onCohortArchived,
}) {
  const navigate = useNavigate()
  const tableRef = useRef(null)
  const [selectedAccount, setSelectedAccount] = useState(null)
  const [selectedStage, setSelectedStage] = useState(null)

  const {
    loading,
    missing,
    cohort,
    campaignSummary,
    campaignsByAccountId,
    handleCampaignAccountChange,
    handleCohortUpdated,
  } = useCampaignDetail(projectId, refreshToken)

  const selectedCampaign = selectedAccount
    ? campaignsByAccountId[String(selectedAccount.id)] || null
    : null

  useEffect(() => {
    if (!selectedAccount?.id || !tableRef.current?.getStage) return
    setSelectedStage(tableRef.current.getStage(selectedAccount.id))
    const interval = window.setInterval(() => {
      if (tableRef.current?.getStage) {
        setSelectedStage(tableRef.current.getStage(selectedAccount.id))
      }
    }, 500)
    return () => window.clearInterval(interval)
  }, [selectedAccount?.id, accountsRefreshToken])

  useEffect(() => {
    if (!selectedAccount?.id || !tableRef.current?.getAccountRow) return
    const fresh = tableRef.current.getAccountRow(selectedAccount.id)
    if (fresh) setSelectedAccount(fresh)
  }, [selectedAccount?.id, accountsRefreshToken, refreshToken])

  useEffect(() => {
    if (!missing) return
    navigate(PATH.prospect, { replace: true })
  }, [missing, navigate])

  useEffect(() => {
    if (!projectId) return undefined
    let cancelled = false
    listProjectAccounts(projectId)
      .then((rows) => {
        if (cancelled || !rows?.length) return
        setSelectedAccount((prev) => {
          if (prev?.id && rows.some((row) => row.id === prev.id)) {
            return rows.find((row) => row.id === prev.id) || prev
          }
          if (rows.length === 1) return rows[0]
          return prev
        })
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [projectId, accountsRefreshToken])

  const busy = isAnyCampaignJobBusy(Object.values(campaignsByAccountId))
  const failed = hasAnyFailedCampaign(Object.values(campaignsByAccountId))

  return (
    <div className="prospect-campaign-detail">
      {cohort && (
        <Breadcrumb
          className="prospect-campaign-detail__breadcrumb"
          items={[
            { title: <a onClick={() => navigate(PATH.prospect)}>Prospect</a> },
            { title: cohort.name },
          ]}
        />
      )}
      {busy ? (
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            marginBottom: 12,
            color: brandNavy,
            fontWeight: 600,
            fontSize: 14,
          }}
        >
          <LoadingOutlined spin style={{ fontSize: 15, color: brandNavy }} />
          <span>Campaign creation in progress — messaging or sequences are being generated.</span>
        </div>
      ) : null}
      {failed ? (
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            marginBottom: 12,
            color: '#cf1322',
            fontWeight: 600,
            fontSize: 14,
          }}
        >
          <ExclamationCircleOutlined style={{ fontSize: 15 }} />
          <span>
            {mergeCampaignMetadata(campaignSummary?.metadata, {}).builder.error ||
              'Campaign needs attention — open Edit to retry.'}
          </span>
        </div>
      ) : null}
      {loading ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}>
          <Spin />
        </div>
      ) : (
        <>
          <div className="prospect-campaign-detail__header">
            <CampaignHeader
              campaign={campaignSummary}
              projectId={projectId}
              cohortStatus={cohort?.status}
              syncedToIcp={Boolean(cohort?.icpId)}
              personalisationLevel={
                selectedCampaign
                  ? getCampaignPersonalisationLevel(selectedCampaign)
                  : campaignSummary?.personalisationLevel
              }
              onAccountAdded={onAccountsRefresh}
              accountsRefreshToken={accountsRefreshToken}
              secondaryActions={
                <CampaignSecondaryToolbar
                  account={selectedAccount}
                  projectId={projectId}
                  cohortStatus={cohort?.status}
                  campaign={selectedCampaign}
                  stage={selectedStage}
                  tableRef={tableRef}
                  onCampaignChange={handleCampaignAccountChange}
                  onCohortArchived={onCohortArchived}
                />
              }
              primaryAction={
                <CampaignCreateButton
                  account={selectedAccount}
                  projectId={projectId}
                  cohortStatus={cohort?.status}
                  campaign={selectedCampaign}
                  stage={selectedStage}
                  tableRef={tableRef}
                  onCampaignChange={handleCampaignAccountChange}
                />
              }
            />
          </div>
          <AccountsTable
            ref={tableRef}
            refreshToken={accountsRefreshToken}
            projectId={projectId}
            cohortStatus={cohort?.status}
            campaignsByAccountId={campaignsByAccountId}
            onCampaignChange={handleCampaignAccountChange}
            onOpenFacilityResearch={onOpenFacilityResearch}
            isActive={isActive}
            hideRowActions
            selectedAccountId={selectedAccount?.id}
            onSelectedAccountChange={setSelectedAccount}
          />
        </>
      )}
    </div>
  )
}

export default CampaignDetailPage
