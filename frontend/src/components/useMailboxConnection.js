import { useCallback, useEffect, useState } from 'react'
import { message } from 'antd'
import { disconnectMailbox, getMailboxStatus, startMailboxConnect } from '../api/mailbox.js'
import { isActiveWorkspaceMember } from '../lib/teamMembership.js'
import { isProviderComingSoon } from '../constants/integrations.js'

export function useMailboxConnection() {
  const [mailbox, setMailbox] = useState(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [foreignWorkspace, setForeignWorkspace] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const member = await isActiveWorkspaceMember()
      setForeignWorkspace(!member)
      if (!member) {
        setMailbox(null)
        return
      }
      const row = await getMailboxStatus()
      setMailbox(row)
    } catch (error) {
      message.error(error.message || 'Could not load mailbox')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const openConnectPopup = useCallback(
    (url) => {
      const features = 'popup=yes,width=520,height=720,resizable=yes,scrollbars=yes'
      const popup = window.open(url, 'nylas-mailbox-connect', features)
      if (!popup) {
        window.location.assign(url)
        return
      }

      const cleanup = (timer) => {
        window.removeEventListener('message', onMessage)
        if (timer) clearInterval(timer)
      }

      const onMessage = (event) => {
        if (event.origin !== window.location.origin) return
        if (event.data?.type === 'nylas-mailbox-connected') {
          message.success('Mailbox connected')
          load()
          cleanup(timer)
        }
        if (event.data?.type === 'nylas-mailbox-error') {
          message.error(event.data.reason || 'Could not connect the mailbox')
          cleanup(timer)
        }
      }

      const timer = setInterval(() => {
        try {
          if (popup.closed) {
            cleanup(timer)
            load()
          }
        } catch {
          // Nylas hosted auth sets COOP; cross-origin parents cannot read popup.closed.
        }
      }, 600)

      window.addEventListener('message', onMessage)
    },
    [load],
  )

  const connect = async (provider) => {
    if (isProviderComingSoon(provider)) {
      message.info('This provider is coming soon.')
      return
    }
    setBusy(provider)
    try {
      const result = await startMailboxConnect(provider)
      if (result?.webhookSecret) {
        message.warning(
          'Copy the webhook secret into Supabase as NYLAS_WEBHOOK_SECRET so replies can sync.',
          8,
        )
      }
      const warnings = (result?.warnings || []).filter(
        (warning) =>
          !warning.startsWith('Gmail read access') &&
          !warning.startsWith('Webhook already exists') &&
          !warning.startsWith('Microsoft connector is missing'),
      )
      if (warnings.length) message.warning(warnings[0], 8)
      if (result?.url) openConnectPopup(result.url)
    } catch (error) {
      message.error(error.message || 'Could not start mailbox connection')
    } finally {
      setBusy('')
    }
  }

  const disconnect = async () => {
    setBusy('disconnect')
    try {
      await disconnectMailbox()
      message.success('Mailbox disconnected. Queued sends are paused.')
      await load()
    } catch (error) {
      message.error(error.message || 'Could not disconnect mailbox')
    } finally {
      setBusy('')
    }
  }

  return { mailbox, loading, busy, foreignWorkspace, load, connect, disconnect }
}
