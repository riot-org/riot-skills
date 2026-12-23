#!/usr/bin/env node
// 按 cue 配置作曲并合成视频配乐（48kHz 立体声 WAV）。纯代码：物理建模的钢琴、吉他，弦乐、电钢、鼓组等，无需素材，结果可复现。
// 用法：node music.cjs <cues.json> [out.wav] [--genre 名字] [--seed 数字] [--voiceover]
// 后三个参数会覆盖 cues.json 里的同名字段，方便一次做几个版本给用户挑。字段说明见 references/audio.md
//
// cues.json 字段：
//   duration    总时长（秒）
//   bar         一小节多长（秒）。设成画面里最常见的切换间隔，切换就会落在强拍上
//   anchor      某个强拍（小节开头）的时刻
//   genre       曲风：tech | uplift | warm | acoustic | cinematic | lofi（默认 tech）
//   seed        换一个数字 = 换一条旋律（默认 1）
//   voiceover   true = 有旁白：去掉主旋律，给人声让出位置
//   progression 和弦循环，按小节轮换。支持 C Cm C7 Cmaj7 Cm7 Csus2 Csus4 Cadd9 C6 C9 Cmaj9 Cm9 Cdim，和 C/E 这样的转位
//   endChord    结尾停留的和弦（默认 progression[0]）
//   sections    [{from, to, style}]，style ∈ intro | groove | break | drop | calm | outro
//   hits        [{t, type, gain}]，type ∈ impact | crash | click | chime；riser 用 {type:"riser", from, to}
//   lufs        整体响度，默认 -14
const fs = require("fs");
const path = require("path");

const GENRES = ["tech", "uplift", "warm", "acoustic", "cinematic", "lofi"];
const args = process.argv.slice(2), opt = {}, files = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--voiceover") opt.voiceover = true;
  else if (args[i] === "--genre") opt.genre = args[++i];
  else if (args[i] === "--seed") opt.seed = Number(args[++i]);
  else files.push(args[i]);
}
const die = (m) => { console.error(m); process.exit(1); };
if (!files[0]) die(`用法：node music.cjs <cues.json> [out.wav] [--genre ${GENRES.join("|")}] [--seed 数字] [--voiceover]`);
const cfg = { genre: "tech", seed: 1, lufs: -14, hits: [], ...JSON.parse(fs.readFileSync(files[0], "utf8")), ...opt };
const outPath = path.resolve(files[1] || path.join(path.dirname(files[0]), "music.wav"));
if (!GENRES.includes(cfg.genre)) die(`没有这种曲风：${cfg.genre}。可选：${GENRES.join("、")}`);
if (!Number.isFinite(cfg.seed)) die("seed 要是一个数字");
for (const k of ["duration", "bar"]) if (!(cfg[k] > 0)) die(`cues.json 缺少 ${k}（秒）`);
if (!cfg.progression?.length || !cfg.sections?.length) die("cues.json 缺少 progression 或 sections");

const SR = 48000, TAU = Math.PI * 2, G = cfg.genre;
const DUR = cfg.duration, N = Math.round(SR * DUR);
const BAR = cfg.bar, BEAT = BAR / 4, STEP = BEAT / 4;
const ANCHOR = cfg.anchor || 0;
const ORIGIN = ANCHOR - (Math.floor(ANCHOR / BAR + 1e-6) + 1) * BAR;
const sections = cfg.sections;
const sectionAt = (t) => sections.find((s) => t >= s.from - 0.02 && t < s.to - 0.02);

function rng(s) { let a = (s * 2654435761) >>> 0 || 1; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const rnd = rng(77), human = rng(cfg.seed + 5);
const noise = () => rnd() * 2 - 1;
const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const db = (x) => Math.pow(10, x / 20);

// ================= 基础部件 =================
// 状态变量滤波器：lp / bp / hp 三种输出
class SVF {
  constructor(fc, q = 0.7) { this.a = 0; this.b = 0; this.set(fc, q); }
  set(fc, q = 0.7) { const g = Math.tan((Math.PI * clamp(fc, 10, SR * 0.45)) / SR); this.k = 1 / q; this.g = g; this.a1 = 1 / (1 + g * (g + this.k)); }
  run(x) { const v3 = x - this.b, v1 = this.a1 * (this.a + this.g * v3), v2 = this.b + this.g * v1; this.a = 2 * v1 - this.a; this.b = 2 * v2 - this.b; this.lp = v2; this.bp = v1 * this.k; this.hp = x - this.k * v1 - v2; return v2; }
}
// 抗混叠锯齿波（普通锯齿波高音区会有刺耳的杂音）
class Saw {
  constructor(p = rnd()) { this.p = p; }
  run(f) { const d = f / SR; let p = (this.p += d); if (p >= 1) p = this.p -= 1; let v = 2 * p - 1; if (p < d) { const x = p / d; v -= x + x - x * x - 1; } else if (p > 1 - d) { const x = (p - 1) / d; v -= x * x + x + x + 1; } return v; }
}
const buf = (sec) => { const n = Math.ceil(sec * SR); return [new Float32Array(n), new Float32Array(n)]; };
const mono = (sec, fn) => { const b = buf(sec); for (let i = 0; i < b[0].length; i++) b[0][i] = b[1][i] = fn(i / SR, i); return b; };
// 结尾 8ms 收干净，避免爆音
const tidy = (b) => { const n = b[0].length, k = Math.min(n, 384); for (let i = 0; i < k; i++) { b[0][n - 1 - i] *= i / k; b[1][n - 1 - i] *= i / k; } return b; };

// 每个声部单独一轨，最后统一调音量、混响
const tracks = {};
const cache = new Map();
function put(name, b, t, gain = 1, pan = 0) {
  const tr = (tracks[name] ||= [new Float32Array(N), new Float32Array(N)]);
  const s0 = Math.round(t * SR), gl = gain * Math.cos(((pan + 1) * Math.PI) / 4) * 1.414, gr = gain * Math.sin(((pan + 1) * Math.PI) / 4) * 1.414;
  for (let i = Math.max(0, -s0), n = Math.min(b[0].length, N - s0); i < n; i++) { tr[0][s0 + i] += b[0][i] * gl; tr[1][s0 + i] += b[1][i] * gr; }
}
const made = (key, fn) => { if (!cache.has(key)) cache.set(key, tidy(fn())); return cache.get(key); };

// ================= 乐器 =================
// 钢琴：每个音由几十个略微走音的泛音组成，高频先衰减；felt = 毛毡钢琴，更闷更柔
function piano(m, dur, vel, felt) {
  dur = Math.max(0.1, Math.round(dur * 20) / 20); vel = Math.round(vel * 8) / 8;
  return made(`pn${m}|${dur}|${vel}|${felt}`, () => {
    const f = hz(m), B = 0.00035 * Math.pow(2, (m - 60) / 9), rate = 0.42 * Math.pow(2, (m - 60) / 17), len = Math.min(dur + 0.45, 7), b = buf(len), n = b[0].length, r = rng(m * 131);
    const rel = Math.floor(dur * SR), tilt = felt ? 1.55 + (1 - vel) * 0.7 : 0.95 + (1 - vel) * 1.0;
    for (let k = 1; k <= 34; k++) {
      const fk = k * f * Math.sqrt(1 + B * k * k); if (fk > 11000) break;
      const amp = (Math.abs(Math.sin((Math.PI * k) / 7.6)) + 0.06) / Math.pow(k, tilt) * (felt ? Math.exp(-k * 0.13) : 1) * (0.85 + 0.3 * r());
      const d = rate * (1 + 0.16 * k + 0.006 * k * k);
      for (let s = 0; s < 2; s++) { // 每个音两根弦，微微走音，音色才会“活”
        const w = (TAU * fk * (1 + (s ? 1 : -1) * 0.00022 * (1 + r()))) / SR, c = 2 * Math.cos(w), ph = r() * TAU;
        let y1 = Math.sin(ph - w), y2 = Math.sin(ph - 2 * w), e1 = 0.72 * amp, e2 = 0.28 * amp;
        const q1 = Math.exp(-(d * 3.4) / SR), q2 = Math.exp(-(d * 0.75) / SR), qr = Math.exp(-13 / SR), gl = s ? 0.62 : 1, gr = s ? 1 : 0.62;
        for (let i = 0; i < n; i++) { const y = c * y1 - y2; y2 = y1; y1 = y; const v = y * (e1 + e2); b[0][i] += v * gl; b[1][i] += v * gr; e1 *= q1; e2 *= q2; if (i > rel) { e1 *= qr; e2 *= qr; } }
      }
    }
    const thump = new SVF(felt ? 420 : 900, 0.8), at = felt ? 0.007 : 0.0018;
    for (let i = 0; i < n; i++) { const t = i / SR, h = t < 0.09 ? thump.run(noise()) * Math.exp(-t * 60) * (felt ? 0.5 : 0.35) * vel : 0, a = Math.min(1, t / at); b[0][i] = (b[0][i] * a + h) * vel * 0.4; b[1][i] = (b[1][i] * a + h) * vel * 0.4; }
    return b;
  });
}
// 电钢琴（Rhodes 味）：音叉的正弦 + 很快消失的金属敲击声，力度越大越“脆”
function epiano(m, dur, vel) {
  dur = Math.max(0.1, Math.round(dur * 20) / 20); vel = Math.round(vel * 8) / 8;
  return made(`ep${m}|${dur}|${vel}`, () => {
    const f = hz(m), b = buf(dur + 0.35), kd = 0.9 * Math.pow(2, (m - 60) / 20);
    for (let i = 0; i < b[0].length; i++) {
      const t = i / SR, env = Math.min(1, t / 0.003) * Math.exp(-t * kd) * (t > dur ? Math.exp(-(t - dur) * 14) : 1);
      const idx = (0.25 + 1.5 * vel * vel) * Math.exp(-t * 3.2), tine = 0.10 * vel * Math.exp(-t * 16) * Math.sin(TAU * f * 7.02 * t);
      const v = env * (Math.sin(TAU * f * t + idx * Math.sin(TAU * f * t + 0.3)) + 0.22 * Math.sin(TAU * 2 * f * t) * Math.exp(-t * 2) + tine) * vel, tr = 0.16 * Math.sin(TAU * 4.6 * t);
      b[0][i] = v * (1 + tr); b[1][i] = v * (1 - tr);
    }
    return b;
  });
}
// 拨弦（吉他、电贝斯、拨奏）：噪声在一根“弦”里来回跑，每一圈被磨掉一点高频
function string(m, dur, vel, o) {
  dur = Math.round(dur * 20) / 20; vel = Math.round(vel * 8) / 8;
  const { bright = 0.6, sustain = 3, pick = 0.17, body = 1, rel = 18 } = o, key = `st${m}|${dur}|${vel}|${bright}|${sustain}|${pick}|${Math.floor(human() * 3)}`;
  return made(key, () => {
    const f = hz(m), s = 0.5 * (1 - bright) + 0.04, per = SR / f - s, L = Math.floor(per - 0.2), frac = per - L, ap = (1 - frac) / (1 + frac), line = new Float32Array(L), ex = new SVF(700 + 7500 * bright * vel, 0.6);
    const raw = Float32Array.from({ length: L }, () => ex.run(noise())), P = Math.max(1, Math.round(L * pick)); let mean = 0;
    for (let i = 0; i < L; i++) { line[i] = raw[i] - 0.9 * raw[(i - P + L) % L]; mean += line[i] / L; }
    for (let i = 0; i < L; i++) line[i] -= mean;
    const g = Math.pow(0.001, 1 / (f * sustain * Math.pow(2, (52 - m) / 26)));
    let p = 0, z = 0, ax = 0, ay = 0; const b1 = new SVF(105, 2.2), b2 = new SVF(215, 2.6), b3 = new SVF(430, 1.5);
    return mono(dur + 0.3, (t) => {
      const x = line[p], lp = (1 - s) * x + s * z; z = x; const y = ap * lp + ax - ap * ay; ax = lp; ay = y; line[p] = y * g; p = (p + 1) % L;
      b1.run(x); b2.run(x); b3.run(x);
      return (x + body * (0.9 * b1.bp + 0.7 * b2.bp + 0.35 * b3.bp)) * vel * (t > dur ? Math.exp(-(t - dur) * rel) : 1) * Math.min(1, t / 0.001);
    });
  });
}
const NYLON = { bright: 0.62, sustain: 3.6, pick: 0.21 }, STEEL = { bright: 0.86, sustain: 4.5, pick: 0.13 }, MUTED = { bright: 0.45, sustain: 0.55, pick: 0.1 }, EBASS = { bright: 0.36, sustain: 5, pick: 0.24, body: 0.4, rel: 30 }, UPRIGHT = { bright: 0.18, sustain: 2.2, pick: 0.3, body: 0.8, rel: 22 };
// 弦乐组：一群人各拉各的，音准、揉弦都略有不同；short = 短促的跳弓
function strings(m, dur, vel, { short = false, attack = 0.45, bright = 1, players = 7 } = {}) {
  dur = Math.round(dur * 50) / 50;
  return made(`vn${m}|${dur}|${vel.toFixed(1)}|${short}|${bright}|${attack}`, () => {
    const f = hz(m), rel = short ? 0.16 : 0.7, b = buf(dur + rel), n = b[0].length, r = rng(m * 7 + 3);
    for (let k = 0; k < players; k++) {
      const o = new Saw(r()), det = (r() - 0.5) * 0.17, vr = 4.7 + r() * 1.3, vp = r() * TAU, late = r() * (short ? 0.006 : 0.05), pan = (k / (players - 1)) * 1.5 - 0.75, gl = Math.cos(((pan + 1) * Math.PI) / 4), gr = Math.sin(((pan + 1) * Math.PI) / 4);
      let fr = f, drift = 0;
      for (let i = 0; i < n; i++) {
        const t = i / SR - late;
        if (i % 32 === 0) { drift += (r() - 0.5) * 0.006 - drift * 0.004; fr = f * Math.pow(2, (det + drift + 0.13 * Math.min(1, Math.max(0, t - 0.25) / 0.6) * Math.sin(TAU * vr * t + vp)) / 12); }
        const v = t < 0 ? 0 : o.run(fr); b[0][i] += v * gl; b[1][i] += v * gr;
      }
    }
    const A = short ? 0.012 : attack;
    for (let c = 0; c < 2; c++) {
      const lp = new SVF(1000, 0.6), lp2 = new SVF(5200, 0.6), hp = new SVF(Math.max(90, f * 0.7), 0.7), bow = new SVF(3200, 0.7), res = new SVF(480, 1.2);
      for (let i = 0; i < n; i++) {
        const t = i / SR, e = Math.min(1, t / A), env = (short ? e * Math.exp(-t * 7) : e * e * (3 - 2 * e)) * (t > dur ? Math.max(0, 1 - (t - dur) / rel) ** 2 : 1);
        if (i % 32 === 0) lp.set((700 + f * 1.6) * bright * (0.55 + 0.75 * env * vel + (short ? 0.9 * Math.exp(-t * 18) : 0)), 0.65);
        const x = lp2.run(lp.run(b[c][i])); hp.run(x); res.run(x); bow.run(noise());
        b[c][i] = (hp.hp + 0.35 * res.bp + bow.bp * 0.05 * bright) * env * vel * 0.22;
      }
    }
    return b;
  });
}
// 模拟合成器：几个走音的锯齿波过低通。pluck 时滤波器快速关上，pad 时慢慢呼吸
function synth(m, dur, vel, { cut = 1200, env = 0, decay = 8, attack = 0.004, rel = 0.25, voices = 5, spread = 0.13, amp = 0, q = 0.8 } = {}) {
  dur = Math.round(dur * 50) / 50; cut = Math.round(cut / 50) * 50;
  return made(`sy${m}|${dur}|${vel.toFixed(1)}|${cut}|${env}|${decay}|${attack}|${voices}|${amp}`, () => {
    const f = hz(m), b = buf(dur + rel), n = b[0].length, r = rng(m * 11 + 1), os = Array.from({ length: voices }, (_, k) => { const x = voices > 1 ? (k / (voices - 1)) * 2 - 1 : 0, pan = (k % 2 ? 1 : -1) * Math.abs(x) * 0.85; return [new Saw(r()), f * Math.pow(2, (x * spread + (r() - 0.5) * 0.02) / 12), Math.cos(((pan + 1) * Math.PI) / 4), Math.sin(((pan + 1) * Math.PI) / 4)]; });
    const F = [0, 1].map(() => [new SVF(cut, q), new SVF(cut, 0.6)]), ph = r() * TAU;
    for (let i = 0; i < n; i++) {
      const t = i / SR; let L = 0, R = 0; for (const o of os) { const v = o[0].run(o[1]); L += v * o[2]; R += v * o[3]; }
      if (i % 16 === 0) { const c = (cut + env * vel * Math.exp(-t * decay)) * (attack > 0.1 ? 1 + 0.25 * Math.sin(t * 1.1 + ph) : 1); for (const p of F) { p[0].set(c, q); p[1].set(c * 1.3, 0.6); } }
      const e = Math.min(1, t / attack) * Math.exp(-t * amp) * (t > dur ? Math.max(0, 1 - (t - dur) / rel) ** 2 : 1) * vel * 0.25;
      b[0][i] = F[0][1].run(F[0][0].run(L)) * e; b[1][i] = F[1][1].run(F[1][0].run(R)) * e;
    }
    return b;
  });
}
// 敲击类：钟琴、马林巴、玻璃钟。每组是 [频率倍数, 音量, 衰减]
const BARS = { bell: [[1, 1, 2.2], [2.76, 0.42, 4], [5.4, 0.2, 8], [8.9, 0.07, 14]], marimba: [[1, 1, 5.5], [3.93, 0.28, 13], [9.4, 0.08, 30]], glass: [[1, 1, 1.6], [2.0, 0.3, 2.2], [3.01, 0.22, 3.5], [4.2, 0.1, 6], [6.8, 0.05, 9]] };
const mallet = (m, vel, kind) => made(`ml${m}|${vel.toFixed(1)}|${kind}`, () => { const f = hz(m), P = BARS[kind], soft = kind === "marimba" ? 0.002 : 0.0012; return mono(Math.min(3.2, 7 / P[0][2]), (t) => { let v = 0; for (const [k, a, d] of P) if (f * k < 15000) v += a * (k > 1 ? vel : 1) * Math.exp(-t * d * (0.6 + f / 1500)) * Math.sin(TAU * f * k * t); return v * vel * 0.5 * Math.min(1, t / soft); }); });
// 合成贝斯：正弦打底，锯齿波给小音箱也能听见的泛音
const synthBass = (m, dur, vel, cut = 500) => made(`sb${m}|${dur.toFixed(2)}|${vel.toFixed(1)}|${cut}`, () => { const f = hz(m), a = new Saw(0), b = new Saw(0.3), F = new SVF(400, 0.9), F2 = new SVF(400, 0.6); return mono(dur + 0.06, (t, i) => { if (i % 16 === 0) { const c = cut * (0.6 + 2.2 * vel * Math.exp(-t * 11)); F.set(c, 0.9); F2.set(c * 1.5, 0.6); } const x = F2.run(F.run(a.run(f * 1.002) + b.run(f * 0.998))); return Math.tanh(0.75 * Math.sin(TAU * f * t) + 0.45 * x) * vel * Math.min(1, t / 0.004) * (t > dur ? Math.max(0, 1 - (t - dur) / 0.06) : 1); }); });
// 铜管：滤波随音量张开，渐强时越来越亮
const brass = (m, dur, vel) => synth(m, dur, vel, { cut: 500 + hz(m) * 1.5, env: 700, decay: 1.2, attack: 0.09, rel: 0.4, voices: 4, spread: 0.09 });

// ================= 鼓 =================
let hitNo = 0;
const drum = (key, fn) => { const k = hitNo++ % 4; return made(`${key}|${k}`, () => fn(1 + (k - 1.5) * 0.012)); }; // 每种鼓轮流用 4 个略不同的版本，避免机关枪感
const KICKS = { house: [47, 150, 34, 5.8, 1.6, 0.5], pop: [52, 110, 30, 8.5, 1.4, 0.55], soft: [50, 45, 22, 9, 1.05, 0.12], dusty: [56, 85, 26, 10, 2, 0.25] };
const kick = (kind) => drum("k" + kind, (v) => { const [f, sweep, sp, d, drive, click] = KICKS[kind], lp = new SVF(kind === "dusty" ? 2200 : 6000, 0.7), c = new SVF(3200, 0.8); let ph = 0; return mono(0.6, (t) => { ph += (TAU * v * (f + sweep * Math.exp(-t * sp) + 260 * Math.exp(-t * 190) * click)) / SR; c.run(noise()); return lp.run(Math.tanh(drive * Math.sin(ph) * Math.exp(-t * d)) + c.bp * click * Math.exp(-t * 260)); }); });
const SNARES = { pop: [196, 15, 12, 0.75, 7500], tight: [215, 22, 20, 0.6, 9000], dusty: [178, 17, 15, 0.7, 4200], brush: [190, 40, 11, 0.15, 5200] };
const snare = (kind) => drum("s" + kind, (v) => { const [f, dt, dn, tone, top] = SNARES[kind], bp = new SVF(kind === "brush" ? 2600 : 3400, 0.45), hp = new SVF(500, 0.7), lp = new SVF(top, 0.7); return mono(0.45, (t) => { const n = noise(); bp.run(n); hp.run(bp.bp * 0.8 + n * 0.25); const body = tone * (Math.sin(TAU * v * f * (t + 0.0035 * (1 - Math.exp(-t * 90)))) + 0.55 * Math.sin(TAU * v * f * 1.66 * t)) * Math.exp(-t * dt); return Math.tanh(1.3 * (body + lp.run(hp.hp) * 1.1 * Math.exp(-t * dn) * Math.min(1, t / (kind === "brush" ? 0.02 : 0.0008)))); }); });
const clap = () => drum("clap", () => { const b = buf(0.4), offs = [0, 0.011, 0.021, 0.031].map((x) => x + rnd() * 0.003); for (let c = 0; c < 2; c++) { const bp = new SVF(1250, 1.1), bp2 = new SVF(2600, 0.7); for (let i = 0; i < b[0].length; i++) { const t = i / SR; let e = 0; offs.forEach((o, k) => { if (t >= o) e = Math.max(e, Math.exp(-(t - o) * (k === 3 ? 17 : 190)) * (k === 3 ? 0.8 : 1)); }); const n = noise(); bp.run(n); bp2.run(n); b[c][i] = (bp.bp + 0.5 * bp2.bp) * e; } } return b; });
// 镲片：6 个互不成比例的方波 = 金属声
const metal = (key, len, d, hpf, mix, atk = 0.0006) => drum(key, (v) => { const F = [205.3, 304.4, 369.6, 522.7, 540, 800].map((f) => f * 1.52 * v), b = buf(len), ps = F.map(() => rnd()); for (let c = 0; c < 2; c++) { const hp = new SVF(hpf, 0.8), lp = new SVF(13500, 0.6), ph = ps.map((p) => (p + c * 0.31) % 1); for (let i = 0; i < b[0].length; i++) { const t = i / SR; let x = 0; for (let k = 0; k < 6; k++) { ph[k] = (ph[k] + F[k] / SR) % 1; x += ph[k] < 0.5 ? 0.17 : -0.17; } hp.run(x * (1 - mix) + noise() * mix * 0.6); b[c][i] = lp.run(hp.hp) * (0.75 * Math.exp(-t * d) + 0.25 * Math.exp(-t * d * 0.4)) * Math.min(1, t / atk); } } return b; });
const hat = () => metal("hc", 0.09, 62, 7600, 0.55), openHat = () => metal("ho", 0.38, 11, 6800, 0.5), ride = () => metal("rd", 1.1, 4.5, 5200, 0.25), crash = () => metal("cr", 3, 1.9, 3600, 0.75, 0.002);
const shaker = () => drum("sh", () => { const bp = new SVF(6800, 0.9); return mono(0.13, (t) => { bp.run(noise()); return bp.bp * Math.min(1, t / 0.022) * Math.exp(-Math.max(0, t - 0.022) * 42); }); });
const rim = () => drum("rim", (v) => { const n = new SVF(2200, 1.2); return mono(0.12, (t) => { n.run(noise()); return (Math.sin(TAU * 1720 * v * t) * 0.5 + Math.sin(TAU * 470 * v * t) * 0.6) * Math.exp(-t * 60) + n.bp * 0.4 * Math.exp(-t * 140); }); });
const taiko = (f) => drum("tk" + f, (v) => { const n = new SVF(900, 0.8); let ph = 0; return mono(1.6, (t) => { ph += (TAU * v * f * (1 + 0.55 * Math.exp(-t * 26))) / SR; return Math.tanh(1.5 * (Math.sin(ph) * Math.exp(-t * 4) + 0.35 * Math.sin(ph * 1.58) * Math.exp(-t * 9) + n.run(noise()) * 0.8 * Math.exp(-t * 32))); }); });

// ================= 和声 =================
const NOTE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const QUAL = { "": [0, 4, 7], m: [0, 3, 7], 7: [0, 4, 7, 10], maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10], sus2: [0, 2, 7], sus4: [0, 5, 7], add9: [0, 4, 7, 2], madd9: [0, 3, 7, 2], 6: [0, 4, 7, 9], m6: [0, 3, 7, 9], 9: [0, 4, 7, 10, 2], maj9: [0, 4, 7, 11, 2], m9: [0, 3, 7, 10, 2], dim: [0, 3, 6], m7b5: [0, 3, 6, 10] };
const pcOf = (s) => (NOTE[s[0]] + (s[1] === "#" ? 1 : s[1] === "b" ? 11 : 0)) % 12;
function parse(name) {
  const m = /^([A-G][#b]?)([^/]*)(?:\/([A-G][#b]?))?$/.exec(name), q = m && QUAL[m[2]];
  if (!q) die(`看不懂的和弦：${name}。支持的写法：C、Cm、C7、Cmaj7、Cm7、Csus2、Csus4、Cadd9、C6、C9、Cmaj9、Cm9、Cdim、C/E`);
  const root = pcOf(m[1]); return { name, root, q: m[2], bass: m[3] ? pcOf(m[3]) : root, pcs: q.map((x) => (x + root) % 12) };
}
const PROG = cfg.progression.map(parse), END = parse(cfg.endChord || cfg.progression[0]);
// 猜调：哪个大调音阶装得下最多和弦音，首尾和弦加权
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const KEY = [...Array(12).keys()].map((k) => ({ k, v: [...PROG, END].reduce((s, c) => s + c.pcs.filter((p) => MAJOR.includes((p - k + 12) % 12)).length, 0) + (PROG[0].root === k ? 0.6 : 0) + (END.root === k ? 0.5 : 0) + (PROG[0].root === (k + 9) % 12 ? 0.55 : 0) })).sort((a, b) => b.v - a.v)[0].k;
const inKey = (p) => MAJOR.includes((((p - KEY) % 12) + 12) % 12);
const PENTA = [0, 2, 4, 7, 9].map((x) => (x + KEY) % 12);
// 只写了三和弦时，按曲风自动加上色彩音（七音、九音），听起来不那么“课本”
for (const c of new Set([...PROG, END])) if (c.q === "" || c.q === "m") {
  const add = (iv) => { const p = (c.root + iv) % 12; if (inKey(p) && !c.pcs.includes(p)) c.pcs.push(p); };
  if (G === "lofi") { add(c.q ? 10 : 11); add(2); } else if (G !== "cinematic") add(2);
}
// 排列和弦音：离上一个和弦最近的摆法，声部才会平滑
function voice(c, prev, lo, hi, count) {
  const ps = c.pcs.length > count ? c.pcs.filter((p) => count >= 4 || p !== (c.root + 7) % 12).slice(0, count) : c.pcs, opts = [];
  for (let base = lo; base < lo + 12; base++) {
    const v = []; for (let n = base; n <= hi && v.length < count; n++) if (ps.includes(n % 12) && (!v.length || n - v[v.length - 1] > 1)) v.push(n);
    if (v.length < Math.min(3, count) || !ps.slice(0, 2).every((p) => v.some((n) => n % 12 === p))) continue;
    const mid = v.reduce((a, b) => a + b, 0) / v.length; let cost = Math.abs(mid - (lo + hi) / 2) * 0.5;
    if (prev) cost += v.reduce((s, n) => s + Math.min(...prev.map((p) => Math.abs(p - n))), 0);
    for (let i = 1; i < v.length; i++) { const d = v[i] - v[i - 1]; if (d < 2) cost += 6; else if (d < 3) cost += i === 1 ? 4 : 1; } // 音挤在一起会糊
    opts.push({ v, cost });
  }
  return opts.sort((a, b) => a.cost - b.cost)[0]?.v || c.pcs.map((p) => 60 + p);
}
const low = (pc, from) => from + ((((pc - from) % 12) + 12) % 12);

const barStart = (n) => ORIGIN + n * BAR, anchorBar = Math.round((ANCHOR - ORIGIN) / BAR);
const outro = sections.find((s) => s.style === "outro");
let endBar = outro ? Math.ceil((outro.from - ORIGIN) / BAR - 0.01) + 1 : Infinity;
if (outro && DUR - barStart(endBar) < Math.max(2.4, BAR)) endBar--; // 剩下的时间太短，直接落在结尾和弦上
const bars = []; let pv = null, pg = null;
for (let n = 0; barStart(n) < DUR - 0.05; n++) {
  const idx = (((n - anchorBar) % PROG.length) + PROG.length) % PROG.length, c = n >= endBar ? END : PROG[idx];
  pv = voice(c, pv, 53, 74, 4); pg = voice(c, pg, 50, 72, 5);
  bars.push({ n, c, v: pv, g: pg, bass: low(c.bass, 28), k: (((n - anchorBar) % 4) + 4) % 4 });
}

// ================= 旋律 =================
// 写几百个 4 小节乐句（动机 → 重复 → 变化 → 收束），按好听的旋律的共同特点打分，选最好的
const CELLS = { busy: [[[0, 3], [3, 3], [6, 2], [8, 6]], [[0, 2], [2, 2], [4, 4], [8, 6]], [[0, 3], [3, 3], [6, 4], [10, 2], [12, 4]], [[2, 2], [4, 2], [6, 2], [8, 6]]], calm: [[[0, 6], [6, 2], [8, 8]], [[0, 4], [4, 4], [8, 8]], [[4, 4], [8, 4], [12, 4]], [[0, 6], [6, 6], [12, 4]], [[2, 2], [4, 4], [8, 8]]], end: [[[0, 4], [4, 12]], [[0, 12]], [[0, 6], [6, 10]]] };
const LO = G === "lofi" || G === "cinematic" ? 62 : 67, HI = LO + 16;
const near = (m, ok) => { for (let d = 0; d < 7; d++) for (const s of [m - d, m + d]) if (ok(((s % 12) + 12) % 12)) return s; return m; };
function melodyBar(mo, k, c, answer) {
  const cell = (answer ? mo.cells2 : mo.cells)[k], shape = (answer ? mo.shape2 : mo.shape)[k]; return cell.map(([s, l], i) => { const raw = clamp(mo.start + shape[i], LO, HI); return { s, l, m: near(raw, s % 8 === 0 || l >= 6 ? (p) => c.pcs.slice(0, 3).includes(p) : (p) => PENTA.includes(p)) }; });
}
const MOTIF = (() => {
  const r = rng(cfg.seed * 97 + 13 + GENRES.indexOf(G) * 1009), pick = (a) => a[Math.floor(r() * a.length)], pool = ["tech", "uplift", "acoustic"].includes(G) ? CELLS.busy : CELLS.calm; let best = null;
  const walk = (n, from) => { let x = from; return Array.from({ length: n }, () => { const y = x; x += pick([-4, -2, -2, -2, 2, 2, 2, 4, 5]); return y; }); };
  for (let i = 0; i < 400; i++) {
    const a = pick(pool), b = pick(pool), e = pick(CELLS.end), sa = walk(a.length, 0), up = pick([-2, 2, 3, 5]);
    const mo = { start: LO + 5 + Math.floor(r() * 5), cells: [a, b, a, e], shape: [sa, walk(b.length, pick([0, 2, -2])), sa.map((x, j) => (j < 2 ? x : x + up)), walk(e.length, pick([0, 2]))] };
    const seq = []; for (let k = 0; k < 4; k++) seq.push(...melodyBar(mo, k, PROG[k % PROG.length]));
    const ms = seq.map((x) => x.m), top = Math.max(...ms), bot = Math.min(...ms); let s = 0;
    for (let j = 1; j < ms.length; j++) { const d = Math.abs(ms[j] - ms[j - 1]); s += d === 0 ? -0.5 : d <= 2 ? 1 : d <= 4 ? 0.7 : d <= 7 ? 0 : -3; if (j > 1 && ms[j] === ms[j - 1] && ms[j] === ms[j - 2]) s -= 3; if (j > 1 && Math.abs(ms[j - 1] - ms[j - 2]) > 4 && Math.sign(ms[j] - ms[j - 1]) === -Math.sign(ms[j - 1] - ms[j - 2])) s += 0.8; }
    s /= ms.length; s -= ms.filter((x) => x === top).length > 2 ? 0.4 : 0; s -= top > HI || bot < LO ? 2 : 0; s -= Math.abs(top - bot - 9) * 0.06; s += new Set(ms).size >= 5 ? 0.3 : -0.3; if (ms[ms.length - 1] % 12 === PROG[3 % PROG.length].root) s += 0.15;
    if (!best || s > best.s) best = { s, ...mo };
  }
  // 第二遍不原样重复：第 2 小节换一个走向，最后一小节落到主音，像“问”和“答”
  best.cells2 = best.cells.slice(); best.shape2 = best.shape.slice();
  best.cells2[1] = pick(pool); best.shape2[1] = walk(best.cells2[1].length, 3); best.cells2[3] = CELLS.end[0]; best.shape2[3] = [0, -2];
  return best;
})();

// ================= 编曲 =================
const SWING = { lofi: 0.3, acoustic: 0.08 }[G] || 0, LOOSE = { lofi: 0.011, warm: 0.012, acoustic: 0.008, cinematic: 0.006, uplift: 0.005, tech: 0.002 }[G];
const jit = () => (human() - 0.5) * 2 * LOOSE, vv = (v) => clamp(v * (0.9 + 0.2 * human()), 0.1, 1);
const kicks = [];
const K = (t, kind, g = 1) => { put("kick", kick(kind), t, g); if (g > 0.5) kicks.push(t); };
const chordOn = (tr, fn, t, notes, dur, vel, gap = 0) => notes.forEach((m, i) => put(tr, fn(m, dur, vv(vel)), t + i * gap + Math.abs(jit()) * 0.5, 1, ((i / Math.max(1, notes.length - 1)) * 2 - 1) * 0.25));
const has = (str, s) => str[s] !== "." && str[s] !== undefined; // 节奏型：16 格，x 重 o 轻
const lev = (str, s) => (str[s] === "x" ? 1 : 0.55);
const leadOf = { tech: (m, d, v) => synth(m, Math.min(d, 0.5), v, { cut: 900, env: 4200, decay: 7, voices: 5, amp: 2.2, rel: 0.3 }), uplift: (m, d, v) => mallet(m + 12, v, "bell"), warm: (m, d, v) => piano(m, d + 0.6, v, true), acoustic: (m, d, v) => mallet(m, v, "marimba"), cinematic: (m, d, v) => piano(m, d + 0.8, v, false), lofi: (m, d, v) => epiano(m + 12, d, v * 0.7) }[G];
const leadIn = { tech: "groove2 drop", uplift: "groove2 drop calm", warm: "groove calm2 drop", acoustic: "groove2 drop calm2", cinematic: "intro2 groove calm drop", lofi: "groove2 drop calm" }[G].split(" ");

for (const { n, c, v, g, bass, k } of bars) {
  const t0 = barStart(n), start = Math.max(t0, 0), end = Math.min(t0 + BAR, DUR), sec = sectionAt(start + Math.min(0.3, BAR / 4)); if (!sec) continue;
  const st = sec.style, age = Math.max(0, Math.round((start - sec.from) / BAR)), late = age >= 2 || (sec.to - sec.from) / BAR < 3.5; // late：段落后半，多加一层
  const lastBar = sec.to - end < BAR * 0.5, fifth = low((c.root + 7) % 12, bass + 1);
  if (n > endBar) continue;
  if (n === endBar) { // 结尾：一个完整的长和弦，自然消失
    const left = DUR - start, L = left - 0.3, t = start;
    if (G === "tech") chordOn("pad", (m, d, x) => synth(m, d, x, { cut: 1300, attack: 0.02, rel: 1 }), t, v, L, 0.8);
    if (G === "tech" || G === "lofi") chordOn("keys", G === "lofi" ? epiano : (m, d, x) => synth(m, 0.6, x, { cut: 700, env: 3200, decay: 6, amp: 3 }), t, v, L, 0.7, 0.02);
    if (["uplift", "warm", "cinematic"].includes(G)) { chordOn("keys", (m, d, x) => piano(m, d, x, G === "warm"), t, [bass + 12, fifth + 12, ...v], L, 0.65, G === "warm" ? 0.07 : 0.015); chordOn("pad", (m, d, x) => strings(m, d, x, { attack: 0.5 }), t, v, L * 0.8, 0.7); }
    if (G === "acoustic") chordOn("guitar", (m, d, x) => string(m, d, x, STEEL), t, [bass + 12, ...g], L, 0.75, 0.028);
    put("bass", G === "tech" ? synthBass(bass + (bass < 33 ? 12 : 0), Math.min(L, 2.2), 0.7, 260) : G === "cinematic" ? strings(bass + 12, L * 0.8, 0.8, { attack: 0.2, bright: 0.7 }) : string(bass + (bass < 31 ? 12 : 0), Math.min(L, 3), 0.8, G === "lofi" || G === "warm" ? UPRIGHT : EBASS), t);
    if (!cfg.voiceover) put("lead", leadOf(near(76, (p) => p === c.root), Math.min(L, 3), 0.6), t + BEAT);
    continue;
  }

  // ---- 长音铺底 ----
  const padLen = end - start;
  if (G === "tech") chordOn("pad", (m, d, x) => synth(m, d, x, { cut: { intro: 700, groove: 850, break: 1100, drop: 1500, calm: 650, outro: 800 }[st], attack: n && age ? 0.12 : 0.6, rel: 0.6, spread: 0.16 }), start, v, padLen, st === "drop" ? 0.8 : 0.7);
  if (G === "uplift" && st !== "intro") chordOn("pad", (m, d, x) => strings(m, d, x, { attack: 0.3 }), start, st === "drop" ? [...v, v[v.length - 1] + 12 - (v[v.length - 1] + 12 > 84 ? 12 : 0)] : v, padLen, { groove: 0.5, break: 0.7, drop: 0.85, calm: 0.55, outro: 0.5 }[st]);
  if (G === "warm" && !(st === "intro" && age < 1)) chordOn("pad", (m, d, x) => strings(m, d, x, { attack: 0.7, bright: 0.75 }), start, v, padLen, { intro: 0.4, calm: 0.55, groove: 0.7, break: 0.7, drop: 0.9, outro: 0.5 }[st]);
  if (G === "acoustic" && (st === "drop" || st === "break" || (st === "calm" && late))) chordOn("pad", (m, d, x) => strings(m, d, x, { attack: 0.5, bright: 0.8 }), start, v, padLen, 0.5);
  if (G === "cinematic") { chordOn("pad", (m, d, x) => strings(m, d, x, { attack: 0.5, bright: st === "drop" ? 1.15 : 0.8 }), start, v, padLen, { intro: 0.4, groove: 0.55, break: 0.75, drop: 1, calm: 0.5, outro: 0.5 }[st]); if (st === "drop") chordOn("brass", brass, start, [bass + 24, fifth + 24, near(bass + 36, (p) => p === c.pcs[1])], padLen * 0.92, 0.8); }

  // ---- 分解和弦、节奏和弦、贝斯、鼓：逐格 ----
  const arpUp = [0, 1, 2, 3, 2, 1, 2, 3];
  for (let s = 0; s < 16; s++) {
    const t = t0 + (s + (s % 2) * SWING) * STEP; if (t < -0.001 || t >= DUR - 0.05) continue;
    const here = sectionAt(t); if (!here || here.style !== st) continue;
    const full = st === "groove" || st === "drop", e8 = s % 2 === 0, fill = full && lastBar && s >= 12, B = (str, m, d, f, vel = 0.85) => { if (has(str, s)) put("bass", f(m, d, vv(vel * (0.7 + 0.3 * lev(str, s)))), t + jit() * 0.5); };
    const bl = bass < 31 ? bass + 12 : bass;
    if (G === "tech") {
      const cho = st === "drop" ? "x..x..x...x..x.." : st === "groove" ? "x..x..x........." : st === "calm" ? "x.....x........." : "................";
      if (has(cho, s)) chordOn("keys", (m, d, x) => synth(m, d, x, { cut: st === "drop" ? 900 : 550, env: st === "drop" ? 3800 : 2000, decay: 9, voices: 7, amp: 3.5 }), t, v, STEP * 2.2, 0.8);
      if (st !== "outro" && !(st === "intro" && age < 1 && s < 8) && (st === "drop" || e8)) put("arp", synth(v[(st === "drop" ? [0, 2, 1, 3, 2, 0, 3, 1][s % 8] : arpUp[(s / 2) % 8]) % v.length] + 12, STEP * 1.2, vv(s % 4 ? 0.55 : 0.8), { cut: { intro: 500, break: 600 + age * 500 }[st] || 800, env: 2600, decay: 16, voices: 3, amp: 7 }), t, 1, s % 4 < 2 ? -0.45 : 0.45);
      B({ groove: "x.....x...x.....", drop: "x..x..x.x..x..x.", calm: "x.........x.....", break: "x...............", outro: "x..............." }[st] || "", bl + (st === "drop" && s === 14 ? 12 : 0), st === "break" || st === "outro" ? BAR * 0.8 : STEP * 1.9, synthBass);
      if (full && s % 4 === 0 && !(fill && s === 12)) K(t, "house"); else if (st === "calm" && s % 8 === 0) K(t, "soft", 0.7);
      if (full && (s === 4 || s === 12) && (st === "drop" || late)) { put("snare", clap(), t, 1); put("snare", snare("tight"), t, 0.45); }
      if (full && s % 4 === 2) put("hats", openHat(), t, st === "drop" ? 0.7 : 0.45, 0.15);
      if (st === "drop" || (st === "groove" && late)) put("hats", hat(), t + jit(), vv([0.75, 0.3, 0.5, 0.38][s % 4]), -0.2);
      if (st === "calm" && e8) put("hats", shaker(), t, vv(s % 4 ? 0.7 : 0.35), 0.3);
    } else if (G === "uplift") {
      if (e8 && st !== "outro") put("guitar", string(g[[0, 2, 1, 3, 2, 4, 1, 3][s / 2] % g.length] + (st === "drop" ? 12 : 0), STEP * 1.8, vv(s % 4 ? 0.55 : 0.75), MUTED), t + jit(), st === "intro" ? 0.7 : 1, 0.45);
      const pn = { intro: "x...............", groove: "x...o...x...o...", drop: "x.o.x.o.x.o.x.o.", calm: "x.......o.......", break: "x...............", outro: "x..............." }[st];
      if (has(pn, s)) { const d = { drop: STEP * 1.8, groove: BEAT * 0.95 }[st] || (st === "calm" ? BEAT * 2 : BAR * 0.95); chordOn("keys", (m, dd, x) => piano(m, dd, x, false), t, v, d, 0.6 * lev(pn, s) + 0.12); if (s % 8 === 0) put("keys", piano(bass + 12, d * 1.5, 0.6, false), t, 0.8, -0.2); }
      B({ groove: "x.....o.x.....o.", drop: "x.x.x.x.x.x.x.x.", calm: "x.......o.......", break: "x..............." }[st] || "", bl + (st === "drop" && s === 14 ? 7 : 0), st === "drop" ? STEP * 1.7 : BEAT * 1.7, (m, d, x) => string(m, d, x, EBASS));
      if (full) { const kp = st === "drop" ? "x.....x.x.......".replace(/.$/, k % 2 ? "o" : ".") : "x.......x......."; if (has(kp, s)) K(t, "pop", lev(kp, s)); if (s === 4 || s === 12) { put("snare", clap(), t, late || st === "drop" ? 1 : 0.6); if (st === "drop") put("snare", snare("pop"), t, 0.7); } if (st === "drop" || late) put("hats", shaker(), t + jit(), vv([0.5, 0.28, 0.75, 0.3][s % 4]), 0.35); if (st === "drop" && s % 4 === 2) put("hats", openHat(), t, 0.3, -0.25); }
    } else if (G === "warm") {
      if (e8) { const i = s / 2, notes = [bass + 12, fifth + 12, v[1], v[2], v[3] ?? v[0] + 12, v[2], v[1], v[2]], skip = st === "intro" || st === "calm" ? i % 2 && human() < 0.35 : false; if (!skip) put("keys", piano(notes[i], BEAT * (i ? 1.6 : 3.4), vv(i ? 0.45 + 0.12 * (i % 4 === 0) : 0.62), true), t + jit(), 1, (notes[i] - 60) / 60); }
      B({ calm: late ? "x..............." : "", groove: "x.......o.......", drop: "x.....o.x.....o.", break: "x...............", outro: "x..............." }[st] || "", bl, st === "drop" ? BEAT * 1.4 : BEAT * 1.9, (m, d, x) => string(m, d, x, UPRIGHT), 0.75);
      if (full) { if (s === 0 || (s === 10 && st === "drop") || s === 8) K(t, "soft", s ? 0.6 : 0.8); if (s === 4 || s === 12) put("snare", st === "drop" ? snare("brush") : rim(), t + jit(), 0.7); if (e8 || st === "drop") put("hats", shaker(), t + jit(), vv(s % 4 === 2 ? 0.7 : 0.35), 0.3); }
    } else if (G === "acoustic") {
      if (full) { const p = "x...x.o...o.x.o."; if (has(p, s)) { const up = s % 4 === 2, ns = up ? g.slice(-3).reverse() : s % 8 === 0 ? [bass + 12, ...g] : g; ns.forEach((m, i) => put("guitar", string(m, STEP * 3.4, vv((up ? 0.5 : 0.75) - i * 0.03), STEEL), t + i * (up ? 0.007 : 0.011) + jit() * 0.5, 0.8, st === "drop" ? (s % 8 < 4 ? -0.3 : 0.3) : -0.15)); } }
      else if (st === "break" || st === "outro") { if (s === 0) chordOn("guitar", (m, d, x) => string(m, d, x, STEEL), t, [bass + 12, ...g], BAR * 0.95, 0.65, 0.024); }
      else if (e8) { const m = [bass + 12, g[2], fifth + 12, g[3], bass + 12, g[4] ?? g[1], fifth + 12, g[2]][s / 2]; put("guitar", string(m, BEAT * 1.5, vv(s % 4 ? 0.55 : 0.75), NYLON), t + jit(), 1, s % 4 ? 0.15 : -0.15); if (s === 0) put("guitar", string(g[g.length - 1], BEAT * 2, vv(0.55), NYLON), t + 0.008, 0.9, 0.15); }
      B({ groove: "x.....o.x.......", drop: "x.....o.x...o.o.", calm: late ? "x.......o......." : "" }[st] || "", s === 8 ? low((c.root + 7) % 12, bl - 4) : bl, BEAT * 1.3, (m, d, x) => string(m, d, x, EBASS), 0.75);
      if (full) { if (s === 0 || s === 8 || (st === "drop" && s === 6)) K(t, "soft", s === 6 ? 0.6 : 1); if (s === 4 || s === 12) put("snare", clap(), t + jit(), st === "drop" ? 0.9 : 0.55); if (st === "drop" || late) put("hats", shaker(), t + jit(), vv([0.6, 0.3, 0.75, 0.32][s % 4]), 0.35); }
      else if (st === "calm" && late && e8) put("hats", shaker(), t + jit(), vv(s % 4 ? 0.5 : 0.25), 0.35);
    } else if (G === "cinematic") {
      const os = [bass + 24, bass + 24, fifth + 24, bass + 24, near(bass + 36, (p) => p === c.pcs[1]), bass + 24, fifth + 24, bass + 24][(s / (st === "drop" ? 1 : 2)) % 8 | 0];
      if ((st === "drop" || (st === "groove" && e8) || (st === "break" && e8)) && st !== "outro") { put("arp", strings(os, STEP * 1.1, clamp((s % 4 ? 0.6 : 0.95) * (st === "break" ? 0.6 + age * 0.15 : 1), 0, 1), { short: true, players: 5 }), t + jit(), 1, -0.2); if (st === "drop" && e8) put("arp", strings(os + 12, STEP * 1.1, 0.7, { short: true, players: 5 }), t + jit(), 0.5, 0.4); }
      if ((st === "intro" || st === "calm") && s % 4 === 0) put("keys", piano([bass + 12, fifth + 12, v[1], v[2]][s / 4], BEAT * 2.6, vv(0.5), false), t + jit(), 1, 0.1);
      if (s === 0 && st !== "intro") put("bass", strings(bass + 12, padLen, 0.85, { attack: 0.12, bright: 0.65 }), start);
      const tk = { groove: "x.....o.o.......", drop: "x..o..x.x..oo.xo", break: age % 2 ? "" : "x..............." }[st] || ""; if (has(tk, s)) put("kick", taiko(s % 8 === 0 ? 52 : 74), t + jit(), 0.9 * lev(tk, s), s % 8 ? 0.35 : -0.05);
      if (st === "drop" && (s === 4 || s === 12)) put("snare", snare("dusty"), t, 0.7); if (st === "drop") put("hats", shaker(), t + jit(), vv(s % 4 ? 0.35 : 0.65), 0.3);
    } else {
      const cp = { intro: "x...............", outro: "x...............", break: "x.........o....." }[st] || (k % 2 ? "x......o........" : "x.........o....."); if (has(cp, s)) chordOn("keys", epiano, t, v, s ? BEAT * 1.3 : BEAT * 2.2, s ? 0.45 : 0.62, 0.012);
      B({ groove: "x.....o...x.....", drop: "x.....o...x..o..", calm: "x.........o.....", break: "x..............." }[st] || "", s === 10 ? low((c.root + 7) % 12, bl - 5) : s === 13 ? bl + 2 - (inKey(bl + 2) ? 0 : 1) : bl, s ? STEP * 2.6 : BEAT * 1.4, (m, d, x) => string(m, d, x, UPRIGHT), 0.9);
      if (full || st === "calm") { const kp = k % 2 ? "x......x..x....." : "x.........x....."; if (has(kp, s)) K(t + 0.004, "dusty", s ? 0.75 : 1); if (s === 4 || s === 12) put("snare", snare(st === "calm" ? "brush" : "dusty"), t + 0.012, 0.85); if (e8 || (st === "drop" && s % 4 === 3)) put("hats", hat(), t + jit(), vv(s % 4 ? 0.4 : 0.65), 0.2); if (st === "drop" && s === 7) put("snare", snare("brush"), t, 0.25); }
      if (st === "intro" && e8 && age >= 1) put("hats", shaker(), t + jit(), vv(0.35), 0.2);
    }
    // 段落最后一拍的过门，把人带到下一段
    if (fill && s !== 12) { if (G === "cinematic") put("kick", taiko([74, 74, 60, 52][s - 12]), t, 0.5 + (s - 12) * 0.15, (s - 14) * 0.3); else if (G !== "warm" && G !== "acoustic") put("snare", snare({ lofi: "dusty", tech: "tight" }[G] || "pop"), t, 0.25 + (s - 12) * 0.14); }
    if (st === "break" && lastBar && ["tech", "uplift"].includes(G) && (s >= 8 || s % 2 === 0)) put("snare", snare("tight"), t, 0.12 + 0.045 * s);
    if (st === "break" && lastBar && G === "cinematic" && e8) put("kick", taiko(74), t, 0.2 + 0.05 * s, s % 4 ? 0.3 : -0.3);
  }

  // ---- 主旋律 ----
  const sings = leadIn.includes(st) || (leadIn.includes(st + "2") && age >= ((sec.to - sec.from) / BAR >= 3.5 ? 2 : 1));
  if (!cfg.voiceover && sings && t0 > -0.01) for (const { s, l, m } of melodyBar(MOTIF, k, c, Math.floor((n - anchorBar) / 4) & 1)) {
    const t = t0 + (s + (s % 2) * SWING) * STEP; if (t >= sec.to - 0.05 || t > DUR - 0.5) continue;
    const vel = vv((st === "drop" ? 0.85 : 0.65) * (s % 8 === 0 ? 1.08 : 0.92)); put("lead", leadOf(m, l * STEP, vel), t + jit());
    if (st === "drop" && G === "cinematic") put("lead", strings(m + 12, l * STEP, 0.8, { attack: 0.09 }), t, 0.8); if (st === "drop" && G === "tech") put("lead", leadOf(m + 12, l * STEP, vel * 0.6), t, 0.5); if (st === "drop" && G === "uplift") put("lead", piano(m, l * STEP, vel, false), t, 0.8);
  }
}
if (G === "lofi") { // 黑胶底噪
  const b = mono(DUR, () => 0), lp = new SVF(3500, 0.6), hp = new SVF(700, 0.7); for (let i = 0; i < N; i++) { if (rnd() < 2.2 / SR) { const a = 0.4 + rnd() * 1.6, d = 8 + rnd() * 30; for (let j = 0; j < 200 && i + j < N; j++) b[0][i + j] += a * Math.exp(-j / d) * noise(); } hp.run(lp.run(b[0][i] + noise() * 0.05)); b[0][i] = b[1][i] = hp.hp; } put("vinyl", b, 0);
}
// ---- 卡点音效（音高跟着当时的和弦走，不会打架）----
const barAt = (t) => bars[clamp(Math.floor((t - ORIGIN) / BAR + 1e-6), 0, bars.length - 1)] || bars[0];
for (const h of cfg.hits) {
  const g = h.gain ?? 1, r = h.type === "riser" ? 0 : barAt(h.t);
  if (h.type === "impact") {
    const f = hz(low(r.c.root, 26)), n = new SVF(700, 0.6), soft = ["warm", "acoustic", "lofi"].includes(G) ? 0.6 : 1; let ph = 0;
    put("fx", tidy(mono(3, (t) => { ph += (TAU * f * (1 + 1.6 * Math.exp(-t * 22))) / SR; if ((t * SR) % 32 < 1) n.set(180 + 3200 * Math.exp(-t * 5), 0.6); return Math.tanh(1.4 * Math.sin(ph) * Math.exp(-t * 2)) * 0.9 + n.run(noise()) * 0.8 * Math.exp(-t * 3.6); })), h.t, g * soft);
  } else if (h.type === "crash") { const b = crash(); put("fx", b, h.t, g * 0.55); const rl = 0.9, rv = buf(rl); for (let i = 0; i < rv[0].length; i++) { const x = (i / rv[0].length) ** 3; for (let ch = 0; ch < 2; ch++) rv[ch][i] = b[ch][rv[0].length - i] * x * 3; } if (h.t > rl) put("fx", tidy(rv), h.t - rl, g * 0.35); // 倒放镲先把人吸过去
  } else if (h.type === "riser") {
    const L = h.to - h.from, b = buf(L), top = low(barAt(h.to).c.root, 57), sw = [new Saw(), new Saw()]; for (let ch = 0; ch < 2; ch++) { const f = new SVF(300, 1.4), f2 = new SVF(600, 0.7); for (let i = 0; i < b[0].length; i++) { const x = i / b[0].length; if (i % 32 === 0) { f.set(250 + 8500 * x * x, 1.4); f2.set(300 + 3500 * x * x, 0.7); } f.run(noise()); b[ch][i] = (f.bp * 0.5 + 0.22 * f2.run(sw[ch].run(hz(top - 12 + 12 * x * x) * (ch ? 1.004 : 0.996)))) * x ** 2.2; } } put("fx", tidy(b), h.from, g * 0.6);
  } else if (h.type === "click") put("ui", made("click", () => { const n = new SVF(3800, 1.5); return mono(0.05, (t) => { n.run(noise()); return n.bp * Math.exp(-t * 420) + 0.5 * Math.sin(TAU * 1500 * t) * Math.exp(-t * 200); }); }), h.t, g * 0.8);
  else if (h.type === "chime") { const a = near(83, (p) => p === r.c.root), e = near(a + 7, (p) => p === (r.c.root + 7) % 12); put("ui", mallet(a, 0.8, "glass"), h.t, g * 0.7, -0.15); put("ui", mallet(e, 0.8, "glass"), h.t + 0.11, g * 0.7, 0.15); }
  else console.warn(`未知的 hit 类型：${h.type}`);
}

// ================= 混音 =================
// ITU-R BS.1770 响度（LUFS，带门限）
function lufs([L, R], from = 0, to = N) {
  const pw = [], W = Math.round(SR * 0.1), acc = [];
  for (const x of [L, R]) { let a1 = 0, a2 = 0, b1 = 0, b2 = 0, s = 0, c = 0, w = 0; for (let i = from; i < to; i++) { const v = x[i] + 1.69065929318241 * a1 - 0.73248077421585 * a2, y = 1.53512485958697 * v - 2.69169618940638 * a1 + 1.19839281085285 * a2; a2 = a1; a1 = v; const u = y + 1.99004745483398 * b1 - 0.99007225036621 * b2, z = u - 2 * b1 + b2; b2 = b1; b1 = u; s += z * z; if (++c === W) { acc[w] = (acc[w] || 0) + s / W; w++; s = c = 0; } } }
  for (let i = 0; i + 4 <= acc.length; i++) pw.push((acc[i] + acc[i + 1] + acc[i + 2] + acc[i + 3]) / 4);
  const mean = (a) => a.reduce((x, y) => x + y, 0) / (a.length || 1), L10 = (x) => -0.691 + 10 * Math.log10(x + 1e-12), g1 = pw.filter((x) => L10(x) > -70), rel = L10(mean(g1)) - 10; return L10(mean(g1.filter((x) => L10(x) > rel)));
}
// 每轨的目标响度（dB，相对）、低切、混响、回声、被底鼓压低多少
const MIX = {
  kick: [-15, 25, 0.03, 0, 0], snare: [-19, 140, 0.16, 0, 0], hats: [-27, 3000, 0.07, 0, 0], bass: [-16, 32, 0, 0, 0.45], keys: [-18, 110, 0.2, 0.05, 0.25], guitar: [-19, 100, 0.17, 0.04, 0.12], pad: [-22, 160, 0.3, 0, 0.35], arp: [-24, 200, 0.24, 0.22, 0.3], lead: [-18, 220, 0.26, 0.2, 0.12], brass: [-22, 110, 0.32, 0, 0.1], fx: [-17, 25, 0.28, 0, 0], ui: [-17, 400, 0.22, 0.1, 0], vinyl: [-41, 400, 0, 0, 0],
};
const TWEAK = { // 各曲风的微调：[响度加减, 混响倍数]
  tech: { pad: [-1, 1], kick: [1, 1] }, uplift: { guitar: [-3, 1], lead: [-2, 1.1], pad: [1, 1] }, warm: { keys: [2, 1.3], pad: [1, 1.2], bass: [-3, 1], kick: [-6, 1], snare: [-7, 1], hats: [-4, 1], lead: [-1, 1.4] },
  acoustic: { guitar: [3, 0.9], kick: [-2, 1], snare: [-3, 1.2], lead: [-1, 1], pad: [-3, 1] }, cinematic: { kick: [1, 5], pad: [2, 1.2], bass: [-2, 1], arp: [4, 1], lead: [1, 1.4], snare: [-5, 2], hats: [-4, 1] }, lofi: { keys: [2, 0.8], snare: [-1, 0.6], kick: [0, 1], hats: [-1, 0.6], lead: [-3, 1.2] },
}[G];
const ROOM = { tech: [1.9, 0.02], uplift: [2.1, 0.022], warm: [2.8, 0.03], acoustic: [1.4, 0.015], cinematic: [3.6, 0.035], lofi: [1.3, 0.015] }[G];
const duck = new Float32Array(N).fill(1); for (const tk of kicks) { const s0 = Math.round(tk * SR); for (let i = 0; i < 0.32 * SR && s0 + i < N; i++) if (s0 + i >= 0) duck[s0 + i] = Math.min(duck[s0 + i], 1 - Math.min(1, i / 96) * Math.exp((-i / SR) * 11)); }
const mix = [new Float32Array(N), new Float32Array(N)], rev = [new Float32Array(N), new Float32Array(N)], echo = [new Float32Array(N), new Float32Array(N)];
for (const [name, tr] of Object.entries(tracks)) {
  const [lv, hpf, rv, ec, dk] = MIX[name], [tl, tr2] = TWEAK[name] || [0, 1], now = lufs(tr); if (!(now > -90)) continue;
  const g = db(lv + tl - now) * (cfg.voiceover && ["keys", "guitar", "arp"].includes(name) ? 0.7 : 1), dA = G === "tech" ? dk * 1.5 : G === "uplift" ? dk : dk * 0.4;
  for (let c = 0; c < 2; c++) { const f = new SVF(hpf, 0.7), x = tr[c]; for (let i = 0; i < N; i++) { f.run(x[i]); const v = f.hp * g * (1 - dA * (1 - duck[i])); mix[c][i] += v; if (rv) rev[c][i] += v * rv * tr2; if (ec) echo[c][i] += v * ec; } }
}
{ // 左右来回的附点八分回声，越来越暗
  const D = Math.round(STEP * 3 * SR), a = new Float32Array(D), b = new Float32Array(D), fa = new SVF(2600, 0.6), fb = new SVF(2600, 0.6); let p = 0;
  for (let i = 0; i < N; i++) { const x = a[p], y = b[p]; a[p] = fa.run((echo[0][i] + echo[1][i]) * 0.6 + y * 0.42); b[p] = fb.run(x * 0.85); p = (p + 1) % D; mix[0][i] += x; mix[1][i] += y; rev[0][i] += x * 0.2; rev[1][i] += y * 0.2; }
}
{ // 混响：8 条互相喂回的延时线（FDN），比旧版的梳状滤波器密得多，没有金属味
  const [rt, pre] = ROOM, len = [1433, 1601, 1867, 2053, 2251, 2399, 2617, 2797].map((x) => Math.round(x * 1.25)), L = len.map((n) => new Float32Array(n + 40)), P = new Int32Array(8), z = new Float32Array(8), o = new Float32Array(8), g = len.map((n) => Math.pow(0.001, n / SR / rt)), PD = Math.round(pre * SR), hp = [new SVF(230, 0.7), new SVF(230, 0.7)], damp = G === "lofi" ? 0.55 : 0.32;
  const dif = [0, 1].map((c) => [223, 367, 557, 701].map((n) => ({ b: new Float32Array(n + c * 17), i: 0 })));
  for (let i = 0; i < N; i++) {
    const inp = [0, 1].map((c) => { hp[c].run(i >= PD ? rev[c][i - PD] : 0); let x = hp[c].hp; for (const a of dif[c]) { const y = a.b[a.i], v = x + y * 0.62; a.b[a.i] = v; a.i = (a.i + 1) % a.b.length; x = y - v * 0.62; } return x; });
    let sum = 0; for (let k = 0; k < 8; k++) { const B = L[k], n = B.length, d = len[k] + 14 * Math.sin((TAU * (0.31 + k * 0.07) * i) / SR + k), q = (P[k] - d + n * 2) % n, a = q | 0, y = B[a] + (B[(a + 1) % n] - B[a]) * (q - a); z[k] += (1 - damp) * (y - z[k]); o[k] = z[k] * g[k]; sum += o[k]; }
    for (let k = 0; k < 8; k++) { L[k][P[k]] = o[k] - sum * 0.25 + inp[k & 1] * 0.5; P[k] = (P[k] + 1) % L[k].length; }
    mix[0][i] += (o[0] - o[2] + o[4] - o[6]) * 0.9; mix[1][i] += (o[1] - o[3] + o[5] - o[7]) * 0.9;
  }
}
// ---- 母带：低频收成单声道、去浑、轻压缩、加一点空气感、限幅 ----
const wob = G === "lofi";
{
  const sideHp = new SVF(130, 0.7), mud = [new SVF(300, 0.8), new SVF(300, 0.8)], air = [new SVF(9000, 0.6), new SVF(9000, 0.6)], top = [new SVF(wob ? 7800 : 18000, 0.6), new SVF(wob ? 7800 : 18000, 0.6)]; let env = 0; const thr = db(-13), at = 1 - Math.exp(-1 / (0.02 * SR)), rl = 1 - Math.exp(-1 / (0.18 * SR));
  const pre = db(-17 - lufs(mix));
  for (let i = 0; i < N; i++) {
    const m = (mix[0][i] + mix[1][i]) * 0.5 * pre; sideHp.run((mix[0][i] - mix[1][i]) * 0.5 * pre); const sd = sideHp.hp, x = [m + sd, m - sd], lv = Math.max(Math.abs(x[0]), Math.abs(x[1])); env += (lv > env ? at : rl) * (lv - env); const gr = env > thr ? Math.pow(thr / env, 0.4) : 1;
    for (let c = 0; c < 2; c++) { let v = x[c] * gr; mud[c].run(v); v -= mud[c].bp * 0.2; air[c].run(v); v += air[c].hp * (wob ? 0 : 0.25); v = top[c].run(v); mix[c][i] = Math.tanh(v * 0.9) / 0.9; }
  }
  if (wob) for (const c of [0, 1]) { const x = mix[c].slice(); for (let i = 0; i < N; i++) { const p = Math.max(0, i - 60 - 34 * Math.sin((TAU * 0.55 * i) / SR) - 5 * Math.sin((TAU * 6.1 * i) / SR)), a = p | 0; mix[c][i] = x[a] + ((x[a + 1] || 0) - x[a]) * (p - a); } } // 磁带的轻微抖动
}
function limit(gain) {
  const ceil = db(-1.6), LA = 240, out = [new Float32Array(N), new Float32Array(N)], need = new Float32Array(N + LA + 1).fill(1), rl = Math.exp(-1 / (0.09 * SR));
  for (let i = 0; i < N; i++) need[i] = Math.min(1, ceil / (Math.max(Math.abs(mix[0][i]), Math.abs(mix[1][i])) * gain + 1e-9));
  const mn = new Float32Array(N), q = []; let h = 0; for (let i = 0; i < N + LA; i++) { while (q.length > h && need[q[q.length - 1]] >= need[i]) q.pop(); q.push(i); if (q[h] < i - LA) h++; if (i >= LA) mn[i - LA] = need[q[h]]; }
  let g = 1, s = 0; const box = new Float32Array(LA).fill(1); let bs = LA; for (let i = 0; i < N; i++) { g = Math.min(mn[i], 1 - (1 - g) * rl); s = i % LA; bs += g - box[s]; box[s] = g; const a = Math.min(bs / LA, need[i]), t = i / SR, f = Math.min(1, t / 0.01) * Math.sin(Math.min(1, (DUR - t) / Math.min(1.8, DUR / 4)) * (Math.PI / 2)); for (let c = 0; c < 2; c++) out[c][i] = mix[c][i] * gain * a * f; }
  return out;
}
let gain = db(cfg.lufs - lufs(mix)), out = limit(gain); for (let i = 0; i < 2; i++) { gain *= db(clamp(cfg.lufs - lufs(out), -3, 3)); out = limit(gain); }

// ================= 写 WAV =================
const data = Buffer.alloc(N * 4);
for (let j = 0; j < N; j++) for (let c = 0; c < 2; c++) data.writeInt16LE(clamp(Math.round(out[c][j] * 32767 + (rnd() - rnd()) * 0.5), -32768, 32767), j * 4 + c * 2);
const hd = Buffer.alloc(44); hd.write("RIFF", 0); hd.writeUInt32LE(36 + data.length, 4); hd.write("WAVEfmt ", 8); hd.writeUInt32LE(16, 16); hd.writeUInt16LE(1, 20); hd.writeUInt16LE(2, 22); hd.writeUInt32LE(SR, 24); hd.writeUInt32LE(SR * 4, 28); hd.writeUInt16LE(4, 32); hd.writeUInt16LE(16, 34); hd.write("data", 36); hd.writeUInt32LE(data.length, 40);
fs.writeFileSync(outPath, Buffer.concat([hd, data]));
const NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
console.log(`完成：${outPath}（${DUR}s，${(60 / BEAT).toFixed(1)} BPM，${G}，${NAMES[KEY]} 大调 / ${NAMES[(KEY + 9) % 12]} 小调，seed ${cfg.seed}${cfg.voiceover ? "，旁白模式" : ""}）`);
console.log(`整体 ${lufs(out).toFixed(1)} LUFS；各段：${sections.map((s) => `${s.style} ${lufs(out, Math.round(Math.max(0, s.from) * SR), Math.min(N, Math.round(s.to * SR))).toFixed(1)}`).join("，")}`);
