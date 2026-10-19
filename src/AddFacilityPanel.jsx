import { useEffect, useState } from 'react'
import { Input, Button, Typography, Space, Alert, message } from 'antd'
import Drawer from './AppDrawer.jsx'
import GoogleAddressPicker from './GoogleAddressPicker.jsx'
import { addFacilityForCustomer } from './api/facilities.js'
import { normalizeDomain, resolveAccountCompanyName } from './utils/domain.js'
import { capture } from './lib/analytics.js'
import {
  formatAddFacilitySuccess,
  formatCapacityHint,
  getTeamPlanContext,
  refreshTeamPlanContext,
} from './plans/index.js'

const { Text } = Typography

function AddFacilityPanel({ open, onClose, onAdded }) {
  const [accountName, setAccountName] = useState('')
  const [website, setWebsite] = useState('')
  const [resolved, setResolved] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState(null)
  const [capacityHint, setCapacityHint] = useState(null)

  useEffect(() => {
    if (!open) {
      setCapacityHint(null)
      return undefined
    }
    let cancelled = false
    getTeamPlanContext()
      .then((plan) => {
        if (!cancelled) setCapacityHint(formatCapacityHint(plan, 'facilities'))
      })
      .catch(() => {
        if (!cancelled) setCapacityHint(null)
      })
    return () => {
      cancelled = true
    }
  }, [open])

  const reset = () => {
    setAccountName('')
    setWebsite('')
    setResolved(null)
    setSubmitting(false)
    setError(null)
  }

  const handleClose = () => {
    onClose()
    reset()
  }

  const canSubmit =
    !!normalizeDomain(website) &&
    !!resolveAccountCompanyName({ domain: website }) &&
    !!resolved?.full_address

  const handleSubmit = async () => {
    if (!canSubmit || submitting) return
    setSubmitting(true)
    setError(null)
    try {
      const address = resolved.full_address.trim()
      const result = await addFacilityForCustomer({
        accountName: accountName.trim(),
        domain: website.trim(),
        address,
        placeId: resolved.place_id || null,
        googleMapUrl: resolved.google_map_url || null,
        addressParts: {
          street: resolved.street,
          city: resolved.city,
          state: resolved.state,
          zip: resolved.zip,
          country: resolved.country,
        },
      })
      const plan = await refreshTeamPlanContext()
      const successMessage = formatAddFacilitySuccess(plan, {
        accountId: result?.accountId,
        siteId: result?.facilityKey,
        status: result?.status,
      })
      capture('facility added')
      message.success(successMessage, 8)
      await onAdded?.(plan, result)
      handleClose()
    } catch (err) {
      console.error('Failed to add facility', err)
      setError(err.message || 'Failed to add facility')
      setSubmitting(false)
    }
  }

  return (
    <Drawer title="Add a new Facility" open={open} onClose={handleClose}>
      <Space orientation="vertical" size={20} style={{ width: '100%' }}>
        <div>
          <Text strong style={{ display: 'block', marginBottom: 8 }}>
            Account name (optional)
          </Text>
          <Input
            placeholder="Derived from website when left blank"
            value={accountName}
            onChange={(e) => setAccountName(e.target.value)}
          />
        </div>

        <div>
          <Text strong style={{ display: 'block', marginBottom: 8 }}>
            Account website
          </Text>
          <Input
            placeholder="Eg: www.target.com"
            value={website}
            onChange={(e) => setWebsite(e.target.value)}
          />
        </div>

        <div>
          <Text strong style={{ display: 'block', marginBottom: 8 }}>
            Facility Address
          </Text>
          {open ? (
            <GoogleAddressPicker key="add-facility-map" onResolved={setResolved} />
          ) : null}
          <Text type="secondary" style={{ display: 'block', marginTop: 8, fontSize: 12 }}>
            Pick a suggestion (or drag the pin) so the address is saved cleanly.
          </Text>
        </div>

        {capacityHint ? <Alert type="info" showIcon title={capacityHint} /> : null}

        {error && <Alert type="error" showIcon title={error} />}

        <Button type="primary" onClick={handleSubmit} disabled={!canSubmit} loading={submitting}>
          Add Facility
        </Button>
      </Space>
    </Drawer>
  )
}

export default AddFacilityPanel
