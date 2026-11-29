import {openStore} from "./storage.js";

export async function portableBoards(boards) {
    const snapshots = structuredClone(boards);
    const cached = new Map();
    const work = Object.values(snapshots).flatMap(board => Object.values(board).flat());
    async function readCover(url) {
        const response = await fetch(url);
        if (!response.ok) throw new Error("有一张已保存的本地封面无法读取，请重试。");
        return await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error);
            response.blob().then(blob => reader.readAsDataURL(blob), reject);
        });
    }
    for (let start = 0; start < work.length; start += 8) {
        await Promise.all(work.slice(start, start + 8).map(async ({cover}) => {
            if (!cover.data && cover.assetUrl) {
                if (!cached.has(cover.assetUrl)) cached.set(cover.assetUrl, readCover(cover.assetUrl));
                cover.data = await cached.get(cover.assetUrl);
            }
            delete cover.assetUrl;
            delete cover.digest;
        }));
    }
    return snapshots;
}

export async function cloudSync(config, notify) {
    const db = await openStore();
    const key = "cloud:" + config.id;
    const uploaded = new Map();
    const version = {};
    let timer;
    let flushing = false;
    let conflicts = {};
    let delay = 600;
    let dirty = false;
    let queuedHere = Promise.resolve();
    const editor = crypto.randomUUID();
    const seen = {};

    async function http(url, options = {}) {
        const response = await fetch(url, {...options, cache: "no-store", signal: AbortSignal.timeout(16000),
            headers: {...options.headers, "X-CSRF-Token": config.csrf}});
        if (!response.ok) {
            const body = await response.json().catch(() => ({}));
            const failed = new Error(body.error || "云端服务暂时不可用。");
            failed.status = response.status;
            failed.body = body;
            throw failed;
        }
        return response.json();
    }

    function mutate(update, write = true) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction("archives", write ? "readwrite" : "readonly");
            const store = tx.objectStore("archives");
            const req = store.get(key);
            let result, problem;
            req.onsuccess = () => {
                try {
                    const draft = req.result ?? {pending: {}, remote: {}};
                    result = update(draft);
                    if (write) store.put(draft, key);
                } catch (error) {
                    problem = error;
                    tx.abort();
                }
            };
            tx.oncomplete = () => resolve(result);
            tx.onabort = () => reject(problem || tx.error || new Error("无法在本机保留未同步编辑。"));
        });
    }

    function wire(method, data) {
        return {method, headers: {"Content-Type": "application/json"}, body: JSON.stringify(data)};
    }

    async function prepare(tiers) {
        const copy = structuredClone(tiers);
        const cards = Object.values(copy).flat();
        for (let i = 0; i < cards.length; i += 6) {
            await Promise.all(cards.slice(i, i + 6).map(async ({cover}) => {
                if (!cover.data) return;
                const data = cover.data;
                if (!uploaded.has(data)) {
                    uploaded.set(data, http("/api/assets", wire("POST", {data})).catch(error => {
                        uploaded.delete(data);
                        throw error;
                    }));
                }
                Object.assign(cover, await uploaded.get(data), {data: ""});
            }));
        }
        return copy;
    }

    function schedule(ms = 280) {
        clearTimeout(timer);
        timer = setTimeout(flush, ms);
    }

    async function flush() {
        if (flushing) return;
        flushing = true;
        clearTimeout(timer);
        try {
            const pending = await mutate(draft => draft.pending, false);
            const next = Object.entries(pending).find(([year]) => conflicts[year] === undefined);
            dirty = Object.keys(pending).length > 0;
            if (!next) {
                if (dirty) notify("存在尚未同步的修改，另一台设备已更新榜单。", true, true);
                else notify("✓ 修改已保存");
                return;
            }

            if (!navigator.onLine) {
                notify("网络断开，等待同步。", true);
                schedule(3500);
                return;
            }
            notify("正在保存……");
            const [year, entry] = next;
            // Claim the head before the network request so a newer edit can only queue behind it.
            const head = await mutate(draft => {
                const current = draft.pending[year];
                if (!current || current.head.changeId !== entry.head.changeId) return null;
                current.head.started = true;
                return current.head;
            });
            if (!head) { schedule(); return; }
            try {
                const tiers = await prepare(head.tiers);
                const result = await http("/api/boards/" + year, wire("PUT",
                    {changeId: head.changeId, revision: head.revision, title: head.title, published: head.published, tiers}));
                version[year] = result.revision;
                await mutate(draft => {
                    const current = draft.pending[year];
                    if (!current || current.head.changeId !== head.changeId) return;
                    draft.remote[year] = {revision: result.revision, title: head.title, published: head.published, tiers};
                    if (current.next) {
                        draft.pending[year] = {head: {...current.next, revision: result.revision}};
                    } else {
                        delete draft.pending[year];
                    }
                });
                delay = 600;
                schedule(0);
            } catch (error) {
                if (error.status === 409) {
                    conflicts[year] = error.body.revision;
                    schedule(0);
                } else if (error.status === 401 || error.status === 403) {
                    notify("登录已过期。本机保留了尚未同步的修改，重新登录后会继续。", true);
                } else if (error.status && error.status < 500 && error.status !== 429) {
                    notify("存在尚未同步的修改：" + error.message, true, true);
                } else {
                    notify("保存暂时失败，正在重试。修改仍保留在本机。", true);
                    delay = Math.min(delay * 2, 12000);
                    schedule(delay);
                }
            }
        } catch {
            notify("本地待同步存档无法读取，不能确认保存。", true);
        } finally {
            flushing = false;
        }
    }

    window.addEventListener("online", () => schedule(0));
    window.addEventListener("beforeunload", event => {
        if (dirty) event.preventDefault();
    });

    async function load() {
        let remote;
        try {
            remote = (await http("/api/boards")).boards;
        } catch (error) {
            if (error.status === 401 || error.status === 403) throw error;
        }
        const record = await mutate(draft => {
            if (remote) draft.remote = remote;
            return draft;
        });
        if (!remote && !Object.keys(record.remote).length && !Object.keys(record.pending).length) {
            throw new Error("云端榜单暂时无法读取，请联网后刷新。");
        }
        const view = {...record.remote};
        for (const [year, item] of Object.entries(record.remote)) version[year] = item.revision;
        for (const [year, entry] of Object.entries(record.pending)) view[year] = entry.next ?? entry.head;
        for (const [year, row] of Object.entries(view)) seen[year] = row.changeId;
        dirty = !!Object.keys(record.pending).length;
        if (dirty) schedule(0);
        else if (remote) notify("✓ 修改已保存");
        else notify("网络断开，显示本机副本。", true);
        return view;
    }

    function enqueue(year, tiers, meta) {
        const item = {changeId: crypto.randomUUID(), tiers: structuredClone(tiers),
            title: meta.title || "", published: Boolean(meta.published), editor};
        dirty = true;
        notify("正在保存……");
        const job = queuedHere.then(async () => {
            await mutate(draft => {
                const entry = draft.pending[year];
                const savedVersion = version[year] ?? 0;
                const last = entry?.next ?? entry?.head;
                if ((last && last.editor !== editor && last.changeId !== seen[year]) ||
                    (!last && (draft.remote[year]?.revision ?? 0) > savedVersion)) {
                    throw new Error("同一浏览器的另一页面已更新榜单。请刷新后重试。");
                }
                if (entry?.head.started) entry.next = item;
                else draft.pending[year] = {head: {...item, revision: entry?.head.revision ?? savedVersion}};
            });
            seen[year] = item.changeId;
            schedule();
        });
        queuedHere = job.catch(() => {});
        return job;
    }

    async function resolveConflicts(keep) {
        if (flushing) return false;
        const choices = {...conflicts};
        await mutate(draft => {
            for (const [year, revision] of Object.entries(choices)) {
                const entry = draft.pending[year];
                if (!entry) continue;
                if (keep) {
                    const latest = entry.next ?? entry.head;
                    draft.pending[year] = {head: {...latest, started: false, changeId: crypto.randomUUID(), revision}};
                    version[year] = revision;
                } else delete draft.pending[year];
            }
        });
        conflicts = {};
        dirty = await mutate(draft => Boolean(Object.keys(draft.pending).length), false);
        if (keep) schedule(0);
        return true;
    }

    return {load, enqueue, resolveConflicts};
}
