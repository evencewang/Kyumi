import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { cadEngine } from '@kyumi-ai/cad-engine/vite'
import fs from 'fs'
import path from 'path'

// The lab test page's fixtures (card 4.8a): `node scripts/lab-fixtures.mjs` writes lab display files to
// lab-fixtures/ (never committed); the development server alone serves them at /__lab-fixtures/. They stay out of
// public/, so a production build never copies them.
function labFixtures(): Plugin {
  const root = path.resolve(__dirname, 'lab-fixtures')
  const types: Record<string, string> = {
    '.json': 'application/json',
    '.kcb': 'application/vnd.kyumi.cad-display',
  }
  return {
    name: 'kyumi-lab-fixtures',
    apply: 'serve',
    config: () => ({ server: { watch: { ignored: [`${root}/**`] } } }),
    configureServer(server) {
      server.middlewares.use('/__lab-fixtures', (request, response) => {
        const relative = decodeURIComponent((request.url ?? '/').split('?')[0]).replace(/^\/+/, '')
        const file = path.resolve(root, relative)
        const stat = file.startsWith(root + path.sep) && fs.existsSync(file) ? fs.statSync(file) : null
        if (!stat?.isFile()) {
          response.statusCode = 404
          response.end('Not found')
          return
        }
        response.setHeader('Content-Type', types[path.extname(file)] ?? 'application/octet-stream')
        response.setHeader('Content-Length', String(stat.size))
        response.setHeader('Cache-Control', 'no-store')
        fs.createReadStream(file).pipe(response)
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  build: { license: { fileName: 'licenses/frontend.md' } },
  // cadEngine(): the engine in packages/cad-engine is compiled from its source with the app; the plugin keeps its
  // stylesheet imports inert and takes three-cad-viewer's inlined three.js out (adopt-cad-engine-source).
  plugins: [react(), tailwindcss(), labFixtures(), cadEngine()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
    dedupe: ['three'],
  },
})
