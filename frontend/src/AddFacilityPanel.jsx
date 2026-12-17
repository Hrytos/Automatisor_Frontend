import { useEffect, useState } from 'react'
import { Alert, Typography } from 'antd'
import Drawer from './AppDrawer.jsx'
import AddAccountFacilityForm from './AddAccountFacilityForm.jsx'
import { formatCapacityHint, getTeamPlanContext } from './plans/index.js'

const { Text } = Typography

function AddFacilityPanel({ open, onClose, onAdded }) {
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

  return (
    <Drawer title="Add Facility" open={open} onClose={onClose} width={480} destroyOnHidden>
      <Text type="secondary" style={{ display: 'block', marginBottom: 16 }}>
        Add a company by its domain. Its sites show on the Discover map.
      </Text>
      {capacityHint ? <Alert type="info" showIcon title={capacityHint} style={{ marginBottom: 16 }} /> : null}
      <AddAccountFacilityForm
        open={open}
        mode="facility"
        showCapacity={false}
        onCompleted={async (plan, result) => {
          await onAdded?.(plan, result)
          onClose()
        }}
      />
    </Drawer>
  )
}

export default AddFacilityPanel
