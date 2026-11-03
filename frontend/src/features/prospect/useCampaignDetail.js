import { useEffect, useRef, useState } from 'react'
import { getProject } from '../../api/projects.js'
import {
  getCohortHeaderContext,
  indexCampaignsByAccountId,
  listCampaignsForProject,
  summarizeCohortCampaigns,
} from '../../api/campaigns.js'
import {
  campaignsByAccountRevision,
  isAnyCampaignJobBusy,
  mergeCampaignMetadata,
} from '../../lib/campaignBuilderState.js'
import {
  getCampaignBuilderSnapshot,
  reconcileAllCampaignBuilderStates,
  setCampaignBuilderSnapshot,
  subscribeCampaignBuilder,
} from '../../services/campaignBuilder.js'

export function useCampaignDetail(projectId, refreshToken = 0) {
  const [cohort, setCohort] = useState(null)
  const [campaignSummary, setCampaignSummary] = useState(null)
  const [headerContext, setHeaderContext] = useState(null)
  const [campaignsByAccountId, setCampaignsByAccountId] = useState({})
  const [loading, setLoading] = useState(false)
  const [missing, setMissing] = useState(false)
  const pollRevisionRef = useRef('')

  useEffect(() => {
    if (!projectId) {
      setCohort(null)
      setCampaignSummary(null)
      setHeaderContext(null)
      setCampaignsByAccountId({})
      setMissing(false)
      return undefined
    }
    let cancelled = false
    setLoading(true)
    setMissing(false)
    getProject(projectId)
      .then(async (project) => {
        if (cancelled) return null
        if (!project) {
          setCohort(null)
          setHeaderContext(null)
          setCampaignsByAccountId({})
          setCampaignSummary(null)
          setMissing(true)
          return null
        }
        const ctx = await getCohortHeaderContext(projectId)
        if (cancelled) return null
        setMissing(false)
        setCohort(project)
        setHeaderContext(ctx)
        await reconcileAllCampaignBuilderStates(projectId)
        const campaigns = await listCampaignsForProject(projectId)
        if (cancelled) return
        for (const row of campaigns) {
          const accountId = mergeCampaignMetadata(row.metadata, {}).builder.contextAccountId
          if (accountId) setCampaignBuilderSnapshot(projectId, accountId, row, { silent: true })
        }
        const byAccount = indexCampaignsByAccountId(campaigns)
        pollRevisionRef.current = campaignsByAccountRevision(byAccount)
        setCampaignsByAccountId(byAccount)
        setCampaignSummary(
          summarizeCohortCampaigns(campaigns, {
            projectName: project?.name,
            cohortContext: ctx,
          }),
        )
      })
      .catch((err) => {
        console.error('Failed to load campaign detail', err)
        if (!cancelled) {
          setCohort(null)
          setCampaignSummary(null)
          setCampaignsByAccountId({})
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [projectId, refreshToken])

  useEffect(() => {
    if (!projectId) return undefined
    const unsub = subscribeCampaignBuilder(() => {
      setCampaignsByAccountId((prev) => {
        const next = { ...prev }
        let changed = false
        for (const id of Object.keys(prev)) {
          const snap = getCampaignBuilderSnapshot(projectId, id)
          if (snap && snap !== prev[id]) {
            next[id] = snap
            changed = true
          }
        }
        if (changed) {
          setCampaignSummary(
            summarizeCohortCampaigns(Object.values(next), {
              projectName: cohort?.name,
              cohortContext: headerContext,
            }),
          )
        }
        return changed ? next : prev
      })
    })
    return unsub
  }, [projectId, cohort?.name, headerContext])

  const anyCampaignBusy = isAnyCampaignJobBusy(Object.values(campaignsByAccountId))
  useEffect(() => {
    if (!projectId || !anyCampaignBusy) return undefined
    let cancelled = false
    let pollInFlight = null
    const refreshFromServer = async () => {
      if (pollInFlight) return pollInFlight
      pollInFlight = (async () => {
        const campaigns = await listCampaignsForProject(projectId)
        if (cancelled) return campaigns
        const byAccount = indexCampaignsByAccountId(campaigns)
        const nextRevision = campaignsByAccountRevision(byAccount)
        if (pollRevisionRef.current !== nextRevision) {
          pollRevisionRef.current = nextRevision
          setCampaignsByAccountId(byAccount)
          setCampaignSummary(
            summarizeCohortCampaigns(campaigns, {
              projectName: cohort?.name,
              cohortContext: headerContext,
            }),
          )
          for (const [accountId, row] of Object.entries(byAccount)) {
            setCampaignBuilderSnapshot(projectId, accountId, row, { silent: true })
          }
        }
        return campaigns
      })().finally(() => {
        pollInFlight = null
      })
      return pollInFlight
    }
    refreshFromServer().catch((err) => console.error('Failed to poll campaign builder', err))
    const intervalId = window.setInterval(() => {
      refreshFromServer().catch((err) => console.error('Failed to poll campaign builder', err))
    }, 5000)
    return () => {
      cancelled = true
      window.clearInterval(intervalId)
    }
  }, [projectId, cohort?.name, anyCampaignBusy, headerContext])

  const handleCampaignAccountChange = (accountId, campaign) => {
    if (!projectId || !accountId || !campaign) return
    setCampaignBuilderSnapshot(projectId, accountId, campaign)
    setCampaignsByAccountId((prev) => {
      const next = { ...prev, [String(accountId)]: campaign }
      setCampaignSummary(
        summarizeCohortCampaigns(Object.values(next), {
          projectName: cohort?.name,
          cohortContext: headerContext,
        }),
      )
      return next
    })
  }

  const handleCohortUpdated = ({ name, latestUpdate, status }) => {
    if (status) {
      setCohort((prev) => (prev ? { ...prev, status } : prev))
      setCampaignSummary((prev) =>
        prev ? { ...prev, status, latestUpdate: latestUpdate || prev.latestUpdate } : prev,
      )
    }
    if (name) {
      setCohort((prev) => (prev ? { ...prev, name } : prev))
      setHeaderContext((prev) =>
        prev
          ? {
              ...prev,
              projectName: name,
              latestUpdate: latestUpdate || prev.latestUpdate,
            }
          : prev,
      )
      setCampaignSummary((prev) =>
        prev ? { ...prev, name, latestUpdate: latestUpdate || prev.latestUpdate } : prev,
      )
    }
  }

  return {
    loading,
    missing,
    cohort,
    campaignSummary,
    headerContext,
    campaignsByAccountId,
    anyCampaignBusy,
    handleCampaignAccountChange,
    handleCohortUpdated,
  }
}
