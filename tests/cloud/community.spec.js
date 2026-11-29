import {expect, test} from "@playwright/test";
import {readFile} from "node:fs/promises";

const pass = "synthetic-browser-pass-42";
const url = "http://127.0.0.1:5162";
const mockCover = "https://lain.bgm.tv/fiction.png";
const sync = page => page.locator("#sync-state");
const rankings = page => page.locator(".game-card");

async function signup(page, slug) {
    await page.goto("/register");
    await page.locator('[name="username"]').fill(slug);
    await page.locator('[name="password"]').fill(pass);
    await page.locator('[name="confirm"]').fill(pass);
    await page.locator('[name="nickname"]').fill("Fiction " + slug);
    await page.getByRole("button", {name:"创建账户"}).click();
    await expect(sync(page)).toHaveText("✓ 修改已保存");
}

async function login(page, slug) {
    await page.goto("/login");
    await page.locator('[name="username"]').fill(slug);
    await page.locator('[name="password"]').fill(pass);
    await page.getByRole("button", {name:"登录",exact:true}).click();
    await expect(sync(page)).toBeVisible();
}

async function mockProviders(page) {
    const covers = await page.evaluate(() => ["#d68d37","#239dbe","#9d4a92"].map((color,index) => {
        const c=document.createElement("canvas");
        c.width=360; c.height=540;
        const ctx=c.getContext("2d");
        const fade=ctx.createLinearGradient(0,0,360,540);
        fade.addColorStop(0,color); fade.addColorStop(1,"#0d1422");
        ctx.fillStyle=fade;ctx.fillRect(0,0,360,540);
        ctx.beginPath();ctx.arc(180,220,105,0,Math.PI*2);ctx.strokeStyle="#ffffffbb";ctx.lineWidth=8;ctx.stroke();
        ctx.font="bold 46px Segoe UI";ctx.fillStyle="#fff";ctx.textAlign="center";
        ctx.fillText(["AMBER","MOON","PRISM"][index],180,405);
        return c.toDataURL("image/png").split(",")[1];
    }));
    await page.route("**/proxy_image?**", async route => {
        const imageURL = new URL(route.request().url()).searchParams.get("url");
        const i = ["amber","moon","prism"].findIndex(word => imageURL.includes(word));
        await route.fulfill({contentType:"image/png",body:Buffer.from(covers[Math.max(0,i)],"base64")});
    });
    await page.route("**/search?**", route => route.fulfill({json:{sources:{
        steam:{state:"ok", results:[{source:"steam",sourceId:"4001",name:"Amber Arcade",url:mockCover+"?amber"}]},
        bangumi:{state:"ok",results:[{source:"bangumi",sourceId:"4091",name:"Moon Harbour",url:mockCover+"?moon"}]},
        sgdb:{state:"ok",results:[{source:"sgdb",sourceId:"875",name:"Prism Drift",url:mockCover+"?prism"}]},
    }}}));
}

async function findGames(page) {
    await page.getByRole("searchbox").fill("fiction");
    await page.getByRole("button",{name:"搜索", exact:true}).click();
    await expect(page.getByRole("button",{name:/Amber Arcade/})).toBeVisible();
}

async function waitForCovers(page) {
    await page.evaluate(async () => {
        const images = [...document.querySelectorAll(".game-card img")];
        if (!images.length) throw new Error("No cover images were rendered.");
        for (const image of images) image.loading = "eager";
        await Promise.all(images.map(image => image.decode()));
    });
}

async function boardState(page) {
    return (await (await page.request.get("/api/boards")).json()).boards;
}

test("desktop and touch use one account and share a published board", async ({page,browser}, info) => {
    const suffix=Date.now().toString(36);
    const owner="owner-"+suffix;
    await signup(page,owner);
    await mockProviders(page);
    await findGames(page);
    for (const name of ["Amber Arcade","Moon Harbour","Prism Drift"]) {
        await page.getByRole("button",{name:new RegExp(name)}).click();
        await expect(sync(page)).toHaveText("✓ 修改已保存");
    }
    await page.getByRole("button",{name:"编辑 Prism Drift",exact:true}).press("ArrowLeft");
    await expect(sync(page)).toHaveText("✓ 修改已保存");
    const year=String(new Date().getFullYear());
    expect((await boardState(page))[year].tiers["tier-hang"].map(card=>card.name))
        .toEqual(["Amber Arcade","Prism Drift","Moon Harbour"]);
    await page.locator("#cloud-title").fill("年度游玩纪念");
    await expect(sync(page)).toHaveText("✓ 修改已保存");
    await waitForCovers(page);
    await page.screenshot({path:info.outputPath("desktop.png"),fullPage:true});

    const mobile=await browser.newPage({baseURL:url,viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    await login(mobile,owner);
    await expect(rankings(mobile)).toHaveCount(3);
    await mobile.getByRole("button",{name:"编辑 Amber Arcade",exact:true}).tap();
    await mobile.locator("#edit-tier").selectOption("tier-top");
    await expect(sync(mobile)).toHaveText("✓ 修改已保存");
    await mobile.locator("#cloud-published").check();
    await expect(sync(mobile)).toHaveText("✓ 修改已保存");
    await mobile.goto("/account");
    await mobile.locator('input[name="public"]').check();
    await expect(mobile.getByRole("status")).toContainText("已保存");
    await mobile.goto("/");
    await expect(mobile.locator("#tier-top .game-card")).toHaveCount(1);
    expect(await mobile.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
    await waitForCovers(mobile);
    await mobile.screenshot({path:info.outputPath("mobile.png"),fullPage:true});

    const other=await browser.newPage({baseURL:url});
    await signup(other,"guest-"+suffix);
    await other.goto("/community?year="+year);
    await other.getByRole("link",{name:new RegExp("Fiction "+owner)}).click();
    await expect(rankings(other)).toHaveCount(3);
    await expect(other.locator("#tier-top .game-card")).toHaveCount(1);
    const output=other.waitForEvent("download");
    await other.getByRole("button",{name:"导出 PNG",exact:true}).click();
    const file=await output;
    expect((await readFile(await file.path())).subarray(0,8).toString("hex")).toBe("89504e470d0a1a0a");
    await other.close();
    await mobile.close();
});

test("offline edits survive a network outage and an external edit cannot overwrite a newer version", async ({page,context,browser}) => {
    const slug="sync-"+Date.now().toString(36);
    await signup(page,slug);
    await mockProviders(page);
    await findGames(page);
    await page.getByRole("button",{name:/Amber Arcade/}).click();
    await expect(sync(page)).toHaveText("✓ 修改已保存");
    const route = "**/api/boards/*";
    await page.route(route, async intercept => {
        if (intercept.request().method() === "PUT") {
            await intercept.fulfill({status:503,json:{error:"Simulated database failure"}});
        } else await intercept.continue();
    });
    await page.getByRole("button",{name:"编辑 Amber Arcade",exact:true}).press("ArrowRight");
    // A no-op move remains saved; an actual edit must never report success until acknowledged.
    await page.getByRole("button",{name:"编辑 Amber Arcade",exact:true}).press("ArrowDown");
    await expect(sync(page)).toContainText("暂时失败");
    await page.unroute(route);
    await expect(sync(page)).toHaveText("✓ 修改已保存",{timeout:22000});
    await page.getByRole("button",{name:"编辑 Amber Arcade",exact:true}).press("ArrowUp");
    await expect(sync(page)).toHaveText("✓ 修改已保存");
    const device=await browser.newPage({baseURL:url});
    await login(device,slug);
    await expect(rankings(device)).toHaveCount(1);
    await context.setOffline(true);
    await page.getByRole("button",{name:"编辑 Amber Arcade",exact:true}).press("ArrowDown");
    await expect(sync(page)).toContainText("网络断开");
    await expect(page.locator("#tier-top .game-card")).toHaveCount(1);
    await context.setOffline(false);
    await expect(sync(page)).toHaveText("✓ 修改已保存",{timeout:20000});
    await page.reload();
    await expect(page.locator("#tier-top .game-card")).toHaveCount(1);
    await device.getByRole("button",{name:"编辑 Amber Arcade",exact:true}).press("ArrowDown");
    await expect(sync(device)).toContainText("另一台设备");
    await expect(page.locator("#tier-top .game-card")).toHaveCount(1);
    await device.close();
});
