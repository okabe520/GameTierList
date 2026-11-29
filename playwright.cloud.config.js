import {defineConfig} from "@playwright/test";

const url = "http://127.0.0.1:5162";
if (!process.env.GTL_BROWSER_DATABASE_URL) throw new Error("Configure an isolated browser-test database.");
export default defineConfig({
    testDir: "./tests/cloud",
    outputDir: "test-results-cloud",
    workers: 1,
    timeout: 75000,
    use: {
        baseURL: url,
        viewport: {width: 1260, height: 900},
        trace: "retain-on-failure",
        launchOptions: {executablePath: process.env.PLAYWRIGHT_EXECUTABLE},
    },
    webServer: {
        command: "python app.py",
        env: {...process.env, PORT: "5162", FLASK_DEBUG: "False",
            DATABASE_URL: process.env.GTL_BROWSER_DATABASE_URL, SESSION_SECRET: "fixture-playwright-cloud-secret-for-testing"},
        url,
        reuseExistingServer: false,
    },
});
