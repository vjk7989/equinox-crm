import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const vendor = (id: string) => {
  if (/node_modules[\\/](@?firebase)[\\/]/.test(id)) return 'firebase'
  if (/node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return 'react'
}

const commit = () => {
  try { return execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() } catch { return '' }
}

// One id in index.html (what a tab is running) and in version.json (what is live), so an old tab can tell.
const release = (): Plugin => {
  let id = ''
  return {
    name: 'release',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, context) {
        const hash = createHash('sha256')
        for (const file of Object.values(context.bundle ?? {})) hash.update(file.type === 'chunk' ? file.code : file.source)
        id = process.env.VITE_RELEASE || process.env.GITHUB_SHA || commit() || hash.digest('hex')
        return [{ tag: 'meta', attrs: { name: 'release', content: id }, injectTo: 'head' }]
      },
    },
    writeBundle(options) { writeFileSync(join(options.dir!, 'version.json'), JSON.stringify({ release: id })) },
  }
}

export default defineConfig({ base: './', plugins: [react(), release()], build: { rollupOptions: { output: { manualChunks: vendor } } } })
