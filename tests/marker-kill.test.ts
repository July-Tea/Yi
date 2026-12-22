// 从 marker.test.ts 单独拿出来：这一项要反复等扫尾，最慢；独立成文件才能与其他项并行。
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { killAll, run } from '../src/main/marker'

let dir: string
beforeAll(() => void (dir = mkdtempSync(join(tmpdir(), 'yi-markerkill-'))))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const script = (name: string, body: string) => {
  const file = join(dir, name)
  writeFileSync(file, '#!/bin/bash\n' + body + '\n')
  chmodSync(file, 0o755)
  return file
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const until = async (cond: () => boolean, ms = 5000) => {
  const t = Date.now()
  while (!cond()) {
    if (Date.now() - t > ms) throw new Error('等不到条件')
    await new Promise((r) => setTimeout(r, 25))
  }
}

describe('退出时结束进程', () => {
  it('killAll：进程正在拉起子进程的瞬间被杀，新子进程也不会漏网', async () => {
    for (let i = 0; i < 12; i++) {
      const pidFile = join(dir, `race${i}.pid`)
      const childFile = join(dir, `race${i}.child`)
      // 先报告自己，再立刻去拉子进程：杀的时机正好卡在两者之间
      const bin = script(`race${i}`, `echo $$ > "${pidFile}"; sleep 300 & echo $! > "${childFile}"; wait`)
      const task = run(bin, [], { timeoutMs: 60_000 }).then(() => 'done', () => 'killed')
      await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim() !== '')
      killAll()
      await task
      await new Promise((r) => setTimeout(r, 350)) // 等扫尾几轮跑完
      const child = existsSync(childFile) ? Number(readFileSync(childFile, 'utf8').trim()) : 0
      if (child) expect(alive(child)).toBe(false)
    }
  }, 30_000)
})
