import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const vendor = (id: string) => {
  if (/node_modules[\\/](@?firebase)[\\/]/.test(id)) return 'firebase'
  if (/node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return 'react'
}

export default defineConfig({ base: './', plugins: [react()], build: { rollupOptions: { output: { manualChunks: vendor } } } })
