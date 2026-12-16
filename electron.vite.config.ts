import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    // Pi 的包放在 devDependencies：只把用到的部分打进主进程产物
    resolve: { alias: { '@shared': resolve('src/shared'), 'pi-tools': resolve('node_modules/@earendil-works/pi-coding-agent/dist/core/tools') } }
  },
  preload: { plugins: [externalizeDepsPlugin()], resolve: { alias: { '@shared': resolve('src/shared') } } },
  renderer: {
    build: { minify: true, rollupOptions: { input: { index: resolve('src/renderer/index.html'), pdfrender: resolve('src/renderer/pdfrender.html') } } },
    plugins: [react(), tailwindcss()],
    resolve: { alias: { '@': resolve('src/renderer/src'), '@shared': resolve('src/shared') } }
  }
})
