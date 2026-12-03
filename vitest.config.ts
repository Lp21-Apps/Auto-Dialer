import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
    // The rep's office: lead times worked out from a country are compared with this clock.
    env: { TZ: 'Europe/Skopje' },
  },
});
