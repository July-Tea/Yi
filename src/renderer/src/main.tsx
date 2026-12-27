import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ErrorBoundary } from 'react-error-boundary'
import { MotionConfig } from 'motion/react'
import { ThemeProvider } from 'next-themes'
import { Scrollbars } from '@/components/scrollbars'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { Toaster } from '@/components/ui/sonner'
import App from './App'
import '@/lib/reading' // 启动时套上阅读偏好
import '@/lib/smart-zoom'
import './index.css'

// 捏合只放大阅读区（各阅读区自己处理）；别处一律拦下，整个窗口不跟着缩放
window.addEventListener('wheel', (e) => { if (e.ctrlKey) e.preventDefault() }, { passive: false })

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
      <MotionConfig reducedMotion="user">
        <TooltipProvider>
          <ErrorBoundary
            onError={(error, info) => console.error('界面崩溃:', error instanceof Error ? error.stack : String(error), info.componentStack)}
            fallbackRender={({ resetErrorBoundary }) => (
              <div className="flex h-svh flex-col items-center justify-center gap-3 text-center">
                <p className="text-lg font-medium">界面出了点问题</p>
                <p className="text-muted-foreground text-sm">你的文档没有受影响，重新加载即可继续。</p>
                <Button onClick={() => { resetErrorBoundary(); location.reload() }}>重新加载</Button>
              </div>
            )}
          >
            <App />
            <Scrollbars />
          </ErrorBoundary>
          <Toaster position="bottom-right" offset={{ bottom: 72, right: 16 }} /* 让开面板最底下的发送框 */ />
        </TooltipProvider>
      </MotionConfig>
    </ThemeProvider>
  </StrictMode>
)

