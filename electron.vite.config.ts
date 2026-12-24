import { basename, dirname, resolve } from 'node:path'
import { cpSync, createReadStream, statSync } from 'node:fs'
import type { Plugin } from 'vite'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

function pdfResources(): Plugin {
  const root = dirname(require.resolve('pdfjs-dist/package.json'))
  const folders = ['wasm', 'cmaps', 'standard_fonts', 'iccs']
  return {
    name: 'yi-pdf-resources',
    configureServer(server) {
      server.middlewares.use('/pdfjs', (req, res, next) => {
        const [folder, file, extra] = (req.url ?? '').split('?')[0].split('/').slice(1)
        if (extra !== undefined || !folders.includes(folder) || !file || basename(file) !== file || file.startsWith('.')) return next()
        const path = resolve(root, folder, file)
        if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return next()
        res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream')
        createReadStream(path).on('error', () => res.destroy()).pipe(res)
      })
    },
    writeBundle({ dir }) {
      if (!dir) return
      for (const folder of folders) cpSync(resolve(root, folder), resolve(dir, 'pdfjs', folder), { recursive: true })
    }
  }
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    // sandbox：转录用的沙箱进程，每篇论文一个
    build: { rollupOptions: { input: { index: resolve('src/main/index.ts'), sandbox: resolve('src/main/scribe/sandbox.ts') },
      output: { chunkFileNames: '[name]-[hash].js' } } }, // 和入口放在一起，按 __dirname 找文件的才找得到
    // Pi 的包放在 devDependencies：只把用到的部分打进主进程产物
    resolve: { alias: { '@shared': resolve('src/shared'), 'pi-tools': resolve('node_modules/@earendil-works/pi-coding-agent/dist/core/tools') } }
  },
  preload: { plugins: [externalizeDepsPlugin()], resolve: { alias: { '@shared': resolve('src/shared') } } },
  renderer: {
    build: { minify: !process.env.YI_PROFILE, // 剖析性能时留着函数名
       rollupOptions: { input: { index: resolve('src/renderer/index.html'), pdfrender: resolve('src/renderer/pdfrender.html'), review: resolve('src/renderer/review.html') } } },
    plugins: [react(), tailwindcss(), pdfResources()],
    worker: { format: 'es' },
    // 这两个包的浏览器版要用 document，后台线程里没有：统一用不依赖页面的那份
    resolve: { alias: { '@': resolve('src/renderer/src'), '@shared': resolve('src/shared'), 'hast-util-from-html-isomorphic': resolve('node_modules/hast-util-from-html-isomorphic/index.js'), 'decode-named-character-reference': resolve('node_modules/decode-named-character-reference/index.js') } }
  }
})
