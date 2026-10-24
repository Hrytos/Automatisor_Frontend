import { useMemo, useState } from 'react'
import { Modal, Input, Typography, Alert, Steps, Button } from 'antd'
import { companyDomainError, normalizeCompanyDomain } from '../lib/companyDomain.js'
import { findOrgByDomain } from '../api/signup.js'
import { provisionOrgTeamForSuperAdmin } from '../api/workspace.js'

const { Text } = Typography

const DEFAULT_TEAM_NAME = 'Default'

export default function AddOrgTeamModal({ open, onClose, onSuccess }) {
  const [step, setStep] = useState(0)
  const [companyName, setCompanyName] = useState('')
  const [companyDomain, setCompanyDomain] = useState('')
  const [teamName, setTeamName] = useState(DEFAULT_TEAM_NAME)
  const [resolvedOrg, setResolvedOrg] = useState(null)
  const [lookupLoading, setLookupLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState(null)

  const normalizedDomainPreview = useMemo(
    () => normalizeCompanyDomain(companyDomain),
    [companyDomain],
  )

  const resetForm = () => {
    setStep(0)
    setCompanyName('')
    setCompanyDomain('')
    setTeamName(DEFAULT_TEAM_NAME)
    setResolvedOrg(null)
    setLookupLoading(false)
    setSubmitting(false)
    setError(null)
  }

  const handleClose = () => {
    if (submitting) return
    resetForm()
    onClose?.()
  }

  const handleContinue = async () => {
    const domainError = companyDomainError(companyDomain)
    if (domainError) {
      setError(domainError)
      return
    }

    setLookupLoading(true)
    setError(null)
    try {
      const existing = await findOrgByDomain(companyDomain)
      if (existing?.org_id) {
        setResolvedOrg(existing)
      } else {
        if (!companyName.trim()) {
          setError('Enter the organization name for this new domain.')
          return
        }
        setResolvedOrg({
          org_id: null,
          company_name: companyName.trim(),
          company_domain: normalizedDomainPreview,
          isNew: true,
        })
      }
      setStep(1)
    } catch (err) {
      setError(err.message || 'Failed to look up organization')
    } finally {
      setLookupLoading(false)
    }
  }

  const handleCreate = async () => {
    const name = teamName.trim() || DEFAULT_TEAM_NAME
    setSubmitting(true)
    setError(null)
    try {
      const result = await provisionOrgTeamForSuperAdmin({
        companyDomain,
        companyName: resolvedOrg?.isNew ? resolvedOrg.company_name : companyName.trim(),
        teamName: name,
      })
      onSuccess?.(result)
      resetForm()
      onClose?.()
    } catch (err) {
      setError(err.message || 'Failed to create workspace')
    } finally {
      setSubmitting(false)
    }
  }

  const displayOrgName = resolvedOrg?.company_name || companyName.trim() || '(unnamed org)'
  const displayDomain = resolvedOrg?.company_domain || normalizedDomainPreview

  return (
    <Modal
      title="Add organization"
      open={open}
      onCancel={handleClose}
      destroyOnHidden
      width={520}
      okText={step === 0 ? 'Continue' : 'Create team'}
      confirmLoading={step === 0 ? lookupLoading : submitting}
      onOk={() => {
        if (step === 0) void handleContinue()
        else void handleCreate()
      }}
      cancelButtonProps={{ disabled: submitting || lookupLoading }}
    >
      <Steps
        size="small"
        current={step}
        style={{ marginBottom: 20 }}
        items={[{ title: 'Organization' }, { title: 'Team' }]}
      />

      {error ? <Alert type="error" showIcon title={error} style={{ marginBottom: 16 }} /> : null}

      {step === 0 ? (
        <div className="add-org-team-modal__step">
          <label className="add-org-team-modal__label" htmlFor="add-org-domain">
            Company website
          </label>
          <Input
            id="add-org-domain"
            placeholder="acme.com or https://www.acme.com"
            value={companyDomain}
            onChange={(e) => setCompanyDomain(e.target.value)}
            disabled={lookupLoading}
          />
          {normalizedDomainPreview ? (
            <Text type="secondary" className="add-org-team-modal__hint">
              Stored as {normalizedDomainPreview}
            </Text>
          ) : null}

          <label className="add-org-team-modal__label" htmlFor="add-org-name">
            Organization name
          </label>
          <Input
            id="add-org-name"
            placeholder="Required when this domain is new"
            value={companyName}
            onChange={(e) => setCompanyName(e.target.value)}
            disabled={lookupLoading}
          />
          <Text type="secondary" className="add-org-team-modal__hint">
            If this domain already exists, we use the existing organization name.
          </Text>
        </div>
      ) : (
        <div className="add-org-team-modal__step">
          <div className="add-org-team-modal__summary">
            <Text strong>{displayOrgName}</Text>
            <Text type="secondary">{displayDomain}</Text>
            {resolvedOrg?.isNew ? (
              <Text type="secondary" className="add-org-team-modal__badge">
                New organization
              </Text>
            ) : (
              <Text type="secondary" className="add-org-team-modal__badge">
                Existing organization
              </Text>
            )}
          </div>

          <label className="add-org-team-modal__label" htmlFor="add-org-team-name">
            Team name
          </label>
          <Input
            id="add-org-team-name"
            value={teamName}
            onChange={(e) => setTeamName(e.target.value)}
            disabled={submitting}
            placeholder={DEFAULT_TEAM_NAME}
          />
          <Text type="secondary" className="add-org-team-modal__hint">
            Defaults to &quot;{DEFAULT_TEAM_NAME}&quot;. If this team already exists on the org, it
            will be reused.
          </Text>
          <Button
            type="link"
            style={{ alignSelf: 'flex-start', paddingLeft: 0 }}
            disabled={submitting}
            onClick={() => setStep(0)}
          >
            Back
          </Button>
        </div>
      )}
    </Modal>
  )
}
