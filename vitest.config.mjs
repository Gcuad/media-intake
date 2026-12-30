import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Sample media is generated, never committed, so no real photo can end up in the repo.
    globalSetup: './test/fixtures/make-fixtures.mjs',
  },
});
