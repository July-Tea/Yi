import { afterAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { sandboxTools, type SandboxDeps } from '../src/main/agent/sandbox-tools'
import { closeBoxes, openBox } from '../src/main/scribe/box'

const codex = (() => { try { return execFileSync('which', ['codex']).toString().trim() } catch { return '' } })()
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

// 真的经沙箱执行：只有 macOS 能跑
describe.skipIf(process.platform !== 'darwin')('研究的沙箱工具', () => {
  // Codex 的沙箱默认读得到系统临时文件夹之外的地方要另算：放在用户目录里，和文档库一样
  const base = mkdtempSync(join(homedir(), '.yi-test-box '))
  const secret = join(base, 'secret.txt')
  writeFileSync(secret, 'TOP-SECRET')
  afterAll(() => { closeBoxes(); rmSync(base, { recursive: true, force: true }) })

  const make = async (name: string, bin?: string) => {
    const asked: string[] = [], saved: Buffer[] = []
    const deps: SandboxDeps = {
      box: () => openBox(join(base, name, 'work'), join(base, name, 'stage'), async (b) => b, bin),
      openPdf: async () => ({ pages: 2, text: async (n) => `第${n}页的字`, image: async () => 'data:image/jpeg;base64,AAAA', crop: async () => PNG, close: async () => {} }),
      addImage: async (data) => { saved.push(data); return 'assets/note-1.png' },
      shrink: async (b) => b,
      ask: async (a) => { asked.push(a.host ?? a.command); return !!a.outside && !a.reason!.includes('拒绝') },
      allow: async (host) => { asked.push(host); return false },
      asking: async () => ''
    }
    const { tools, close } = sandboxTools(deps, !!bin)
    const use = (tool: string, args: object) => tools.find((t) => t.name === tool)!.execute('x', args as never).then((r) => r.content.map((c) => (c.type === 'text' ? c.text : '[image]')).join(''), (e: Error) => 'ERR ' + e.message)
    return { asked, saved, use, close }
  }

  const engines: [string, string | undefined][] = [['sandbox-runtime', undefined], ...(codex ? [['Codex', codex] as [string, string]] : [])]
  for (const [engine, bin] of engines) {
    it(`${engine}：工作文件夹里能读写，外面读不到、写不到`, async () => {
      const { use, close } = await make(engine, bin)
      expect(await use('bash', { command: 'echo hi > a.txt && cat a.txt' })).toContain('hi')
      expect(await use('bash', { command: `cat '${secret}'; ls '${homedir()}'; echo x > '${join(base, 'evil')}'; true` })).not.toMatch(/TOP-SECRET|Documents/)
      expect(await use('bash', { command: `test -e '${join(base, 'evil')}' || echo NONE` })).toContain('NONE')
      await close()
    }, 30_000)
  }

  it('打得开沙箱里的 PDF，裁一块存进素材', async () => {
    mkdirSync(join(base, 'pdf', 'work'), { recursive: true })
    writeFileSync(join(base, 'pdf', 'work', 'a.pdf'), '%PDF-1.7\n')
    const { use, saved, close } = await make('pdf')
    expect(await use('open_file', { path: 'a.pdf', page: 2 })).toContain('第2页的字')
    expect(await use('save_figure', { path: 'a.pdf', page: 1, x: 0, y: 0, width: 1, height: 0.5 })).toContain('![](assets/note-1.png)')
    expect(saved).toEqual([PNG])
    expect(await use('save_figure', { path: 'a.pdf' })).toContain('ERR')
    expect(await use('open_file', { path: secret })).toContain('ERR')
    await close()
  }, 30_000)

  it('提权先问，点头才在沙箱外跑；环境里的密钥不带出去', async () => {
    const { use, asked, close } = await make('out')
    process.env.AGENT_API_KEY = 'KEY-123'
    expect(await use('bash', { command: `cat '${secret}'`, outside: true })).toContain('reason')
    expect(await use('bash', { command: `cat '${secret}'`, outside: true, reason: '拒绝我' })).toContain('不同意')
    expect(await use('bash', { command: `cat '${secret}'; env`, outside: true, reason: '读用户指定的文件' })).toMatch(/TOP-SECRET/)
    expect(await use('bash', { command: 'env', outside: true, reason: '看环境' })).not.toContain('KEY-123')
    expect(asked).toHaveLength(3)
    await close()
  }, 30_000)

  it('联网先问；Codex 的按整条命令问', async () => {
    const plain = await make('net')
    await plain.use('bash', { command: 'curl -sS -m 5 https://example.com' })
    expect(plain.asked).toEqual(['example.com'])
    await plain.close()
    if (!codex) return
    const own = await make('net-codex', codex)
    expect(await own.use('bash', { command: 'curl -sS -m 5 https://example.com' })).toContain('exited with code')
    expect(own.asked).toEqual([])
    expect(await own.use('bash', { command: 'echo never', network: true })).toContain('不同意')
    expect(own.asked).toEqual(['echo never'])
    await own.close()
  }, 40_000)
})
