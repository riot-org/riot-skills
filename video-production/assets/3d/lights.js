/*
 * lights.js —— 现成的布光方案（配合 rt.js + materials.js）。样子见 references/lighting.jpg，讲解见 references/lighting.md。
 *
 * 用法：RT.run({ glsl: RT.MATERIALS + RT.LIGHTS + 场景, frame: (t) => ({ cam, tgt, uniforms: { ...RT.rig("product"), 你的其他参数 } }) })
 * 拼上 RT.LIGHTS 之后，场景里不用再写 background、lightCount、light、fog，只写 map 和 material。
 *
 * RT.rig(名字, { target:[x,y,z] 主体中心, scale 主体大小（默认 1）, turn 整套灯绕主体转多少度, power 整体亮度倍数, mist 薄雾 })
 * RT.rigMix(a, b, k)            两套布光之间过渡，k 从 0 到 1（用来做开灯、日夜变化）
 * RT.rigFrom({ lights:[...], ...})  自己配灯，格式和下面 RIGS 里的一样
 * RT.kelvin(3200)               色温 → 颜色
 */
(function () {
  // 色温：1800 烛光，2700 白炽灯，3200 影棚钨丝灯，4300 清晨，5600 正午日光，7000 阴天，10000 蓝天阴影
  RT.kelvin = (T) => {
    T /= 100; const c = (x) => Math.min(1, Math.max(0, x / 255)) ** 2.2;
    const rgb = [T <= 66 ? 255 : 329.7 * (T - 60) ** -0.1332, T <= 66 ? 99.47 * Math.log(T) - 161.12 : 288.12 * (T - 60) ** -0.0755, T >= 66 ? 255 : T <= 19 ? 0 : 138.52 * Math.log(T - 10) - 305.04].map(c);
    const l = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]; return rgb.map((v) => v / l); // 亮度归一，换色温不会变亮变暗
  };
  // 一盏灯：az 水平角（0 = 正对镜头这一侧，-90 = 左，90 = 右，180 = 正后方），el 仰角，d 距离，w h 宽高，k 色温或 [r,g,b]，e 亮度
  // focus 聚光程度（0 = 柔光，30 左右 = 追光灯）；blinds [每单位几条, 离灯多远, 窗半宽] = 百叶窗
  // 背景：top 天顶、mid 水平方向、low 脚下、glow 主体背后的光晕（r,g,b,大小）、front 镜头这一侧的环境色
  const RIGS = {
    product: { say: "产品三点布光：左主光、右冷辅光、顶后轮廓光", lights: [{ az: -62, el: 32, d: 6.5, w: 2.6, h: 4.2, k: 5200, e: 8 }, { az: 80, el: 30, d: 8, w: 2, h: 4, k: 7500, e: 3.6 }, { az: 180, el: 62, d: 7, w: 7, h: 1.8, k: 6000, e: 7 }], low: [0.02, 0.023, 0.03], mid: [0.035, 0.04, 0.05], top: [0.02, 0.023, 0.03], glow: [0.2, 0.25, 0.33, 0.5], front: [0.12, 0.11, 0.1] },
    highkey: { say: "白底高调：电商白底图，干净明亮", lights: [{ az: -50, el: 45, d: 7, w: 5, h: 5, k: 5600, e: 3.2 }, { az: 50, el: 45, d: 7, w: 5, h: 5, k: 5600, e: 2.6 }, { az: 0, el: 85, d: 6, w: 6, h: 6, k: 5600, e: 2.4 }], low: [0.85, 0.85, 0.86], mid: [0.95, 0.95, 0.96], top: [0.95, 0.95, 0.96], glow: [0.1, 0.1, 0.1, 0.8], front: [0.35, 0.35, 0.36] },
    lowkey: { say: "暗调：一盏侧光，大面积沉在黑里", lights: [{ az: -98, el: 28, d: 6, w: 1.6, h: 4, k: 4300, e: 11 }], low: [0.004, 0.004, 0.005], mid: [0.006, 0.006, 0.008], top: [0.004, 0.004, 0.005], glow: [0, 0, 0, 0.5], front: [0.012, 0.011, 0.01] },
    rim: { say: "双侧轮廓光：只勾出边缘，神秘、预告片", lights: [{ az: -132, el: 30, d: 7, w: 1.2, h: 5.5, k: 6500, e: 15 }, { az: 132, el: 30, d: 7, w: 1.2, h: 5.5, k: 6500, e: 15 }], low: [0.003, 0.003, 0.004], mid: [0.005, 0.006, 0.008], top: [0.003, 0.003, 0.004], glow: [0.01, 0.012, 0.016, 0.6], front: [0.008, 0.008, 0.009] },
    rembrandt: { say: "伦勃朗光：45° 高侧暖光，古典油画感", lights: [{ az: -45, el: 48, d: 6.5, w: 2.2, h: 2.2, k: 3400, e: 16 }, { az: 70, el: 15, d: 9, w: 5, h: 5, k: 4500, e: 0.35 }], low: [0.02, 0.013, 0.008], mid: [0.05, 0.032, 0.02], top: [0.015, 0.01, 0.007], glow: [0.13, 0.08, 0.045, 0.9], front: [0.03, 0.022, 0.016] },
    beauty: { say: "蝴蝶光：正前上方大柔光加下方补光，护肤美妆", lights: [{ az: 0, el: 52, d: 6, w: 5, h: 3, k: 5400, e: 5 }, { az: 0, el: -4, d: 6, w: 5, h: 1.2, k: 5200, e: 1.1 }, { az: 180, el: 50, d: 7, w: 6, h: 1.6, k: 5600, e: 4 }], low: [0.42, 0.28, 0.26], mid: [0.62, 0.44, 0.41], top: [0.5, 0.35, 0.33], glow: [0.25, 0.2, 0.19, 0.8], front: [0.3, 0.22, 0.21] },
    neon: { say: "霓虹双色：一侧洋红一侧青，赛博、潮流", lights: [{ az: -100, el: 14, d: 6, w: 0.9, h: 6, k: [1.6, 0.05, 0.75], e: 13 }, { az: 100, el: 14, d: 6, w: 0.9, h: 6, k: [0.03, 0.75, 1.5], e: 13 }, { az: 180, el: 60, d: 7, w: 5, h: 0.5, k: [0.35, 0.15, 1.3], e: 9 }], low: [0.008, 0.006, 0.02], mid: [0.03, 0.012, 0.06], top: [0.006, 0.006, 0.02], glow: [0.06, 0.02, 0.12, 0.7], front: [0.02, 0.015, 0.04] },
    spot: { say: "顶光聚光：舞台中央，一束光从上打下来", lights: [{ az: 0, el: 88, d: 8.5, w: 0.9, h: 0.9, k: 4600, e: 130, focus: 34 }], low: [0.003, 0.003, 0.004], mid: [0.006, 0.006, 0.008], top: [0.002, 0.002, 0.003], glow: [0, 0, 0, 0.5], front: [0.01, 0.01, 0.012], mist: 0.05 },
    window: { say: "窗光：百叶窗把阳光切成一道道，居家、清晨", lights: [{ az: -72, el: 30, d: 14, w: 0.28, h: 0.28, k: 3900, e: 5200, blinds: [1.7, 10, 1.9] }, { az: 60, el: 40, d: 10, w: 7, h: 7, k: 7500, e: 0.35 }], low: [0.07, 0.062, 0.055], mid: [0.15, 0.13, 0.11], top: [0.09, 0.082, 0.075], glow: [0.08, 0.06, 0.04, 1], front: [0.08, 0.075, 0.07], mist: 0.012 },
    golden: { say: "黄金时刻：低角度暖阳加冷蓝天光", lights: [{ az: -98, el: 15, d: 14, w: 1.8, h: 1.8, k: 2500, e: 130 }], low: [0.12, 0.09, 0.09], mid: [0.95, 0.5, 0.24], top: [0.13, 0.2, 0.36], glow: [0.5, 0.2, 0.05, 1.1], front: [0.2, 0.22, 0.3] },
    overcast: { say: "阴天：整片天空是柔光箱，几乎没有影子，真实自然", lights: [{ az: 0, el: 88, d: 9, w: 14, h: 14, k: 7000, e: 0.9 }], low: [0.16, 0.165, 0.17], mid: [0.52, 0.55, 0.6], top: [0.75, 0.8, 0.88], glow: [0, 0, 0, 0.5], front: [0.5, 0.53, 0.58] },
    moon: { say: "月夜：一点冷蓝硬光，加远处一盏暖灯", lights: [{ az: 112, el: 42, d: 12, w: 1.3, h: 1.3, k: [0.45, 0.68, 1.5], e: 90 }, { az: -85, el: 6, d: 7, w: 0.5, h: 0.5, k: 2100, e: 22 }], low: [0.004, 0.006, 0.012], mid: [0.016, 0.026, 0.055], top: [0.006, 0.01, 0.026], glow: [0.012, 0.022, 0.05, 0.9], front: [0.01, 0.014, 0.026] },
  };
  RT.RIGS = RIGS;
  const N = 8, norm = (a) => { const l = Math.hypot(...a) || 1; return a.map((v) => v / l); }, cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  RT.rigFrom = (r, { target = [0, 1, 0], scale = 1, turn = 0, power = 1, mist } = {}) => {
    if (r.lights.length > N) throw Error("一套布光最多 " + N + " 盏灯");
    const a = new Float32Array(N * 16), F = new Float32Array(N * 4), R = Math.PI / 180;
    r.lights.forEach((l, i) => {
      const az = (l.az + turn) * R, el = l.el * R, dir = [Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)], c = dir.map((v, j) => target[j] + v * l.d * scale);
      const u = norm(Math.abs(dir[1]) > 0.985 ? [1, 0, 0] : cross([0, 1, 0], dir)), v = cross(dir, u), col = Array.isArray(l.k) ? l.k : RT.kelvin(l.k || 5600);
      a.set([...c, 0, ...u.map((x) => (x * l.w * scale) / 2), 0, ...v.map((x) => (x * l.h * scale) / 2), 0, ...col.map((x) => x * l.e * power), 0], i * 16);
      const b = l.blinds || [0, 0, 0]; F.set([l.focus || 0, b[0] / scale, b[1] * scale, b[2] * scale], i * 4);
    });
    const g = r.glow || [0, 0, 0, 1];
    return { uLi: { vec4s: a }, uFocus: { vec4s: F }, uLn: { int: r.lights.length }, uTop: r.top.map((v) => v * power), uMid: r.mid.map((v) => v * power), uLow: r.low.map((v) => v * power), uFront: r.front.map((v) => v * power), uGlow: [g[0] * power, g[1] * power, g[2] * power, g[3]], uMist: (mist ?? r.mist ?? 0) / scale };
  };
  RT.rig = (name, o) => { if (!RIGS[name]) throw Error(`没有这套布光：${name}。可选：${Object.keys(RIGS).join("、")}`); return RT.rigFrom(RIGS[name], o); };
  // 过渡：两套灯同时存在，一套渐暗一套渐亮。两套灯加起来不能超过 8 盏
  RT.rigMix = (a, b, k) => {
    if (k <= 0) return a; if (k >= 1) return b;
    const na = a.uLn.int, nb = b.uLn.int; if (na + nb > N) throw Error("过渡时两套灯加起来不能超过 " + N + " 盏");
    const s = new Float32Array(N * 16); s.set(a.uLi.vec4s.subarray(0, na * 16)); s.set(b.uLi.vec4s.subarray(0, nb * 16), na * 16);
    for (let i = 0; i < na + nb; i++) for (let c = 12; c < 15; c++) s[i * 16 + c] *= i < na ? 1 - k : k;
    const f = new Float32Array(N * 4); f.set(a.uFocus.vec4s.subarray(0, na * 4)); f.set(b.uFocus.vec4s.subarray(0, nb * 4), na * 4);
    const out = { uLi: { vec4s: s }, uFocus: { vec4s: f }, uLn: { int: na + nb }, uMist: RT.mix(a.uMist, b.uMist, k) };
    for (const n of ["uTop", "uMid", "uLow", "uFront", "uGlow"]) out[n] = a[n].map((v, i) => RT.mix(v, b[n][i], k));
    return out;
  };
  RT.LIGHTS = `
uniform vec4 uLi[${N * 4}]; uniform int uLn; uniform vec3 uTop,uMid,uLow,uFront; uniform vec4 uGlow;
int lightCount(){ return uLn; }
void light(int i,out vec3 c,out vec3 u,out vec3 v,out vec3 e){ c=uLi[i*4].xyz; u=uLi[i*4+1].xyz; v=uLi[i*4+2].xyz; e=uLi[i*4+3].rgb; }
vec3 background(vec3 rd){ vec3 c=rd.y>0.?mix(uMid,uTop,1.-exp(-rd.y*2.6)):mix(uMid,uLow,1.-exp(rd.y*4.)); c=mix(c,uFront,smoothstep(.2,-.6,rd.z)*(1.-.5*abs(rd.y)));
  return c+uGlow.rgb*exp(-(rd.x*rd.x*.8+(rd.y-.04)*(rd.y-.04)*2.6)/(uGlow.a*uGlow.a*.25+1e-3))*smoothstep(-.1,.9,rd.z); }
float fog(vec3 p){ return p.y<.02?smoothstep(8.,28.,length(p.xz)):0.; }
`;
})();
