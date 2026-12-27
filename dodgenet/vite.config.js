/*
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
})
*/

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The Content-Security-Policy is written once, in public/_headers (the hosts that read that file send it as a header).
// At build time a copy goes into index.html as a <meta> tag, for the hosts that do not read the file (Render). A <meta>
// policy cannot hold frame-ancestors, so that directive is left out of the copy. Not used by the dev server, whose own
// inline scripts the policy would block.
function cspMeta() {
  return {
    name: 'csp-meta',
    apply: 'build',
    transformIndexHtml(html) {
      const headers = readFileSync(fileURLToPath(new URL('./public/_headers', import.meta.url)), 'utf-8')
      const line = headers.split('\n').find((l) => l.trim().startsWith('Content-Security-Policy:'))
      if (!line) throw new Error('public/_headers has no Content-Security-Policy line')
      const policy = line.slice(line.indexOf(':') + 1).split(';').map((d) => d.trim())
        .filter((d) => d && !d.startsWith('frame-ancestors')).join('; ')
      // first in <head>: a policy in a <meta> applies only to what comes after it
      return html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`)
    },
  }
}

export default defineConfig({
  plugins: [react(), cspMeta()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:5000',
        changeOrigin: true,
      },
      '/registration': {
        target: 'http://127.0.0.1:5000',
        changeOrigin: true,
      },
      '/login': {
        target: 'http://127.0.0.1:5000',
        changeOrigin: true,
      },
    },
  },
})



