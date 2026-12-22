import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { PairRow, TranslateEvent } from '@shared/types'

/** 某文档原文文件的逐段译文状态。 */
export function usePairs(id: string, file: string) {
  const [rows, setRows] = useState<PairRow[] | null>(null)
  const [language, setLanguage] = useState('')
  const [running, setRunning] = useState(false)

  const load = useCallback(async () => {
    const state = await window.yi.translate.load(id, file)
    setRows(state.rows)
    setLanguage(state.language)
    setRunning(state.running)
  }, [id, file])

  useEffect(() => {
    setRows(null)
    void load().catch(() => setRows([]))
    // 流式事件一帧只提交一次：长文档里每个事件都重排全部段落会卡
    const queued = new Map<number, Partial<PairRow>>()
    let frame = 0
    const flush = () => {
      frame = 0
      if (!queued.size) return
      const batch = new Map(queued)
      queued.clear()
      setRows((prev) => prev && prev.map((r) => (batch.has(r.index) ? { ...r, ...batch.get(r.index) } : r)))
    }
    const off = window.yi.translate.onEvent((e: TranslateEvent) => {
      if (e.id !== id || e.file !== file) return
      if (e.type === 'end') {
        cancelAnimationFrame(frame)
        flush()
        setRunning(false)
        if (e.saveError) toast.error('译文没有保存到磁盘', { description: e.saveError })
        else if (!e.cancelled) e.failed ? toast.warning(`翻译完成，${e.failed} 段失败`, { description: e.reason }) : toast.success('翻译完成')
        return
      }
      setRunning(true)
      queued.set(e.row.index, { ...queued.get(e.row.index), ...e.row })
      frame ||= requestAnimationFrame(flush)
    })
    return () => { cancelAnimationFrame(frame); off() }
  }, [id, file, load])

  const stats = useMemo(() => {
    const list = (rows ?? []).filter((r) => !r.verbatim)
    return {
      total: list.length,
      done: list.filter((r) => r.status === 'done').length,
      failed: list.filter((r) => r.status === 'failed').length,
      stale: list.filter((r) => r.status === 'stale').length
    }
  }, [rows])

  const start = useCallback(
    async (indices?: number[]) => {
      try {
        setRunning(true)
        await window.yi.translate.start(id, file, indices)
      } catch (e) {
        setRunning(false)
        toast.error('无法开始翻译', { description: e instanceof Error ? e.message.replace(/^Error invoking remote method.*?Error: /, '') : String(e) })
      }
    },
    [id, file]
  )

  return {
    rows, language, running, stats, start, reload: load,
    cancel: () => window.yi.translate.cancel(id, file),
    saveRow: async (index: number, text: string) => {
      await window.yi.translate.saveRow(id, file, index, text)
      setRows((prev) => prev && prev.map((r) => (r.index === index ? { ...r, translation: text, status: 'done', manual: true } : r)))
    }
  }
}
