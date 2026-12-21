/** 阅读偏好：只影响显示，存在本机（与主题一样立即生效，不进设置文件）。 */
import { useSyncExternalStore } from 'react'
import type { OcrOptions } from '@shared/pdf-location'

export type ReadingPrefs = {
  clickLocation: boolean
  ocr: OcrOptions
  hideOcrHint: boolean
  font: 'serif' | 'sans' | 'wenkai'
  size: number
  leading: 'tight' | 'normal' | 'loose'
  width: 'narrow' | 'normal' | 'wide'
  paper: 'white' | 'warm'
}

export const DEFAULTS: ReadingPrefs = { clickLocation: true, ocr: { language: 'eng', path: '' }, hideOcrHint: false, font: 'serif', size: 16, leading: 'normal', width: 'normal', paper: 'white' }
export const SIZE = { min: 14, max: 22 }
const LEADING = { tight: 1.65, normal: 1.85, loose: 2.1 }
/** 版心按字数算（em），字号变了每行字数不变。 */
const WIDTH = { narrow: '36em', normal: '44em', wide: '56em' }

/* 中文栈里的西文字体用限定了字符范围的别名（见 index.css），免得引号、破折号被换成西文字形 */
const CJK = '"Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", "STSong"'
const SANS = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans CJK SC", sans-serif'
const WENKAI = '"LXGW WenKai", "霞鹜文楷"'
const FONTS = {
  serif: { zh: `"Yi Latin Serif", ${CJK}, serif`, en: `"Iowan Old Style", Charter, Georgia, ${CJK}, serif` },
  sans: { zh: SANS, en: SANS },
  wenkai: { zh: `${WENKAI}, ${CJK}, serif`, en: `${WENKAI}, ${CJK}, serif` }
}

const KEY = 'yi.reading'
const load = (): ReadingPrefs => {
  try {
    const saved = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } as ReadingPrefs
    // 存的值认不出来就用默认，免得版式整个失效
    return {
      clickLocation: saved.clickLocation !== false,
      ocr: {
        language: saved.ocr?.language === 'chi_sim' || saved.ocr?.language === 'eng+chi_sim' ? saved.ocr.language : 'eng',
        path: typeof saved.ocr?.path === 'string' ? saved.ocr.path : ''
      },
      hideOcrHint: saved.hideOcrHint === true,
      font: saved.font in FONTS ? saved.font : DEFAULTS.font,
      size: Math.min(SIZE.max, Math.max(SIZE.min, Number(saved.size) || DEFAULTS.size)),
      leading: saved.leading in LEADING ? saved.leading : DEFAULTS.leading,
      width: saved.width in WIDTH ? saved.width : DEFAULTS.width,
      paper: saved.paper === 'warm' ? 'warm' : 'white'
    }
  } catch {
    return DEFAULTS
  }
}

let current = load()
const listeners = new Set<() => void>()

function apply(p: ReadingPrefs) {
  const root = document.documentElement
  root.style.setProperty('--reading-font-zh', FONTS[p.font].zh)
  root.style.setProperty('--reading-font-en', FONTS[p.font].en)
  root.style.setProperty('--reading-size', `${p.size / 16}rem`)
  root.style.setProperty('--reading-leading', String(LEADING[p.leading]))
  root.style.setProperty('--reading-width', WIDTH[p.width])
  root.dataset.paper = p.paper
}
apply(current)

export function setReading(patch: Partial<ReadingPrefs>) {
  current = { ...current, ...patch }
  localStorage.setItem(KEY, JSON.stringify(current))
  apply(current)
  listeners.forEach((l) => l())
}

export const currentReading = () => current

export const useReading = () =>
  useSyncExternalStore((l) => { listeners.add(l); return () => void listeners.delete(l) }, () => current)

/** 本机装没装某个字体：量一段西文，和后备字体宽度不同就是装了。 */
export function hasFont(name: string): boolean {
  const ctx = document.createElement('canvas').getContext('2d')
  if (!ctx) return false
  const width = (font: string) => { ctx.font = `48px ${font}`; return ctx.measureText('abcdefgWiMl0123456789').width }
  return ['monospace', 'serif'].some((base) => width(`"${name}", ${base}`) !== width(base))
}
