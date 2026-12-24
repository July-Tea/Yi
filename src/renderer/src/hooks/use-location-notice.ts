import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import type { usePdfLocation } from '@/hooks/use-pdf-location'

/** 点击定位时的提示：正在找、没找到、扫描页要先识别。ocrReady 变了说明刚装好 OCR，接着找。 */
export function useLocationNotice(id: string, location: ReturnType<typeof usePdfLocation>, enabled: boolean, ocrReady: number, onSettings: () => void) {
  const lastOcrReady = useRef(ocrReady)
  useEffect(() => {
    if (lastOcrReady.current === ocrReady) return
    lastOcrReady.current = ocrReady
    if (location.notice?.kind === 'settings') location.retry()
  }, [ocrReady])
  const key = 'pdf-location-' + id
  useEffect(() => () => { toast.dismiss(key) }, [key])
  useEffect(() => {
    const notice = enabled ? location.notice : null
    if (!notice) { toast.dismiss(key); return }
    const options = { id: key }
    if (notice.kind === 'working') {
      toast.info(notice.message, { ...options, duration: Infinity, action: undefined, cancel: { label: '取消', onClick: location.dismiss } })
    } else if (notice.kind === 'settings' || notice.kind === 'ocr' || notice.kind === 'retry') {
      const settings = notice.kind === 'settings'
      const retry = notice.kind === 'retry'
      toast.info(notice.message, {
        ...options, duration: Infinity,
        action: { label: settings ? '打开服务设置' : retry ? '重试' : '识别并定位', onClick: (event) => {
          event.preventDefault()
          if (settings) onSettings()
          else location.retry()
        } },
        cancel: { label: retry ? '关闭' : '以后再说', onClick: retry ? location.dismiss : location.later }
      })
    } else {
      toast.info(notice.message, { ...options, duration: 3000, action: undefined, cancel: undefined })
    }
  }, [location.notice, key, enabled])
}
