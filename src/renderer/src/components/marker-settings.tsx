import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Check, Copy, Loader2, TriangleAlert } from 'lucide-react'
import type { ExtractEngine, MarkerMode, MarkerStatus } from '@shared/types'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

/* 与设置页其余分组保持同一套版式（组标题 + 圆角分隔行）。 */
function Group({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="grid gap-2">
      <div className="px-1">
        <h4 className="text-sm font-medium">{title}</h4>
        {note && <p className="text-muted-foreground mt-0.5 text-xs">{note}</p>}
      </div>
      <div className="bg-card divide-y overflow-hidden rounded-xl border">{children}</div>
    </section>
  )
}

function Row({ label, hint, children }: { label: string; hint?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex min-h-14 items-center justify-between gap-6 px-4 py-3">
      <div className="min-w-0">
        <Label className="text-sm font-normal">{label}</Label>
        {hint && <p className="text-muted-foreground mt-0.5 text-xs leading-relaxed">{hint}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  )
}

/** 一条可复制的终端命令。 */
function Command({ text }: { text: string }) {
  const copy = async () => {
    await navigator.clipboard.writeText(text)
    toast.success('已复制命令')
  }
  return (
    <span className="bg-muted inline-flex w-fit max-w-full items-center gap-2 justify-self-start rounded-md py-1 pr-1.5 pl-2.5">
      <code className="truncate font-mono text-xs">{text}</code>
      <button type="button" onClick={() => void copy()} className="text-muted-foreground hover:text-foreground focus-visible:ring-ring shrink-0 rounded p-0.5 outline-none focus-visible:ring-2" aria-label={`复制命令：${text}`} title="复制命令">
        <Copy className="size-3.5" />
      </button>
    </span>
  )
}

/** 缺少前置依赖时的提示：说清缺什么、有什么后果、怎么装。整行铺开，不挤在说明文字里。 */
function Callout({ title, body, command, action }: { title: string; body: string; command: string; action: ReactNode }) {
  return (
    <div className="bg-destructive/5 flex items-start gap-3 px-4 py-3">
      <TriangleAlert className="text-destructive mt-0.5 size-4 shrink-0" />
      <div className="grid min-w-0 flex-1 gap-2">
        <div>
          <p className="text-sm font-medium">{title}</p>
          <p className="text-muted-foreground mt-0.5 text-xs leading-relaxed">{body}</p>
        </div>
        <Command text={command} />
      </div>
      <div className="shrink-0">{action}</div>
    </div>
  )
}

const errorText = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+': Error: /, '')

/** Marker 的状态与操作。路径是还没保存的输入值，只在进入页面、失焦和安装结束时重新查询。 */
function useMarker(path: string) {
  const [status, setStatus] = useState<MarkerStatus | null>(null)
  const [line, setLine] = useState('')
  const [busy, setBusy] = useState(false)
  const latest = useRef(path)
  latest.current = path

  const refresh = useCallback(async () => {
    const s = await window.yi.marker.status({ path: latest.current })
    setStatus(s)
    setBusy(s.installing)
    if (s.line) setLine(s.line)
  }, [])

  useEffect(() => {
    void refresh()
    return window.yi.marker.onEvent((e) => {
      if (e.phase === 'line' && e.line) setLine(e.line)
    })
  }, [refresh])

  const install = async () => {
    setBusy(true)
    setLine('')
    try {
      await window.yi.marker.install()
      toast.success('Marker 已安装')
    } catch (e) {
      toast.error('安装没有完成', { description: errorText(e) })
    } finally {
      await refresh()
      setBusy(false)
    }
  }
  const uninstall = async () => {
    try {
      await window.yi.marker.uninstall()
      toast.success('已卸载 Marker')
    } catch (e) {
      toast.error('卸载失败', { description: errorText(e) })
    }
    await refresh()
  }
  return { status, line, busy, refresh, install, uninstall }
}

const engines: { id: ExtractEngine; title: string; body: string }[] = [
  { id: 'datalab', title: 'Datalab 云端', body: '精度高，保留插图。按页计费，PDF 会上传到 Datalab。' },
  { id: 'marker', title: 'Marker 本机', body: '免费，PDF 不出本机。用到时才启动，转完就退出。' }
]

/** 分段开关：两个选项并排，选中的一个浮起来。 */
function EngineSwitch({ value, onChange }: { value: ExtractEngine; onChange(v: ExtractEngine): void }) {
  return (
    <div role="radiogroup" aria-label="PDF 提取方式" className="bg-muted inline-flex rounded-lg p-0.5">
      {engines.map(({ id, title }) => {
        const on = value === id
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(id)}
            className={cn(
              'focus-visible:ring-ring h-8 rounded-md px-3.5 text-sm transition-[background-color,color,box-shadow] outline-none focus-visible:ring-2',
              on ? 'bg-background text-foreground font-medium shadow-sm' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            {title}
          </button>
        )
      })}
    </div>
  )
}

function Badge({ badge }: { badge: { text: string; ok: boolean } | null }) {
  if (!badge) return null
  return (
    <span className={cn('flex items-center gap-1.5 text-xs', badge.ok ? 'text-muted-foreground' : 'text-destructive')}>
      <i className={cn('size-1.5 rounded-full', badge.ok ? 'bg-emerald-500' : 'bg-destructive')} />
      {badge.text}
    </span>
  )
}

const modes: { id: MarkerMode; label: string }[] = [
  { id: 'balanced', label: '均衡（推荐）' },
  { id: 'vllm', label: '高精度' },
  { id: 'fast', label: '快速' },
  { id: 'no_ocr', label: '仅文本层' },
  { id: 'auto', label: '自动' }
]

interface Props {
  engine: ExtractEngine
  onEngine(v: ExtractEngine): void
  /** Datalab 的密钥是否已填 */
  datalabReady: boolean
  /** Datalab 的输入行（由设置页提供，沿用它的表单控件） */
  datalabRows: ReactNode
  mode: MarkerMode
  path: string
  onMode(m: MarkerMode): void
  onPath(p: string): void
}

/** 「服务 → PDF 提取」：选引擎，并显示该引擎自己的设置。 */
export function ExtractSettings({ engine, onEngine, datalabReady, datalabRows, mode, path, onMode, onPath }: Props) {
  const { status, line, busy, refresh, install, uninstall } = useMarker(path)
  const custom = path.trim().length > 0
  const needsLlama = mode === 'balanced' || mode === 'vllm'

  const markerBadge = !status ? null : busy ? { text: '安装中', ok: true } : status.installed ? { text: '已就绪', ok: true } : { text: '未安装', ok: false }
  const datalabBadge = datalabReady ? { text: '已配置', ok: true } : { text: '未填写密钥', ok: false }
  const state = !status ? '检查中…' : status.installed ? `已安装${status.version ? ' · ' + status.version : ''}${status.managed ? '' : ' · 使用你指定的路径'}` : custom ? '指定的路径不可用' : '未安装'

  const current = engines.find((e) => e.id === engine)!

  return (
    <Group title="PDF 提取" note="把 PDF 转成 Markdown 与图片的方式。">
      <div className="grid gap-2.5 px-4 py-3.5">
        <div className="flex items-center justify-between gap-4">
          <EngineSwitch value={engine} onChange={onEngine} />
          <Badge badge={engine === 'datalab' ? datalabBadge : markerBadge} />
        </div>
        <p className="text-muted-foreground text-xs leading-relaxed">{current.body}</p>
      </div>

      {engine === 'datalab' ? (
        datalabRows
      ) : (
        <>
          <Row label="运行环境" hint={busy ? <span className="block max-w-80 truncate" title={line}>{line || '准备中…'}</span> : state}>
            {busy ? (
              <>
                <Loader2 className="text-muted-foreground size-4 animate-spin" />
                <Button variant="outline" size="sm" onClick={() => void window.yi.marker.cancelInstall()}>取消</Button>
              </>
            ) : status?.installed && status.managed ? (
              <Button variant="outline" size="sm" onClick={() => void uninstall()}>卸载</Button>
            ) : status && !status.installed && !custom && status.uv ? (
              <Button size="sm" onClick={() => void install()}>安装</Button>
            ) : null}
          </Row>
          {status && !status.installed && !custom && !status.uv && !busy && (
            <Callout
              title="一键安装需要先有 uv"
              body="uv 负责准备 Marker 的运行环境。在终端运行下面的命令，装好后点「重新检测」。"
              command="brew install uv"
              action={<Button variant="outline" size="sm" onClick={() => void refresh()}>重新检测</Button>}
            />
          )}
          <Row label="识别模式" hint="均衡对应 Datalab 的 Balanced。">
            <Select value={mode} onValueChange={(v) => onMode(v as MarkerMode)}>
              <SelectTrigger size="sm" className="w-36"><SelectValue /></SelectTrigger>
              <SelectContent>{modes.map((m) => <SelectItem key={m.id} value={m.id}>{m.label}</SelectItem>)}</SelectContent>
            </Select>
          </Row>
          {status && !status.llama && needsLlama && (
            <Callout
              title="没有找到 llama.cpp"
              body="这个模式靠它运行视觉模型。没装时会按快速模式转换，不提取插图。在终端运行下面的命令，装好后点「重新检测」。"
              command="brew install llama.cpp"
              action={<Button variant="outline" size="sm" onClick={() => void refresh()}>重新检测</Button>}
            />
          )}
          {!needsLlama && (
            <p className="text-muted-foreground px-4 py-2.5 text-xs leading-relaxed">快速和仅文本层模式不提取插图；需要插图请用均衡模式或 Datalab。</p>
          )}
          <Row label="自备的 marker_single" hint="已经装过 Marker 时填它的路径；留空则使用 Yi 安装的那份。">
            <Input className="h-8 w-72" value={path} placeholder="例如 /opt/homebrew/bin/marker_single" onChange={(e) => onPath(e.target.value)} onBlur={() => void refresh()} />
          </Row>
          <p className="text-muted-foreground px-4 py-2.5 text-xs leading-relaxed">首次转换会先下载模型。长文档按页分段处理，中断后重试会接着做。模型权重对个人和年收入低于 500 万美元的团队免费。</p>
        </>
      )}
    </Group>
  )
}

