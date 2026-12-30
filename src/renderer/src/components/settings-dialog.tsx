import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useTheme } from 'next-themes'
import { toast } from 'sonner'
import { Bell, BookOpen, Check, Info, ListChecks, SlidersHorizontal, Waypoints, X } from 'lucide-react'
import type { AppInfo, Settings } from '@shared/types'
import { NoticeSettings } from '@/components/notice-settings'
import { OcrSettings } from '@/components/ocr-settings'
import { ReadingSettings } from '@/components/reading-settings'
import { RuleSettings, type RuleSide } from '@/components/rule-settings'
import { ModelSource } from '@/components/claude-settings'
import { ModelTest } from '@/components/model-test'
import { Group, Row } from '@/components/settings-row'
import { SettingsLeave, settingsChanges } from '@/components/settings-leave'
import logo from '../../../../logo/logo.svg'
import { useClaude, useCodex } from '@/lib/claude'
import { forgetMisses } from '@/lib/twins'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogClose } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'

type Section = 'general' | 'notices' | 'reading' | 'services' | 'rules' | 'about'
/** 改了这些就是换了模型 */
const MODEL_KEYS = ['agentClaude', 'agentCodex', 'workerClaude', 'workerCodex', 'agentBaseUrl', 'agentModel', 'agentKey', 'baseUrl', 'model', 'apiKey'] as const
const languages = ['简体中文', '繁體中文', 'English', '日本語', '한국어', 'Français', 'Deutsch', 'Español']

/* ── 主题选择：三张迷你窗口缩略图，直接看到会变成什么样 ── */

const swatch = {
  light: { bg: '#fcfcfd', side: '#f3f4f6', line: '#d6d9de', ink: '#2b2f36' },
  dark: { bg: '#0f1114', side: '#0a0b0d', line: '#2c3037', ink: '#d8dbe0' }
}

function Mini({ tone }: { tone: 'light' | 'dark' }) {
  const c = swatch[tone]
  return (
    <div className="flex h-full" style={{ background: c.bg }}>
      <div className="w-[28%] space-y-1 p-1.5" style={{ background: c.side, borderRight: `1px solid ${c.line}` }}>
        <i className="block h-1 w-3/4 rounded-full" style={{ background: c.ink }} />
        <i className="block h-1 w-1/2 rounded-full" style={{ background: c.line }} />
        <i className="block h-1 w-2/3 rounded-full" style={{ background: c.line }} />
      </div>
      <div className="flex-1 space-y-1.5 p-2">
        <i className="block h-1.5 w-2/3 rounded-full" style={{ background: c.ink }} />
        <i className="block h-1 w-full rounded-full" style={{ background: c.line }} />
        <i className="block h-1 w-5/6 rounded-full" style={{ background: c.line }} />
        <i className="block h-1 w-1/2 rounded-full" style={{ background: c.line }} />
      </div>
    </div>
  )
}

const themeOptions = [
  { id: 'system', label: '跟随系统' },
  { id: 'light', label: '浅色' },
  { id: 'dark', label: '深色' }
] as const

function ThemePicker({ value, onChange }: { value: string; onChange(v: string): void }) {
  return (
    <div role="radiogroup" aria-label="主题" className="grid grid-cols-3 gap-3 p-4">
      {themeOptions.map(({ id, label }) => {
        const on = value === id
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={label}
            onClick={() => onChange(id)}
            className="group grid gap-2 rounded-lg outline-none "
          >
            <span
              className={cn(
                'relative block aspect-[16/10] overflow-hidden rounded-lg border transition-shadow',
                on ? 'ring-foreground ring-2 ring-offset-2 ring-offset-card' : 'group-hover:ring-border group-hover:ring-2'
              )}
            >
              {id === 'system' ? (
                <>
                  <div className="absolute inset-0"><Mini tone="light" /></div>
                  <div className="absolute inset-0" style={{ clipPath: 'polygon(100% 0, 100% 100%, 0 100%)' } as CSSProperties}><Mini tone="dark" /></div>
                </>
              ) : (
                <Mini tone={id} />
              )}
            </span>
            <span className={cn('flex items-center justify-center gap-1 text-xs', on ? 'text-foreground font-medium' : 'text-muted-foreground')}>
              {on && <Check className="size-3" />}{label}
            </span>
          </button>
        )
      })}
    </div>
  )
}

/* ── 对话框 ── */

export function SettingsDialog({ open, onOpenChange, locationRequest, promptsRequest, onOcrReady }: { open: boolean; onOpenChange(open: boolean): void; locationRequest: number; /** 从「/」菜单来管理提示词 */ promptsRequest: number; onOcrReady(): void }) {
  const [value, setValue] = useState<Settings | null>(null)
  const [initial, setInitial] = useState('')
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [section, setSection] = useState<Section>('general')
  const [side, setSide] = useState<RuleSide>('scribe')
  const { theme, setTheme } = useTheme()
  const claude = useClaude(open && section === 'services')
  const codex = useCodex(open && section === 'services')
  const seenRequest = useRef(0)
  useEffect(() => { if (locationRequest) setSection('services') }, [locationRequest])
  useEffect(() => { if (promptsRequest) { setSection('rules'); setSide('ask') } }, [promptsRequest])

  useEffect(() => {
    if (!open) return
    void window.yi.settings.get().then((s) => { setValue(s); setInitial(JSON.stringify(s)) })
    void window.yi.app.info().then(setInfo)
  }, [open])
  const dirty = useMemo(() => value !== null && JSON.stringify(value) !== initial, [value, initial])
  /** 没保存就要走：settings 只关设置，window 是关窗口或退出 */
  const [leaving, setLeaving] = useState<'settings' | 'window' | null>(null)
  const [saving, setSaving] = useState(false)
  const leave = useRef(() => {})
  leave.current = () => {
    if (leaving) return stay() // 已经在问了：再按一次是收回
    if (dirty) setLeaving('settings')
    else onOpenChange(false)
  }
  const stay = () => setLeaving(null)
  // 关窗口、⌘Q：主进程先拦下来，到这里问
  const holding = open && dirty
  useEffect(() => { window.yi.app.hold(holding); return () => window.yi.app.hold(false) }, [holding])
  useEffect(() => window.yi.app.onAskLeave(() => setLeaving('window')), [])
  const gone = () => {
    const where = leaving
    setLeaving(null)
    onOpenChange(false)
    if (where === 'window') window.yi.app.leave()
  }
  // ⌘W 和 Esc 一样只关设置；页面拦下了，菜单里的「关闭窗口」就不会再执行
  useEffect(() => {
    if (!open) return
    const key = (e: KeyboardEvent) => {
      if (!e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.code !== 'KeyW') return
      e.preventDefault()
      e.stopPropagation()
      leave.current()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [open, onOpenChange])
  if (!value) return null

  /** Agent 用的是本机的程序，没有接口地址可沿用 */
  const local = !!(value.agentClaude || value.agentCodex)
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setValue({ ...value, [k]: v })
  const text = (k: 'baseUrl' | 'model' | 'agentBaseUrl' | 'agentModel', placeholder?: string) => (
    <Input className="h-8 w-72" value={value[k]} placeholder={placeholder} onChange={(e) => set(k, e.target.value)} />
  )
  const secret = (k: 'apiKey' | 'agentKey', id: string, placeholder = '未设置') => (
    <Input id={id} className="h-8 w-72" type="password" autoComplete="off" placeholder={placeholder} value={value[k]} onChange={(e) => set(k, e.target.value)} />
  )
  const copyDiagnostics = async () => {
    if (!info) return
    await navigator.clipboard.writeText(`Yi ${info.version} · Electron ${info.electron} · Chromium ${info.chrome} · Node ${info.node} · ${info.platform}`)
    toast.success('已复制诊断信息')
  }
  const save = async () => {
    const changed = MODEL_KEYS.some((k) => value[k] !== (JSON.parse(initial) as Settings)[k])
    const busy = changed ? await window.yi.settings.busy().catch(() => 0) : 0
    await window.yi.settings.set(value)
    forgetMisses()
    toast.success('设置已保存', busy ? { description: `正在处理的 ${busy} 篇仍用原来的模型做完，之后开始的用新模型。` } : undefined)
  }
  const saveAndLeave = async () => {
    setSaving(true)
    try { await save(); gone() } catch { toast.error('设置没有保存成功') } finally { setSaving(false) }
  }

  const nav = (id: Section, label: string, Icon: typeof Info) => (
    <TabsTrigger
      key={id}
      value={id}
      className="text-muted-foreground data-[state=active]:bg-accent data-[state=active]:text-foreground hover:text-foreground h-8 flex-none justify-start gap-2.5 rounded-md px-2.5 font-normal after:hidden data-[state=active]:font-medium"
    >
      <Icon className="size-4" />{label}
    </TabsTrigger>
  )

  return (
    <Dialog open={open} onOpenChange={(next) => { if (next) onOpenChange(true); else leave.current() }}>
      <DialogContent
        showCloseButton={false}
        // 正在改一条偏好时，Esc 只撤回这次修改，不关整个设置
        onEscapeKeyDown={(e) => { if ((e.target as HTMLElement | null)?.closest?.('[data-own-escape]')) e.preventDefault() }}
        className="h-[36rem] grid-rows-[minmax(0,1fr)] gap-0 overflow-hidden p-0 sm:max-w-[52rem]" aria-describedby={undefined}>
        <DialogTitle className="sr-only">设置</DialogTitle>
        <DialogDescription className="sr-only">外观、阅读、翻译、文档库、服务密钥与关于</DialogDescription>
        <Tabs value={section} onValueChange={(v) => setSection(v as Section)} orientation="vertical" className="h-full min-h-0 gap-0">
          <TabsList variant="line" className="bg-muted/30 h-full! w-48 shrink-0 items-stretch justify-start gap-0.5 rounded-none border-r px-3 pt-0 pb-3">
            <h2 className="-mx-3 mb-2 flex h-12 shrink-0 items-center border-b px-[1.375rem] text-left text-sm font-semibold">设置</h2>
            {nav('general', '通用', SlidersHorizontal)}
            {nav('services', '服务', Waypoints)}
            {nav('reading', '阅读', BookOpen)}
            {nav('notices', '通知', Bell)}
            {nav('rules', '指令', ListChecks)}
            <div className="flex-1" />
            {nav('about', '关于', Info)}
          </TabsList>

          <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
            {/* 固定标题栏：与左侧「设置」同一条 48px 横带，关闭按钮垂直居中，不随内容滚动 */}
            {section !== 'rules' && <header className="flex h-12 shrink-0 items-center justify-between border-b pr-3 pl-8">
              <h3 className="text-sm font-semibold">{{ general: '通用', notices: '通知', reading: '阅读', services: '服务', about: '关于' }[section]}</h3>
              <DialogClose asChild>
                <Button variant="ghost" size="icon" className="text-muted-foreground hover:text-foreground size-7" aria-label="关闭设置"><X className="size-4" /></Button>
              </DialogClose>
            </header>}
            {section === 'rules' ? <RuleSettings side={side} onSide={setSide} /> : <ScrollArea className="min-h-0 flex-1">
              <div className="grid gap-6 px-8 pt-5 pb-8">
                {section === 'general' && (
                  <>
                    <Group title="外观" note="立即生效，无需保存。">
                      <ThemePicker value={theme ?? 'system'} onChange={setTheme} />
                    </Group>
                    <Group title="翻译">
                      <Row label="目标语言" hint="已翻译的段落保持原语言，更换后新翻译的段落使用新语言。">
                        <Select value={value.targetLanguage} onValueChange={(v) => set('targetLanguage', v)}>
                          <SelectTrigger size="sm" className="w-32"><SelectValue /></SelectTrigger>
                          <SelectContent>{languages.map((l) => <SelectItem key={l} value={l}>{l}</SelectItem>)}</SelectContent>
                        </Select>
                      </Row>
                      <Row label="批注用 AI 对到另一种语言" hint="高亮、评论和问 AI 的标记在原文、译文上都看得到。打开时由翻译模型找出对应的词，每处调用一次；关掉只标到句子。">
                        <Switch checked={value.syncMarks} onCheckedChange={(v) => set('syncMarks', v)} />
                      </Row>
                    </Group>
                    <Group title="转录" note="导入 PDF 后的自动处理。">
                      <Row label="自动归档到已有文件夹" hint="转录完成后按内容放进你已有的、明显合适的文件夹；不会新建文件夹，拿不准就不动。">
                        <Switch checked={value.autoFile} onCheckedChange={(v) => set('autoFile', v)} />
                      </Row>
                      <Row label="转录完成后自动翻译" hint="默认关闭。批量导入时尤其会消耗较多额度。">
                        <Switch checked={value.autoTranslate} onCheckedChange={(v) => set('autoTranslate', v)} />
                      </Row>
                    </Group>
                    <Group title="文档库" note="每份文档一个文件夹，PDF、稿子、译文和图片都在里面。">
                      <Row label="存放位置">
                        <span className="text-muted-foreground max-w-56 truncate text-xs" dir="rtl" title={value.libraryDir}>{'‎'}{value.libraryDir}</span>
                        <Button variant="outline" size="sm" onClick={async () => { const p = await window.yi.settings.pickLibraryDir(); if (p) set('libraryDir', p) }}>更改…</Button>
                      </Row>
                    </Group>
                  </>
                )}

                {section === 'notices' && <NoticeSettings value={value} onChange={set} />}

                {section === 'reading' && <ReadingSettings />}

                {section === 'services' && (
                  <>
                    <ModelSource title="Agent 模型" does="转录和对话" source={value.agentCodex ? 'codex' : value.agentClaude ? 'claude' : 'custom'} model={value.agentCodex || value.agentClaude} first="opus" claude={claude} codex={codex}
                      custom="用于转录和对话，需要 OpenAI 兼容的接口，并支持工具调用和图片输入。"
                      onPick={(from, m) => setValue({ ...value, agentClaude: from === 'claude' ? m : '', agentCodex: from === 'codex' ? m : '' })}
                      test={<ModelTest kind="agent" value={value} />}>
                      <Row label="接口地址">{text('agentBaseUrl', 'https://api.deepseek.com/v1')}</Row>
                      <Row label="模型">{text('agentModel', '例如 gpt-6.2-sol')}</Row>
                      <Row label="API Key" htmlFor="agentKey">{secret('agentKey', 'agentKey')}</Row>
                    </ModelSource>
                    <ModelSource title="翻译模型（可选）" does="翻译、命名和归档" reminds source={value.workerCodex ? 'codex' : value.workerClaude ? 'claude' : 'custom'} model={value.workerCodex || value.workerClaude} first="sonnet" claude={claude} codex={codex}
                      custom="想用更快或更便宜的模型翻译时再填。留空的项沿用 Agent 模型。"
                      onPick={(from, m) => setValue({ ...value, workerClaude: from === 'claude' ? m : '', workerCodex: from === 'codex' ? m : '' })}
                      test={<ModelTest kind="worker" value={value} />}>
                      <Row label="接口地址">{text('baseUrl', (!local && value.agentBaseUrl) || '沿用 Agent 模型')}</Row>
                      <Row label="模型">{text('model', (!local && value.agentModel) || '沿用 Agent 模型')}</Row>
                      <Row label="API Key" htmlFor="apiKey" hint="换了接口地址时，记得填对应的密钥。">{secret('apiKey', 'apiKey', '沿用 Agent 模型')}</Row>
                    </ModelSource>
                    <p className="text-muted-foreground px-1 text-xs">密钥保存在本机用户目录（仅你可读），不会写入文档，也不会出现在日志里。</p>
                    <OcrSettings locationRequest={locationRequest} seen={seenRequest} onOcrReady={onOcrReady} />
                  </>
                )}

                {section === 'about' && (
                  <>
                    <div className="flex flex-col items-start gap-4 pb-1">
                      <div className="flex items-center gap-4">
                        <img src={logo} alt="" className="size-16 rounded-[22%] shadow-sm" draggable={false} />
                        <div className="grid gap-1.5">
                          <span className="font-serif text-4xl leading-none font-medium tracking-tight">Yi</span>
                          {info && <span className="bg-muted w-fit rounded-full px-2.5 py-0.5 text-xs tabular-nums">版本 {info.version}</span>}
                        </div>
                      </div>
                      <p className="text-muted-foreground max-w-xs text-sm leading-relaxed">把 PDF 转成干净的 Markdown，再逐段翻译、对照阅读、随手校对。</p>
                    </div>
                    {info && (
                      <Group title="运行环境">
                        <Row label="系统" className="min-h-11 py-2"><span className="text-muted-foreground text-sm">{info.platform}</span></Row>
                        <Row label="Electron" className="min-h-11 py-2"><span className="text-muted-foreground text-sm tabular-nums">{info.electron}</span></Row>
                        <Row label="Chromium" className="min-h-11 py-2"><span className="text-muted-foreground text-sm tabular-nums">{info.chrome}</span></Row>
                        <Row label="Node" className="min-h-11 py-2"><span className="text-muted-foreground text-sm tabular-nums">{info.node}</span></Row>
                      </Group>
                    )}
                    <Group title="排查问题" note="日志只记录运行状态，不含文档内容和密钥；反馈问题时可以附上。">
                      <Row label="运行日志"><Button variant="outline" size="sm" onClick={() => void window.yi.app.reveal('log')}>在访达中显示</Button></Row>
                      <Row label="配置目录"><Button variant="outline" size="sm" onClick={() => void window.yi.app.reveal('config')}>打开</Button></Row>
                      <Row label="诊断信息"><Button variant="outline" size="sm" onClick={() => void copyDiagnostics()}>复制</Button></Row>
                    </Group>
                  </>
                )}
              </div>
            </ScrollArea>}

            {section !== 'about' && ((section !== 'reading' && section !== 'rules') || dirty) && (
              <footer className="flex h-14 shrink-0 items-center justify-between gap-2 border-t px-8">
                <span className="text-muted-foreground text-xs">{dirty ? '有未保存的更改' : ''}</span>
                <div className="flex gap-2">
                  <Button variant="ghost" size="sm" onClick={() => leave.current()}>取消</Button>
                  <Button size="sm" disabled={!dirty || saving} onClick={() => void saveAndLeave()}>保存</Button>
                </div>
              </footer>
            )}
          </div>
        </Tabs>
        <SettingsLeave open={!!leaving} changes={dirty ? settingsChanges(JSON.parse(initial) as Settings, value) : []} saving={saving} onStay={stay} onDrop={gone} onSave={() => void saveAndLeave()} />
      </DialogContent>
    </Dialog>
  )
}
