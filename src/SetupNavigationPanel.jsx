import { Typography, Card, Tooltip } from 'antd'
import { LeftOutlined, RightOutlined, UserOutlined } from '@ant-design/icons'
import iconLogo from './assets/automatisor-logo-short.png'
import wordmarkLogo from './assets/automatisor-wordmark.png'
import { brandNavy, navPanelTint, accentTint, borderGray } from './tagStyles.js'

const ICON_HEIGHT = 24
const WORDMARK_HEIGHT = 16

const { Text } = Typography

export const SETUP_STEPS = [
  'Select my solution',
  'Decide good fit & bad fit facilities',
  'Choose ideal facility profiles',
  'Clarify ideal facility profiles',
]

function SetupNavigationPanel({
  currentStep,
  maxReachedStep = currentStep,
  onStepChange,
  onOpenProfile,
  activeView = 'wizard',
  onLogoClick,
}) {
  const stepName = SETUP_STEPS[currentStep - 1]
  const canGoBack = currentStep > 1
  const canGoNext = currentStep < SETUP_STEPS.length && currentStep < maxReachedStep

  return (
    <div
      style={{
        width: 200,
        flexShrink: 0,
        borderRight: `1px solid ${borderGray}`,
        borderLeft: `1px solid ${borderGray}`,
        boxShadow: '4px 0 30px rgba(0, 0, 0, 0.2)',
        background: navPanelTint,
        display: 'flex',
        flexDirection: 'column',
        height: '100vh',
        position: 'sticky',
        top: 0,
        overflow: 'hidden',
      }}
    >
      {/* Logo — minimizing is disabled for this flow. It only doubles as a
          "back to wizard" link while the profile page is showing. */}
      <div style={{ display: 'flex', alignItems: 'center', padding: 16 }}>
        <div
          onClick={onLogoClick}
          style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: onLogoClick ? 'pointer' : 'default' }}
        >
          <img src={iconLogo} alt="Automatisor" style={{ height: ICON_HEIGHT, flexShrink: 0 }} />
          <img src={wordmarkLogo} alt="automatisor" style={{ height: WORDMARK_HEIGHT }} />
        </div>
      </div>

      <div style={{ padding: '0 12px', marginTop: 12 }}>
        <Card
          size="small"
          title="Setup Wizard"
          style={{ background: '#fff', height: 180 }}
          styles={{ body: { height: 'calc(100% - 38px)', display: 'flex', flexDirection: 'column' } }}
        >
          <Text type="secondary" style={{ display: 'block', fontSize: 12, marginBottom: 4 }}>
            Step {currentStep} of {SETUP_STEPS.length}
          </Text>
          <Text strong style={{ display: 'block' }}>
            {stepName}
          </Text>
          <div
            style={{
              marginTop: 'auto',
              display: 'flex',
              justifyContent: canGoBack && canGoNext ? 'space-between' : canGoBack ? 'flex-start' : 'flex-end',
              fontSize: 16,
            }}
          >
            {canGoBack && (
              <Tooltip title="Previous step">
                <LeftOutlined style={{ cursor: 'pointer' }} onClick={() => onStepChange(currentStep - 1)} />
              </Tooltip>
            )}
            {canGoNext ? (
              <Tooltip title="Next step">
                <RightOutlined style={{ cursor: 'pointer' }} onClick={() => onStepChange(currentStep + 1)} />
              </Tooltip>
            ) : currentStep < SETUP_STEPS.length ? (
              <Tooltip title="Complete this step with Proceed to continue">
                <RightOutlined style={{ cursor: 'not-allowed', opacity: 0.35 }} />
              </Tooltip>
            ) : null}
          </div>
        </Card>
      </div>

      <div style={{ flex: 1 }} />

      <div style={{ padding: '12px 12px 24px' }}>
        <button
          type="button"
          onClick={onOpenProfile}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            height: 36,
            padding: '0 12px',
            borderRadius: 8,
            cursor: onOpenProfile ? 'pointer' : 'default',
            color: brandNavy,
            background: activeView === 'profile' ? accentTint : 'transparent',
            border: 'none',
            width: '100%',
            font: 'inherit',
            textAlign: 'left',
          }}
        >
          <span style={{ fontSize: 16, display: 'flex', flexShrink: 0, lineHeight: 0 }}>
            <UserOutlined />
          </span>
          <Text style={{ color: 'inherit' }}>Profile</Text>
        </button>
      </div>
    </div>
  )
}

export default SetupNavigationPanel
