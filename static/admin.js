import {download} from "./media.js";
import {portableBoards} from "./cloud.js";

const button = document.querySelector("#backup-all");
const status = document.querySelector("#backup-status");
async function get(url) {
    const response = await fetch(url, {cache:"no-store"});
    if (!response.ok) throw new Error("无法读取备份数据。");
    return response.json();
}
button.addEventListener("click", async () => {
    button.disabled = true;
    try {
        status.textContent = "正在读取账户与榜单…";
        const archive = await get("/api/admin/archive");
        for (let index = 0; index < archive.boards.length; index++) {
            const row = archive.boards[index];
            const item = await get("/api/admin/archive/" + row.user_id + "/" + row.year);
            item.tiers = (await portableBoards({one: item.tiers})).one;
            archive.boards[index] = item;
            status.textContent = "正在整理榜单 " + (index + 1) + "/" + archive.boards.length;
        }
        archive.exportedAt = new Date().toISOString();
        const response = await fetch("/api/admin/archive/completed", {
            method: "POST", headers: {"Content-Type":"application/json","X-CSRF-Token":button.dataset.csrf}, body:"{}",
        });
        if (!response.ok) throw new Error("无法记录备份状态。");
        download(new Blob([JSON.stringify(archive,null,2)],{type:"application/json"}),
            "GameTierList-community-" + archive.exportedAt.replace(/[:.]/g, "-") + ".json");
        status.textContent = "已生成全站可读档案。";
    } catch (error) {
        status.textContent = error.message;
    } finally {
        button.disabled = false;
    }
});
