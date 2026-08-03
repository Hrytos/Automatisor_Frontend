import { useState } from 'react'
import { Input, Button, Typography, Space } from 'antd'
import Drawer from './AppDrawer.jsx'

const { Text } = Typography

function AddFacilityPanel({ open, onClose, onSubmit }) {
  const [accountName, setAccountName] = useState('')
  const [website, setWebsite] = useState('')
  const [address, setAddress] = useState('')

  const reset = () => {
    setAccountName('')
    setWebsite('')
    setAddress('')
  }

  const handleClose = () => {
    onClose()
    reset()
  }

  const handleSubmit = () => {
    if (!address.trim() || !accountName.trim()) return
    onSubmit({
      key: `facility-${Date.now()}`,
      address: address.trim(),
      ownership: 'Added by me',
      account: { name: accountName.trim(), logo: null },
      preAssessmentStatus: null,
      fitment: null,
    })
    handleClose()
  }

  const mapSrc = address.trim()
    ? `https://maps.google.com/maps?q=${encodeURIComponent(address.trim())}&output=embed`
    : null

  return (
    <Drawer title="Add a new Facility" open={open} onClose={handleClose}>
      <Space orientation="vertical" size={20} style={{ width: '100%' }}>
        <div>
          <Text strong style={{ display: 'block', marginBottom: 8 }}>
            Account Name
          </Text>
          <Input placeholder="Target" value={accountName} onChange={(e) => setAccountName(e.target.value)} />
        </div>

        <div>
          <Text strong style={{ display: 'block', marginBottom: 8 }}>
            Account website
          </Text>
          <Input placeholder="Eg: www.target.com" value={website} onChange={(e) => setWebsite(e.target.value)} />
        </div>

        <div>
          <Text strong style={{ display: 'block', marginBottom: 8 }}>
            Facility Address
          </Text>
          <Input
            placeholder="Eg: 7551 W Morris St, Indianapolis, IN 46231"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
        </div>

        <div>
          <div
            style={{
              width: '100%',
              height: 330,
              borderRadius: 8,
              overflow: 'hidden',
              border: '1px solid #D0D0D0',
              background: '#f5f5f5',
            }}
          >
            {mapSrc ? (
              <iframe
                title="Facility location"
                src={mapSrc}
                width="100%"
                height="100%"
                style={{ border: 0 }}
                loading="lazy"
              />
            ) : (
              <div
                style={{
                  width: '100%',
                  height: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Text type="secondary">Enter an address to preview the location</Text>
              </div>
            )}
          </div>
        </div>

        <Button type="primary" onClick={handleSubmit} disabled={!address.trim() || !accountName.trim()}>
          Add Facility
        </Button>
      </Space>
    </Drawer>
  )
}

export default AddFacilityPanel
