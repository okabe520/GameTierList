import {
    tiers, tierIds, yearNow, yearOk, emptyBoard, blank, MAX_FILE, legacyBoard,
    parseArchive, listCards, gameMatch, moveCard, openStore, readStore, validateStored, writeStore,
} from "./storage.js";
import {renderThumb, cacheCover, uploadCover, download, boardPng, checkEmbeddedCovers} from "./media.js";
import {setupSearch, sourceCover} from "./search.js";
import {cloudSync, portableBoards} from "./cloud.js";

const el = id => document.getElementById(id);
const cloudConfig = el("cloud-config") ? JSON.parse(el("cloud-config").textContent) : null;
const boardMeta = {};
let sync;
const activeMeta = () => boardMeta[year] ?? {title: "", published: false};
const name = tier => tiers[tier].name;
const initialYear = new URLSearchParams(location.search).get("year");
let year = initialYear && yearOk(initialYear) ? initialYear : yearNow();
let state = blank();
let db;
let busy = false;
let touchSortEnabled = false;
let unsafe = false;
let corrupt;
let editId = null;
let replacing = null;
let uploadId = null;
let legacyRaw;
let legacyData;
const history = new Map();
const sortables = [];

const board = () => state.boards[year] ?? emptyBoard();
const find = id => listCards(board()).find(({game}) => game.id === id);
const selectedTier = () => el("target-tier").value;

function status(message, error = false) {
    el("status").textContent = message;
    el("status").classList.toggle("error", error);
}

function saved(message) {
    status(cloudConfig ? message : message + " · 已保存到此浏览器");
}

async function run(action) {
    if (busy || unsafe || !db) return;
    busy = true;
    sortables.forEach(sortable => sortable.option("disabled", true));
    try {
        await action();
    } catch (error) {
        status(error?.message || "操作失败，存档未更改。", true);
        render();
    } finally {
        busy = false;
        sortables.forEach(sortable => sortable.option("disabled", unsafe));
    }
}

function jsonFile(value, filename) {
    download(new Blob([JSON.stringify(value, null, 2)], {type: "application/json"}), filename);
}

function rawFile(raw, filename) {
    download(new Blob([raw], {type: "application/json"}), filename);
}

function chooseYear(message, suggestion = year) {
    const answer = prompt(message + "（1900–2199）", suggestion);
    if (answer === null) return null;
    const value = answer.trim();
    if (!yearOk(value)) {
        status("请输入四位有效年份（1900–2199）。", true);
        return null;
    }
    return value;
}

function setYear(value) {
    year = value;
    setReplacement(null);
    closeEdit(false);
    const url = new URL(location.href);
    if (year === yearNow()) url.searchParams.delete("year");
    else url.searchParams.set("year", year);
    window.history.replaceState(null, "", url);
    render();
}

function undoPair() {
    if (!history.has(year)) history.set(year, {undo: [], redo: []});
    return history.get(year);
}

function push(stack, value) {
    if (stack.length === 20) stack.shift();
    stack.push(value);
}

async function persist(next) {
    if (sync) {
        const years = new Set([...Object.keys(state.boards), ...Object.keys(next.boards)]);
        for (const target of years) {
            if (state.boards[target] !== next.boards[target]) {
                const content = next.boards[target] ?? emptyBoard();
                const meta = next.boards[target] ? boardMeta[target] ?? {} : {published:false};
                await sync.enqueue(target, content, meta);
                if (!next.boards[target]) {
                    boardMeta[target] = meta;
                    next.boards[target] = content;
                }
            }
        }
    } else {
        await writeStore(db, next, state.revision);
    }
    state = next;
}

async function updateBoard(next, message, focus) {
    const previous = state.boards[year];
    const update = {...state, revision: state.revision + 1, boards: {...state.boards}};
    if (next) update.boards[year] = next;
    else delete update.boards[year];
    await persist(update);
    const pair = undoPair();
    push(pair.undo, previous);
    pair.redo.length = 0;
    render(focus);
    saved(message);
}

function undoOrRedo(direction) {
    return run(async () => {
        const pair = undoPair();
        const stack = pair[direction];
        if (!stack.length) return;
        const value = stack.at(-1);
        const previous = state.boards[year];
        const update = {...state, revision: state.revision + 1, boards: {...state.boards}};
        if (value) update.boards[year] = value;
        else delete update.boards[year];
        await persist(update);
        stack.pop();
        push(pair[direction === "undo" ? "redo" : "undo"], previous);
        render();
        saved(direction === "undo" ? "已撤销" : "已重做");
    });
}

function render(focus) {
    const meta = activeMeta();
    el("board-title").textContent = meta.title ? meta.title + " · " + year : year + " 游戏评价表";
    if (cloudConfig) {
        if (document.activeElement !== el("cloud-title")) el("cloud-title").value = meta.title || "";
        el("cloud-published").checked = !!meta.published;
    }
    document.title = el("board-title").textContent;
    const years = [...new Set([yearNow(), year, ...Object.keys(state.boards)])].sort().reverse();
    el("board-year").replaceChildren(...years.map(value =>
        new Option(value + " 年" + (value === yearNow() ? "（今年）" : ""), value)));
    el("board-year").value = year;
    for (const tier of tierIds) {
        el(tier).replaceChildren(...board()[tier].map(game => cardNode(game, tier)));
    }
    const pair = undoPair();
    el("undo").disabled = !pair.undo.length || unsafe;
    el("redo").disabled = !pair.redo.length || unsafe;
    if (focus) document.querySelector('[data-game-id="' + CSS.escape(focus) + '"] button')?.focus();
}

function cardNode(game, tier) {
    const card = document.createElement("div");
    card.className = "game-card";
    card.dataset.gameId = game.id;
    card.setAttribute("role", "listitem");
    const button = document.createElement("button");
    button.className = "card-button";
    button.type = "button";
    button.title = game.name + " · " + name(tier);
    button.setAttribute("aria-label", "编辑 " + game.name);
    const dragHandle = document.createElement("span");
    dragHandle.className = "card-drag-handle";
    dragHandle.setAttribute("aria-hidden", "true");
    dragHandle.textContent = "⠿";
    button.append(renderThumb(game.cover, game.name), dragHandle);
    button.addEventListener("contextmenu", event => event.preventDefault());
    button.addEventListener("click", event => {
        if (event.target !== dragHandle) openEdit(game.id);
    });
    button.addEventListener("keydown", event => {
        const found = find(game.id);
        if (!found || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
        event.preventDefault();
        if (["ArrowLeft", "ArrowRight"].includes(event.key)) {
            const targetIndex = found.index + (event.key === "ArrowLeft" ? -1 : 1);
            if (targetIndex >= 0 && targetIndex < board()[found.tier].length) move(game.id, found.tier, targetIndex, true);
        } else {
            const target = tierIds[tierIds.indexOf(found.tier) + (event.key === "ArrowUp" ? -1 : 1)];
            if (target) move(game.id, target, board()[target].length, true);
        }
    });
    card.append(button);
    return card;
}

function move(id, tier, index, focus = false) {
    return run(async () => {
        const next = structuredClone(board());
        const found = find(id);
        if (!moveCard(next, id, tier, index)) {
            render(focus ? id : undefined);
            return;
        }
        await updateBoard(next, "已移动 " + found.game.name + " 至 " + name(tier), focus ? id : undefined);
    });
}

function setupSorting() {
    for (const tier of tierIds) {
        sortables.push(new window.Sortable(el(tier), {
            group: "annual-board",
            forceFallback: true,
            fallbackTolerance: 5,
            draggable: ".game-card",
            filter(event) {
                const touch = event.pointerType === "touch" || event.type === "touchstart";
                return touch && (!touchSortEnabled || !event.target.closest(".card-drag-handle"));
            },
            preventOnFilter: false,
            animation: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 140,
            emptyInsertThreshold: 14,
            onEnd(event) {
                if (busy || unsafe) { render(); return; }
                void move(event.item.dataset.gameId, event.to.id, event.newDraggableIndex);
            },
        }));
    }
}

function openEdit(id) {
    const found = find(id);
    if (busy || unsafe || !found) return;
    editId = id;
    const dialog = el("edit-dialog");
    el("edit-name").value = found.game.name;
    el("edit-tier").replaceChildren(...tierIds.map(tier => new Option(name(tier), tier)));
    el("edit-tier").value = found.tier;
    el("move-earlier").disabled = found.index === 0;
    el("move-later").disabled = found.index === board()[found.tier].length - 1;
    el("cache-retry").disabled = !!found.game.cover.data;
    dialog.showModal();
}

function closeEdit(refocus = true) {
    if (el("edit-dialog").open) el("edit-dialog").close();
    const previous = editId;
    editId = null;
    if (refocus && previous) {
        document.querySelector('[data-game-id="' + CSS.escape(previous) + '"] button')?.focus();
    }
}

function setReplacement(id) {
    replacing = id;
    el("replace-mode").hidden = !id;
    el("replace-title").textContent = id ? "为「" + find(id)?.game.name + "」选择新封面" : "";
}

async function changeCover(id, cover, identity) {
    const next = structuredClone(board());
    const found = listCards(next).find(({game}) => game.id === id);
    if (!found) throw new Error("要更换封面的游戏已不在榜单中。");
    status("正在读取封面…");
    const available = await cacheCover(cover);
    if (!available) throw new Error("新封面无法读取，已保留原封面。可以换其他结果或上传本地图片。");
    found.game.cover = cover;
    if (identity && !found.game.identities.some(item => item.source === identity.source && item.id === identity.id)) {
        found.game.identities.push(identity);
    }
    await updateBoard(next, "已更换封面");
    setReplacement(null);
}

function chooseCover(candidate) {
    return run(async () => {
        const cover = sourceCover(candidate);
        const identity = {source: candidate.source, id: candidate.sourceId};
        const {exact, possible} = gameMatch(board(), candidate, replacing);
        if (replacing) {
            if (!find(replacing)) { setReplacement(null); return; }
            if (exact) throw new Error("这个来源条目已属于「" + exact.game.name + "」，请先核对榜单。");
            await changeCover(replacing, cover, identity);
            return;
        }
        if (exact) {
            if (exact.game.cover.url === cover.url) {
                status("「" + exact.game.name + "」已在榜单中。");
            } else if (confirm("这款游戏已在榜单中。用这张封面替换原封面？")) {
                await changeCover(exact.game.id, cover, identity);
            }
            return;
        }
        if (possible.length) {
            const choices = possible.map(({game, tier}, index) => (index + 1) + ". " + game.name + "（" + name(tier) + "）");
            const choice = prompt("发现名称相同的条目，请核对版本。\n0：作为不同游戏添加\n" +
                choices.join("\n") + "\n输入对应编号可更换现有游戏的封面。", "");
            if (choice === null) return;
            if (!/^\d+$/.test(choice.trim()) || Number(choice) > possible.length) {
                throw new Error("请选择有效条目编号。");
            }
            if (Number(choice) !== 0) {
                await changeCover(possible[Number(choice) - 1].game.id, cover, identity);
                return;
            }
        }
        const tier = selectedTier();
        status("正在读取封面…");
        const available = await cacheCover(cover);
        if (!available && !confirm("封面无法读取。仍然添加游戏，并暂用名称占位？")) {
            status("封面无法读取。可换其他来源或上传本地图片。", true);
            return;
        }
        const next = structuredClone(board());
        next[tier].push({id: crypto.randomUUID(), name: candidate.name, identities: [identity], cover});
        await updateBoard(next, "已加入 " + name(tier) + (available ? "" : "（封面暂不可用）"));
    });
}

function legacyBanner() {
    if (!legacyRaw || state.legacyMigrated) return;
    el("legacy").hidden = false;
    try {
        legacyData = legacyBoard(JSON.parse(legacyRaw));
    } catch {
        el("legacy-message").textContent = "旧版浏览器存档损坏或格式不兼容，原始内容仍可下载。";
        el("migrate").disabled = true;
    }
}


async function fillMissingCovers(boards, message) {
    const remaining = Object.values(boards).flatMap(listCards).filter(({game}) => !game.cover.data);
    for (let index = 0; index < remaining.length; index += 12) {
        const batch = remaining.slice(index, index + 12);
        status(message + " " + Math.min(index + 12, remaining.length) + " / " + remaining.length + "…");
        await Promise.allSettled(batch.map(({game}) => cacheCover(game.cover)));
    }
    return remaining.filter(({game}) => !game.cover.data).length;
}

async function importBoards(boards, {legacy = false, browserLegacy = false} = {}) {
    const years = Object.keys(boards).sort();
    const conflicts = years.filter(value => state.boards[value]);
    if (conflicts.length && !confirm("覆盖这些年份的现有榜单？可在对应年份撤销。\n" + conflicts.join("、"))) {
        status("已取消，存档未更改。");
        return;
    }
    const missing = legacy ? await fillMissingCovers(boards, "正在保存旧封面") : 0;
    const update = {...state, revision: state.revision + 1,
        legacyMigrated: state.legacyMigrated || browserLegacy,
        boards: {...state.boards, ...boards}};
    const previous = state.boards;
    await persist(update);
    for (const value of years) {
        if (!history.has(value)) history.set(value, {undo: [], redo: []});
        const pair = history.get(value);
        push(pair.undo, previous[value]);
        pair.redo.length = 0;
    }
    if (browserLegacy) el("legacy").hidden = true;
    if (years.length === 1 || !years.includes(year)) setYear(years.at(-1));
    else render();
    const result = legacy ? "已迁移旧榜单" : "已导入榜单";
    saved((cloudConfig ? "已导入到编辑器" : result) + "（" + years.join("、") + "）" + (missing ? " · " + missing + " 张封面暂不可用" : ""));
}

function exportBoards(all) {
    return run(async () => {
        const boards = await portableBoards(all ? {...state.boards, [year]: board()} : {[year]: board()});
        const missing = await fillMissingCovers(boards, "正在备份封面");
        const years = Object.keys(boards).sort();
        const filename = all ? "GameTierList_" + years[0] + "-" + years.at(-1) : "GameTierList_" + year;
        const blob = new Blob([JSON.stringify({version: 2, boards})], {type: "application/json"});
        if (blob.size > MAX_FILE) throw new Error("备份超过 100 MB，请按年份分别导出。");
        download(blob, filename + ".json");
        status(missing ? "已导出 JSON；" + missing + " 张封面暂不可用，备份保留了来源链接。" : "已导出包含封面的 JSON。", !!missing);
    });
}

function on(id, type, handler) {
    el(id).addEventListener(type, handler);
}

on("archive-toggle", "click", () => {
    const panel = el("archive-panel");
    panel.hidden = !panel.hidden;
    el("archive-toggle").setAttribute("aria-expanded", String(!panel.hidden));
});
on("board-year", "change", event => {
    if (busy || unsafe) { el("board-year").value = year; return; }
    setYear(event.target.value);
    status(year + " 年榜单" + (state.boards[year] ? " · 已恢复" : " · 空榜单"));
});
on("other-year", "click", () => {
    if (busy || unsafe) return;
    const value = chooseYear("输入要打开的年份");
    if (value) {
        setYear(value);
        status(year + " 年榜单" + (state.boards[year] ? " · 已恢复" : " · 空榜单"));
    }
});
on("undo", "click", () => undoOrRedo("undo"));
on("redo", "click", () => undoOrRedo("redo"));
on("export-year", "click", () => exportBoards(false));
on("export-all", "click", () => exportBoards(true));
on("import", "click", () => !busy && !unsafe && el("file-input").click());
on("file-input", "change", event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    return run(async () => {
        if (file.size > MAX_FILE) throw new Error("存档超过 100 MB。");
        let parsed;
        try {
            parsed = parseArchive(await file.text());
            if (parsed.boards) await checkEmbeddedCovers(parsed.boards);
        } catch (error) {
            throw new Error("导入失败，现有榜单已保留。" + (error instanceof SyntaxError ? " 文件不是有效的 JSON。" : " " + error.message));
        }
        if (parsed.legacy) {
            const value = chooseYear("此旧版 JSON 没有年份。请确认它实际所属的年份", "2025");
            if (value) await importBoards({[value]: parsed.legacy}, {legacy: true});
        } else await importBoards(parsed.boards);
    });
});
on("legacy-download", "click", () => rawFile(legacyRaw, "GameTierList_legacy_original.json"));
on("migrate", "click", () => run(async () => {
    const value = chooseYear("旧版存档没有年份。2025 来自旧版标题，请确认或改成实际年份", "2025");
    if (value && legacyData) await importBoards({[value]: legacyData}, {legacy: true, browserLegacy: true});
}));
on("clear-year", "click", () => run(async () => {
    if (state.boards[year] && confirm("清空 " + year + " 年榜单？本次打开期间可以撤销。")) {
        await updateBoard(null, "已清空 " + year + " 年榜单");
    }
}));
on("close-edit", "click", () => closeEdit());
on("edit-dialog", "close", () => { if (!el("edit-dialog").open) editId = null; });
on("rename", "click", () => run(async () => {
    const id = editId;
    const value = el("edit-name").value.trim();
    if (!value) throw new Error("游戏名称不能为空。");
    const next = structuredClone(board());
    listCards(next).find(({game}) => game.id === id).game.name = value;
    closeEdit(false);
    await updateBoard(next, "已更新名称", id);
}));
on("delete-game", "click", () => run(async () => {
    const {tier, index, game} = find(editId);
    const next = structuredClone(board());
    next[tier].splice(index, 1);
    if (editId === replacing) setReplacement(null);
    closeEdit(false);
    await updateBoard(next, "已删除 " + game.name + "，可撤销");
}));
on("edit-tier", "change", event => {
    if (busy) return;
    const id = editId;
    const target = event.target.value;
    if (find(id)?.tier === target) return;
    closeEdit(false);
    return move(id, target, board()[target].length, true);
});
on("move-earlier", "click", () => {
    if (busy) return;
    const {game, tier, index} = find(editId);
    closeEdit(false);
    return move(game.id, tier, index - 1, true);
});
on("move-later", "click", () => {
    if (busy) return;
    const {game, tier, index} = find(editId);
    closeEdit(false);
    return move(game.id, tier, index + 1, true);
});
on("replace", "click", () => {
    if (busy) return;
    const id = editId;
    const current = find(id).game.name;
    setReplacement(id);
    closeEdit(false);
    el("game-input").value = current;
    el("game-input").focus();
    el("search-form").requestSubmit();
});
on("cancel-replace", "click", () => {
    if (busy) return;
    setReplacement(null);
    resetSearch();
    el("search-form").querySelector('button[type="submit"]').focus({preventScroll: true});
});
on("cache-retry", "click", () => run(async () => {
    const id = editId;
    const next = structuredClone(board());
    const found = listCards(next).find(({game}) => game.id === id);
    if (!await cacheCover(found.game.cover)) throw new Error("封面仍不可用，可以上传图片替换。");
    closeEdit(false);
    await updateBoard(next, "封面已缓存", id);
}));
function pickCover(id) {
    if (busy || unsafe || !db) return;
    uploadId = id;
    el("cover-input").click();
}
on("add-local", "click", () => pickCover(replacing));
on("upload-replacement", "click", () => pickCover(editId));
on("cover-input", "change", event => {
    const file = event.target.files[0];
    event.target.value = "";
    const id = uploadId;
    uploadId = null;
    if (!file) return;
    return run(async () => {
        const cover = await uploadCover(file);
        if (id) {
            closeEdit(false);
            await changeCover(id, cover);
        } else {
            const entered = prompt("请输入这张封面对应的游戏名称。", file.name.replace(/\.[^.]+$/, "").slice(0, 200));
            if (entered === null) return;
            const value = entered.trim();
            if (!value || value.length > 200) throw new Error("游戏名称必须为 1–200 个字符。");
            const next = structuredClone(board());
            next[selectedTier()].push({id: crypto.randomUUID(), name: value, identities: [], cover});
            await updateBoard(next, "已添加 " + value);
        }
    });
});
on("save-image", "click", () => run(async () => {
    const button = el("save-image");
    button.disabled = true;
    status("正在读取封面并生成图片…");
    try {
        const {blob, missing} = await boardPng(board(), year, cloudConfig?.nickname, activeMeta().title);
        download(blob, "GameTierList_" + year + ".png");
        status(missing ? "已导出 PNG；" + missing + " 张失效封面以游戏名占位。" : "已导出 PNG。", !!missing);
    } finally {
        button.disabled = false;
    }
}));
on("raw-download", "click", () => jsonFile(corrupt, "GameTierList_recovery.json"));
on("raw-reset", "click", async () => {
    if (!db || busy || !confirm("请先下载损坏存档原文。重置将清空当前损坏的年度数据，是否继续？")) return;
    busy = true;
    try {
        await writeStore(db, blank(), corrupt, true);
        unsafe = false;
        el("recovery").hidden = true;
        sortables.forEach(sortable => sortable.option("disabled", false));
        render();
        legacyBanner();
        status("已重置存储，可重新导入备份。");
    } catch (error) {
        status(error?.message || "重置失败。", true);
    } finally {
        busy = false;
    }
});

on("touch-sort-toggle", "click", () => {
    touchSortEnabled = !touchSortEnabled;
    el("touch-sort-toggle").setAttribute("aria-pressed", String(touchSortEnabled));
    el("touch-sort-hint").hidden = !touchSortEnabled;
    el("tier-list-container").classList.toggle("touch-sort-enabled", touchSortEnabled);
});

const resetSearch = setupSearch(chooseCover);
setupSorting();
render();
if (cloudConfig) {
    try {
        db = await openStore();
        sync = await cloudSync(cloudConfig, (text, error, conflict) => {
            el("sync-state").textContent = text;
            el("sync-state").classList.toggle("error", !!error);
            el("cloud-conflict").hidden = !conflict;
        });
        const records = await sync.load();
        for (const [target, record] of Object.entries(records)) {
            state.boards[target] = record.tiers;
            boardMeta[target] = {title: record.title, published: record.published};
        }
        render();
        status("");
        const editMeta = async () => {
            if (unsafe || !sync) return;
            const target = year;
            const meta = {title: el("cloud-title").value.trim(), published: el("cloud-published").checked};
            boardMeta[target] = meta;
            state.boards[target] ??= emptyBoard();
            try {
                await sync.enqueue(target, state.boards[target], meta);
                if (target === year) render();
            } catch (error) {
                status(error.message, true);
            }
        };
        on("cloud-title", "input", editMeta);
        on("cloud-published", "change", editMeta);
        on("keep-mine", "click", async () => {
            if (confirm("确认用本机修改替换另一台设备的榜单？")) await sync.resolveConflicts(true);
        });
        on("use-cloud", "click", async () => {
            if (confirm("确认放弃发生冲突的本机修改，重新载入云端榜单？") &&
                await sync.resolveConflicts(false)) location.reload();
        });
    } catch (error) {
        unsafe = true;
        sortables.forEach(sortable => sortable.option("disabled", true));
        status(error.message || "无法读取云端榜单。", true);
    }
} else {
try {
    db = await openStore();
    const raw = await readStore(db);
    if (raw !== undefined) {
        try {
            state = validateStored(raw);
        } catch (error) {
            corrupt = raw;
            el("recovery").hidden = false;
            throw error;
        }
    }
    render();
    status(state.boards[year] ? year + " 年榜单已从本地恢复。" : year + " 年空榜单。修改后自动保存。");
} catch (error) {
    unsafe = true;
    sortables.forEach(sortable => sortable.option("disabled", true));
    status("无法读取年度存档，编辑已暂停以保护数据。" + (error?.message ? " " + error.message : ""), true);
}
}
try {
    legacyRaw = cloudConfig ? null : localStorage.getItem("gameTierData");
    legacyBanner();
} catch {
    el("legacy-message").textContent = "浏览器禁止读取旧版存储。如有旧 JSON，请通过存档菜单导入。";
    el("migrate").hidden = true;
    el("legacy-download").hidden = true;
    el("legacy").hidden = false;
}
