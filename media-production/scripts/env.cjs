// 各脚本共用：找依赖、浏览器、ffmpeg。
// 可用环境变量指定：VIDEO_DEPS（依赖目录）、MEDIA_BROWSER（riot 或 chrome，强制用哪个浏览器）、CHROME_PATH、FFMPEG_PATH
const path = require("path"), fs = require("fs"), os = require("os"), { spawnSync } = require("child_process");
const DEPS = process.env.VIDEO_DEPS || path.join(os.homedir(), ".cache", "video-production");
const die = (m) => { console.error(m); process.exit(1); };
const SETUP = `先运行 bash "${path.join(__dirname, "setup.sh")}"`;

function need(name) {
  try { return require(path.join(DEPS, "node_modules", name)); } catch { die(`缺少 ${name}，${SETUP}`); }
}
function findChrome() {
  // 优先 Google Chrome：Chromium 不带 H.264 解码，页面里的 mp4 会放不出来
  const hit = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  ].find((p) => p && fs.existsSync(p));
  return hit || die("没有可用的浏览器：装上 Riot 桌面版或 Google Chrome，也可以设置 RIOT_BROWSER_DIR 或 CHROME_PATH");
}
// 开浏览器：优先 Riot 自带的，没有、起不来或放不了 H.264 才用系统 Chrome
async function launchBrowser() {
  const { findRiotBrowser, launchRiot } = require("./riot-browser.cjs");
  const want = process.env.MEDIA_BROWSER || (process.env.CHROME_PATH ? "chrome" : ""), exe = findRiotBrowser();
  if (want && want !== "riot" && want !== "chrome") die(`MEDIA_BROWSER 只能是 riot 或 chrome，现在是 ${want}`);
  if (want === "riot" && !exe) die("找不到 Riot 自带的浏览器，设置 RIOT_BROWSER_DIR");
  if (exe && want !== "chrome") {
    try {
      const b = await launchRiot(exe);
      if (b.h264 || want === "riot") { console.error("浏览器：Riot 内置"); return b; }
      await closeBrowser(b); console.error("内置浏览器放不了 H.264，改用系统 Chrome");
    } catch (e) { if (want === "riot") die(`内置浏览器起不来：${e.message}`); console.error(`内置浏览器起不来（${e.message}），改用系统 Chrome`); }
  }
  const executablePath = findChrome();
  console.error(`浏览器：${executablePath}`);
  return need("puppeteer-core").launch({ executablePath, headless: true, args: ["--allow-file-access-from-files", "--hide-scrollbars", "--autoplay-policy=no-user-gesture-required"] });
}
function findFfmpeg() {
  const dir = path.join(DEPS, "node_modules", "@ffmpeg-installer");
  const all = process.env.FFMPEG_PATH ? [process.env.FFMPEG_PATH]
    : ["ffmpeg", ...(fs.existsSync(dir) ? fs.readdirSync(dir).map((s) => path.join(dir, s, "ffmpeg")) : [])];
  const hit = all.find((x) => spawnSync(x, ["-version"]).status === 0);
  return hit || die(process.env.FFMPEG_PATH ? `FFMPEG_PATH 指向的 ffmpeg 用不了：${process.env.FFMPEG_PATH}` : `找不到 ffmpeg，${SETUP}`);
}
// 关闭浏览器偶尔会卡住不返回：最多等 5 秒，还没关掉就结束自己启动的这个进程
async function closeBrowser(browser) {
  let timer;
  const late = new Promise((r) => { timer = setTimeout(r, 5000, true); });
  const stuck = await Promise.race([browser.close().then(() => false, () => true), late]);
  clearTimeout(timer);
  if (!stuck) return;
  const p = browser.process();
  if (p) { p.kill("SIGKILL"); p.unref(); }
  browser.disconnect();
}
module.exports = { DEPS, need, launchBrowser, findFfmpeg, closeBrowser };
