import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  timeout: 90_000,
  workers: 1, // one shared demo server: recovery and death registration change Kamla's status for every test
  // Reduced motion: assertions and documentation screenshots see settled UI, never a frame mid-animation.
  use: { baseURL: 'http://127.0.0.1:8799', launchOptions: { executablePath: process.env.PW_CHROMIUM }, contextOptions: { reducedMotion: 'reduce' } },
  webServer: {
    command: 'rm -rf /tmp/pratinidhi-e2e && DATA_DIR=/tmp/pratinidhi-e2e PORT=8799 node --import tsx apps/server/src/main.ts',
    url: 'http://127.0.0.1:8799/api/health',
    reuseExistingServer: false,
  },
});
