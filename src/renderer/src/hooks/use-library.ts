import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { ConvertEvent, DocRecord, FolderRecord } from '@shared/types'

/** 文档库列表 + 转换进度的单一数据源。 */
export function useLibrary() {
  const [docs, setDocs] = useState<DocRecord[]>([])
  const [folders, setFolders] = useState<FolderRecord[]>([])
  const [progress, setProgress] = useState<Record<string, ConvertEvent>>({})
  const [loaded, setLoaded] = useState(false)
  const timer = useRef<number>(undefined)

  const refresh = useCallback(async () => {
    const state = await window.yi.library.list()
    setDocs(state.docs)
    setFolders(state.folders)
    setLoaded(true)
  }, [])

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
        if (event.incomplete) toast.warning('复核未完成', { description: '右键点左侧文档可补跑没完成的部分' })
        else toast.success(what + '完成')
      }
      if (event.stage === 'error') toast.error(what + '失败', { description: event.message })
    })
    return () => { offTranslate(); offConvert() }
  }, [refresh])

  return { docs, folders, progress, loaded, refresh }
}
