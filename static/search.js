import {renderThumb} from "./media.js";

const incompleteStates = new Set(["timeout", "unavailable", "partial", "unauthorized"]);
const titleKey = value => (value ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

function rankMatches(sources, query) {
    const key = titleKey(query);
    const matches = Object.values(sources).flatMap(group => group.results.map((candidate, position) => {
        const titles = [candidate.name, candidate.alias].map(titleKey);
        const score = !key ? 0 : titles.includes(key) ? 3
            : titles.some(title => title.startsWith(key)) ? 2
            : titles.some(title => title.includes(key)) ? 1 : 0;
        return {candidate, position, score};
    }));
    matches.sort((a, b) => b.score - a.score || a.position - b.position);
    const unique = new Map();
    for (const {candidate} of matches) {
        if (!unique.has(candidate.url)) unique.set(candidate.url, candidate);
    }
    return [...unique.values()];
}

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

    function render(sources, query) {
        const matches = rankMatches(sources, query);
        for (const candidate of matches) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "result-item";
            const date = candidate.detail?.match(/^\d{4}(?:-\d{2}-\d{2})?(?=\s*(?:·|$))/)?.[0];
            const detail = [candidate.alias, date].filter(Boolean).join(" · ");
            button.title = [candidate.name, detail].filter(Boolean).join(" · ");
            button.setAttribute("aria-label", button.title);
            const title = document.createElement("span");
            title.className = "result-name";
            title.textContent = candidate.name;
            button.append(renderThumb(sourceCover(candidate), candidate.name), title);
            if (detail) {
                const subtitle = document.createElement("span");
                subtitle.className = "result-detail";
                subtitle.textContent = detail;
                button.append(subtitle);
            }
            button.addEventListener("click", () => choose(candidate));
            host.append(button);
        }
        const incomplete = Object.values(sources).some(group => incompleteStates.has(group.state));
        if (matches.length) {
            message(incomplete ? "部分封面暂时无法获取，可以重试。" : "");
        } else {
            message(incomplete ? "搜索暂未返回可用封面。可重试或上传本地封面。"
                : "没有可用封面。可换关键词、重试或上传本地封面。");
        }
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
        message("正在搜索封面…");
        try {
            const response = await fetch("/search?q=" + encodeURIComponent(query), {signal: controller.signal});
            if (!response.ok) throw new Error("搜索服务暂时不可用。");
            const data = await response.json();
            if (controller === latest) render(data.sources, query);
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
