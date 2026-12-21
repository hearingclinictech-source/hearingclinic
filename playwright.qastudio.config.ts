// Same tests and settings as playwright.config.ts, but reports to QA Studio.
// QA_STUDIO_API_URL / QA_STUDIO_API_KEY / QA_STUDIO_PROJECT_ID come from .env.qastudio or the environment;
// all options are described in hearingclinic/tests/reporters/qastudio-reporter.mjs.
// Usage: ./run-tests-qastudio.sh --env dev   (or: npx playwright test --config playwright.qastudio.config.ts)
import { defineConfig } from '@playwright/test';
import base from './playwright.config';

export default defineConfig({
  ...base,
  reporter: [
    ['list'],
    ['./hearingclinic/tests/reporters/qastudio-reporter.mjs'],
  ],
});
