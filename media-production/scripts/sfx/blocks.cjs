// 造音效的积木。每块都返回「时间(秒) → 振幅」的函数，用 add / at / g 拼起来就是一个音效。教程见 references/sfx.md
const SR = 48000, TAU = Math.PI * 2;
let sd = 1, K = 1;
const reset = (seed, k = 1) => { sd = (seed * 7919 + 13) % 2147483647; K = k; for (let i = 0; i < 9; i++) rn(); };
const rn = () => ((sd = (sd * 48271) % 2147483647) / 1073741823.5 - 1);         // 白噪声 -1..1
const u = () => (rn() + 1) / 2, rr = (a, b) => a + (b - a) * u(), pick = (l) => l[Math.floor(u() * .9999 * l.length)];
const ex = (t, a, d) => t < 0 ? 0 : Math.min(1, t / a) * Math.exp(-t / (d * K));   // 包络：a 秒起音，d 秒衰减
const hump = (t, D, p = 2, c = 1) => t < 0 || t > D ? 0 : Math.sin(Math.PI * (t / D) ** c) ** p; // 由弱到强再到弱；c<1 高点靠前
// 滤波器：mode b 带通 / l 低通 / h 高通。Q 越大越像有音高
const svf = (Q = 1) => { let a = 0, b = 0, pf = -1, g, a1; const k = 1 / Q; return (x, f, mode = "b") => { if (f !== pf) { pf = f; g = Math.tan(Math.PI * Math.min(Math.max(f, 10), 20000) / SR); a1 = 1 / (1 + g * (g + k)); } const v3 = x - b, v1 = a1 * (a + g * v3), v2 = b + g * v1; a = 2 * v1 - a; b = 2 * v2 - b; return mode === "l" ? v2 : mode === "h" ? x - k * v1 - v2 : v1 * k; }; };
const add = (...f) => (t) => { let s = 0; for (const h of f) s += h(t); return s; };
const at = (dt, f) => (t) => t < dt ? 0 : f(t - dt);                               // 推迟 dt 秒
const g = (a, f) => (t) => a * f(t);                                              // 改音量
const drive = (a, f) => (t) => Math.tanh(a * f(t));                               // 失真，变硬变脏
const lp = (f, h, Q = .8) => { const s = svf(Q); return (t) => s(h(t), typeof f === "function" ? f(t) : f, "l"); };
const hp = (f, h, Q = .8) => { const s = svf(Q); return (t) => s(h(t), f, "h"); };
const bp = (f, h, Q = 1) => { const s = svf(Q); return (t) => s(h(t), typeof f === "function" ? f(t) : f); };
// 噪声：一直响。f 可以是数字或「时间→频率」
const nz = (f, Q = 1, mode = "b") => { const s = svf(Q); return (t) => s(rn(), typeof f === "function" ? f(t) : f, mode); };
// 噪声一击：摩擦、敲击里的「嚓」
const burst = (f, Q, a, d, mode) => { const n = nz(f, Q, mode); return (t) => t < 0 || t > d * K * 9 + a ? 0 : n(t) * ex(t, a, d); };
// 闷响：频率从 f0 掉到 f1，k 越大掉得越快。鼓、脚步、重击的「身体」
const thump = (f0, f1, k, d, a = .002) => { let p = 0; return (t) => t < 0 || t > d * K * 9 + a ? 0 : (p += TAU * (f1 + (f0 - f1) * Math.exp(-t * k)) / SR, Math.sin(p) * ex(t, a, d)); };
// 振荡器：w = sin saw sqr tri，f 可以是函数
const osc = (f, w = "sin") => { let p = u(); return (t) => { p = (p + (typeof f === "function" ? f(t) : f) / SR) % 1; return w === "sin" ? Math.sin(TAU * p) : w === "saw" ? 2 * p - 1 : w === "sqr" ? (p < .5 ? .8 : -.8) : 4 * Math.abs(p - .5) - 1; }; };
// 共振体：[频率, 音量, 衰减秒]… 金属、玻璃、木头、陶瓷就差在这张表
const modal = (list, a = .0008) => { const m = list.map((x) => [...x, rn() * 3]), end = Math.max(...list.map((x) => x[2])) * 8; return (t) => { if (t < 0 || t > end * K) return 0; let s = 0; for (const [f, v, d, p] of m) s += v * Math.sin(TAU * f * t + p) * Math.exp(-t / (d * K)); return s * Math.min(1, t / a); }; };
const MAT = { // 材质：相对频率、音量、衰减倍数
  metal: [[1, .7, 1], [1.48, 1, .9], [2.13, .8, .75], [2.76, .7, .6], [3.61, .5, .42], [4.83, .4, .3], [6.4, .3, .18]],
  glass: [[1, 1, 1], [2.32, .6, .6], [4.25, .4, .35], [6.63, .25, .2], [9.38, .15, .1]],
  wood: [[1, 1, 1], [2.57, .5, .5], [4.95, .3, .28], [7.4, .2, .15]],
  bell: [[.5, .4, 1.4], [1, 1, 1], [1.2, .5, .8], [1.5, .4, .6], [2, .6, .5], [2.67, .3, .3], [4.1, .2, .15]],
  plastic: [[1, 1, 1], [1.83, .6, .6], [3.1, .4, .35]],
};
const body = (mat, f, d, det = .01) => modal(MAT[mat].map(([r, v, k]) => [f * r * (1 + det * rn()), v, d * k]));
const chime = (f, d) => modal([[f, 1, d], [f * 2, .35, d * .6], [f * 3.01, .22, d * .4], [f * 5.4, .1, d * .18]], .0015); // 干净的提示音
const notes = (l, d, v = chime) => add(...l.map(([t, f, a = 1]) => at(t, g(a, v(f, d)))));                      // [[时刻, 频率, 音量]…]
const pluck = (f, d = 1.2, br = .5) => { const N = Math.round(SR / f), b = new Float32Array(N); let l = 0, i = 0, y = 0; for (let j = 0; j < N; j++) { l += br * (rn() - l); b[j] = l; } const dec = Math.exp(-1 / (f * d)); return (t) => { if (t < 0) return 0; const o = b[i], c = b[(i + 1) % N]; y = (o + c) * .5 * dec; b[i] = y; i = (i + 1) % N; return o * 1.6; }; };
// 大量随机小颗粒：雨、火、掌声、碎石、纸。rate 每秒几颗（可随时间变），mk() 返回 [时长, 声音]
const grains = (D, rate, mk) => { const ev = []; let t = 0; while (t < D) { const r = typeof rate === "function" ? rate(t) : rate; t += r > .01 ? -Math.log(1 - .9999 * u()) / r : .02; if (t < D && r > .01) { const [d, f] = mk(t); ev.push([t, d, f]); } } let i = 0, act = []; return (x) => { while (i < ev.length && ev[i][0] <= x) act.push(ev[i++]); let s = 0, dead = 0; for (const e of act) { const q = x - e[0]; if (q > e[1]) dead = 1; else s += e[2](q); } if (dead) act = act.filter((e) => x - e[0] <= e[1]); return s; }; };
const seq = (times, mk) => add(...times.map((t, i) => at(t, mk(i, t))));             // 在固定时刻重复
const every = (dt, D, mk, jit = 0) => { const l = []; for (let t = .01; t < D - .02; t += dt * (1 + jit * rn())) l.push(t); return seq(l, mk); };
const wob = (c, a, hz, ph = 0) => (t) => c + a * Math.sin(TAU * hz * t + ph) * .7 + a * .3 * Math.sin(TAU * hz * 2.37 * t + 1.7 + ph); // 缓慢起伏的数
const vow = (f0, F, w = "saw") => { const o = osc(f0, w), s = F.map(([, , q]) => svf(q || 8)); return (t) => { const x = o(t); return F.reduce((a, [f, v], i) => a + v * s[i](x, typeof f === "function" ? f(t) : f), 0); }; }; // 共振峰：像人声、号角
module.exports = { SR, TAU, reset, rn, u, rr, pick, ex, hump, svf, add, at, g, drive, lp, hp, bp, nz, burst, thump, osc, modal, MAT, body, chime, notes, pluck, grains, seq, every, wob, vow };
