import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ConfigProvider } from 'antd'
import './index.css'
import App from './App.jsx'
import { brandNavy, brandOrange, primaryTagStyle } from './tagStyles.js'

export { primaryTagStyle }

createRoot(document.getElementById('root')).render(
  <StrictMode>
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
      <App />
    </ConfigProvider>
  </StrictMode>,
)
