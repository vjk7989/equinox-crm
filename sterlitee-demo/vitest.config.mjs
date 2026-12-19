import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'scripts/**/*.test.mjs', 'functions/src/**/*.test.ts', 'questionnaire/**/*.test.ts'],
    exclude: ['tests/rules/**', '**/node_modules/**', 'dist/**', 'functions/lib/**'],
  },
})
