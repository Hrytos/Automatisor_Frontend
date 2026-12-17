import { useCallback, useEffect, useState } from 'react'
import { message } from 'antd'
import {
  disconnectHubspot,
  getHubspotStatus,
  startHubspotConnect,
} from '../api/hubspot.js'
import { isActiveWorkspaceMember } from '../lib/teamMembership.js'

export function useHubspotConnection() {
  const [connection, setConnection] = useState(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [syncOpen, setSyncOpen] = useState(false)
  const [foreignWorkspace, setForeignWorkspace] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const member = await isActiveWorkspaceMember()
      setForeignWorkspace(!member)
      if (!member) {
        setConnection(null)
        return
      }
      const data = await getHubspotStatus()
      setConnection(data?.connection || null)
    } catch (error) {
      message.error(error.message || 'Could not load HubSpot')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const connect = async () => {
    setBusy('connect')
    try {
      const result = await startHubspotConnect()
      if (result?.url) window.location.assign(result.url)
    } catch (error) {
      message.error(error.message || 'Could not start the HubSpot connection')
      setBusy('')
    }
  }

  const disconnect = async () => {
    setBusy('disconnect')
    try {
      await disconnectHubspot()
      message.success('HubSpot disconnected. Syncing is paused.')
      await load()
    } catch (error) {
      message.error(error.message || 'Could not disconnect HubSpot')
    } finally {
      setBusy('')
    }
  }

  const openSync = () => setSyncOpen(true)
  const closeSync = () => setSyncOpen(false)

  return { connection, loading, busy, foreignWorkspace, load, connect, disconnect, syncOpen, openSync, closeSync }
}
