import { useSyncExternalStore } from 'react'

import {

  getCampaignBuilderSnapshot,

  subscribeCampaignBuilder,

} from '../services/campaignBuilder.js'



export function useCampaignBuilder(projectId, accountId) {

  return useSyncExternalStore(

    subscribeCampaignBuilder,

    () => (projectId && accountId ? getCampaignBuilderSnapshot(projectId, accountId) : null),

    () => null,

  )

}


