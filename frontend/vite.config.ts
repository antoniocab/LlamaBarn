import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // During development the API runs separately (see backend/); forward /api to it.
    proxy: {
      '/api': 'http://localhost:11450',
    },
  },
})
