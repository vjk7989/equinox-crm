import { defineConfig } from 'vitest/config'

// Rules files share one emulator project, so they must not run in parallel.
export default defineConfig({
  test: {
    include: ['tests/rules/**/*.test.mjs'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 60000,
  },
})
