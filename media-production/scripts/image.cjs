#!/usr/bin/env node
// 把网页里的画板导出成图片，并自动查溢出、裁切、字太小、图没加载。
// 用法：
//   node image.cjs image.html                         导出所有画板到 <html 所在目录>/images/
//   node image.cjs image.html --only poster,cover     只导出这几张
//   node image.cjs image.html --check                 只检查：拼一张 check.png（原图、手机缩略图、灰度图），不导出
//   node image.cjs scene3d.html --at 3 --out hero.png 3D、动画页面：导出第 3 秒那一帧
// 选项：--scale 2（像素倍数，默认 2；3D 页面固定 1）  --format png|jpg|webp|pdf  --transparent  --quality 92  --out 目录或文件
//
// 画板写法：<section data-image="poster" style="width:1080px;height:1440px">…</section>
//   data-transparent：这张图背景透明
//   data-bleed：这个元素故意超出画板（出血图形），不算溢出
const path = require("path"), fs = require("fs");
const { launchBrowser, closeBrowser } = require("./env.cjs");
const args = process.argv.slice(2), VALUED = ["--out", "--only", "--scale", "--format", "--quality", "--at"];
const opt = (n, d) => { const i = args.indexOf(n); return i > -1 ? args[i + 1] : d; }, has = (n) => args.includes(n);
const htmlArg = args.find((a, i) => !a.startsWith("--") && !VALUED.includes(args[i - 1]));
if (!htmlArg || !fs.existsSync(htmlArg)) { console.error("用法：node image.cjs <image.html> [--out 目录或文件] [--only 名字,名字] [--scale 2] [--format png|jpg|webp|pdf] [--transparent] [--at 秒] [--check]"); process.exit(1); }
const html = path.resolve(htmlArg), dir = path.dirname(html), out = opt("--out");
const outIsFile = out && /\.(png|jpe?g|webp|pdf)$/i.test(out);
const format = (opt("--format") || (outIsFile ? path.extname(out).slice(1) : "png")).toLowerCase().replace("jpeg", "jpg");
const type = { png: "png", jpg: "jpeg", webp: "webp", pdf: "pdf" }[format];
if (!type) { console.error("不支持的格式：" + format); process.exit(1); }
const quality = Number(opt("--quality", 92)), scale = Number(opt("--scale", 2)), transparent = has("--transparent");
if (transparent && type === "jpeg") { console.error("JPG 不支持透明，改用 png 或 webp"); process.exit(1); }

(async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    page.on("pageerror", (e) => console.error("页面报错：", e.message));
    await page.setViewport({ width: 1600, height: 1200, deviceScaleFactor: 1 });
    await page.goto("file://" + html + "?render", { waitUntil: "load", timeout: 60000 });
    await page.evaluate(async () => { await window.__ready; await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 8000))]); await Promise.all([...document.images].map((i) => i.decode().catch(() => {}))); });
    let boards = await page.evaluate(() => [...document.querySelectorAll("[data-image]")].map((e) => e.dataset.image));
    if (new Set(boards).size !== boards.length) throw new Error("画板的 data-image 名字重复了");

    // 没有画板、有 __seek：3D 或动画页面，截某一刻
    if (!boards.length) {
      if (!(await page.evaluate(() => typeof window.__seek === "function"))) throw new Error("页面里没有 data-image 画板，也不是 3D / 动画页面");
      if (type === "pdf") throw new Error("3D / 动画页面不能导出 PDF");
      const [w, h] = await page.evaluate(() => window.__size || [1920, 1080]);
      await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
      await page.evaluate((t) => window.__seek(t), Number(opt("--at", 0)));
      const file = path.resolve(outIsFile ? out : path.join(out || path.join(dir, "images"), `${path.basename(html, ".html")}.${format}`));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      await page.screenshot({ path: file, type, ...(type === "png" ? {} : { quality }), omitBackground: transparent });
      console.log(`${file}  ${w}×${h}`);
      return;
    }

    const only = opt("--only")?.split(",");
    if (only) { const bad = only.filter((n) => !boards.includes(n)); if (bad.length) throw new Error(`没有这些画板：${bad.join("、")}。有：${boards.join("、")}`); boards = only; }
    if (outIsFile && boards.length > 1 && !has("--check")) throw new Error("--out 是单个文件，但有多张画板；用 --only 指定一张，或把 --out 改成目录");
    const box = await page.evaluate(() => { const r = document.documentElement; return [r.scrollWidth, r.scrollHeight]; });
    await page.setViewport({ width: Math.max(1600, box[0]), height: 1200, deviceScaleFactor: 1 });

    // 自动检查
    const report = await page.evaluate((names) => names.map((name) => {
      const b = document.querySelector(`[data-image="${name}"]`), R = b.getBoundingClientRect(), bad = [];
      const label = (e) => (e.textContent || e.tagName).trim().replace(/\s+/g, " ").slice(0, 18);
      const safe = Math.min(R.width, R.height) * 0.03, minFont = Math.min(R.width, R.height) * 0.02;
      for (const i of b.querySelectorAll("img")) if (!i.naturalWidth) bad.push(`图片没加载：${i.getAttribute("src")}`); else { const q = i.getBoundingClientRect(); if (q.width > i.naturalWidth * 1.05 && !/\.svg/i.test(i.src)) bad.push(`图片不够清晰：${i.getAttribute("src")} 原图宽 ${i.naturalWidth}，用到 ${Math.round(q.width)}`); }
      const w = document.createTreeWalker(b, NodeFilter.SHOW_TEXT); const seen = new Set();
      while (w.nextNode()) {
        const n = w.currentNode, e = n.parentElement; if (!n.textContent.trim() || seen.has(e) || e.closest("[data-bleed],style,script")) continue; seen.add(e);
        const g = document.createRange(); g.selectNodeContents(e); const r = g.getBoundingClientRect(), cs = getComputedStyle(e); if (!r.width || cs.visibility === "hidden") continue;
        if (r.left < R.left - 1 || r.right > R.right + 1 || r.top < R.top - 1 || r.bottom > R.bottom + 1) bad.push(`文字出画板：「${label(e)}」`);
        else if (r.left < R.left + safe || r.right > R.right - safe || r.top < R.top + safe || r.bottom > R.bottom - safe) bad.push(`文字离边缘太近：「${label(e)}」`);
        for (let p = e; p && p !== b.parentElement; p = p.parentElement) { const s = getComputedStyle(p); if (p !== b && /hidden|clip/.test(s.overflow)) { const q = p.getBoundingClientRect(); if (r.right > q.right + 2 || r.bottom > q.bottom + 2) { bad.push(`文字被裁：「${label(e)}」`); break; } } }
        const svg = e.ownerSVGElement, fs = parseFloat(cs.fontSize) * (svg ? svg.getBoundingClientRect().width / (svg.viewBox.baseVal.width || svg.getBoundingClientRect().width) : 1);
        if (fs < minFont) bad.push(`字太小：「${label(e)}」${fs.toFixed(0)}px，这个尺寸至少 ${minFont.toFixed(0)}px`);
      }
      return { name, clear: b.hasAttribute("data-transparent"), w: Math.round(R.width), h: Math.round(R.height), bad };
    }), boards);
    for (const r of report) for (const m of r.bad) console.warn(`⚠ ${r.name}  ${m}`);
    // 缺字体：用首选字体和一个肯定存在的回退各画一遍，像素完全一样就是没装
    const missing = await page.evaluate((names) => {
      const c = document.createElement("canvas"), g = c.getContext("2d", { willReadFrequently: true }); c.width = 420; c.height = 60;
      const draw = (f) => { g.clearRect(0, 0, 420, 60); g.font = `40px ${f}`; g.fillText("Aag28 永和风", 4, 44); return g.getImageData(0, 0, 420, 60).data.join(); };
      const fams = new Set(); for (const n of names) for (const e of document.querySelectorAll(`[data-image="${n}"] *`)) if ([...e.childNodes].some((t) => t.nodeType === 3 && t.textContent.trim())) fams.add(getComputedStyle(e).fontFamily.split(",")[0].trim().replace(/^["']|["']$/g, ""));
      return [...fams].filter((f) => !/^(serif|sans-serif|monospace|system-ui|cursive|fantasy|-apple-system|ui-.*)$/.test(f) && ["serif", "monospace"].every((b) => draw(`"${f}", ${b}`) === draw(b)));
    }, boards);
    if (missing.length) console.warn(`⚠ 本机没有这些字体，已用别的字体代替：${missing.join("、")}`);

    if (has("--check")) {
      const shots = [];
      for (const r of report) { const el = await page.$(`[data-image="${r.name}"]`); shots.push({ ...r, src: "data:image/png;base64," + (await el.screenshot({ encoding: "base64" })) }); }
      const sp = await browser.newPage(); await sp.setViewport({ width: 1720, height: 900 });
      await sp.setContent(`<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:24px;background:#8a8d91;font:14px -apple-system,"PingFang SC",sans-serif;color:#fff}.r{display:flex;flex-wrap:wrap;gap:28px;align-items:flex-end}figure{margin:0}img{display:block;max-width:520px;max-height:620px}.t img{max-width:120px;max-height:160px}.g img{max-width:300px;max-height:360px;filter:grayscale(1)}figcaption{margin-top:6px}</style><div class="r">${shots.map((s) => `<figure><img src="${s.src}"><figcaption>${s.name} ${s.w}×${s.h}</figcaption></figure>`).join("")}</div><p>手机信息流里的大小：1 秒内能看懂主题吗？</p><div class="r t">${shots.map((s) => `<figure><img src="${s.src}"></figure>`).join("")}</div><p>灰度：主角还跳得出来吗？文字还看得清吗？</p><div class="r g">${shots.map((s) => `<figure><img src="${s.src}"></figure>`).join("")}</div>`, { waitUntil: "load" });
      const f = path.join(dir, "check.png"); await sp.screenshot({ path: f, fullPage: true }); console.log(`检查图：${f}（${shots.length} 张，${report.reduce((a, r) => a + r.bad.length, 0)} 个问题）`); return;
    }

    if (type !== "pdf") await page.setViewport({ width: Math.max(1600, box[0]), height: 1200, deviceScaleFactor: scale });
    // 显卡单边最多 16384 像素：超过后 Chrome 会从头重复画，内置浏览器会卡住
    const big = type === "pdf" ? [] : report.filter((r) => Math.max(r.w, r.h) * scale > 16384);
    if (big.length) throw new Error(big.map((r) => `${r.name} 导出是 ${r.w * scale}×${r.h * scale}，单边超过 16384 像素画不出来`).join("；") + `。把 --scale 降到 ${Math.min(...big.map((r) => Math.floor(163840 / Math.max(r.w, r.h)) / 10))} 以下，或者拆成几张`);
    for (const r of report) {
      const file = path.resolve(outIsFile ? out : path.join(out || path.join(dir, "images"), `${r.name}.${format}`));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (type === "pdf") {
        const pp = await browser.newPage(); await pp.goto("file://" + html + "?render", { waitUntil: "load" });
        await pp.evaluate((n) => { const b = document.querySelector(`[data-image="${n}"]`); document.body.replaceChildren(b); document.body.style.cssText = "margin:0;padding:0;display:block;background:none"; b.style.margin = "0"; return document.fonts.ready.then(() => {}); }, r.name);
        await pp.pdf({ path: file, width: r.w + "px", height: r.h + "px", printBackground: true, pageRanges: "1" }); await pp.close();
      } else {
        const clear = transparent || r.clear;
        if (r.clear && type === "jpeg") console.warn(`⚠ ${r.name}  JPG 不支持透明，背景会变白；改用 png 或 webp`);
        await page.evaluate((c) => { for (const e of [document.documentElement, document.body]) c ? e.style.setProperty("background", c, "important") : e.style.removeProperty("background"); }, clear ? (type === "jpeg" ? "#fff" : "transparent") : "");
        await (await page.$(`[data-image="${r.name}"]`)).screenshot({ path: file, type, ...(type === "png" ? {} : { quality }), omitBackground: clear && type !== "jpeg" });
      }
      console.log(`${file}  ${type === "pdf" ? r.w + "×" + r.h + "（矢量）" : r.w * scale + "×" + r.h * scale}  ${(fs.statSync(file).size / 1024).toFixed(0)} KB`);
    }
  } finally { await closeBrowser(browser); }
})().catch((e) => { console.error(e.message); process.exit(1); });
