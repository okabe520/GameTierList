import {tierIds} from "./storage.js";
import {boardPng, download, renderThumb} from "./media.js";

const {board, year, nickname} = JSON.parse(document.querySelector("#shared-data").textContent);
for (const id of tierIds) {
    const list = document.getElementById(id);
    for (const game of board.tiers[id]) {
        const card = document.createElement("div");
        card.className = "game-card";
        card.title = game.name;
        card.append(renderThumb(game.cover, game.name));
        list.append(card);
    }
}
const button = document.querySelector("#shared-png");
const status = document.querySelector("#shared-status");
button.addEventListener("click", async () => {
    button.disabled = true;
    status.textContent = "正在生成 PNG…";
    try {
        const {blob, missing} = await boardPng(board.tiers, year, nickname, board.title);
        download(blob, "GameTierList_" + year + ".png");
        status.textContent = missing ? "已导出，部分封面暂不可用。" : "已导出 PNG。";
    } catch {
        status.textContent = "PNG 导出失败，请重试。";
    } finally {
        button.disabled = false;
    }
});
