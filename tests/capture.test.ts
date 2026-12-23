import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'

vi.mock('../src/main/image-engine', () => ({ imageEngine: { run: async (data: Buffer) => ({ data, srcWidth: 10, srcHeight: 5 }) } }))
import { captureFrom, captureLog } from '../src/main/capture'

it('重新截图只存新文件；取消后还记得截过什么，跑成后只删自己截的、哪都没用上的', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'yi-capture-'))
  mkdirSync(join(folder, 'assets'))
  writeFileSync(join(folder, 'assets', 'pdf-p2-1.png'), 'old')
  writeFileSync(join(folder, 'assets', 'fig.png'), 'figure')
  const { shoot } = captureFrom(folder, { finder: async () => { throw new Error('不用') }, crop: async () => Buffer.from('new') })
  const dir = join(folder, '.pi-review')
  const names: string[] = []
  for (let k = 0; k < 3; k++) {
    const shot = await shoot(2, { x: 0, y: 0, w: 1, h: 1 })
    names.push(shot!.capture.file)
    await (await captureLog(dir)).add(shot!.capture.file) // 每次重新打开，相当于中途断开过
  }
  expect(names).toEqual(['assets/pdf-p2-2.png', 'assets/pdf-p2-3.png', 'assets/pdf-p2-4.png'])
  writeFileSync(join(folder, 'yi-notes.md'), '![](assets/pdf-p2-4.png)')
  await (await captureLog(dir)).clean(folder, '![](assets/pdf-p2-3.png)')
  expect(['pdf-p2-1', 'pdf-p2-2', 'pdf-p2-3', 'pdf-p2-4', 'fig'].map((n) => existsSync(join(folder, 'assets', n + '.png')))).toEqual([true, false, true, true, true])
})
