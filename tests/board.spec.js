import {expect, test} from "@playwright/test";
import {readFile} from "node:fs/promises";
import {emptyBoard, tierIds} from "../static/storage.js";

const fixtureUrl = item => "https://cdn.steamgriddb.com/grid/test-" + item + ".png";
const first = {source: "steam", sourceId: "1001", name: "Amber Circuit", alias: "", detail: "App 1001", url: fixtureUrl(1)};
const second = {source: "bangumi", sourceId: "2020", name: "月港列车", alias: "月港列車", detail: "2024-06-01", url: fixtureUrl(2)};
const third = {source: "bangumi", sourceId: "2021", name: "空港紀行", alias: "", detail: "2025-08-11", url: fixtureUrl(8)};
const alternate = {...first, coverId: "2", url: fixtureUrl(3)};
const sameName = {...first, source: "sgdb", sourceId: "4010", url: fixtureUrl(4), detail: "2021 · Game 4010"};
const missing = {...second, name: "Missing image", url: fixtureUrl("missing")};
const fixture = (name, url, data = "") => ({
    id: "game-" + name, name, identities: [], cover: {source: "legacy", id: "", url, fallback: "", data},
});
const emptyLegacy = () => Object.fromEntries(tierIds.map(tier => [tier, []]));

async function covers(page) {
    return page.evaluate(() => {
        const names = ["AMBER", "MOON", "PRISM", "DUSK", "ALPINE", "HARBOR", "PULSE", "ORBIT", "FABLE",
            "SONAR", "MICA", "EMBER", "GLASS", "SHORE", "NIGHT", "KITE", "GROVE", "ECHO", "BLINK", "VECTOR",
            "STONE", "DAWN", "ORCHID", "VISTA", "CLOUD", "RUNE", "BRIDGE", "FOG", "BLOOM", "SILK"];
        return names.map((title, index) => {
            const canvas = document.createElement("canvas");
            canvas.width = 360;
            canvas.height = 540;
            const ctx = canvas.getContext("2d");
            const hue = (34 + index * 61) % 360;
            const gradient = ctx.createLinearGradient(0, 0, 360, 540);
            gradient.addColorStop(0, "hsl(" + hue + " 64% 45%)");
            gradient.addColorStop(1, "hsl(" + ((hue + 43) % 360) + " 62% 11%)");
            ctx.fillStyle = gradient;
            ctx.fillRect(0, 0, 360, 540);
            ctx.fillStyle = "#ffffff18";
            ctx.beginPath();
            ctx.arc(188, 216, 108, 0, 2 * Math.PI);
            ctx.fill();
            ctx.strokeStyle = "#ffffff88";
            ctx.lineWidth = 4;
            ctx.strokeRect(28, 28, 304, 484);
            for (let line = 0; line < 6; line++) {
                ctx.beginPath();
                ctx.moveTo(50 + 12 * line, 325);
                ctx.lineTo(130 + 17 * line, 160 + 18 * ((index + line) % 5));
                ctx.lineTo(308 - 12 * line, 325);
                ctx.stroke();
            }
            ctx.textAlign = "center";
            ctx.fillStyle = "#fff";
            ctx.font = "bold 48px Segoe UI, sans-serif";
            ctx.fillText(title, 180, 419);
            ctx.fillStyle = "#ffffffbb";
            ctx.font = "17px Segoe UI, sans-serif";
            ctx.fillText("FICTIONAL GAME  /  " + String(index + 1).padStart(2, "0"), 180, 467);
            return canvas.toDataURL("image/png");
        });
    });
}

async function start(page, year = 2026) {
    await page.clock.setFixedTime(new Date(year, 11, 15, 12));
    await page.goto("/");
    await expect(page.locator("#status")).toContainText(String(year));
    return await covers(page);
}

async function stub(page, images) {
    await page.route("**/proxy_image?**", async route => {
        const url = new URL(route.request().url()).searchParams.get("url");
        const match = /test-(\d+)\.png/.exec(url ?? "");
        if (!match) return route.fulfill({status: 404});
        await route.fulfill({
            contentType: "image/png",
            body: Buffer.from(images[Number(match[1]) % images.length].split(",")[1], "base64"),
        });
    });
    await page.route("**/search?**", async route => {
        const q = new URL(route.request().url()).searchParams.get("q");
        if (q === "offline") return route.abort();
        const result = (results, state = results.length ? "ok" : "empty") => ({state, results});
        const source = {
            steam: result(q === "all" ? [first, alternate] : [], q === "fail" ? "timeout" : undefined),
            bangumi: result(q === "all" ? [second, third] : q === "fail" ? [missing] : []),
            sgdb: result(q === "all" ? [sameName] : [], q === "all" ? undefined : "unconfigured"),
            vndb: result(q === "vn-only" ? [{
                source: "vndb", sourceId: "v42", coverId: "cv7",
                name: "琥珀小说", alias: "琥珀ノベル", detail: "v42", url: fixtureUrl(7),
            }] : []),
        };
        return route.fulfill({json: {sources: source}});
    });
}

async function search(page, query = "all") {
    await page.getByRole("searchbox").fill(query);
    await page.getByRole("button", {name: "搜索", exact: true}).click();
    await expect(page.locator("#search-note")).not.toContainText("正在搜索封面");
}

const cards = page => page.locator(".game-card");
const card = (page, name) => page.getByRole("button", {name: "编辑 " + name, exact: true});
const result = (page, name) => page.getByRole("button", {name, exact: false});
const coverResult = (page, candidate) => page.locator("#search-results .result-item")
    .filter({has: page.locator('img[src*="' + encodeURIComponent(candidate.url) + '"]')});
const choose = (page, value) => {
    page.once("dialog", modal => modal.accept(value));
};

async function setYear(page, year) {
    choose(page, String(year));
    await page.getByRole("button", {name: "选择其他年份"}).click();
    await expect(page.locator("#board-title")).toHaveText(year + " 游戏评价表");
}

async function backupAction(page, name) {
    const toggle = page.getByRole("button", {name: "存档", exact: true});
    if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
    await page.getByRole("button", {name, exact: true}).click();
}

async function downloadAfter(page, click) {
    const done = page.waitForEvent("download");
    await click();
    return await done;
}

async function importValue(page, body) {
    return page.locator("#file-input").setInputFiles({
        name: "synthetic.json", mimeType: "application/json", buffer: Buffer.from(body),
    });
}

test("opens the natural year and isolates historical, refreshed and rollover boards", async ({page}) => {
    const images = await start(page);
    await stub(page, images);
    await setYear(page, 2024);
    await search(page);
    await coverResult(page, first).click();
    await expect(card(page, "Amber Circuit")).toBeVisible();
    await page.locator("#board-year").selectOption("2026");
    await expect(cards(page)).toHaveCount(0);
    await result(page, "月港列车").click();
    await expect(card(page, "月港列车")).toBeVisible();
    await page.reload();
    await expect(card(page, "月港列车")).toBeVisible();
    await page.locator("#board-year").selectOption("2024");
    await page.reload();
    await expect(card(page, "Amber Circuit")).toBeVisible();
    await expect(cards(page)).toHaveCount(1);
    await page.clock.setFixedTime(new Date(2027, 0, 1, 12));
    await page.goto("/");
    await expect(page.locator("#board-title")).toHaveText("2027 游戏评价表");
    await expect(cards(page)).toHaveCount(0);
    await page.locator("#board-year").selectOption("2026");
    await expect(card(page, "月港列车")).toBeVisible();
});

test("preserves the legacy key and requires confirmation of the suggested year", async ({page}) => {
    const images = await start(page);
    await stub(page, images);
    const legacy = emptyLegacy();
    legacy["tier-hang"].push(fixtureUrl(1));
    const raw = JSON.stringify(legacy);
    await page.evaluate(value => localStorage.setItem("gameTierData", value), raw);
    await page.reload();
    await expect(page.locator("#legacy")).toBeVisible();
    const original = await downloadAfter(page, () => page.getByRole("button", {name: "下载原始存档"}).click());
    expect(await readFile(await original.path(), "utf8")).toBe(raw);
    page.once("dialog", async modal => {
        expect(modal.defaultValue()).toBe("2025");
        await modal.accept("2023");
    });
    await page.getByRole("button", {name: "迁移旧榜单"}).click();
    await expect(page.locator("#board-title")).toHaveText("2023 游戏评价表");
    await expect(cards(page)).toHaveCount(1);
    await page.reload();
    await expect(page.locator("#legacy")).toBeHidden();
    expect(await page.evaluate(() => localStorage.getItem("gameTierData"))).toBe(raw);
});

test("imports legacy JSON, refuses invalid JSON and recovers all years with embedded covers", async ({page, browser}) => {
    const images = await start(page);
    await stub(page, images);
    choose(page, "2021");
    await importValue(page, JSON.stringify({"tier-top": [fixtureUrl(2)]}));
    await expect(page.locator("#board-title")).toHaveText("2021 游戏评价表");
    await expect(cards(page)).toHaveCount(1);
    await importValue(page, '{"version":2,"boards":{"2021":{}}}');
    await expect(page.locator("#status")).toContainText("导入失败");
    await expect(cards(page)).toHaveCount(1);
    const damaged = emptyBoard();
    damaged["tier-top"].push(fixture("Damaged bytes", "", "data:image/png;base64,SGVsbG8="));
    await importValue(page, JSON.stringify({version: 2, boards: {"2021": damaged}}));
    await expect(page.locator("#status")).toContainText("内嵌封面已损坏");
    await expect(cards(page)).toHaveCount(1);
    await setYear(page, 2026);
    await search(page);
    await coverResult(page, first).click();
    await expect(card(page, "Amber Circuit")).toBeVisible();
    const backup = await downloadAfter(page, () => backupAction(page, "备份全部年份 JSON"));
    expect(backup.suggestedFilename()).toBe("GameTierList_2021-2026.json");
    const raw = await readFile(await backup.path(), "utf8");
    const data = JSON.parse(raw);
    expect(Object.keys(data.boards)).toEqual(["2021", "2026"]);
    expect(data.boards["2021"]["tier-top"][0].cover.data).toMatch(/^data:image\//);
    const other = await browser.newPage({baseURL: "http://127.0.0.1:5124"});
    await other.route("**/proxy_image?**", route => route.abort());
    await start(other);
    await importValue(other, raw);
    await expect(card(other, "Amber Circuit")).toBeVisible();
    await expect(card(other, "Amber Circuit").locator("img")).toHaveAttribute("src", /^data:image\//);
    await other.locator("#board-year").selectOption("2021");
    await other.reload();
    await expect(other.locator("#tier-top img")).toHaveAttribute("src", /^data:image\//);
    await other.close();
});

test("handles verified source IDs, ambiguous names, replacement, delete and undo", async ({page}) => {
    const images = await start(page);
    await stub(page, images);
    await search(page);
    const steam = coverResult(page, first);
    await steam.click();
    await expect(cards(page)).toHaveCount(1);
    await steam.click();
    await expect(page.locator("#status")).toContainText("已在榜单中");
    const before = await card(page, "Amber Circuit").locator("img").getAttribute("src");
    choose(page);
    await coverResult(page, alternate).click();
    await expect(page.locator("#status")).toContainText("已更换封面");
    await expect(card(page, "Amber Circuit").locator("img")).not.toHaveAttribute("src", before);
    const cross = coverResult(page, sameName);
    choose(page, "1");
    await cross.click();
    await expect(page.locator("#status")).toContainText("已更换封面");
    await expect(cards(page)).toHaveCount(1);

    await card(page, "Amber Circuit").click();
    await page.getByRole("button", {name: "搜索并更换封面"}).click();
    await expect(page.locator("#replace-title")).toContainText("Amber Circuit");
    await search(page);
    await result(page, "空港紀行").click();
    await expect(page.locator("#replace-mode")).toBeHidden();
    await expect(card(page, "Amber Circuit")).toBeVisible();
    await card(page, "Amber Circuit").click();
    await page.getByRole("button", {name: "删除游戏"}).click();
    await expect(cards(page)).toHaveCount(0);
    await page.getByRole("button", {name: "撤销"}).click();
    await expect(cards(page)).toHaveCount(1);
    await page.getByRole("button", {name: "重做"}).click();
    await expect(cards(page)).toHaveCount(0);
});

test("cancelling cover replacement restores an empty search without changing the board", async ({page}) => {
    const images = await start(page);
    await stub(page, images);
    await search(page);
    await coverResult(page, first).click();
    const game = card(page, "Amber Circuit");
    await expect(game).toBeVisible();
    const originalCover = await game.locator("img").getAttribute("src");
    const input = page.getByRole("searchbox");
    const matches = page.locator("#search-results");
    const cancel = page.getByRole("button", {name: "取消换封面"});
    async function enterReplacement() {
        await game.click();
        await page.getByRole("button", {name: "搜索并更换封面"}).click();
        await expect(input).toHaveValue("Amber Circuit");
        await expect(cancel).toBeVisible();
    }
    async function checkReset() {
        await expect(input).toHaveValue("");
        await expect(matches).toBeEmpty();
        await expect(page.locator("#search-note")).toBeHidden();
        await expect(cancel).toBeHidden();
        await expect(game.locator("img")).toHaveAttribute("src", originalCover);
    }

    await page.route("**/search?q=Amber%20Circuit", route => route.fulfill({json: {
        sources: {steam: {state: "ok", results: [alternate]}},
    }}));
    await enterReplacement();
    await expect(matches.locator(".result-item")).toHaveCount(1);
    await cancel.click();
    await checkReset();

    let release;
    const slow = new Promise(resolve => { release = resolve; });
    await page.route("**/search?q=Amber%20Circuit", async route => {
        await slow;
        await route.fulfill({json: {sources: {steam: {state: "ok", results: [alternate]}}}}).catch(() => {});
    });
    try {
        const requested = page.waitForRequest("**/search?q=Amber%20Circuit");
        await enterReplacement();
        await requested;
        await cancel.click();
        await checkReset();
        release();
        await search(page);
        await expect(result(page, "月港列车")).toBeVisible();
        await result(page, "月港列车").click();
        await expect(cards(page)).toHaveCount(2);
        await expect(game.locator("img")).toHaveAttribute("src", originalCover);
    } finally {
        release();
    }
});

test("supports keyboard, pointer drag, and touch-friendly move controls on a narrow viewport", async ({page}) => {
    const images = await start(page);
    await stub(page, images);
    await search(page);
    await coverResult(page, first).click();
    await expect(cards(page)).toHaveCount(1);
    await result(page, "月港列车").click();
    await expect(cards(page)).toHaveCount(2);
    await card(page, "月港列车").press("ArrowLeft");
    await expect(page.locator("#tier-hang .card-button").first()).toHaveAttribute("aria-label", "编辑 月港列车");

    const from = await card(page, "月港列车").boundingBox();
    const to = await card(page, "Amber Circuit").boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width - 8, to.y + to.height / 2, {steps: 16});
    await page.mouse.up();
    await expect(page.locator("#tier-hang .card-button").first()).toHaveAttribute("aria-label", "编辑 Amber Circuit");

    await card(page, "月港列车").press("ArrowDown");
    await expect(page.locator("#tier-top .game-card")).toHaveCount(1);
    const source = card(page, "Amber Circuit");
    const target = page.locator("#tier-upper");
    await target.scrollIntoViewIfNeeded();
    const src = await source.boundingBox();
    const dest = await target.boundingBox();
    await page.mouse.move(src.x + 20, src.y + 20);
    await page.mouse.down();
    await page.mouse.move(dest.x + 40, dest.y + 25, {steps: 18});
    await page.mouse.move(dest.x + 45, dest.y + 31, {steps: 4});
    await page.mouse.up();
    await expect(page.locator("#tier-upper .game-card")).toHaveCount(1);
    await page.setViewportSize({width: 390, height: 844});
    await card(page, "Amber Circuit").click();
    await page.locator("#edit-tier").selectOption("tier-trash");
    await expect(page.locator("#tier-trash .game-card")).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.reload();
    await expect(page.locator("#tier-trash .game-card")).toHaveCount(1);
    await expect(cards(page)).toHaveCount(2);
});

test("keeps matches visible when some results fail and reports empty searches", async ({page}) => {
    const images = await start(page);
    await stub(page, images);
    await search(page, "fail");
    await expect(page.locator("#search-note")).toContainText("部分封面暂时无法获取");
    const item = result(page, "Missing image");
    await expect(item.locator("[data-missing=true]")).toBeVisible();
    choose(page);
    await item.click();
    await expect(page.locator("#status")).toContainText("封面暂不可用");
    await expect(cards(page)).toHaveCount(1);
    const png = await downloadAfter(page, () => page.getByRole("button", {name: "保存评价表 PNG"}).click());
    expect(png.suggestedFilename()).toBe("GameTierList_2026.png");
    await expect(page.locator("#status")).toContainText("1 张失效封面");
    await search(page, "empty");
    await expect(page.locator("#search-note")).toContainText("没有可用封面");
    await search(page, "offline");
    await expect(page.locator("#search-note")).toContainText("搜索未完成");
});

test("keeps corrupt data recoverable and verifies confirmation for clearing", async ({page}) => {
    const images = await start(page);
    await stub(page, images);
    const board = emptyBoard();
    board["tier-hang"].push(fixture("Before", fixtureUrl(1)));
    await importValue(page, JSON.stringify({version: 2, boards: {"2026": board}}));
    await expect(cards(page)).toHaveCount(1);
    page.once("dialog", modal => modal.dismiss());
    await backupAction(page, "清空本年榜单");
    await expect(cards(page)).toHaveCount(1);
    choose(page);
    await backupAction(page, "清空本年榜单");
    await expect(cards(page)).toHaveCount(0);
    await page.getByRole("button", {name: "撤销"}).click();
    await expect(cards(page)).toHaveCount(1);

    await page.evaluate(async () => {
        const storage = await import("/static/storage.js");
        const db = await storage.openStore();
        await new Promise(resolve => {
            const tx = db.transaction("archives", "readwrite");
            tx.objectStore("archives").put({version: 999, damaged: "original snapshot"}, "annual");
            tx.oncomplete = resolve;
        });
        db.close();
    });
    await page.reload();
    await expect(page.locator("#status")).toContainText("编辑已暂停");
    const recovered = await downloadAfter(page, () => page.getByRole("button", {name: "下载损坏存档原文"}).click());
    expect(JSON.parse(await readFile(await recovered.path(), "utf8")).damaged).toBe("original snapshot");
});

test("exports a complete sharp multi-row PNG and captures desktop and mobile", async ({page}, info) => {
    const images = await start(page);
    const board = emptyBoard();
    const names = ["Amber Circuit", "Moon Harbor", "Prism Dive", "Dusk Relay", "Alpine Signal", "Harbor Run",
        "Pulse Canyon", "Orbit Tactics", "Fable Shift", "Sonar Field", "Mica Rally", "Ember Drift",
        "Glass Frontier", "Shoreline Express", "Night Survey", "Paper Kite", "Grove Gate", "Echo Trail",
        "Blink Assembly", "Vector Coast", "Stone Atlas", "Dawn Runners", "Orchid Project", "Vista North",
        "Cloud Arcade", "Rune Courier", "Bridge Radio", "Fog Machine", "Bloom Station", "Silk Tunnel"];
    for (let index = 0; index < names.length; index++) {
        const tier = index < 13 ? 0 : index < 19 ? 1 : index < 24 ? 2 : index < 28 ? 3 : 4;
        board[tierIds[tier]].push(fixture(names[index], "", images[index]));
    }
    await importValue(page, JSON.stringify({version: 2, boards: {"2026": board}}));
    await expect(cards(page)).toHaveCount(30);
    const out = await downloadAfter(page, () => page.getByRole("button", {name: "保存评价表 PNG"}).click());
    const raw = await readFile(await out.path());
    expect(raw.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(raw.readUInt32BE(16)).toBe(2120);
    expect(raw.readUInt32BE(20)).toBeGreaterThan(2200);
    const pixels = await page.evaluate(async base64 => {
        const image = new Image();
        image.src = "data:image/png;base64," + base64;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0);
        const at = (x, y) => Array.from(ctx.getImageData(x * 2, y * 2, 1, 1).data).slice(0, 3);
        return [at(40, 110), at(190, 275), at(40, image.height / 2 - 67)];
    }, raw.toString("base64"));
    expect(pixels[0]).toEqual([255, 215, 0]);
    expect(pixels[1]).not.toEqual([21, 21, 21]);
    expect(pixels[2]).toEqual([85, 170, 85]);
    await out.saveAs(info.outputPath("annual-export.png"));
    await page.evaluate(async () => {
        for (const image of document.images) image.loading = "eager";
        await Promise.allSettled(Array.from(document.images, image => image.decode()));
    });
    await page.screenshot({path: info.outputPath("desktop.png"), fullPage: true});
    await page.setViewportSize({width: 390, height: 844});
    await page.screenshot({path: info.outputPath("mobile.png"), fullPage: true});
});

test("the touch edit menu moves and replaces a cover uploaded from the device", async ({browser}) => {
    const page = await browser.newPage({
        baseURL: "http://127.0.0.1:5124", viewport: {width: 390, height: 844},
        deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    });
    const images = await start(page);
    await stub(page, images);
    await search(page);
    await result(page, "月港列车").tap();
    await expect(cards(page)).toHaveCount(1);
    await card(page, "月港列车").tap();
    await page.locator("#edit-tier").selectOption("tier-trash");
    await expect(page.locator("#tier-trash .game-card")).toHaveCount(1);
    await card(page, "月港列车").tap();
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", {name: "上传替换封面"}).tap();
    await (await chooser).setFiles({
        name: "original-fictional.png", mimeType: "image/png",
        buffer: Buffer.from(images[20].split(",")[1], "base64"),
    });
    await expect(page.locator("#status")).toContainText("已更换封面");
    await page.reload();
    await expect(page.locator("#tier-trash .game-card")).toHaveCount(1);
    await expect(card(page, "月港列车").locator("img")).toHaveAttribute("src", /^data:image\//);
    await page.close();
});

test("a stale tab cannot overwrite a saved edit from another tab", async ({page, context}) => {
    const images = await start(page);
    await stub(page, images);
    const secondTab = await context.newPage();
    await start(secondTab);
    await stub(secondTab, images);
    await search(page);
    await search(secondTab);
    await result(page, "月港列车").click();
    await expect(page.locator("#status")).toContainText("已保存");
    await result(secondTab, "空港紀行").click();
    await expect(secondTab.locator("#status")).toContainText("另一个页面已更新存档");
    await secondTab.reload();
    await expect(card(secondTab, "月港列车")).toBeVisible();
    await expect(card(secondTab, "空港紀行")).toHaveCount(0);
});

test("live lookup can add an actual Steam cover and export it locally", async ({page}) => {
    test.skip(process.env.GTL_LIVE_TEST !== "1", "Optional real-provider smoke test.");
    await page.goto("/");
    await expect(page.locator("#status")).toContainText("空榜单");
    await search(page, "Elden Ring");
    const firstMatch = page.locator("#search-results .result-item").first();
    await expect(firstMatch).toBeVisible();
    await firstMatch.click();
    await expect(cards(page)).toHaveCount(1);
    await expect(cards(page).first().locator("img")).toHaveAttribute("src", /^data:image\//);
    await page.locator(".card-button").first().press("ArrowDown");
    await expect(page.locator("#tier-top .game-card")).toHaveCount(1);
    const png = await downloadAfter(page, () => page.getByRole("button", {name: "保存评价表 PNG"}).click());
    expect((await readFile(await png.path())).subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    await page.reload();
    await expect(page.locator("#tier-top .game-card")).toHaveCount(1);
});

test("keeps the expanded archive menu inside its controls on desktop and mobile", async ({page}) => {
    await page.goto("/");
    const toolbar = page.locator(".controls");
    const panel = page.locator("#archive-panel");
    const toggle = page.getByRole("button", {name: "存档", exact: true});
    await expect(panel).toBeHidden();
    await toggle.click();
    await expect(panel).toBeVisible();
    for (const width of [1300, 390, 320]) {
        await page.setViewportSize({width, height: 850});
        const outer = await toolbar.boundingBox();
        const inner = await panel.boundingBox();
        expect(inner.x).toBeGreaterThan(outer.x);
        expect(inner.x + inner.width).toBeLessThan(outer.x + outer.width);
        expect(inner.y + inner.height).toBeLessThan(outer.y + outer.height);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
    await toggle.click();
    await expect(panel).toBeHidden();
});

test("searches only on submit and discards stale results when the field is emptied", async ({page}) => {
    await page.clock.install({time: new Date(2026, 11, 15, 12)});
    const images = await start(page);
    await stub(page, images);
    const input = page.getByRole("searchbox");
    const results = page.locator("#search-results");
    const matches = results.locator(".result-item");
    const requested = [];
    page.on("request", request => {
        if (new URL(request.url()).pathname === "/search") requested.push(request.url());
    });
    await input.fill("all");
    await page.clock.runFor(750);
    expect(requested).toHaveLength(0);
    await expect(results).toBeEmpty();
    await page.getByRole("button", {name: "搜索", exact: true}).click();
    await expect(matches.first()).toBeVisible();
    await input.fill("");
    await expect(results).toBeEmpty();
    await expect(page.locator("#search-note")).toBeHidden();

    let release;
    const slow = new Promise(resolve => { release = resolve; });
    await page.route("**/search?q=slow", async route => {
        await slow;
        await route.fulfill({json: {sources: {steam: {state: "ok", results: [first]}}}}).catch(() => {});
    });
    try {
        const pending = page.waitForRequest("**/search?q=slow");
        await input.fill("slow");
        await input.press("Enter");
        await pending;
        await input.fill("");
        release();
        await input.fill("vn-only");
        await input.press("Enter");
        await expect(matches).toHaveCount(1);
        await expect(matches.first()).toContainText("琥珀小说");
    } finally {
        release();
    }
});

test("unifies results, ranks exact multilingual titles first and deduplicates cover links", async ({page}) => {
    await stub(page, await start(page));
    await page.setViewportSize({width: 320, height: 760});
    await page.route(url => url.pathname === "/search" && url.searchParams.get("q") === "琥珀小说",
        route => route.fulfill({json: {sources: {
            steam: {state: "ok", results: [first]},
            bangumi: {state: "ok", results: [second]},
            sgdb: {state: "ok", results: [{...sameName, url: first.url}]},
            vndb: {state: "ok", results: [
                {...third, source: "vndb", sourceId: "v42", name: "Amber Novel", alias: "琥珀小说"},
            ]},
        }}}));
    await search(page, "琥珀小说");
    const matches = page.locator("#search-results");
    await expect(matches.getByRole("button")).toHaveCount(3);
    await expect(matches.getByRole("button").first()).toHaveAccessibleName("Amber Novel · 琥珀小说 · 2025-08-11");
    await expect(matches.getByRole("heading")).toHaveCount(0);
    await expect(matches).not.toContainText(/Steam|Bangumi|VNDB/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test("adds a VNDB cover and restores the saved board", async ({page}) => {
    await stub(page, await start(page));
    await search(page, "vn-only");
    await result(page, "琥珀小说 · 琥珀ノベル").click();
    await expect(card(page, "琥珀小说")).toBeVisible();
    await page.reload();
    await expect(card(page, "琥珀小说").locator("img")).toBeVisible();
});

test("drags the first covered card in the second row by touch", async ({browser}) => {
    const context = await browser.newContext({baseURL: "http://127.0.0.1:5124",
        isMobile: true, hasTouch: true, viewport: {width: 320, height: 760}});
    try {
        const page = await context.newPage();
        const images = await start(page);
        const board = emptyBoard();
        for (let index = 0; index < 8; index++) {
            board["tier-hang"].push(fixture("Game " + index, "", images[index]));
        }
        await importValue(page, JSON.stringify({version: 2, boards: {"2026": board}}));
        const buttons = page.locator("#tier-hang .card-button");
        await expect(buttons).toHaveCount(8);
        await buttons.first().scrollIntoViewIfNeeded();
        const wrapIndex = await buttons.evaluateAll(elements =>
            elements.findIndex(element => element.offsetTop !== elements[0].offsetTop));
        expect(wrapIndex).toBeGreaterThan(0);

        const source = buttons.nth(wrapIndex);
        const sourceLabel = await source.getAttribute("aria-label");
        const firstLabel = await buttons.first().getAttribute("aria-label");
        await expect(source.locator("img")).toBeVisible();
        expect(await source.evaluate(button => {
            const bounds = button.getBoundingClientRect();
            const target = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
            const event = new MouseEvent("contextmenu", {bubbles: true, cancelable: true});
            return target === button && !target.dispatchEvent(event);
        })).toBe(true);

        const cdp = await context.newCDPSession(page);
        async function swipe(from, to) {
            await cdp.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [from]});
            for (let step = 1; step <= 16; step++) {
                await cdp.send("Input.dispatchTouchEvent", {type: "touchMove", touchPoints: [{
                    x: from.x + (to.x - from.x) * step / 16,
                    y: from.y + (to.y - from.y) * step / 16,
                }]});
            }
            await cdp.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
        }

        const toggle = page.getByRole("button", {name: "调整顺序"});
        await expect(toggle).toHaveAttribute("aria-pressed", "false");
        await expect(source.locator(".card-drag-handle")).toBeHidden();
        const scrollBefore = await page.evaluate(() => scrollY);
        const cover = await source.boundingBox();
        const scrollStart = {x: cover.x + cover.width - 14, y: cover.y + 14};
        await swipe(scrollStart, {x: scrollStart.x, y: scrollStart.y - 145});
        await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(scrollBefore);
        await expect(buttons.first()).toHaveAttribute("aria-label", firstLabel);
        await expect(buttons.nth(wrapIndex)).toHaveAttribute("aria-label", sourceLabel);
        await expect(page.locator("#edit-dialog")).toBeHidden();

        await toggle.tap();
        await expect(toggle).toHaveAttribute("aria-pressed", "true");
        await buttons.first().scrollIntoViewIfNeeded();
        const handle = source.locator(".card-drag-handle");
        await expect(handle).toBeVisible();
        const from = await handle.boundingBox();
        const to = await buttons.first().boundingBox();
        await swipe({x: from.x + from.width / 2, y: from.y + from.height / 2},
            {x: to.x + to.width / 3, y: to.y + to.height / 2});
        await expect(buttons.first()).toHaveAttribute("aria-label", sourceLabel);
        await expect(buttons.nth(1)).toHaveAttribute("aria-label", firstLabel);
        await toggle.tap();
        await expect(buttons.first().locator(".card-drag-handle")).toBeHidden();
        await page.reload();
        await expect(buttons.first()).toHaveAttribute("aria-label", sourceLabel);
        await buttons.first().tap();
        await expect(page.locator("#edit-dialog")).toBeVisible();
    } finally {
        await context.close();
    }
});
