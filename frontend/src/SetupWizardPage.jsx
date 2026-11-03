import { useCallback, useEffect, useState } from 'react'
import { Typography, Steps, Alert } from 'antd'
import { SETUP_STEPS } from './SetupNavigationPanel.jsx'
import SetupIntroVideo from './SetupIntroVideo.jsx'
import SetupStep1Solutions from './SetupStep1Solutions.jsx'
import SetupStep2FitExamples from './SetupStep2FitExamples.jsx'
import SetupStep3IcpSegments from './SetupStep3IcpSegments.jsx'
import SetupStep4Discover from './SetupStep4Discover.jsx'
import { getOnboardingContext } from './api/onboarding.js'
import {
  EMPTY_ONBOARDING_DRAFT,
  clearDownstreamFromFit,
  clearDownstreamFromOffering,
  fitPayloadKey,
  loadOnboardingDraft,
  markIntroVideoCompleted,
  offeringContentKey,
  persistResearchSettled,
  readIntroVideoState,
  saveOnboardingDraft,
  segmentsKeyFromList,
} from './lib/onboardingDraft.js'

const { Title } = Typography

function WizardStepPanel({ step, currentStep, forceHidden = false, children }) {
  const active = !forceHidden && currentStep === step
  return (
    <div style={active ? undefined : { display: 'none' }} {...(!active ? { inert: true } : {})}>
      {children}
    </div>
  )
}

function SetupWizardPage({
  teamId,
  legacyUserId,
  firstName,
  currentStep,
  maxReachedStep,
  onGoToStep,
  onCapMaxReachedStep,
  onRegisterStep1Commit,
  onComplete,
  onIntroCompleted,
}) {
  const draftOptions = legacyUserId ? { legacyScopeId: legacyUserId } : {}
  const [draft, setDraft] = useState(() => {
    const saved = loadOnboardingDraft(teamId, draftOptions)
    return saved?.draft ? { ...EMPTY_ONBOARDING_DRAFT, ...saved.draft } : { ...EMPTY_ONBOARDING_DRAFT }
  })
  const [introVideoCompleted, setIntroVideoCompleted] = useState(
    () => readIntroVideoState(teamId, draftOptions).introVideoCompleted,
  )
  const [researchSettled, setResearchSettled] = useState(
    () => readIntroVideoState(teamId, draftOptions).researchSettled,
  )
  const [researchError, setResearchError] = useState(
    () => readIntroVideoState(teamId, draftOptions).researchError,
  )
  const [contextError, setContextError] = useState(null)

  const showIntroVideo = !introVideoCompleted
  const showResearchSuccessButton = showIntroVideo && Boolean(draft.research)
  const showResearchFailureButton =
    showIntroVideo && researchSettled && !draft.research && Boolean(researchError)

  const persistDraft = useCallback(
    (nextDraft, step = currentStep) => {
      const saved = loadOnboardingDraft(teamId, draftOptions) || {}
      saveOnboardingDraft(teamId, {
        ...saved,
        currentStep: step,
        maxReachedStep: saved.maxReachedStep ?? maxReachedStep,
        draft: nextDraft,
      })
    },
    [teamId, legacyUserId, currentStep, maxReachedStep],
  )

  const patchDraft = useCallback(
    (patch) => {
      setDraft((prev) => {
        const next = { ...prev, ...patch }
        persistDraft(next)
        return next
      })
    },
    [persistDraft],
  )

  const handleDiscoverChange = useCallback(
    (discover) => patchDraft({ discover }),
    [patchDraft],
  )

  const handleSegmentsChange = useCallback(
    (segments) => patchDraft({ segments }),
    [patchDraft],
  )

  const handleResearch = useCallback((research) => patchDraft({ research }), [patchDraft])
  const handleSolutions = useCallback((solutions) => patchDraft({ solutions }), [patchDraft])

  const handleResearchSettled = useCallback(
    ({ ok, error }) => {
      persistResearchSettled(teamId, { ok, error }, draftOptions)
      setResearchSettled(true)
      setResearchError(ok ? null : error || 'Research failed')
    },
    [teamId, legacyUserId],
  )

  const handleIntroContinue = useCallback(() => {
    markIntroVideoCompleted(teamId, draftOptions)
    setIntroVideoCompleted(true)
    onIntroCompleted?.()
  }, [teamId, legacyUserId, onIntroCompleted])

  const handleSelectOffering = useCallback(
    (selectedOffering) => {
      let offeringChanged = false
      setDraft((prev) => {
        if (offeringContentKey(prev.selectedOffering) === offeringContentKey(selectedOffering)) {
          return prev
        }
        offeringChanged = true
        const next = clearDownstreamFromOffering({ ...prev, selectedOffering })
        const saved = loadOnboardingDraft(teamId, draftOptions) || {}
        saveOnboardingDraft(teamId, {
          ...saved,
          currentStep,
          maxReachedStep: 2,
          draft: next,
        })
        return next
      })
      if (offeringChanged) {
        onCapMaxReachedStep?.(2)
      }
    },
    [teamId, legacyUserId, currentStep, onCapMaxReachedStep],
  )

  const handleFitChange = useCallback(
    (fit) => {
      setDraft((prev) => {
        const sameKey = prev.fit?.offeringKey === fit?.offeringKey
        const next = sameKey ? { ...prev, fit } : clearDownstreamFromFit({ ...prev, fit })
        persistDraft(next)
        return next
      })
    },
    [persistDraft],
  )

  // Load persisted draft once per user — not on every step change (that remounts/retriggered steps).
  useEffect(() => {
    const saved = loadOnboardingDraft(teamId, draftOptions)
    if (!saved?.draft) return
    setDraft({ ...EMPTY_ONBOARDING_DRAFT, ...saved.draft })
  }, [teamId, legacyUserId])

  useEffect(() => {
    document.activeElement?.blur?.()
  }, [currentStep])

  useEffect(() => {
    let cancelled = false
    getOnboardingContext()
      .then((ctx) => {
        if (cancelled) return
        setDraft((prev) => {
          const next = {
            ...prev,
            vendorDomain: prev.vendorDomain || ctx.vendorDomain,
            companyName: prev.companyName || ctx.companyName,
          }
          persistDraft(next)
          return next
        })
      })
      .catch((err) => {
        if (!cancelled) setContextError(err.message)
      })
    return () => {
      cancelled = true
    }
  }, [persistDraft])

  if (contextError) {
    return <Alert type="error" showIcon message="Could not load onboarding context" description={contextError} />
  }

  return (
    <div className={showIntroVideo ? 'setup-intro-video-stage' : undefined}>
      {showIntroVideo ? (
        <SetupIntroVideo
          showSuccessButton={showResearchSuccessButton}
          showFailureButton={showResearchFailureButton}
          onContinue={handleIntroContinue}
        />
      ) : (
        <>
          <Title level={2} style={{ marginBottom: 4 }}>
            Hi {firstName}, Welcome to Automatisor!
          </Title>
          <Title level={5} style={{ marginBottom: 16 }}>
            Please follow the account setup wizard to get you started
          </Title>

          <Steps
            className="setup-wizard-steps"
            type="navigation"
            current={currentStep - 1}
            onChange={(index) => onGoToStep(index + 1)}
            items={SETUP_STEPS.map((title, index) => ({
              title,
              disabled: index + 1 > maxReachedStep,
            }))}
            style={{ marginBottom: 32 }}
          />
        </>
      )}

      {/* Keep reached steps mounted (hidden) so in-flight AI work survives sidebar/top navigation. */}
      {maxReachedStep >= 1 ? (
        <WizardStepPanel step={1} currentStep={currentStep} forceHidden={showIntroVideo}>
          <SetupStep1Solutions
            vendorDomain={draft.vendorDomain}
            companyName={draft.companyName}
            research={draft.research}
            solutions={draft.solutions}
            selectedOffering={draft.selectedOffering}
            onResearch={handleResearch}
            onSolutions={handleSolutions}
            onSelectOffering={handleSelectOffering}
            onRegisterCommit={onRegisterStep1Commit}
            onProceed={() => onGoToStep(2, { viaProceed: true })}
            hideVisualUI={showIntroVideo}
            onResearchSettled={showIntroVideo ? handleResearchSettled : undefined}
            freezeResearchRetry={researchSettled && !draft.research}
            persistedResearchError={researchError}
          />
        </WizardStepPanel>
      ) : null}
      {maxReachedStep >= 2 ? (
        <WizardStepPanel step={2} currentStep={currentStep}>
          <SetupStep2FitExamples
            active={currentStep === 2}
            vendorDomain={draft.vendorDomain}
            companyName={draft.companyName}
            offering={draft.selectedOffering}
            solutions={draft.solutions}
            fit={draft.fit}
            onFit={handleFitChange}
            onProceed={(latestFit) => {
              const saved = loadOnboardingDraft(teamId, draftOptions) || {}
              const mergedFit = latestFit ?? saved.draft?.fit ?? draft.fit
              const prevFitKey = fitPayloadKey(saved.draft?.fit ?? draft.fit)
              const newFitKey = fitPayloadKey(mergedFit)
              const fitChanged = newFitKey !== prevFitKey
              const nextDraft = {
                ...EMPTY_ONBOARDING_DRAFT,
                ...draft,
                ...saved.draft,
                fit: mergedFit,
                segments: fitChanged ? [] : saved.draft?.segments ?? draft.segments,
                discover: fitChanged ? null : saved.draft?.discover ?? draft.discover,
              }
              saveOnboardingDraft(teamId, {
                ...saved,
                currentStep,
                maxReachedStep,
                draft: nextDraft,
              })
              setDraft(nextDraft)
              onGoToStep(3, { viaProceed: true })
            }}
          />
        </WizardStepPanel>
      ) : null}
      {maxReachedStep >= 3 ? (
        <WizardStepPanel step={3} currentStep={currentStep}>
          <SetupStep3IcpSegments
            active={currentStep === 3}
            vendorDomain={draft.vendorDomain}
            companyName={draft.companyName}
            offering={draft.selectedOffering}
            fit={draft.fit}
            segments={draft.segments}
            onSegments={handleSegmentsChange}
            onProceed={(committedSegments) => {
              const rows = committedSegments ?? draft.segments
              const key = segmentsKeyFromList(rows)
              const savedDiscoverKey =
                draft.discover?.ambiguitySegmentsKey ?? segmentsKeyFromList(draft.segments)
              const keepDiscover =
                Boolean(draft.discover) &&
                savedDiscoverKey === key &&
                (draft.discover.rows?.length ?? 0) > 0
              patchDraft({
                segments: rows,
                discover: keepDiscover ? draft.discover : null,
              })
              onGoToStep(4, { viaProceed: true })
            }}
          />
        </WizardStepPanel>
      ) : null}
      {maxReachedStep >= 4 ? (
        <WizardStepPanel step={4} currentStep={currentStep}>
          <SetupStep4Discover
            active={currentStep === 4}
            segments={draft.segments}
            discover={draft.discover}
            onDiscoverChange={handleDiscoverChange}
            onComplete={onComplete}
          />
        </WizardStepPanel>
      ) : null}
    </div>
  )
}

export default SetupWizardPage
