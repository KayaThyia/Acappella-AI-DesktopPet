import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  server: { host: '127.0.0.1', watch: { ignored: ['**/.local/**', '**/audit/**'] } },
  build: { target: 'es2022', chunkSizeWarningLimit: 1000,
    rolldownOptions: { output: { codeSplitting: { groups: [
      { name: 'three', test: /node_modules[\\/]three[\\/]/ },
      { name: 'vrm', test: /node_modules[\\/]@pixiv[\\/]/ }
    ] } } } }
})
