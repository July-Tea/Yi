#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import sharp from 'sharp'

const root = resolve(import.meta.dirname, '..')
const svg = readFileSync(join(root, 'logo/logo.svg'))
const set = join(root, 'build/icon.iconset')
rmSync(set, { recursive: true, force: true })
mkdirSync(set, { recursive: true })

// macOS 图标规格：16/32/128/256/512，各有 @2x
for (const base of [16, 32, 128, 256, 512]) {
  for (const scale of [1, 2]) {
    const px = base * scale
    const name = `icon_${base}x${base}${scale === 2 ? '@2x' : ''}.png`
    await sharp(svg, { density: Math.ceil((72 * px) / 512) * 2 }).resize(px, px).png().toFile(join(set, name))
  }
}
// 开发模式的 Dock 图标：系统不会替它套遮罩，按 macOS 图标网格自带边距（1024 画布内 824）
await sharp(svg, { density: 288 })
  .resize(824, 824)
  .extend({ top: 100, bottom: 100, left: 100, right: 100, background: { r: 0, g: 0, b: 0, alpha: 0 } })
  .png()
  .toFile(join(root, 'build/icon.png'))
const r = spawnSync('iconutil', ['-c', 'icns', set, '-o', join(root, 'build/icon.icns')], { stdio: 'inherit' })
rmSync(set, { recursive: true, force: true })
if (r.status !== 0) process.exit(1)
