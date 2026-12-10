/** AI Markdown 清洗：分块、上下文衔接、断点缓存。从原 Python MarkdownCleaner 移植。 */
import OpenAI from 'openai'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CONTENT_PROMPT } from './prompt'
import { finalizeLayout } from './markup'
import { logger, ms } from './log'
import { splitParagraphs } from '@shared/paragraphs'

export { splitParagraphs }

const log = logger('cleaner')

const FIGURE_IMG = /^!\[[^\]]*\]\([^\n]+\)$/

/** 让模型在同一次请求里看到图片、重复 OCR 与图注。 */
export function groupFigures(blocks: string[]): string[] {
  const grouped: string[] = []
  let index = 0
  while (index < blocks.length) {
    let end = index + 1
    if (FIGURE_IMG.test(blocks[index].trim())) {
      for (let cursor = index + 1; cursor < Math.min(index + 40, blocks.length); cursor++) {
        if (/^(?:\*\*|#{1,6}\s*)?(?:Figure|Fig\.|图)\s*\d/i.test(blocks[cursor])) {
          end = cursor + 1
          break
        }
        if (/^#/.test(blocks[cursor])) break
      }
    } else if (/^(?:\*\*)?Table\s+\d+[.:]/i.test(blocks[index])) {
      let cursor = index + 1
      while (cursor < blocks.length && /^(?:\||<table\b|(?:\*\*)?Table\s+\d+[.:]|Note[:.]|Source[:.])/i.test(blocks[cursor]))
        cursor++
      end = cursor
    }
    const floating = end > index + 1
    const previous = grouped.length ? grouped[grouped.length - 1] : ''
    const interrupted =
      floating &&
      previous &&
      (previous.includes(' ') || previous === 'As' || previous === 'as') &&
      !/^(?:#|!\[|\||<table|\$\$)/.test(previous) &&
      !/[.!?:。！？：][\s*_]*$/.test(previous)
    let parts = blocks.slice(index, end)
    if (interrupted) {
      parts = [grouped.pop()!, ...parts]
      if (end < blocks.length && !/^(?:#|!\[|\||<table|\$\$)/.test(blocks[end])) {
        parts.push(blocks[end])
        end++
      }
    }
    grouped.push(parts.join('\n\n'))
    index = end
  }
  return grouped
}

export interface CleanerOptions {
  apiKey: string
  baseUrl: string
  model: string
  chunkParagraphs: number
  cacheDir?: string
  signal?: AbortSignal
  onProgress?: (current: number, total: number) => void
}

const outputCost = (value: string) => [...value].reduce((sum, ch) => sum + (ch.charCodeAt(0) < 128 ? 0.5 : 2), 0)

export class MarkdownCleaner {
  private client: OpenAI
  constructor(private opt: CleanerOptions) {
    this.client = new OpenAI({ apiKey: opt.apiKey, baseURL: opt.baseUrl, maxRetries: 0, timeout: 120_000 })
  }

  private async call(prompt: string, content: string): Promise<string> {
    const { baseUrl, model, cacheDir, signal } = this.opt
    const extra: Record<string, unknown> = {}
    try {
      if (new URL(baseUrl).hostname === 'api.deepseek.com') extra.thinking = { type: 'disabled' }
    } catch {
      /* 非法地址交给请求报错 */
    }
    let cachePath: string | undefined
    const body = {
      model,
      max_tokens: 8000,
      temperature: 0,
      messages: [
        { role: 'system' as const, content: prompt },
        { role: 'user' as const, content }
      ],
      ...extra
    }
    if (cacheDir) {
      const key = createHash('sha256')
        .update(JSON.stringify([baseUrl, model, 8000, 0, extra, prompt, content]))
        .digest('hex')
      cachePath = join(cacheDir, key + '.md')
      await mkdir(cacheDir, { recursive: true })
      await writeFile(join(cacheDir, key + '.request.json'), JSON.stringify(body, null, 2), 'utf8')
      try {
        const hit = await readFile(cachePath, 'utf8') // 复用已完成请求
        log.debug(`缓存命中 ${key.slice(0, 8)}（${hit.length} 字符）`)
        return hit
      } catch {
        /* 未命中 */
      }
    }
    const t = performance.now()
    let response
    try {
      response = await this.client.chat.completions.create(body, { signal })
    } catch (e) {
      log.error(`模型请求失败 ${ms(t)}ms status=${(e as { status?: number }).status ?? '-'}: ${e instanceof Error ? e.message : e}`)
      throw e
    }
    log.info(`模型响应 ${ms(t)}ms finish=${response.choices[0]?.finish_reason} tokens=${response.usage?.prompt_tokens ?? '?'}+${response.usage?.completion_tokens ?? '?'} 输入${content.length}字符`)
    if (cachePath) await writeFile(cachePath.replace(/\.md$/, '.response.json'), JSON.stringify(response, null, 2), 'utf8')
    const choice = response.choices[0]
    if (choice.finish_reason !== 'stop') log.error(`输出未完整结束 finish_reason=${choice.finish_reason}`)
    if (choice.finish_reason !== 'stop')
      throw new Error(`模型未完整结束输出（finish_reason=${choice.finish_reason}）；本次不会自动重试，请减小每块段落数。`)
    const result = choice.message.content?.trim()
    if (!result) throw new Error('模型返回空内容；本次不会自动重试。')
    if (cachePath) {
      await writeFile(cachePath + '.tmp', result, 'utf8')
      await rename(cachePath + '.tmp', cachePath)
    }
    return result
  }

  async organize(raw: string, writePartial?: (text: string) => Promise<void>): Promise<string> {
    const { chunkParagraphs } = this.opt
    if (chunkParagraphs < 1) throw new Error('每块段落数必须至少为 1')
    let paragraphs = groupFigures(splitParagraphs(raw))
    log.info(`开始清洗：原文 ${raw.length} 字符，分得 ${paragraphs.length} 个结构块，每块上限 ${chunkParagraphs} 段，模型 ${this.opt.model}`)

    // 无标签摘要与首页页脚需与标题一起编辑，而不是成为不可改的上文。
    let frontEnd = 0
    if (paragraphs.length && /^#\s+/.test(paragraphs[0])) {
      paragraphs.slice(1, 25).forEach((block, i) => {
        if (/(?:^|\n)(?:Email|E-mail|邮箱)\s*[:：]|mailto:|^Received\s*:|^©|^This is an Open Access article/i.test(block))
          frontEnd = i + 2
      })
      if (frontEnd) {
        const end = Math.min(frontEnd + 1, paragraphs.length)
        paragraphs = [paragraphs.slice(0, end).join('\n\n'), ...paragraphs.slice(end)]
      }
    }
    if (paragraphs.slice(0, 12).some((b) => /^#{1,6}\s+(?:Abstract|摘要)\s*$/i.test(b))) {
      let correspondenceEnd: number | null = null
      paragraphs.slice(0, 25).forEach((block, i) => {
        if (/(?:^|\n)(?:Email|E-mail|邮箱)\s*[:：]|mailto:/i.test(block)) correspondenceEnd = i + 1
      })
      if (correspondenceEnd !== null) {
        let end: number = correspondenceEnd
        if (end < paragraphs.length && paragraphs[end].startsWith('![')) end = Math.min(end + 2, paragraphs.length)
        paragraphs = [paragraphs.slice(0, end).join('\n\n'), ...paragraphs.slice(end)]
      }
    }

    const chunks: string[] = []
    let context = ''
    let rawContext = ''
    let pending = ''
    let sectionPath: string[] = []
    const metadataContext = paragraphs
      .slice(0, 30)
      .filter((b) => /DOI\s*:|mailto:|corresponding author|affiliation|<sup>[a-z]<\/sup>|通讯作者|邮箱/i.test(b))
      .join('\n\n')
      .slice(0, 6000)

    let start = 0
    while (start < paragraphs.length) {
      this.opt.signal?.throwIfAborted()
      this.opt.onProgress?.(start, paragraphs.length)
      let end = start
      let cost = outputCost(pending)
      while (end < Math.min(start + chunkParagraphs, paragraphs.length)) {
        const next = outputCost(paragraphs[end]) + 2
        if (end > start && cost + next > 6000) break // 保守的输出长度估计，非 tokenizer
        cost += next
        end++
      }
      let combined = context
      if (rawContext)
        combined = 'CLEANED PREVIOUS TAIL:\n' + context + '\n\nSOURCE PREVIOUS TAIL:\n' + rawContext
      if (sectionPath.length)
        combined =
          'SECTION PATH (established heading hierarchy; do not output):\n' + sectionPath.join('\n') + '\n\n' + combined
      if (metadataContext && start === 0)
        combined =
          'DOCUMENT METADATA SOURCE (reference only; output each value only where it belongs):\n' +
          metadataContext +
          '\n\n' +
          combined

      let original = paragraphs.slice(start, end).join('\n\n')
      if (pending) original = pending + '\n\n' + original
      const payload =
        'CONTEXT (do not output):\n' +
        (combined || '(none)') +
        '\n\nNEXT (preview only; do not output):\n' +
        paragraphs.slice(end, end + 2).join('\n\n') +
        '\n\nCURRENT CHUNK (output this only):\n' +
        original
      log.debug(`块 ${start + 1}-${end}/${paragraphs.length}，pending=${pending.length}字符，上下文=${combined.length}字符`)
      const cleaned = await this.call(CONTENT_PROMPT, payload)

      const blocks = splitParagraphs(cleaned)
      pending = end < paragraphs.length && blocks.length ? blocks.pop()! : ''
      chunks.push(...blocks)
      for (const block of blocks) {
        const heading = /^(#{1,6})\s+[^\n]+$/.exec(block)
        if (heading) {
          const level = heading[1].length
          sectionPath = sectionPath.filter((h) => h.split(' ', 1)[0].length < level)
          sectionPath.push(block)
        }
      }
      await writePartial?.(chunks.concat(pending ? [pending] : []).join('\n\n') + '\n')
      context = chunks.slice(-2).join('\n\n')
      rawContext = paragraphs.slice(Math.max(start, end - 2), end).join('\n\n')
      start = end
    }
    this.opt.onProgress?.(paragraphs.length, paragraphs.length)
    log.info(`清洗完成：输出 ${chunks.length} 个块，开始定稿排版`)
    return finalizeLayout(raw, chunks.join('\n\n'))
  }
}
