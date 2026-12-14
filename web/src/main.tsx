import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { installDemoApi } from './demo/demoApi'

// 公开 Demo 是显式构建目标（VITE_DEMO_MODE=true）；桌面/本地默认真实模式。
if (import.meta.env.VITE_DEMO_MODE === 'true') installDemoApi()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
