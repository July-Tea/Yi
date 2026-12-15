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
    return window.yi.convert.onEvent((event) => {
      setProgress((p) => ({ ...p, [event.id]: event }))
      if ((event.stage === 'cleaning' || event.stage === 'reviewing') && event.total) return // 块级进度不刷新列表
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => void refresh(), 150)
      if (event.stage === 'complete') toast.success('转换完成')
      if (event.stage === 'error') toast.error('转换失败', { description: event.message })
    })
  }, [refresh])

  return { docs, folders, progress, loaded, refresh }
}
