import {renderThumb} from "./media.js";

const labels = {steam: "Steam", bangumi: "Bangumi", sgdb: "SteamGridDB", vndb: "VNDB"};
const notes = {
    ok: "", empty: "无匹配游戏或封面", timeout: "请求超时，可以重试",
    unconfigured: "未配置 API Key（其他来源仍可使用）",
    unauthorized: "API Key 无效或无权限", unavailable: "来源暂时不可用",
    partial: "部分封面暂时无法获取",
};

export function sourceCover(candidate) {
    return {source: candidate.source, id: candidate.coverId || "", url: candidate.url,
        fallback: candidate.fallbackUrl || "", data: ""};
}

export function setupSearch(choose) {
    const form = document.querySelector("#search-form");
    const input = document.querySelector("#game-input");
    const host = document.querySelector("#search-results");
    const note = document.querySelector("#search-note");
    let latest;

    function message(text) {
        note.textContent = text;
        note.hidden = !text;
    }

    function render(sources) {
        let total = 0;
        for (const [source, label] of Object.entries(labels)) {
            const data = sources[source] ?? {state: "unavailable", results: []};
            const group = document.createElement("section");
            group.className = "provider";
            const heading = document.createElement("h3");
            heading.textContent = label;
            group.append(heading);
            if (notes[data.state]) {
                const info = document.createElement("p");
                info.className = "provider-note";
                if (!["empty", "unconfigured"].includes(data.state)) info.classList.add("warning");
                info.textContent = notes[data.state];
                group.append(info);
            }
            const grid = document.createElement("div");
            grid.className = "result-grid";
            for (const candidate of data.results) {
                const button = document.createElement("button");
                button.type = "button";
                button.className = "result-item";
                button.title = [candidate.name, candidate.alias, label, candidate.detail].filter(Boolean).join(" · ");
                button.setAttribute("aria-label", button.title);
                const title = document.createElement("span");
                title.className = "result-name";
                title.textContent = candidate.name;
                const detail = document.createElement("span");
                detail.className = "result-detail";
                detail.textContent = [candidate.alias, candidate.detail].filter(Boolean).join(" · ");
                button.append(renderThumb(sourceCover(candidate), candidate.name), title, detail);
                button.addEventListener("click", () => choose(candidate));
                grid.append(button);
                total += 1;
            }
            if (grid.childElementCount) group.append(grid);
            host.append(group);
        }
        message(total ? "" : "没有可用封面。可换关键词、重试或上传本地封面。");
    }

    function clearResults() {
        latest?.abort();
        latest = null;
        host.replaceChildren();
        message("");
    }

    async function search(query) {
        const controller = latest = new AbortController();
        const timer = setTimeout(() => controller.abort("timeout"), 9500);
        host.replaceChildren();
        message("正在检索 Steam、Bangumi、SteamGridDB 和 VNDB…");
        try {
            const response = await fetch("/search?q=" + encodeURIComponent(query), {signal: controller.signal});
            if (!response.ok) throw new Error("搜索服务暂时不可用。");
            const data = await response.json();
            if (controller === latest) render(data.sources);
        } catch {
            if (controller === latest) message("搜索未完成。请检查本地服务或网络，然后重试。");
        } finally {
            clearTimeout(timer);
            if (controller === latest) latest = null;
        }
    }

    input.addEventListener("input", event => {
        if (!event.isComposing && !input.value.trim()) clearResults();
    });
    form.addEventListener("submit", event => {
        event.preventDefault();
        clearResults();
        const query = input.value.trim();
        if (query) void search(query);
    });

    return function resetSearch() {
        input.value = "";
        clearResults();
    };
}
