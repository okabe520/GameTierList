import {tiers, tierIds} from "./storage.js";

export const proxy = url => "/proxy_image?url=" + encodeURIComponent(url);

function loadImage(src, timeout = 6500) {
    return new Promise((resolve, reject) => {
        const image = new Image();
        const timer = setTimeout(() => {
            image.onload = image.onerror = null;
            image.removeAttribute("src");
            reject(new Error("封面加载超时。"));
        }, timeout);
        const done = callback => () => {
            clearTimeout(timer);
            callback(image);
        };
        image.onload = done(resolve);
        image.onerror = done(() => reject(new Error("封面无法加载。")));
        image.src = src;
    });
}

export async function coverImage(cover) {
    const sources = [...new Set([cover.data, cover.assetUrl, cover.url && proxy(cover.url),
        cover.fallback && proxy(cover.fallback)].filter(Boolean))];
    for (const src of sources) {
        try {
            return await loadImage(src);
        } catch {
            // The next source can still provide the cover.
        }
    }
    return null;
}


export async function checkEmbeddedCovers(boards) {
    const covers = new Map();
    for (const board of Object.values(boards)) {
        for (const tier of tierIds) {
            for (const game of board[tier]) {
                if (game.cover.data) covers.set(game.cover.data, game.name);
            }
        }
    }
    const entries = [...covers];
    for (let start = 0; start < entries.length; start += 12) {
        await Promise.all(entries.slice(start, start + 12).map(async ([data, name]) => {
            try {
                await loadImage(data);
            } catch {
                throw new Error("「" + name + "」的内嵌封面已损坏。");
            }
        }));
    }
}

export function renderThumb(cover, name, className = "cover") {
    const box = document.createElement("span");
    box.className = className;
    const label = document.createElement("span");
    label.className = "placeholder";
    label.textContent = name;
    box.append(label);
    const sources = [...new Set([cover.data, cover.assetUrl, cover.url && proxy(cover.url),
        cover.fallback && proxy(cover.fallback)].filter(Boolean))];
    if (!sources.length) return box;
    const image = new Image();
    image.alt = name;
    image.draggable = false;
    image.loading = "lazy";
    image.addEventListener("load", () => { label.hidden = true; });
    image.addEventListener("error", () => {
        if (sources.length) {
            image.src = sources.shift();
        } else {
            image.remove();
            label.hidden = false;
            box.dataset.missing = "true";
        }
    });
    image.src = sources.shift();
    box.append(image);
    return box;
}

function drawCover(ctx, img, x, y, width, height) {
    const scale = Math.max(width / img.naturalWidth, height / img.naturalHeight);
    const srcWidth = width / scale;
    const srcHeight = height / scale;
    ctx.drawImage(img, (img.naturalWidth - srcWidth) / 2, (img.naturalHeight - srcHeight) / 2,
        srcWidth, srcHeight, x, y, width, height);
}

export async function cacheCover(cover) {
    if (cover.data) return true;
    const image = await coverImage(cover);
    if (!image) return false;
    cover.data = compressCover(image);
    return true;
}

function compressCover(image) {
    const canvas = document.createElement("canvas");
    canvas.width = 360;
    canvas.height = 540;
    const ctx = canvas.getContext("2d", {alpha: false});
    drawCover(ctx, image, 0, 0, canvas.width, canvas.height);
    for (const quality of [.88, .74, .58]) {
        const data = canvas.toDataURL("image/webp", quality);
        if (data.startsWith("data:image/webp") && data.length <= 384 * 1024) return data;
        const jpeg = canvas.toDataURL("image/jpeg", quality);
        if (jpeg.length <= 384 * 1024) return jpeg;
    }
    throw new Error("压缩后的封面仍然太大。");
}

export async function uploadCover(file) {
    if (!["image/jpeg", "image/png", "image/webp", "image/avif", "image/gif"].includes(file.type) ||
        file.size > 8 * 1024 * 1024) {
        throw new Error("请选择不超过 8 MB 的 JPG、PNG、WebP、AVIF 或 GIF 图片。");
    }
    const url = URL.createObjectURL(file);
    try {
        const image = await loadImage(url);
        return {source: "upload", id: "", url: "", fallback: "", data: compressCover(image)};
    } finally {
        URL.revokeObjectURL(url);
    }
}

export function download(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function fit(ctx, value, max) {
    const chars = Array.from(value);
    if (ctx.measureText(value).width <= max) return value;
    while (chars.length && ctx.measureText(chars.join("") + "…").width > max) chars.pop();
    return chars.join("") + "…";
}

export async function boardPng(board, year, nickname = "", title = "") {
    await document.fonts.ready;
    const cols = 8, width = 1060, tileW = 96, tileH = 144, gap = 10, pad = 30, labelW = 144;
    const rows = tierIds.map(tier => ({
        tier, height: Math.max(1, Math.ceil(board[tier].length / cols)) * (tileH + gap) + gap,
    }));
    const headerHeight = nickname ? 126 : 103;
    const height = headerHeight + 31 + rows.reduce((sum, row) => sum + row.height + gap, 0);
    // Browser canvas dimensions and pixel budgets vary, especially on phones.
    const scale = Math.min(2, 16384 / height, Math.sqrt(16000000 / (width * height)));
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(width * scale);
    canvas.height = Math.floor(height * scale);
    const ctx = canvas.getContext("2d", {alpha: false});
    ctx.scale(scale, scale);
    const font = ' "Segoe UI","Microsoft YaHei","Noto Sans CJK SC",sans-serif';
    ctx.fillStyle = "#0d0d0d";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "#ffffff";
    ctx.font = "800 38px" + font;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const heading = title ? title + " · " + year : year + " 游戏评价表";
    ctx.fillText(fit(ctx, heading, width - pad * 2), width / 2, 59);
    if (nickname) {
        ctx.fillStyle = "#b8b8b8";
        ctx.font = "600 18px" + font;
        ctx.fillText(fit(ctx, nickname, width - pad * 2), width / 2, 94);
    }

    let y = headerHeight;
    let missing = 0;
    for (const row of rows) {
        const tier = tiers[row.tier];
        ctx.fillStyle = "#151515";
        ctx.fillRect(pad, y, width - pad * 2, row.height);
        ctx.fillStyle = tier.color;
        ctx.fillRect(pad, y, labelW, row.height);
        ctx.fillStyle = tier.text;
        ctx.font = "900 27px" + font;
        ctx.fillText(tier.name, pad + labelW / 2, y + row.height / 2);
        const cards = board[row.tier];
        for (let start = 0; start < cards.length; start += cols) {
            const batch = cards.slice(start, start + cols);
            const rowY = y + gap + start / cols * (tileH + gap);
            const images = await Promise.all(batch.map(card => coverImage(card.cover)));
            for (const [index, game] of batch.entries()) {
                const x = pad + labelW + gap + index * (tileW + gap);
                const image = images[index];
                if (image) {
                    drawCover(ctx, image, x, rowY, tileW, tileH);
                } else {
                    missing += 1;
                    ctx.fillStyle = "#292929";
                    ctx.fillRect(x, rowY, tileW, tileH);
                    ctx.fillStyle = "#dddddd";
                    ctx.font = "600 14px" + font;
                    ctx.fillText(fit(ctx, game.name, tileW - 12), x + tileW / 2, rowY + tileH / 2);
                }
            }
        }
        y += row.height + gap;
    }
    ctx.textAlign = "right";
    ctx.fillStyle = "#8a8a8a";
    ctx.font = "12px monospace";
    ctx.fillText("GENERATED BY GAME TIER MAKER", width - pad, height - 14);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("浏览器未能生成 PNG。");
    return {blob, missing};
}
