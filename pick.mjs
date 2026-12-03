// Picks one random image from each Pinterest board in boards.json
// and saves it to out/wallpaper.jpg (default) or out/wallpaper-<name>.jpg
import fs from "node:fs";

const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const get = (u) => fetch(u, { redirect: "follow", headers: { "User-Agent": UA } });

async function resolveBoard(link) {
  let s = link.trim();
  if (/^(https?:\/\/)?pin\.it\//i.test(s)) {
    const r = await get(s.startsWith("http") ? s : "https://" + s);
    const u = new URL(r.url);
    const parts = u.pathname.split("/").filter(Boolean);
    console.log("pin.it went to:", r.url);
    if (/pinterest\./i.test(u.hostname) && parts.length >= 2 && !/^(pin|url_shortener)$/.test(parts[0])) {
      s = `https://www.pinterest.com/${parts[0]}/${parts[1]}/`;
    } else {
      const html = await r.text();
      const m = html.match(/pinterest\.[a-z.]+\/(?!pin\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_%.-]+)\//i);
      if (!m) throw new Error("Could not find the board from " + r.url);
      s = `https://www.pinterest.com/${m[1]}/${m[2]}/`;
    }
  }
  const parts = s.startsWith("http") ? new URL(s).pathname.split("/").filter(Boolean) : s.split("/").filter(Boolean);
  if (parts[0] === "pin") throw new Error("That is a single pin link, not a board");
  if (parts.length < 2) throw new Error("Need user/board, got: " + link);
  return { user: decodeURIComponent(parts[0]), board: decodeURIComponent(parts[1]) };
}

// Source 1: board RSS feed (newest ~25 pins)
async function pinsFromRss(user, board) {
  const r = await get(`https://www.pinterest.com/${user}/${board}.rss`);
  console.log("RSS status:", r.status);
  if (!r.ok) return [];
  const xml = await r.text();
  return [...xml.matchAll(/https:\/\/i\.pinimg\.com\/[^"'\s<>&]+\.(?:jpg|jpeg|png|webp)/gi)].map((m) => ({ url: m[0] }));
}

// Source 2: Pinterest's public widget feed (no login, includes image sizes)
async function pinsFromWidget(user, board) {
  const r = await get(`https://widgets.pinterest.com/v3/pidgets/boards/${encodeURIComponent(user)}/${encodeURIComponent(board)}/pins/`);
  console.log("Widget status:", r.status);
  if (!r.ok) return [];
  const j = await r.json().catch(() => null);
  return (j?.data?.pins || []).map((p) => {
    const i = p.images || {};
    const b = i.orig || i["736x"] || i["564x"] || i["474x"] || i["237x"];
    return b?.url ? { url: b.url, w: b.width, h: b.height } : null;
  }).filter(Boolean);
}

const isTall = (p) => p.w && p.h && p.h > p.w * 1.1;
const variants = (url) => {
  const m = url.match(/^(https:\/\/i\.pinimg\.com\/)([^/]+)(\/.+)$/);
  return m ? [...new Set([`${m[1]}originals${m[3]}`, `${m[1]}736x${m[3]}`, url])] : [url];
};

const boards = JSON.parse(fs.readFileSync("boards.json", "utf8"));
fs.mkdirSync("out", { recursive: true });
const info = {};
let failed = 0;

for (const [name, link] of Object.entries(boards)) {
  try {
    const { user, board } = await resolveBoard(link);
    const [rss, widget] = await Promise.all([
      pinsFromRss(user, board).catch(() => []),
      pinsFromWidget(user, board).catch(() => []),
    ]);
    const id = (u) => u.split("/").pop().split(".")[0];
    const byId = new Map();
    for (const p of widget) byId.set(id(p.url), p);
    for (const p of rss) if (!byId.has(id(p.url))) byId.set(id(p.url), p);
    const pins = [...byId.values()];
    if (!pins.length) throw new Error(`No pins found for ${user}/${board} (is it public?)`);

    const tall = pins.filter(isTall);
    const unknown = pins.filter((p) => !(p.w && p.h));
    const pool = tall.length ? tall : unknown.length ? unknown : pins;

    let saved = null;
    for (let t = 0; t < 5 && !saved; t++) {
      const pin = pool[Math.floor(Math.random() * pool.length)];
      for (const url of variants(pin.url)) {
        const r = await get(url);
        const type = r.headers.get("content-type") || "";
        if (!r.ok || !type.startsWith("image/")) continue;
        const file = name === "default" ? "out/wallpaper.jpg" : `out/wallpaper-${name}.jpg`;
        fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
        saved = { file, url, type, size: pin.w ? `${pin.w}x${pin.h}` : "unknown" };
        break;
      }
    }
    if (!saved) throw new Error("Could not download any image");
    info[name] = { user, board, totalPins: pins.length, fromRss: rss.length, fromWidget: widget.length, tallPins: tall.length, ...saved };
    console.log(name, info[name]);
  } catch (e) {
    failed++;
    info[name] = { error: String(e.message || e) };
    console.error(name, "FAILED:", e.message);
  }
}
info.updated = new Date().toISOString();
fs.writeFileSync("out/info.json", JSON.stringify(info, null, 2));
if (failed === Object.keys(boards).length) process.exit(1);
