import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@/lib': resolve('src/renderer/src/lib'), '@shared': resolve('src/shared'), 'pi-tools': resolve('node_modules/@earendil-works/pi-coding-agent/dist/core/tools') } },
  test: { globalSetup: ['tests/tmp.mjs'], setupFiles: ['tests/setup.ts'], include: ['tests/**/*.test.ts'] }
})
