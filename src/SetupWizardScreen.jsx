import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { App as AntApp } from 'antd'
import SetupNavigationPanel from './SetupNavigationPanel.jsx'
import SetupWizardPage from './SetupWizardPage.jsx'
import ProfilePage from './ProfilePage.jsx'
import { PATH, parseSetupLocation, setupStepPath } from './appRoutes.js'
import {
  EMPTY_ONBOARDING_DRAFT,
  canNavigateToStep,
  loadOnboardingDraft,
  readIntroVideoState,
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
 * content area). Shown when automatisor_team.onboarding_complete is false.
 */
function SetupWizardScreenInner({
  teamId,
  legacyUserId,
  firstName = 'there',
  onComplete,
  view = 'wizard',
  onOpenProfile,
}) {
  const draftOptions = legacyUserId ? { legacyScopeId: legacyUserId } : {}
  const { message } = AntApp.useApp()
  const location = useLocation()
  const navigate = useNavigate()
  const [introVideoCompleted, setIntroVideoCompleted] = useState(
    () => readIntroVideoState(teamId, draftOptions).introVideoCompleted,
  )
  const [currentStep, setCurrentStep] = useState(() => {
    const saved = loadOnboardingDraft(teamId, draftOptions)
    return readSavedStep(saved, 'currentStep')
  })
  const [maxReachedStep, setMaxReachedStep] = useState(() => {
    const saved = loadOnboardingDraft(teamId, draftOptions)
    const max = readSavedStep(saved, 'maxReachedStep', readSavedStep(saved, 'currentStep'))
    return Math.max(max, readSavedStep(saved, 'currentStep'))
  })
  const step1CommitRef = useRef(null)
  const warnedPathRef = useRef('')

  useEffect(() => {
    document.activeElement?.blur?.()
  }, [view])

  const capMaxReachedStep = useCallback(
    (cap) => {
      setMaxReachedStep((prev) => {
        const next = Math.min(prev, cap)
        const saved = loadOnboardingDraft(teamId, draftOptions) || {}
        saveOnboardingDraft(teamId, { ...saved, maxReachedStep: next })
        return next
      })
    },
    [teamId, legacyUserId],
  )

  const registerStep1Commit = useCallback((fn) => {
    step1CommitRef.current = fn
  }, [])

  const phasePath = introVideoCompleted ? setupStepPath(currentStep) : PATH.setupVideo

  const commitStep = useCallback(
    (to, { viaProceed = false } = {}) => {
      if (to < 1 || to > 4 || to === currentStep) return false

      if (currentStep === 1 && to > 1) {
        step1CommitRef.current?.()
      }

      const saved = loadOnboardingDraft(teamId, draftOptions) || {}
      const draft = { ...EMPTY_ONBOARDING_DRAFT, ...saved.draft }

      if (!viaProceed) {
        const result = canNavigateToStep({
          from: currentStep,
          to,
          maxReachedStep,
          draft,
        })
        if (!result.ok) return result
      }

      const nextMax = viaProceed ? Math.max(maxReachedStep, to) : maxReachedStep
      saveOnboardingDraft(teamId, {
        ...saved,
        currentStep: to,
        maxReachedStep: nextMax,
        draft,
      })
      setMaxReachedStep(nextMax)
      setCurrentStep(to)
      return { ok: true }
    },
    [teamId, legacyUserId, currentStep, maxReachedStep],
  )

  const goToStep = useCallback(
    (to, options) => {
      const result = commitStep(to, options)
      if (!result) return
      if (!result.ok) {
        message.warning(result.reason)
        return
      }
      navigate(setupStepPath(to))
    },
    [commitStep, message, navigate],
  )

  const commitStepRef = useRef(commitStep)
  commitStepRef.current = commitStep
  const currentStepRef = useRef(currentStep)
  currentStepRef.current = currentStep

  useEffect(() => {
    if (view === 'profile') return undefined
    const parsed = parseSetupLocation(location.pathname)
    const stepNow = currentStepRef.current
    const desired = introVideoCompleted ? setupStepPath(stepNow) : PATH.setupVideo

    if (!introVideoCompleted) {
      if (parsed?.kind !== 'video') navigate(PATH.setupVideo, { replace: true })
      return undefined
    }

    if (parsed?.kind === 'step' && parsed.step === stepNow) return undefined

    if (parsed?.kind === 'step') {
      const result = commitStepRef.current(parsed.step)
      if (result?.ok) return undefined
      if (result && !result.ok && warnedPathRef.current !== location.pathname) {
        warnedPathRef.current = location.pathname
        message.warning(result.reason)
      }
    }

    if (location.pathname !== desired) navigate(desired, { replace: true })
    return undefined
  }, [view, location.pathname, introVideoCompleted, message, navigate])

  return (
    <div className="app-layout setup-wizard-scope">
      <SetupNavigationPanel
        currentStep={currentStep}
        maxReachedStep={maxReachedStep}
        onStepChange={(step) => goToStep(step)}
        onOpenProfile={onOpenProfile}
        activeView={view}
        onLogoClick={view === 'profile' ? () => navigate(phasePath) : undefined}
      />
      <div className="app-shell">
        <WizardViewPanel active={view === 'wizard'}>
          <SetupWizardPage
            teamId={teamId}
            legacyUserId={legacyUserId}
            firstName={firstName}
            currentStep={currentStep}
            maxReachedStep={maxReachedStep}
            onGoToStep={goToStep}
            onCapMaxReachedStep={capMaxReachedStep}
            onRegisterStep1Commit={registerStep1Commit}
            onComplete={onComplete}
            onIntroCompleted={() => setIntroVideoCompleted(true)}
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
