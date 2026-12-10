import react from '@vitejs/plugin-react'
import { copyFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'

/**
 * SPIKE. Builds the tablet screen as one plain script and one stylesheet, with no modules, so the sim's older
 * built-in browser can load it. `npm run build:tablet`, then open out/tablet/index.html to try it in a browser.
 */
export default defineConfig({
  plugins: [
    react(),
    {
      name: 'stand-in-page',
      closeBundle: () => copyFileSync(resolve(__dirname, 'src/tablet/index.html'), resolve(__dirname, 'out/tablet/index.html'))
    }
  ],
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    outDir: 'out/tablet',
    emptyOutDir: true,
    target: 'es2017',
    cssTarget: 'chrome61',
    lib: { entry: resolve(__dirname, 'src/tablet/main.tsx'), name: 'JourneysTablet', formats: ['iife'], fileName: () => 'journeys-tablet.js', cssFileName: 'journeys-tablet' }
  }
})
