import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// Component and library tests in a simulated browser (jsdom): npm test
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    restoreMocks: true,
    unstubGlobals: true,
  },
})
