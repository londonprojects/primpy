import { defineConfig } from 'vitest/config';

// Unit / service tests run in Node against the real TypeScript sources.
// `npm test` runs these; the app build (vite.config.ts) is untouched.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
