/** 阅读时点图片放大：先适应窗口，再点一下看原始大小。 */
import { useEffect, useState, type RefObject } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'

/** view：右键「放大查看」送来的图片，任何页面都能看；换成新对象就打开。 */
export function Lightbox({ root, enabled, view }: { root: RefObject<HTMLDivElement | null>; enabled: boolean; view: { src: string } | null }) {
  const [src, setSrc] = useState<string | null>(null)
  const [actual, setActual] = useState(false)
  useEffect(() => { if (view) { setActual(false); setSrc(view.src) } }, [view])
  useEffect(() => {
    const el = root.current
    if (!el || !enabled) return
    const click = (e: MouseEvent) => {
      const img = e.target as HTMLImageElement
      if (img.tagName !== 'IMG' || !img.closest('.reading') || img.closest('a') || !img.naturalWidth) return
      e.stopPropagation()
      setActual(false)
      setSrc(img.currentSrc || img.src)
    }
    el.addEventListener('click', click, true)
    return () => el.removeEventListener('click', click, true)
  }, [root, enabled])
  return (
    <Dialog open={src !== null} onOpenChange={(open) => !open && setSrc(null)}>
      <DialogContent className="flex h-[92vh] w-[94vw] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none" aria-describedby={undefined}>
        <DialogTitle className="sr-only">查看图片</DialogTitle>
        <DialogDescription className="sr-only">点击图片在适应窗口和原始大小之间切换</DialogDescription>
        <div className="flex min-h-0 flex-1 overflow-auto bg-white p-6" onClick={(e) => e.target === e.currentTarget && setSrc(null)}>
          {src && <img src={src} alt="" draggable={false} onClick={() => setActual((a) => !a)} className={cn('m-auto', actual ? 'max-w-none cursor-zoom-out' : 'max-h-full min-h-0 max-w-full cursor-zoom-in object-contain')} />}
        </div>
      </DialogContent>
    </Dialog>
  )
}
