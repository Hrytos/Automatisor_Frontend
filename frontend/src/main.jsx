import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { App as AntdApp, ConfigProvider } from 'antd'
import { PostHogProvider } from '@posthog/react'
import './index.css'
import App from './App.jsx'
import { brandNavy, brandOrange, primaryTagStyle } from './tagStyles.js'
import { initAnalytics, posthog } from './lib/analytics.js'
import { initCrisp } from './lib/crisp.js'
import { installStaleBundleReload } from './lib/staleBundleReload.js'
import { initSentry, SentryErrorBoundary } from './lib/sentry.js'

export { primaryTagStyle }

installStaleBundleReload()
initSentry()

initAnalytics()
initCrisp()

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
    <PostHogProvider client={posthog}>
      <ConfigProvider
        theme={{
          token: {
            colorPrimary: brandNavy,
            colorLink: brandNavy,
            colorLinkHover: '#1A1766',
            fontFamily: "'Inter', sans-serif",
          },
          components: {
            Button: {
              colorPrimary: brandNavy,
              colorPrimaryHover: '#1A1766',
              colorPrimaryActive: '#000030',
              primaryShadow: 'none',
              defaultShadow: 'none',
              dangerShadow: 'none',
            },
            Switch: {
              colorPrimary: brandOrange,
              colorPrimaryHover: '#F4763A',
            },
            Checkbox: {
              colorPrimary: brandOrange,
              colorPrimaryHover: '#F4763A',
            },
            Select: {
              optionSelectedBg: brandNavy,
              optionSelectedColor: '#fff',
            },
            Slider: {
              trackBg: brandOrange,
              trackHoverBg: '#F4763A',
              handleColor: brandOrange,
              handleActiveColor: brandOrange,
              dotActiveBorderColor: brandOrange,
            },
            Timeline: {
              tailColor: brandNavy,
              tailWidth: 1,
            },
          },
        }}
      >
        <SentryErrorBoundary>
          <App />
        </SentryErrorBoundary>
      </ConfigProvider>
    </PostHogProvider>
    </BrowserRouter>
  </StrictMode>,
)
