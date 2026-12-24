// 用 Riot 自带的浏览器渲染：不依赖系统 Chrome，不碰用户的浏览器和登录态。
// 对外只提供 image.cjs、render.cjs 用到的那部分 puppeteer 接口，用法一致。
//
// 这个浏览器由 stdin / stdout 上每行一条的 JSON 驱动：开页、改尺寸是它自己的命令，其余都是原样转发的 CDP。
const path = require("path"), fs = require("fs"), os = require("os"), { spawn } = require("child_process");
const TIMEOUT = 180000; // 和 puppeteer 的默认值一样：3D 场景一帧可能要算很久
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findRiotBrowser() {
  const mac = "Contents/Resources/riot-browser.app", exe = process.platform === "win32" ? "riot-browser.exe" : "riot-browser";
  const dirs = [process.env.RIOT_BROWSER_DIR];
  if (process.platform === "darwin") dirs.push(`/Applications/Riot.app/${mac}`, path.join(os.homedir(), `Applications/Riot.app/${mac}`));
  if (process.platform === "win32") for (const d of [process.env.LOCALAPPDATA, process.env.ProgramFiles]) if (d) dirs.push(path.join(d, "Riot", "riot-browser"));
  if (process.platform === "linux") dirs.push("/usr/lib/riot/riot-browser", "/opt/riot/riot-browser");
  return dirs.filter(Boolean).map((d) => path.join(d, d.endsWith(".app") ? "Contents/MacOS" : "", exe)).find((p) => fs.existsSync(p));
}

class Page {
  constructor(browser, tab) { this.b = browser; this.tab = tab; this.on_ = { pageerror: [], console: [] }; this.life = []; this.size = [1280, 800, 1]; }
  on(name, f) { this.on_[name].push(f); }
  cdp(method, params = {}) { return this.b.cdp(this.tab, method, params); }
  event({ method, params: p }) {
    if (method === "Page.lifecycleEvent") this.life.push(`${p.loaderId}:${p.name}`);
    else if (method === "Runtime.exceptionThrown") { const d = p.exceptionDetails; for (const f of this.on_.pageerror) f(new Error((d.exception && d.exception.description) || d.text)); }
    else if (method === "Runtime.consoleAPICalled") {
      const m = { type: () => (p.type === "warning" ? "warn" : p.type), text: () => p.args.map((a) => ("value" in a ? String(a.value) : a.description || "")).join(" ") };
      for (const f of this.on_.console) f(m);
    } else if (method === "Inspector.targetCrashed") this.b.fail(new Error("页面崩溃了"));
  }
  async goto(url, { waitUntil = "load", timeout = 30000 } = {}) {
    const r = await this.cdp("Page.navigate", { url: encodeURI(url).replace(/#/g, "%23") });
    if (r.errorText) throw new Error(`打不开 ${url}：${r.errorText}`);
    const want = `${r.loaderId}:${waitUntil === "networkidle0" ? "networkIdle" : "load"}`, end = Date.now() + timeout;
    while (!this.life.includes(want)) { if (this.b.dead) throw this.b.dead; if (Date.now() > end) throw new Error(`页面 ${timeout / 1000} 秒还没加载完：${url}`); await sleep(20); }
  }
  async evaluate(fn, ...args) {
    const expression = typeof fn === "string" ? fn : `(${fn})(${args.map((a) => (a === undefined ? "undefined" : JSON.stringify(a))).join(",")})`;
    const r = await this.cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) { const d = r.exceptionDetails; throw new Error((d.exception && (d.exception.description || d.exception.value)) || d.text); }
    return r.result.value;
  }
  async setViewport({ width, height, deviceScaleFactor: scale = 1 }) {
    if (this.size.join() !== [width, height, scale].join()) this.b.send({ cmd: "resize", tab: this.tab, width, height, scale });
    // 改尺寸是异步的：不等它生效，截出来还是旧尺寸
    for (let i = 0; ; i++) {
      const now = await this.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]);
      if (now[0] === width && now[1] === height && Math.abs(now[2] - scale) < 0.01) break;
      if (i > 200) throw new Error(`画布改不成 ${width}×${height}@${scale}，现在是 ${now[0]}×${now[1]}@${now[2]}`);
      await sleep(25);
    }
    this.size = [width, height, scale];
    await this.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  }
  async setContent(html) {
    await this.evaluate((h) => { document.open(); document.write(h); document.close(); }, html);
    await this.evaluate(async () => { if (document.readyState !== "complete") await new Promise((r) => addEventListener("load", r, { once: true })); await Promise.all([...document.images].map((i) => i.decode().catch(() => {}))); });
  }
  // 无窗口渲染只画窗口里的内容：直接截窗口外（captureBeyondViewport）会把上半截重复贴到下面。
  // 所以先把窗口撑到装得下，截完再还原。measure 在撑大之后量，窗口变了位置可能跟着变。
  async grown(measure, shoot) {
    const old = this.size, b = await measure(), w = Math.max(old[0], Math.ceil(b.x + b.width)), h = Math.max(old[1], Math.ceil(b.y + b.height));
    if (w === old[0] && h === old[1]) return shoot(b);
    await this.setViewport({ width: w, height: h, deviceScaleFactor: old[2] });
    try { return await shoot(await measure()); } finally { await this.setViewport({ width: old[0], height: old[1], deviceScaleFactor: old[2] }); }
  }
  async screenshot({ path: file, type = "png", quality, encoding, omitBackground, fullPage, clip } = {}) {
    if (fullPage) return this.grown(async () => { const { cssContentSize: s } = await this.cdp("Page.getLayoutMetrics"); return { x: 0, y: 0, width: Math.ceil(s.width), height: Math.ceil(s.height) }; },
      (c) => this.screenshot({ path: file, type, quality, encoding, omitBackground, clip: c }));
    if (omitBackground) await this.cdp("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
    try {
      const { data } = await this.cdp("Page.captureScreenshot", { format: type, ...(quality && type !== "png" ? { quality } : {}), ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
      const buf = Buffer.from(data, "base64");
      if (file) fs.writeFileSync(file, buf);
      return encoding === "base64" ? data : buf;
    } finally { if (omitBackground) await this.cdp("Emulation.setDefaultBackgroundColorOverride"); }
  }
  async $(selector) {
    const box = () => this.evaluate((s) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; }, selector);
    if (!(await box())) return null;
    // 取整到整像素，和 puppeteer 一致
    const px = async () => { const b = await box(), x = Math.round(b.x), y = Math.round(b.y); return { x, y, width: Math.round(b.x + b.width) - x, height: Math.round(b.y + b.height) - y }; };
    return { screenshot: (o) => this.grown(px, (clip) => this.screenshot({ ...o, clip })) };
  }
  async pdf({ path: file, width, height, printBackground, pageRanges = "" }) {
    const inch = (v) => parseFloat(v) / 96;
    const { data } = await this.cdp("Page.printToPDF", { paperWidth: inch(width), paperHeight: inch(height), printBackground: !!printBackground, pageRanges, marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0 });
    fs.writeFileSync(file, Buffer.from(data, "base64"));
  }
  async close() { this.b.send({ cmd: "close_tab", tab: this.tab }); this.b.pages.delete(this.tab); }
}

class Browser {
  constructor(exe) {
    this.pages = new Map(); this.waiting = new Map(); this.seen = new Set(); this.id = 0; this.tabs = 0; this.dead = null;
    this.profile = fs.mkdtempSync(path.join(os.tmpdir(), "media-browser-")); // 临时数据目录：和 Riot 面板里的浏览器互不影响
    this.child = spawn(exe, ["--allow-file-access-from-files", "--hide-scrollbars", "--autoplay-policy=no-user-gesture-required", "--force-color-profile=srgb", "--disable-component-update"],
      { env: { ...process.env, RIOT_BROWSER_PROFILE: this.profile, RIOT_BROWSER_MOCK_KEYCHAIN: "1" }, stdio: ["pipe", "pipe", "ignore"], detached: process.platform !== "win32" }); // 自成一组，结束时连子进程一起停
    this.exited = new Promise((r) => { this.child.once("exit", r); this.child.once("error", r); });
    this.child.once("error", (e) => this.fail(e));
    this.child.once("exit", (code, sig) => this.fail(new Error(`内置浏览器退出了（${sig || code}）`)));
    this.child.stdin.on("error", () => {});
    require("readline").createInterface({ input: this.child.stdout }).on("line", (l) => { let e; try { e = JSON.parse(l); } catch { return; } this.event(e); });
    this.cleanup = () => { try { process.platform === "win32" ? this.child.kill("SIGKILL") : process.kill(-this.child.pid, "SIGKILL"); } catch {} try { fs.rmSync(this.profile, { recursive: true, force: true, maxRetries: 3 }); } catch {} };
    process.once("exit", this.cleanup); // 脚本中途退出、被终止时也不留进程和临时目录
    for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) process.once(sig, () => process.exit(code));
  }
  event(e) {
    if (e.event === "cdp") {
      const m = e.payload, w = m.id && this.waiting.get(m.id);
      if (w) { this.waiting.delete(m.id); clearTimeout(w.timer); m.error ? w.reject(new Error(`${w.method}：${m.error.message}`)) : w.resolve(m.result); }
      else if (m.method && this.pages.has(e.tab)) this.pages.get(e.tab).event(m);
    } else this.seen.add(e.tab === undefined ? e.event : `${e.event}:${e.tab}`);
  }
  fail(err) { if (this.dead) return; this.dead = err; for (const w of this.waiting.values()) { clearTimeout(w.timer); w.reject(err); } this.waiting.clear(); }
  send(cmd) { this.child.stdin.write(JSON.stringify(cmd) + "\n"); }
  cdp(tab, method, params) {
    if (this.dead) return Promise.reject(this.dead);
    return new Promise((resolve, reject) => {
      const id = ++this.id, timer = setTimeout(() => { this.waiting.delete(id); reject(new Error(`${method} ${TIMEOUT / 1000} 秒没有响应`)); }, TIMEOUT);
      this.waiting.set(id, { resolve, reject, timer, method });
      this.send({ cmd: "cdp", tab, payload: { id, method, params } });
    });
  }
  async until(name, ms = 20000) { for (const end = Date.now() + ms; !this.seen.has(name); await sleep(20)) { if (this.dead) throw this.dead; if (Date.now() > end) throw new Error(`内置浏览器没有响应（等 ${name}）`); } }
  async newPage() {
    if (this.spare) { const p = this.spare; this.spare = null; return p; }
    const tab = ++this.tabs, page = new Page(this, tab);
    this.pages.set(tab, page); this.send({ cmd: "open_tab", tab }); await this.until(`tab_opened:${tab}`);
    await page.cdp("Page.enable"); await page.cdp("Runtime.enable"); await page.cdp("Page.setLifecycleEventsEnabled", { enabled: true });
    return page;
  }
  async close() { this.dead = this.dead || new Error("浏览器已关闭"); this.send({ cmd: "shutdown" }); await this.exited; process.removeListener("exit", this.cleanup); fs.rmSync(this.profile, { recursive: true, force: true, maxRetries: 3 }); }
  process() { return this.child; }
  disconnect() { this.cleanup(); }
}

// 起不来就抛错，由调用方改用系统 Chrome
async function launchRiot(exe) {
  const b = new Browser(exe);
  try {
    await b.until("ready");
    const p = await b.newPage();
    b.h264 = await p.evaluate(() => !!document.createElement("video").canPlayType('video/mp4; codecs="avc1.640028"'));
    b.spare = p; // 探测用的空白页留给第一次 newPage
    return b;
  } catch (e) { b.cleanup(); throw e; }
}
module.exports = { findRiotBrowser, launchRiot };
