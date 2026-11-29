export const tiers = Object.freeze({
    "tier-hang": {name: "夯", color: "#FFD700", text: "#111111"},
    "tier-top": {name: "顶级", color: "#A335EE", text: "#ffffff"},
    "tier-upper": {name: "人上人", color: "#FF4444", text: "#ffffff"},
    "tier-npc": {name: "NPC", color: "#4488FF", text: "#ffffff"},
    "tier-trash": {name: "拉完了", color: "#55AA55", text: "#111111"},
});
export const tierIds = Object.keys(tiers);
export const yearNow = () => String(new Date().getFullYear());
export const yearOk = value => /^(19|20|21)\d{2}$/.test(String(value));
export const emptyBoard = () => Object.fromEntries(tierIds.map(tier => [tier, []]));
export const blank = () => ({version: 2, revision: 0, legacyMigrated: false, boards: {}});
export const MAX_FILE = 100 * 1024 * 1024;
const sources = ["steam", "bangumi", "sgdb", "vndb", "legacy", "upload"];
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const record = obj => obj !== null && typeof obj === "object" && !Array.isArray(obj);

function check(condition, description) {
    if (!condition) throw new Error(description);
}

function isUrl(value) {
    if (typeof value !== "string" || value.length > 2048) return false;
    try {
        const url = new URL(value);
        return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password;
    } catch {
        return false;
    }
}

const optionalText = (value, max) => typeof value === "string" && value.length <= max;

function validateCard(card) {
    check(record(card) && optionalText(card.id, 100) && card.id &&
        optionalText(card.name, 200) && card.name.trim() && record(card.cover) &&
        Array.isArray(card.identities) && card.identities.length <= 30, "游戏记录格式不正确。");
    const ids = new Set();
    for (const key of card.identities) {
        check(record(key) && sources.includes(key.source) && optionalText(key.id, 150) &&
            key.id && !ids.has(identityKey(key)), "游戏来源编号格式不正确。");
        ids.add(identityKey(key));
    }
    const {cover} = card;
    check(sources.includes(cover.source) && optionalText(cover.id, 150) &&
        (cover.url === "" || isUrl(cover.url)) &&
        (cover.fallback === "" || isUrl(cover.fallback)), "封面来源格式不正确。");
    check(optionalText(cover.data, 384 * 1024) && (cover.data === "" ||
        /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(cover.data)),
        "备份内嵌封面格式无效或太大。");
    check(cover.url || cover.data, "游戏缺少封面记录。");
}

function validateBoard(board) {
    check(record(board) && Object.keys(board).length === tierIds.length &&
        tierIds.every(tier => own(board, tier) && Array.isArray(board[tier])), "等级数据格式不正确。");
    const ids = new Set();
    for (const tier of tierIds) {
        for (const card of board[tier]) {
            validateCard(card);
            check(!ids.has(card.id), "榜单内存在重复的记录编号。");
            ids.add(card.id);
        }
    }
    check(ids.size <= 1000, "单年度最多可保存 1,000 款游戏。");
}

export function validateArchive(archive) {
    check(record(archive) && archive.version === 2 && record(archive.boards),
        "无法读取存档版本。");
    check(Object.keys(archive.boards).length <= 300, "存档中的年份过多。");
    for (const [year, board] of Object.entries(archive.boards)) {
        check(yearOk(year), "存档中的年份无效。");
        validateBoard(board);
    }
    return archive;
}

export function legacyBoard(data) {
    check(record(data) && Object.keys(data).length > 0 &&
        Object.keys(data).every(tier => tierIds.includes(tier) && Array.isArray(data[tier])),
        "旧存档格式无法识别。");
    const board = emptyBoard();
    for (const tier of tierIds) {
        board[tier] = (data[tier] ?? []).map(value => {
            check(isUrl(value), "旧存档含有无效的封面链接。");
            const url = new URL(value);
            const app = /(?:^|\/)apps\/(\d+)(?:\/|$)/.exec(url.pathname);
            const steam = app && /(?:^|\.)steamstatic\.com$|^steamcdn-a\.akamaihd\.net$/.test(url.hostname);
            const name = steam ? "Steam App " + app[1] : "旧版游戏";
            return {
                id: crypto.randomUUID(), name,
                identities: steam ? [{source: "steam", id: app[1]}] : [],
                cover: {source: "legacy", id: "", url: value.replace(/^http:/, "https:"), fallback: "", data: ""},
            };
        });
    }
    validateBoard(board);
    return board;
}

export function parseArchive(text) {
    const input = JSON.parse(text);
    if (record(input) && own(input, "version")) {
        const {boards} = validateArchive(input);
        check(Object.keys(boards).length, "备份没有年度榜单。");
        return {boards};
    }
    return {legacy: legacyBoard(input)};
}

export function identityKey(item) {
    return item.source + ":" + item.id;
}

export function listCards(board) {
    return tierIds.flatMap(tier => board[tier].map((game, index) => ({tier, index, game})));
}

export function gameMatch(board, candidate, excluding) {
    const title = value => value.normalize("NFKC").toLocaleLowerCase().trim().replace(/\s+/g, " ");
    const names = [candidate.name, candidate.alias].filter(Boolean).map(title);
    const key = identityKey({source: candidate.source, id: candidate.sourceId});
    const items = listCards(board).filter(({game}) => game.id !== excluding);
    const exact = items.find(({game}) => game.identities.some(identity => identityKey(identity) === key) ||
        [game.cover.url, game.cover.fallback].some(url => url && url === candidate.url));
    return {exact, possible: items.filter(({game}) => names.includes(title(game.name)))};
}

export function moveCard(board, id, target, index) {
    const found = listCards(board).find(({game}) => game.id === id);
    if (!found || !tierIds.includes(target)) return false;
    if (found.tier === target && found.index === index) return false;
    const [game] = board[found.tier].splice(found.index, 1);
    const end = board[target].length;
    board[target].splice(Math.max(0, Math.min(index, end)), 0, game);
    return true;
}

export function openStore() {
    return new Promise((resolve, reject) => {
        const pending = indexedDB.open("GameTierList", 1);
        pending.onupgradeneeded = () => pending.result.createObjectStore("archives");
        pending.onblocked = () => reject(new Error("存储被其他页面占用。"));
        pending.onsuccess = () => {
            const db = pending.result;
            db.onversionchange = () => db.close();
            resolve(db);
        };
        pending.onerror = () => reject(pending.error);
    });
}

export function readStore(db) {
    return new Promise((resolve, reject) => {
        const pending = db.transaction("archives", "readonly").objectStore("archives").get("annual");
        pending.onsuccess = () => resolve(pending.result);
        pending.onerror = () => reject(pending.error);
    });
}

export function validateStored(data) {
    validateArchive(data);
    check(Number.isSafeInteger(data.revision) && data.revision >= 0 &&
        typeof data.legacyMigrated === "boolean", "存档状态无效。");
    return data;
}

export function writeStore(db, next, expected, recover = false) {
    validateStored(next);
    return new Promise((resolve, reject) => {
        const tx = db.transaction("archives", "readwrite");
        const table = tx.objectStore("archives");
        const read = table.get("annual");
        let issue;
        read.onsuccess = () => {
            const saved = read.result;
            if (recover ? JSON.stringify(saved) !== JSON.stringify(expected) :
                (saved?.revision ?? 0) !== expected) {
                issue = new Error("另一个页面已更新存档。请刷新后重试。");
                tx.abort();
                return;
            }
            table.put(next, "annual");
        };
        tx.oncomplete = resolve;
        tx.onabort = () => reject(issue ?? tx.error ?? new Error("存档事务未完成。"));
    });
}
