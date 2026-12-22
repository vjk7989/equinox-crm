import { defineConfig } from 'vitest/config'

// Server code against the Firestore emulator. One emulator project, so one file at a time.
export default defineConfig({
  test: { include: ['functions/emulator/**/*.emulator.test.ts'], environment: 'node', fileParallelism: false, testTimeout: 60000, hookTimeout: 60000 },
})
