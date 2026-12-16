/** ⌘, 打开设置；⌘+ / ⌘- 调正文字号，⌘0 回到默认。 */
import { useEffect } from 'react'
import { toast } from 'sonner'
import { DEFAULTS, SIZE, currentReading, setReading } from '@/lib/reading'

export function useReadingKeys(openSettings: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.defaultPrevented) return // ⌘0 先让给「放大复位」
      if (e.key === ',') { e.preventDefault(); openSettings(); return }
      const step = e.key === '=' || e.key === '+' ? 1 : e.key === '-' || e.key === '_' ? -1 : 0
      if (!step && e.key !== '0') return
      e.preventDefault() // 同时挡住菜单自带的整窗缩放
      const size = step ? Math.min(SIZE.max, Math.max(SIZE.min, currentReading().size + step)) : DEFAULTS.size
      setReading({ size })
      toast(`正文字号 ${size}`, { id: 'reading-size', duration: 1200 })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openSettings])
}
