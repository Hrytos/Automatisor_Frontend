import { useCallback, useEffect, useRef, useState } from 'react'
import { App as AntApp } from 'antd'
import SetupNavigationPanel from './SetupNavigationPanel.jsx'
import SetupWizardPage from './SetupWizardPage.jsx'
import ProfilePage from './ProfilePage.jsx'
import {
  EMPTY_ONBOARDING_DRAFT,
  canNavigateToStep,
  loadOnboardingDraft,
  saveOnboardingDraft,
} from './lib/onboardingDraft.js'

function readSavedStep(saved, key, fallback = 1) {
  const step = saved?.[key]
  return step >= 1 && step <= 4 ? step : fallback
}

/** Keep wizard mounted while Profile is open so in-flight AI work is not lost. */
function WizardViewPanel({ active, children }) {
  return (
    <div style={active ? undefined : { display: 'none' }} {...(!active ? { inert: true } : {})}>
      {children}
    </div>
  )
}

/**
 * First-login account setup wizard — self-contained screen (own nav panel +
 * content area). Shown when automatisor_user.onboarding_complete is false,
 * or via dev preview ?setup=1.
 */
function SetupWizardScreenInner({ userId, firstName = 'there', onComplete }) {
  const { message } = AntApp.useApp()
  const [currentStep, setCurrentStep] = useState(() => {
    const saved = loadOnboardingDraft(userId)
    return readSavedStep(saved, 'currentStep')
  })
  const [maxReachedStep, setMaxReachedStep] = useState(() => {
    const saved = loadOnboardingDraft(userId)
    const max = readSavedStep(saved, 'maxReachedStep', readSavedStep(saved, 'currentStep'))
    return Math.max(max, readSavedStep(saved, 'currentStep'))
  })
  const [view, setView] = useState('wizard')
  const step1CommitRef = useRef(null)

  useEffect(() => {
    document.activeElement?.blur?.()
  }, [view])

  const capMaxReachedStep = useCallback(
    (cap) => {
      setMaxReachedStep((prev) => {
        const next = Math.min(prev, cap)
        const saved = loadOnboardingDraft(userId) || {}
        saveOnboardingDraft(userId, { ...saved, maxReachedStep: next })
        return next
      })
    },
    [userId],
  )

  const registerStep1Commit = useCallback((fn) => {
    step1CommitRef.current = fn
  }, [])

  const goToStep = useCallback(
    (to, { viaProceed = false } = {}) => {
      if (to < 1 || to > 4 || to === currentStep) return

      if (currentStep === 1 && to > 1) {
        step1CommitRef.current?.()
      }

      const saved = loadOnboardingDraft(userId) || {}
      const draft = { ...EMPTY_ONBOARDING_DRAFT, ...saved.draft }

      if (!viaProceed) {
        const result = canNavigateToStep({
          from: currentStep,
          to,
          maxReachedStep,
          draft,
        })
        if (!result.ok) {
          message.warning(result.reason)
          return
        }
      }

      const nextDraft = draft

      const nextMax = viaProceed ? Math.max(maxReachedStep, to) : maxReachedStep
      saveOnboardingDraft(userId, {
        ...saved,
        currentStep: to,
        maxReachedStep: nextMax,
        draft: nextDraft,
      })
      setMaxReachedStep(nextMax)
      setCurrentStep(to)
    },
    [userId, currentStep, maxReachedStep, message],
  )

  return (
    <div className="app-layout setup-wizard-scope">
      <SetupNavigationPanel
        currentStep={currentStep}
        maxReachedStep={maxReachedStep}
        onStepChange={(step) => goToStep(step)}
        onOpenProfile={() => setView('profile')}
        activeView={view}
        onLogoClick={view === 'profile' ? () => setView('wizard') : undefined}
      />
      <div className="app-shell">
        <WizardViewPanel active={view === 'wizard'}>
          <SetupWizardPage
            userId={userId}
            firstName={firstName}
            currentStep={currentStep}
            maxReachedStep={maxReachedStep}
            onGoToStep={goToStep}
            onCapMaxReachedStep={capMaxReachedStep}
            onRegisterStep1Commit={registerStep1Commit}
            onComplete={onComplete}
          />
        </WizardViewPanel>
        <WizardViewPanel active={view === 'profile'}>
          <ProfilePage />
        </WizardViewPanel>
      </div>
    </div>
  )
}

function SetupWizardScreen(props) {
  return (
    <AntApp className="setup-wizard-scope">
      <SetupWizardScreenInner {...props} />
    </AntApp>
  )
}

export default SetupWizardScreen
