import { describe, expect, it } from 'vitest'
import { appendFileSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { splitParagraphs } from '@shared/paragraphs'
import { pipeGrid, shownLayout } from '@shared/table-layout'
import { compareTable, findTable } from '../src/main/table-diff'

// 拿人工核对过的标准答案给复核结果打分：改了复核相关的代码或提示词，前后各跑一次，看是变好还是变坏。
// 目录里每篇论文两个文件：<名字>.gold.md（标准答案，可以只放表格）和 <名字>.md（Yi 的复核结果）。
// 用法：SCORE_DIR=/路径 npx vitest run tests/live-score.test.ts，结果写在该目录的 score.txt
const dir = process.env.SCORE_DIR
if (dir) rmSync(join(dir, 'score.txt'), { force: true })
describe.skipIf(!dir)('表格得分', () => {
  for (const file of dir ? readdirSync(dir).filter((f) => f.endsWith('.gold.md')) : []) it(file.replace('.gold.md', ''), () => {
    const read = (name: string) => splitParagraphs(readFileSync(join(dir!, name), 'utf8'))
    const [gold, mine] = [read(file).filter((b) => b.trimStart().startsWith('|') && pipeGrid(b)), read(file.replace('.gold.md', '.md'))]
    let [cells, wrong, missing] = [0, 0, 0]
    const lines: string[] = []
    for (const block of gold) {
      const grid = pipeGrid(block)!
      const size = grid.flat().filter((c) => c.trim()).length
      cells += size
      const evidence = { grid, spots: [], blind: { grid, layout: shownLayout(block) }, text: '' }
      const at = findTable(mine, evidence)
      if (at < 0) { missing++; wrong += size; lines.push(`  没找到：${grid[0].join(' | ').slice(0, 60)}`); continue }
      const diff = compareTable(mine[at], evidence)
      wrong += diff.cells.length
      if (diff.cells.length || diff.notes.length) lines.push(`  ${grid[0].join(' | ').slice(0, 60)}：错 ${diff.cells.length} 格，结构问题 ${diff.notes.length} 处`)
    }
    appendFileSync(join(dir!, 'score.txt'), `${file.replace('.gold.md', '')}：${gold.length} 张表，${cells} 格，对 ${((1 - wrong / Math.max(1, cells)) * 100).toFixed(2)}%，缺 ${missing} 张\n${lines.join('\n')}\n`)
    expect(gold.length).toBeGreaterThan(0)
  })
})
