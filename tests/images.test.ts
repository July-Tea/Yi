import { beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ImageEdit } from '../src/shared/types'
import { EDITABLE, VIEWABLE, applyImage, assetFile, listImages, parseOp, restoreImage, undoImage, type ImageEngine } from '../src/main/images'
import { imageTools } from '../src/main/agent/image-tools'

/** 假引擎：不动像素，只把「做了什么」写进内容，并按操作给出尺寸。 */
const engine: ImageEngine & { calls: string[] } = {
  calls: [],
  async run(input, ext, op) {
    this.calls.push(op.op)
    if (op.op === 'view') return { data: input, width: 300, height: 100, srcWidth: 300, srcHeight: 100 }
    const size = op.op === 'crop' ? { w: 100, h: 100 } : op.op === 'rotate' ? { w: 100, h: 300 } : { w: 300, h: 100 }
    return { data: Buffer.from(`${input.toString()}+${op.op}`), width: size.w, height: size.h, srcWidth: 300, srcHeight: 100 }
  }
}

let folder = ''
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'yi-img-'))
  mkdirSync(join(folder, 'assets'))
  writeFileSync(join(folder, 'assets', 'a.png'), 'orig')
  writeFileSync(join(folder, 'assets', 'b.jpeg'), 'bbb')
  writeFileSync(join(folder, 'assets', 'anim.gif'), 'gif')
  engine.calls.length = 0
})

describe('参数校验', () => {
  it('裁切：数字、范围、单位', () => {
    expect(parseOp({ op: 'crop', x: 0, y: 0, width: 10, height: 20 })).toEqual({ op: 'crop', x: 0, y: 0, width: 10, height: 20, unit: 'px' })
    expect(parseOp({ op: 'crop', x: '5', y: 0, width: 10, height: 10 })).toMatchObject({ x: 5, unit: 'px' })
    expect(parseOp({ op: 'crop', x: 0.5, y: 0, width: 0.5, height: 1, unit: 'ratio' })).toMatchObject({ unit: 'ratio' })
    expect(() => parseOp({ op: 'crop', x: -1, y: 0, width: 1, height: 1 })).toThrow(/负数/)
    expect(() => parseOp({ op: 'crop', x: 0, y: 0, width: 0, height: 1 })).toThrow(/大于 0/)
    expect(() => parseOp({ op: 'crop', x: 0.6, y: 0, width: 0.6, height: 1, unit: 'ratio' })).toThrow(/不能超过 1/)
    expect(() => parseOp({ op: 'crop', x: 'abc', y: 0, width: 1, height: 1 })).toThrow(/x 要是一个数字/)
    expect(() => parseOp({ op: 'crop', x: 0, y: 0, width: 1, height: 1, unit: 'cm' })).toThrow(/unit/)
  })
  it('旋转：规整到 0–360，整圈无变化', () => {
    expect(parseOp({ op: 'rotate', degrees: -90 })).toEqual({ op: 'rotate', degrees: 270 })
    expect(parseOp({ op: 'rotate', degrees: 450 })).toEqual({ op: 'rotate', degrees: 90 })
    expect(() => parseOp({ op: 'rotate', degrees: 360 })).toThrow(/没有变化|不会有变化/)
    expect(() => parseOp({ op: 'rotate' })).toThrow(/degrees/)
  })
  it('翻转、缩放、裁空白', () => {
    expect(() => parseOp({ op: 'flip', axis: 'diagonal' })).toThrow(/axis/)
    expect(parseOp({ op: 'resize', width: 100.4 })).toEqual({ op: 'resize', width: 100 })
    expect(() => parseOp({ op: 'resize' })).toThrow(/scale/)
    expect(() => parseOp({ op: 'resize', scale: 2, width: 5 })).toThrow(/只能给一种/)
    expect(() => parseOp({ op: 'resize', scale: 0 })).toThrow(/大于 0/)
    expect(parseOp({ op: 'trim' })).toEqual({ op: 'trim', tolerance: 10, padding: 0 })
    expect(() => parseOp({ op: 'trim', tolerance: 300 })).toThrow(/0 到 255/)
    expect(() => parseOp({ op: 'sharpen' })).toThrow(/op 只能是/)
    expect(() => parseOp(undefined)).toThrow()
  })
})

describe('路径限制', () => {
  it('assets 下的图片可以，写法 assets/x、./assets/x、x 都认', async () => {
    for (const n of ['assets/a.png', './assets/a.png', 'a.png', 'ASSETS/a.png'.replace('ASSETS', 'assets')]) expect((await assetFile(folder, n, EDITABLE)).base).toBe('a.png')
  })
  it('拒绝越界、子目录、隐藏文件、绝对路径、不支持的格式、不存在的文件', async () => {
    for (const n of ['../a.png', 'assets/../a.png', 'assets/sub/a.png', '/etc/passwd', '.hidden.png', '', 'assets/', 'C:\\a.png']) await expect(assetFile(folder, n, EDITABLE)).rejects.toThrow(/路径不对|不支持|找不到/)
    await expect(assetFile(folder, 'anim.gif', EDITABLE)).rejects.toThrow(/不支持 .gif/)
    expect((await assetFile(folder, 'anim.gif', VIEWABLE)).base).toBe('anim.gif')
    await expect(assetFile(folder, 'nope.png', EDITABLE)).rejects.toThrow(/找不到图片 assets\/nope.png/)
  })
})

describe('修改、备份、还原、撤销', () => {
  it('改之前先备份原图；结果写入原文件', async () => {
    const e = await applyImage(folder, 'assets/a.png', { op: 'rotate', degrees: 90 }, engine)
    expect(readFileSync(join(folder, 'assets', 'a.png'), 'utf8')).toBe('orig+rotate')
    expect(e).toMatchObject({ file: 'assets/a.png', action: '顺时针旋转 90°', width: 100, height: 300, beforeWidth: 300, beforeHeight: 100 })
    expect(e.backup).toMatch(/^\.image-history\/a\.png\/.+\.png$/)
    expect(readFileSync(join(folder, e.backup), 'utf8')).toBe('orig')
    expect(existsSync(join(folder, 'assets', 'a.png.tmp'))).toBe(false)
  })
  it('引擎出错时原图不动，也不留备份', async () => {
    const bad: ImageEngine = { run: async () => { throw new Error('裁切区域超出图片范围') } }
    await expect(applyImage(folder, 'a.png', { op: 'crop', x: 0, y: 0, width: 999, height: 9 }, bad)).rejects.toThrow(/超出图片范围/)
    expect(readFileSync(join(folder, 'assets', 'a.png'), 'utf8')).toBe('orig')
    expect(existsSync(join(folder, '.image-history'))).toBe(false)
  })
  it('连改两次，每次都有各自的备份，不覆盖', async () => {
    const a = await applyImage(folder, 'a.png', { op: 'flip', axis: 'horizontal' }, engine)
    const b = await applyImage(folder, 'a.png', { op: 'flip', axis: 'vertical' }, engine)
    expect(a.backup).not.toBe(b.backup)
    expect(readFileSync(join(folder, b.backup), 'utf8')).toBe('orig+flip')
    expect(readdirSync(join(folder, '.image-history', 'a.png'))).toHaveLength(2)
  })
  it('还原到某个备份；还原前把当前版本也备份，所以还原也能撤销', async () => {
    const e = await applyImage(folder, 'a.png', { op: 'crop', x: 0, y: 0, width: 1, height: 1 }, engine)
    const r = await restoreImage(folder, e.backup, engine)
    expect(readFileSync(join(folder, 'assets', 'a.png'), 'utf8')).toBe('orig')
    expect(readFileSync(join(folder, r.backup), 'utf8')).toBe('orig+crop')
    await restoreImage(folder, r.backup, engine)
    expect(readFileSync(join(folder, 'assets', 'a.png'), 'utf8')).toBe('orig+crop')
  })
  it('还原只认 .image-history 里的文件', async () => {
    for (const p of ['assets/b.jpeg', '../x', '.image-history/../assets/a.png', '/etc/hosts', '']) await expect(restoreImage(folder, p, engine)).rejects.toThrow(/备份/)
    await expect(restoreImage(folder, '.image-history/a.png/none.png', engine)).rejects.toThrow(/已经不存在/)
  })
  it('撤销最近一次修改；没改过就说清楚；撤销再撤销等于重做', async () => {
    await expect(undoImage(folder, 'a.png', engine)).rejects.toThrow(/还没有被修改过/)
    await applyImage(folder, 'a.png', { op: 'rotate', degrees: 90 }, engine)
    await undoImage(folder, 'a.png', engine)
    expect(readFileSync(join(folder, 'assets', 'a.png'), 'utf8')).toBe('orig')
    await undoImage(folder, 'a.png', engine)
    expect(readFileSync(join(folder, 'assets', 'a.png'), 'utf8')).toBe('orig+rotate')
  })
  it('不能改 gif', async () => {
    await expect(applyImage(folder, 'anim.gif', { op: 'flip', axis: 'horizontal' }, engine)).rejects.toThrow(/不支持 .gif/)
  })
})

describe('图片清单', () => {
  it('列出文件、大小、被引用的行和图注；没引用的也标出', async () => {
    const md = '# T\n\n![f](assets/a.png)\n\nFigure 1. The model.\n\n![](b.jpeg)\n'
    const out = await listImages(folder, md)
    expect(out).toMatch(/assets\/a\.png（\d+ KB）：第 3 行，下一段「Figure 1\. The model\.」/)
    expect(out).toMatch(/assets\/b\.jpeg.*第 7 行/)
    expect(out).toMatch(/assets\/anim\.gif.*稿子里没有引用/)
    expect(await listImages(mkdtempSync(join(tmpdir(), 'yi-empty-')), '')).toMatch(/没有图片/)
  })
})

describe('Agent 的图片工具', () => {
  const setup = () => {
    const edits: ImageEdit[] = []
    const tools = imageTools({
      list: async () => await listImages(folder, ''),
      view: async (f) => (await assetFile(folder, f, VIEWABLE), { data: 'QUJD', mimeType: 'image/png', note: `${f}：300×100` }),
      edit: (f, op) => applyImage(folder, f, op, engine),
      undo: (f) => undoImage(folder, f, engine),
      onEdited: (e) => edits.push(e)
    })
    const run = async (name: string, params: Record<string, unknown>) => tools.find((t) => t.name === name)!.execute('1', params as never, undefined as never)
    return { tools, edits, run }
  }
  it('工具齐全，没有任何通用的读写或执行能力', () => {
    expect(setup().tools.map((t) => t.name)).toEqual(['list_images', 'view_image', 'crop_image', 'trim_image', 'rotate_image', 'flip_image', 'resize_image', 'undo_image'])
  })
  it('改完通知界面，回话里带前后尺寸并提示可以还原', async () => {
    const { run, edits } = setup()
    const out = await run('rotate_image', { file: 'assets/a.png', degrees: 90 })
    expect((out.content[0] as { text: string }).text).toMatch(/已顺时针旋转 90°：assets\/a\.png，300×100 → 100×300。原图已备份/)
    expect(edits).toHaveLength(1)
    await run('undo_image', { file: 'a.png' })
    expect(edits).toHaveLength(2)
  })
  it('crop 的参数原样传到校验：越界、缺参数、路径越界都报中文错误，且不通知界面', async () => {
    const { run, edits } = setup()
    await expect(run('crop_image', { file: 'a.png', x: 0, y: 0, width: -5, height: 5 })).rejects.toThrow(/大于 0/)
    await expect(run('crop_image', { file: 'a.png', x: 0, y: 0 })).rejects.toThrow(/width 要是一个数字/)
    await expect(run('flip_image', { file: '../secret.png', axis: 'horizontal' })).rejects.toThrow(/路径不对/)
    expect(edits).toHaveLength(0)
    expect(engine.calls).toEqual([])
  })
  it('看图片：返回说明文字和图片本身', async () => {
    const out = await setup().run('view_image', { file: 'a.png' })
    expect(out.content.map((c) => c.type)).toEqual(['text', 'image'])
  })
})
