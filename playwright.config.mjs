import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e/browser",
  workers: 1,
  use: {
    actionTimeout: 12000,
    viewport: { width: 1460, height: 1000 },
    launchOptions: { executablePath: process.env.GROK_TEST_CHROMIUM },
  },
});
