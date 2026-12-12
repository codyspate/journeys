import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { defineConfig } from 'electron-vite'

const version = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version

export default defineConfig({
  main: {},
  preload: {},
  renderer: { plugins: [react()], define: { __JOURNEYS_VERSION__: JSON.stringify(version) } }
})
