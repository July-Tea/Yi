#!/usr/bin/env node
// npm run deploy：构建 → 打包 → 退出正在运行的 Yi → 覆盖安装到 /Applications → 重新签名 → 启动。
// 可重复运行（每次都会覆盖旧版本）。参数：--no-open 安装后不启动；--skip-build 复用 release/ 里已有的构建。
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parse } from 'dotenv'

const root = resolve(import.meta.dirname, '..')
const NAME = 'Yi'
const TARGET = `/Applications/${NAME}.app`
const STAGING = `/Applications/.${NAME}.app.new`
const args = new Set(process.argv.slice(2))

const step = (msg) => console.log(`\n▸ ${msg}`)
const fail = (msg) => (console.error(`\n✗ ${msg}`), process.exit(1))
const run = (cmd, argv, opts = {}) => {
  const r = spawnSync(cmd, argv, { cwd: root, stdio: 'inherit', ...opts })
  if (r.status !== 0) fail(`命令失败：${cmd} ${argv.join(' ')}`)
}
const quiet = (cmd, argv) => spawnSync(cmd, argv, { stdio: 'ignore' }).status === 0

if (process.platform !== 'darwin') fail('deploy 目前只支持 macOS')

// 1. 配置检查：.env 不会打进应用包，缺失的项可在应用「设置」中补
step('检查 .env')
const envPath = join(root, '.env')
if (!existsSync(envPath)) fail('找不到 .env。请先 `cp .env.example .env` 并填写密钥。')
const env = parse(readFileSync(envPath, 'utf8'))
const required = ['DATALAB_API_KEY', 'DATALAB_PIPELINE_ID', 'AGENT_MODEL', 'AGENT_API_KEY']
// 版本号以 .env 的 APP_VERSION 为准，同步到 package.json（打包进 Info.plist）
const version = env.APP_VERSION?.trim()
if (!version) fail('.env 缺少 APP_VERSION，例如 APP_VERSION="2.0.0"')
if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) fail(`APP_VERSION 不是合法的版本号：${version}`)
const pkgPath = join(root, 'package.json')
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
if (pkg.version !== version) {
  pkg.version = version
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n')
  console.log(`  package.json 版本 → ${version}`)
}
console.log(`  版本 ${version}`)
const missing = required.filter((k) => !env[k]?.trim() && !env[k.replace('AGENT_', 'LLM_')]?.trim()) // 旧配置只写了 LLM_* 也能用
console.log(missing.length ? `  ⚠ 以下配置为空（可稍后在应用「设置」中补）：${missing.join(', ')}` : '  配置完整（不显示值）')

// 2. 构建与打包
if (!args.has('--skip-build')) {
  step('类型检查与构建')
  run('npm', ['run', 'build'])
  step('打包 Yi.app')
  rmSync(join(root, 'release'), { recursive: true, force: true })
  run('npx', ['electron-builder', '--mac', '--dir', '--publish', 'never'])
}
const built = readdirSync(join(root, 'release'))
  .filter((d) => d.startsWith('mac'))
  .map((d) => join(root, 'release', d, `${NAME}.app`))
  .find(existsSync)
if (!built) fail('没有找到打包产物 release/mac*/Yi.app')

// 3. 退出正在运行的实例，避免覆盖正在使用的文件
step('退出正在运行的 Yi')
if (quiet('pgrep', ['-x', NAME])) {
  quiet('osascript', ['-e', `tell application "${NAME}" to quit`])
  for (let i = 0; i < 20 && quiet('pgrep', ['-x', NAME]); i++) spawnSync('sleep', ['0.5'])
  if (quiet('pgrep', ['-x', NAME])) quiet('pkill', ['-x', NAME])
  console.log('  已退出')
} else console.log('  未在运行')

// 4. 覆盖安装：先复制到临时位置，成功后再替换，避免中途失败留下半个应用
step(`安装到 ${TARGET}`)
rmSync(STAGING, { recursive: true, force: true })
if (!quiet('ditto', [built, STAGING])) fail(`无法写入 /Applications。请确认当前用户有权限，或用 sudo 重试。`)
const replacing = existsSync(TARGET)
rmSync(TARGET, { recursive: true, force: true })
renameSync(STAGING, TARGET)
console.log(replacing ? '  已覆盖旧版本' : '  首次安装')

// 本机首次安装：把配置放到用户目录（不进应用包）。已有则不覆盖，以应用内「设置」为准
const userDir = join(homedir(), 'Library/Application Support', NAME)
const userEnv = join(userDir, '.env')
if (!existsSync(userEnv)) {
  mkdirSync(userDir, { recursive: true })
  const body = readFileSync(envPath, 'utf8').replace(/^APP_VERSION=.*\n?/m, '')
  writeFileSync(userEnv, body, { mode: 0o600 })
  console.log(`  配置已写入 ${userEnv}`)
}

// 5. 去隔离标记并做 ad-hoc 签名（未使用开发者证书时 Apple Silicon 需要有效签名才能启动）
step('签名')
quiet('xattr', ['-cr', TARGET])
run('codesign', ['--force', '--deep', '--sign', '-', TARGET], { stdio: 'ignore' })
run('codesign', ['--verify', '--deep', '--strict', TARGET], { stdio: 'ignore' })
console.log('  签名有效（ad-hoc）')

console.log(`\n✓ 已安装：${TARGET}`)
if (!args.has('--no-open')) {
  quiet('open', [TARGET])
  console.log('  已启动')
}
