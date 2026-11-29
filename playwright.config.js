import {defineConfig} from "@playwright/test";

const url = "http://127.0.0.1:5124";
export default defineConfig({
    testDir: "./tests",
    testIgnore: "**/cloud/**",
    workers: 1,
    timeout: 35000,
    use: {
        baseURL: url,
        viewport: {width: 1300, height: 1050},
        trace: "retain-on-failure",
        launchOptions: {executablePath: process.env.PLAYWRIGHT_EXECUTABLE},
    },
    webServer: {
        command: "python app.py",
        env: {...process.env, PORT: "5124", FLASK_DEBUG: "False"},
        url,
        reuseExistingServer: false,
    },
});
