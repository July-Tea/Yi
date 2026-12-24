import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { ConvertEvent, LibraryState } from '@shared/types'

/** 文档库列表 + 转换进度的单一数据源。 */
export function useLibrary() {
  const [library, setLibrary] = useState<LibraryState>({ docs: [], folders: [], order: [] })
  const [progress, setProgress] = useState<Record<string, ConvertEvent>>({})
  const [loaded, setLoaded] = useState(false)
  const timer = useRef<number>(undefined)
  const edits = useRef(0)
  const pending = useRef(0)

  /** 几篇同时在转录，提醒里要说清是哪一篇 */
  const titles = useRef(new Map<string, string>())
  titles.current = new Map(library.docs.map((d) => [d.id, d.title]))

  const refresh = useCallback(async () => {
    const seen = edits.current
    const state = await window.yi.library.list()
    if (seen !== edits.current || pending.current) return // 读的时候又拖了一下：以那次存完后的刷新为准
    setLibrary(state)
    setLoaded(true)
  }, [])
  /** 先改界面再存盘，松手就到位；存不成时刷新会把界面恢复成磁盘上的样子。 */
  const edit = useCallback(async (change: (s: LibraryState) => LibraryState, save: () => Promise<void>) => {
    edits.current++
    pending.current++
    setLibrary(change)
    try { await save() } finally { pending.current--; void refresh() }
  }, [refresh])

  useEffect(() => {
    void refresh()
    // 补上订阅之前的进度；期间已收到的新事件优先。
    void window.yi.convert.progress().then((events) => setProgress((p) => ({ ...Object.fromEntries(events.map((e) => [e.id, e])), ...p })))
    // 翻译开始、结束时刷新列表（「翻译中」标记、是否已有译文）
    const translating = new Set<string>()
    const offTranslate = window.yi.translate.onEvent((e) => {
      if (e.type === 'end') translating.delete(e.id)
      else if (translating.has(e.id)) return
      else translating.add(e.id)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => void refresh(), 150)
    })
    const offConvert = window.yi.convert.onEvent((event) => {
      setProgress((p) => ({ ...p, [event.id]: event }))
      if ((event.stage === 'extracting' || event.stage === 'cleaning' || event.stage === 'reviewing') && event.total) return // 块级进度不刷新列表
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => void refresh(), 150)
      const what = event.reviewOnly ? '复核' : '转换'
      if (event.stage === 'complete') {
        if (event.incomplete) toast.warning('复核未完成', { description: event.reason ?? '右键点左侧文档可补跑没完成的部分' })
        else {
          const s = event.summary
          const did = [s?.figures && `截回 ${s.figures} 张图`, s?.rescued && `对照原页修好 ${s.rescued} 处`].filter(Boolean)
          toast.success(what + '完成', did.length ? { description: did.join('，') } : undefined)
        }
      }
      if (event.stage === 'error') toast.error(what + '失败', { description: event.message })
    })
    // 转录：开始、停下、做完时刷新列表；要用户点头、而眼前不是那一篇时提醒一声
    const scribing = new Map<string, string>()
    const offScribe = window.yi.scribe.onEvent((e) => {
      if (e.type !== 'view') return
      const { state, ask, error } = e.view
      const away = !document.querySelector(`[data-scribe="${CSS.escape(e.id)}"]`)
      if (ask && away) toast.info(`《${titles.current.get(e.id) ?? '论文'}》在等你点头`, { id: 'scribe-ask-' + e.id, description: `Agent 想访问 ${ask.host}` })
      if (scribing.get(e.id) === state) return
      scribing.set(e.id, state)
      if (state === 'done') toast.success('转录完成', { description: titles.current.get(e.id) })
      if (state === 'paused' && error && away) toast.error('转录停下了', { description: `${titles.current.get(e.id) ?? '论文'}：${error}` })
      void refresh()
    })
    return () => { offTranslate(); offConvert(); offScribe() }
  }, [refresh])

  return { ...library, progress, loaded, refresh, edit }
}
