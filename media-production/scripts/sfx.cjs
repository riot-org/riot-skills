#!/usr/bin/env node
// 音效工具：内置音效库、搜索、按时间排音效、整理找来的音效。手册见 references/sfx.md
//   node sfx.cjs list [分类]                     列出音效
//   node sfx.cjs find 门 水                      按中文关键词找（内置库 + 自己的库）
//   node sfx.cjs success ok.wav [--pitch 3] [--len 1.5] [--seed 2]   生成一个；seed 换变体，pitch 单位半音
//   node sfx.cjs all sfx/ [--cat 界面]           全部生成，附试听页 index.html
//   node sfx.cjs mix cues.json out.wav           按时刻把音效、旁白、音乐混成一轨
//   node sfx.cjs add 录音.m4a --name door_real --tags "关门 木门" [--source 网址] [--license CC0]   整理后收进自己的库
//   node sfx.cjs check a.wav b.wav               测时长、响度、开头空白、明暗，并画频谱图
// 自己的库在 ~/.local/share/media-production/sfx（可用 SFX_LIB 改）；里面的 *.cjs 是自造音效，会自动加载
const fs = require("fs"), path = require("path"), os = require("os"), { spawnSync } = require("child_process");
const B = require("./sfx/blocks.cjs"), { SR } = B;
const LIB = process.env.SFX_LIB || path.join(os.homedir(), ".local/share/media-production/sfx"), IDX = path.join(LIB, "index.json");
const die = (m) => { console.error(m); process.exit(1); };
const args = process.argv.slice(2), VAL = ["pitch", "len", "seed", "cat", "name", "tags", "source", "license", "lib"];
const o = {}, pos = []; for (let i = 0; i < args.length; i++) { const k = args[i].replace(/^--/, ""); if (!args[i].startsWith("--")) pos.push(args[i]); else if (VAL.includes(k)) { if (args[i + 1] === undefined) die(`${args[i]} 后面缺内容`); o[k] = args[++i]; } else die("不认识的选项：" + args[i]); }
for (const k of ["pitch", "len", "seed"]) if (o[k] !== undefined && !Number.isFinite(o[k] = Number(o[k]))) die(`--${k} 要是数字`);
if (o.len !== undefined && o.len <= 0) die("--len 要大于 0");
const S = require("./sfx/library.cjs")(B), files = fs.existsSync(IDX) ? JSON.parse(fs.readFileSync(IDX, "utf8")) : {};
for (const f of [...(o.lib ? [path.resolve(o.lib)] : []), ...(fs.existsSync(LIB) ? fs.readdirSync(LIB).filter((x) => x.endsWith(".cjs")).map((x) => path.join(LIB, x)) : [])]) { let m; try { m = require(f)(B, S); } catch (e) { die(`自造音效文件有错 ${f}：${e.message}`); } for (const k in m) { if (!Array.isArray(m[k]) || typeof m[k][2] !== "function") die(`${f} 里的 ${k} 格式不对，要写成 [秒, "说明", (D) => 声音, 混响]`); S[k] = Object.assign(m[k], { cat: m[k].cat || "自造" }); } }

const ffmpeg = require("./env.cjs").findFfmpeg;
function decode(f) { if (!fs.existsSync(f)) die("找不到文件：" + f); const r = spawnSync(ffmpeg(), ["-v", "error", "-i", f, "-f", "f32le", "-ac", "2", "-ar", String(SR), "-"], { maxBuffer: 2 ** 31 - 1 }); if (r.status) die(`读不了 ${f}：${r.stderr}`); const b = r.stdout, n = b.length >> 3, a = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + n * 8)); return [0, 1].map((c) => Float32Array.from({ length: n }, (_, i) => a[i * 2 + c])); }
const peak = (ch) => { let p = 1e-9; for (const c of ch) for (const v of c) p = Math.max(p, Math.abs(v)); return p; };
const loud = (ch) => { const W = 2400; let m = 1e-9; for (let i = 0; i < ch[0].length; i += W / 2) { let s = 0; for (let j = i; j < Math.min(i + W, ch[0].length); j++) s += (ch[0][j] ** 2 + ch[1][j] ** 2) / 2; m = Math.max(m, s / W); } return Math.sqrt(m); }; // 最响 50 毫秒
function wav(file, ch) { const n = ch[0].length, b = Buffer.alloc(44 + n * 4); b.write("RIFF", 0); b.writeUInt32LE(36 + n * 4, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 4, 40); for (let i = 0; i < n; i++) for (const c of [0, 1]) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, ch[c][i])) * 32767), 44 + i * 4 + c * 2); fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true }); fs.writeFileSync(file, b); }
function reverb(x, ds) { const n = x.length, y = new Float32Array(n); for (const L of ds) { const b = new Float32Array(L); let k = 0, l = 0; for (let i = 0; i < n; i++) { const v = b[k]; l += .5 * (v - l); b[k] = x[i] + l * .8; k = (k + 1) % L; y[i] += v / 4; } } for (const L of [331, 113]) { const b = new Float32Array(L); let k = 0; for (let i = 0; i < n; i++) { const v = b[k], w = y[i] + .6 * v; b[k] = w; k = (k + 1) % L; y[i] = v - .6 * w; } } return y; }
const resample = (c, r) => r === 1 ? c : Float32Array.from({ length: Math.floor((c.length - 1) / r) }, (_, i) => { const p = i * r, k = Math.floor(p); return c[k] + (c[k + 1] - c[k]) * (p - k); });
// 统一到差不多的听感响度：最响 50 毫秒约 -15 dB，峰值不超过 -1 dB
const level = (ch) => { const k = Math.min(.178 / loud(ch), 1.25 / peak(ch)); for (const c of ch) for (let i = 0; i < c.length; i++) { const v = c[i] * k, a = Math.abs(v); c[i] = a < .6 ? v : Math.sign(v) * (.6 + .29 * Math.tanh((a - .6) / .29)); } return ch; };
function synth(name, { pitch = 0, len = 1, seed = 1 } = {}) {
  const [d0, , make, wet = 0, op = {}] = S[name], D = d0 * len, loop = op.amb && !op.once, X = loop ? .6 : 0, tail = loop ? 0 : wet ? Math.min(2.2, .3 + wet * 2.2) : .02, n = Math.round((D + X + tail) * SR), nd = Math.round((D + X) * SR);
  let h = 7; for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 9973;
  const gen = (k) => { B.reset(seed * 101 + h + k * 5003, op.amb ? 1 : len); let f = make(D + X); if (op.lp) f = B.lp(op.lp, B.lp(op.lp, f, .6), .9); const x = new Float32Array(n); for (let i = 0; i < nd; i++) { const v = f(i / SR); x[i] = Number.isFinite(v) ? v * (loop ? 1 : Math.min(1, (nd - i) / 240)) : 0; } return x; };
  const a = gen(0), b = op.amb ? gen(1) : a; let ch = [a, b].map((x, c) => { const w = wet ? reverb(x, c ? [1613, 1931, 2129, 2579] : [1553, 1867, 2203, 2503]) : null; return x.map((v, i) => (v + (w ? w[i] * wet : 0)) * (loop ? 1 : Math.min(1, (n - i) / 960))); });
  if (loop) { const m = Math.round(D * SR), x = Math.round(X * SR); ch = ch.map((c) => { const y = c.slice(0, m); for (let i = 0; i < x; i++) { const p = i / x; y[i] = c[i] * Math.sqrt(p) + c[m + i] * Math.sqrt(1 - p); } return y; }); } // 尾巴叠回开头，首尾无缝
  if (op.pan) ch = ch.map((c, k) => c.map((v, i) => v * Math.cos((k ? 1 - i / nd : i / nd) * Math.PI / 2 * .9)));
  // 去掉低于 18 Hz 的漂移
  for (const c of ch) { let px = 0, y = 0; for (let i = 0; i < c.length; i++) { y = .9977 * (y + c[i] - px); px = c[i]; c[i] = y; } }
  return level(ch.map((c) => resample(c, 2 ** (pitch / 12))));
}
const load = (name, q) => S[name] ? synth(name, q) : files[name] ? decode(path.join(LIB, files[name].file)).map((c) => resample(c, 2 ** ((q.pitch || 0) / 12))) : null;
const DB = { 界面: -10, 动势转场: -8, 冲击: -3, 游戏综艺: -8, 动作打斗: -6, 生活拟音: -9, 人体人群: -9, 自然: -16, 机器交通: -12, 环境氛围: -20 };
const all = () => [...Object.entries(S).map(([k, v]) => [k, v[1], v.cat]), ...Object.entries(files).map(([k, v]) => [k, v.tags, "我的录音"])];
const show = (l) => { let c; for (const [k, d, t] of l) { if (t !== c) console.log(`\n【${c = t}】`); console.log("  " + k.padEnd(18), d); } };
const near = (n) => { const h = all().filter(([k, d]) => k.includes(n) || n.includes(k) || d.includes(n)).slice(0, 8).map((x) => x[0]); return h.length ? "。相近的：" + h.join("、") : "。用 list 或 find 查，没有就照 references/sfx.md 自己造或去找"; };

const cmd = pos[0];
if (!cmd || cmd === "list") { const l = all().filter((x) => !pos[1] || x[2].includes(pos[1])); show(l); console.log(`\n共 ${l.length} 个`); }
else if (cmd === "find") { const ks = pos.slice(1); if (!ks.length) die("用法：node sfx.cjs find 关键词"); const l = all().filter((x) => ks.some((k) => (x[0] + x[1] + x[2]).includes(k))); show(l); console.log(l.length ? "" : "库里没有。先换近义词再找一次，还没有就看 references/sfx.md：自己造，或去网站找"); }
else if (cmd === "all") { const dir = pos[1] || "sfx", l = all().filter((x) => S[x[0]] && (!o.cat || x[2].includes(o.cat))); if (!l.length) die("没有这个分类：" + o.cat); for (const [k] of l) wav(path.join(dir, k + ".wav"), synth(k, o)); let c; fs.writeFileSync(path.join(dir, "index.html"), `<!doctype html><meta charset="utf-8"><title>音效试听</title><style>body{font:15px/1.5 -apple-system,"PingFang SC",sans-serif;max-width:1100px;margin:32px auto;padding:0 20px;color:#1c2326}h2{font-size:20px;margin:32px 0 10px}button{font:inherit;text-align:left;border:1px solid #b9c3c7;background:#fff;border-radius:6px;padding:8px 12px;margin:0 8px 8px 0;cursor:pointer}button:hover{background:#eef3f4}button:focus-visible{outline:2px solid #0a6c74}button.on{background:#0a6c74;color:#fff}small{display:block;opacity:.7}</style><h1>音效试听</h1><p>点一下播放，再点停止。</p>${l.map(([k, d, t]) => (t !== c ? `<h2>${c = t}</h2>` : "") + `<button data-f="${k}.wav">${k}<small>${d}</small></button>`).join("")}<script>let a,b;document.onclick=e=>{const n=e.target.closest("button");if(!n)return;if(a){a.pause();b.classList.remove("on")}if(b===n){a=b=null;return}b=n;a=new Audio(n.dataset.f);n.classList.add("on");a.onended=()=>{n.classList.remove("on");if(b===n)a=b=null};a.play()}</script>`); console.log(`${l.length} 个音效 → ${path.resolve(dir)}，浏览器打开 index.html 试听`); }
else if (cmd === "check") { if (!pos[1]) die("用法：node sfx.cjs check a.wav"); for (const f of pos.slice(1)) { const ch = decode(f), n = ch[0].length, pk = peak(ch), db = (x) => (20 * Math.log10(x)).toFixed(1); let s = 0; while (s < n && Math.max(Math.abs(ch[0][s]), Math.abs(ch[1][s])) < pk * .03) s++; let zc = 0, e = 0; for (let i = 1; i < n; i++) { const d = ch[0][i] - ch[0][i - 1]; zc += d * d; e += ch[0][i] ** 2; } const c = Math.sqrt(zc / (e || 1)) * SR / 2 / Math.PI, png = f.replace(/\.\w+$/, "") + ".spec.png"; spawnSync(ffmpeg(), ["-v", "error", "-y", "-i", f, "-lavfi", "showspectrumpic=s=900x360:scale=log:fscale=log:legend=0", png]); console.log(`${path.basename(f)}  ${(n / SR).toFixed(2)} 秒  峰值 ${db(pk)} dB  最响处 ${db(loud(ch))} dB  开头空白 ${(s / SR * 1000).toFixed(0)} 毫秒  主频约 ${c.toFixed(0)} Hz（${c < 400 ? "低沉" : c < 2000 ? "中" : "明亮"}）${pk > .999 ? "  ⚠ 削波" : ""}\n  频谱图 ${png}`); } }
else if (cmd === "add") { const src = pos[1], nm = o.name; if (!src || !nm || !o.tags) die('用法：node sfx.cjs add 文件 --name 英文名 --tags "中文 关键词" [--source 网址] [--license 许可]'); if (!/^[\w-]+$/.test(nm)) die("--name 只能用字母、数字、_ 和 -"); if (S[nm] || files[nm]) die(`${nm} 已经有了，换个名字`); const ch = decode(src), n = ch[0].length, th = peak(ch) * .012; let a = 0, z = n - 1; const q = (i) => Math.max(Math.abs(ch[0][i]), Math.abs(ch[1][i])) < th; while (a < n && q(a)) a++; while (z > a && q(z)) z--; a = Math.max(0, a - 96); z = Math.min(n, z + 2400); const y = level(ch.map((c) => c.slice(a, z))), m = y[0].length; for (const c of y) for (let i = 0; i < 48; i++) { c[i] *= i / 48; } for (const c of y) for (let i = 0; i < Math.min(960, m); i++) c[m - 1 - i] *= i / 960; wav(path.join(LIB, nm + ".wav"), y); files[nm] = { file: nm + ".wav", tags: o.tags, source: o.source || "", license: o.license || "" }; fs.writeFileSync(IDX, JSON.stringify(files, null, 2)); console.log(`已收进 ${path.join(LIB, nm + ".wav")}（${(m / SR).toFixed(2)} 秒，剪掉开头 ${(a / SR).toFixed(2)} 秒空白）`); }
else if (cmd === "mix") {
  const f = pos[1], out = pos[2]; if (!f || !out) die("用法：node sfx.cjs mix cues.json out.wav"); const q = JSON.parse(fs.readFileSync(f, "utf8")), dir = path.dirname(path.resolve(f)); if (!(q.duration > 0) || !Array.isArray(q.items)) die("要有 duration（秒）和 items");
  const N = Math.round(q.duration * SR), L = [new Float32Array(N), new Float32Array(N)], cnt = {};
  q.items.forEach((it, i) => { const w = `第 ${i + 1} 条`; if (!Number.isFinite(it.t)) die(`${w}缺时刻 t`); let ch, db, al = it.align;
    if (it.file) { ch = decode(path.resolve(dir, it.file)); db = it.db ?? 0; } else { if (!it.sfx) die(`${w}要写 sfx 或 file`); cnt[it.sfx] = (cnt[it.sfx] || 0) + 1; ch = load(it.sfx, { pitch: it.pitch || 0, len: it.len || 1, seed: it.seed || cnt[it.sfx] }); if (!ch) die(`${w}没有「${it.sfx}」${near(it.sfx)}`); db = it.db ?? DB[S[it.sfx]?.cat] ?? -8; al ||= S[it.sfx]?.[4]?.al; }
    let n = ch[0].length, off = 0; if (al === "end") off = S[it.sfx] ? S[it.sfx][0] * (it.len || 1) / 2 ** ((it.pitch || 0) / 12) * SR : n; else if (al === "peak") { let m = 0; for (let k = 0; k < n; k += 480) { let s = 0; for (let j = k; j < Math.min(n, k + 960); j++) s += ch[0][j] ** 2 + ch[1][j] ** 2; if (s > m) { m = s; off = k + 480; } } }
    const loop = it.dur && S[it.sfx]?.[4]?.amb && !S[it.sfx][4].once, len = it.dur ? Math.min(Math.round(it.dur * SR), loop ? Infinity : n) : n, st = Math.round(it.t * SR - off), k = 10 ** (db / 20), p = Math.max(-1, Math.min(1, it.pan || 0)), gn = [Math.min(1, 1 - p), Math.min(1, 1 + p)], fi = (it.fadeIn ?? (loop ? .8 : 0)) * SR, fo = (it.fadeOut ?? (loop ? 1.2 : it.dur ? .05 : 0)) * SR;
    if (st >= N || st + len <= 0) console.warn(`注意：${w} ${it.sfx || it.file} 不在时长范围内`); if (st < 0) console.warn(`注意：${w} ${it.sfx || it.file} 要提前 ${(off / SR).toFixed(2)} 秒开始，开头会被切掉`);
    for (let j = Math.max(0, -st); j < len && st + j < N; j++) { const e = k * Math.min(1, fi ? j / fi : 1, fo ? (len - j) / fo : 1); for (const c of [0, 1]) L[c][st + j] += ch[c][j % n] * gn[c] * e; } });
  if (q.master) for (const c of L) for (let i = 0; i < N; i++) c[i] *= 10 ** (q.master / 20);
  const pk = peak(L); if (pk > .89) { for (const c of L) for (let i = 0; i < N; i++) c[i] *= .89 / pk; console.log(`整体压低 ${(20 * Math.log10(pk / .89)).toFixed(1)} dB 防止削波`); } wav(out, L); console.log(`${path.resolve(out)}  ${q.duration} 秒，${q.items.length} 条`);
}
else if (S[cmd] || files[cmd]) { const out = pos[1] || cmd + ".wav", ch = load(cmd, o); wav(out, ch); console.log(`${out}  ${(ch[0].length / SR).toFixed(2)} 秒  ${S[cmd]?.[1] || files[cmd].tags}`); }
else die(`没有「${cmd}」${near(cmd)}`);
