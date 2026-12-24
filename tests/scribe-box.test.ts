import { afterAll, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeBoxes, openBox } from '../src/main/scribe/box'

// 真的经 sandbox-runtime 执行：只有 macOS 能跑
describe.skipIf(process.platform !== 'darwin')('转录的沙箱', async () => {
  const base = mkdtempSync(join(tmpdir(), 'yi box '))
  const secret = join(base, 'secret.txt')
  writeFileSync(secret, 'TOP-SECRET')
  const shrunk: string[] = []
  const shrink = async (image: Buffer, ext: string) => { shrunk.push(ext); return Buffer.concat([image, Buffer.from('SMALL')]) }
  const box = await openBox(join(base, 'work'), join(base, 'stage'), shrink)
  const tool = (name: string) => box.tools.find((t) => t.name === name)!
  const use = async (name: string, args: object) => tool(name).execute('x', args as never).then((r) => r.content.map((c) => (c.type === 'text' ? c.text : '[image]')).join(''), (e: Error) => 'ERR ' + e.message)
  const bash = (command: string) => use('bash', { command })
  afterAll(() => { closeBoxes(); rmSync(base, { recursive: true, force: true }) })

  it('工作文件夹里读、写、改、跑命令都行', async () => {
    await use('write', { path: 'paper.md', content: "# 标题\n\nit's fine\n" })
    await use('edit', { path: 'paper.md', edits: [{ oldText: 'fine', newText: '改好了' }] })
    expect(await use('read', { path: 'paper.md' })).toContain("it's 改好了")
    expect(await bash('cat paper.md | wc -l; echo hi > "$TMPDIR/t" && echo $TMPDIR')).toContain('work/.tmp')
    expect((await box.read('paper.md')).toString()).toContain('改好了')
  })
  it('大文件和二进制原样进出', async () => {
    const big = Buffer.alloc(2_500_000, 7)
    await box.write('assets/a.png', big)
    expect((await box.read('assets/a.png')).equals(big)).toBe(true)
  })
  it('read 打得开图片：缩过再给模型看，按文件头认，不信扩展名', async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    await box.write('assets/b.png', jpeg)
    const { content } = await tool('read').execute('x', { path: 'assets/b.png' } as never)
    expect(shrunk).toEqual(['.jpg'])
    expect(content.find((c) => c.type === 'image')).toMatchObject({ mimeType: 'image/jpeg', data: Buffer.concat([jpeg, Buffer.from('SMALL')]).toString('base64') })
  })
  it('pip 不去查系统的钥匙串：沙箱里不通，放行了联网也装不上', async () => {
    expect(await bash('echo $PIP_USE_DEPRECATED')).toContain('legacy-certs')
  })
  it('读不到外面，借符号链接也不行', async () => {
    symlinkSync(secret, join(box.root, 'link.txt'))
    for (const out of [await bash(`cat '${secret}'`), await bash('cat link.txt'), await use('read', { path: 'link.txt' }), await use('read', { path: secret }), await bash(`ls '${homedir()}'`)]) expect(out).not.toMatch(/TOP-SECRET|Documents/)
    await expect(box.read('link.txt')).rejects.toThrow()
  })
  it('写不到外面', async () => {
    const out = join(base, 'evil.txt')
    await bash(`echo x > '${out}'`); await use('write', { path: out, content: 'x' }); await use('write', { path: 'link.txt', content: 'x' })
    expect(existsSync(out)).toBe(false)
    expect(readFileSync(secret, 'utf8')).toBe('TOP-SECRET')
  })
  it('环境变量里的密钥带不进去，也叫不动别的应用', async () => {
    process.env.AGENT_API_KEY = 'KEY-123'
    expect(await bash('env')).not.toContain('KEY-123')
    expect(await bash(`osascript -e 'tell application "Finder" to get name of home'`)).toContain('exited with code')
    expect(await bash('open -a Calculator')).toContain('exited with code')
  })
  it('联网先问；不同意就连不上', async () => {
    const asked: string[] = []
    box.askWith(async (host) => { asked.push(host); return false })
    expect(await bash('curl -sS -m 5 https://example.com')).toContain('exited with code')
    expect(asked).toEqual(['example.com'])
  })
  it('两篇同时跑：各问各的，放行一篇不会放行另一篇，也读不到对方', async () => {
    const other = await openBox(join(base, 'other'), join(base, 'other-stage'), shrink)
    const run = (command: string) => other.tools.find((t) => t.name === 'bash')!.execute('x', { command } as never).then((r) => JSON.stringify(r.content), (e: Error) => 'ERR ' + e.message)
    const [mine, theirs]: string[][] = [[], []]
    box.askWith(async (host) => { mine.push(host); return true })
    other.askWith(async (host) => { theirs.push(host); return false })
    // 不存在的网站：放行的一方过了代理才失败，不同意的一方在代理那里就被拦下（403）
    const get = (host: string) => `curl -s -m 5 -o /dev/null -w 'code=%{http_code}' http://${host}/; true`
    const [a, b] = await Promise.all([bash(get('a.invalid')), run(get('b.invalid'))])
    expect(mine).toEqual(['a.invalid'])
    expect(theirs).toEqual(['b.invalid'])
    expect(b).toContain('code=403')
    expect(a).not.toContain('code=403')
    await box.write('mine.txt', 'ONLY-MINE')
    expect(await run(`cat '${join(box.root, 'mine.txt')}'`)).not.toContain('ONLY-MINE')
  })
  it('沙箱进程关掉以后，下次用到会再开', async () => {
    box.close()
    expect(await bash('echo again')).toContain('again')
  })
})
