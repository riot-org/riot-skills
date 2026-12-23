/*
 * rt.js —— 逐帧光线追踪引擎（WebGL2，直接用显卡，无依赖）
 *
 * 你写场景的 GLSL（一个 radiance 函数）和每帧的参数，它负责：多次采样累积、抗锯齿、景深、运动模糊、
 * 去亮点、泛光、色调映射，并暴露 render.cjs 需要的 window.__seek 等接口。用法见 references/3d.md。
 *
 * RT.run({
 *   size: [1920, 1080], duration: 6,
 *   spp: 40,             每帧采样次数：越大噪点越少，耗时成正比
 *   shutter: 0.5,        快门开合比例，0.5 = 180° 快门；0 = 没有运动模糊
 *   fps: 30,             和 render.cjs --fps 一致，用来算运动模糊的长度
 *   focal: 2,            焦距：1.5 广角，2 标准，3 以上长焦
 *   aperture: 0.03,      光圈半径（场景单位），0 = 没有景深；焦点在 tgt 上
 *   maxLight: 3,         单次采样的亮度上限，压掉孤立亮点
 *   exposure: 1.1, bloom: 0.2, vignette: 0.75, grain: 0.012,
 *   fade: [0.4, 0.7],    片头淡入、片尾淡出的秒数
 *   bands: 6,            每次采样分几条画。报 WebGL 出错、画面变黑时加大到 12–24
 *   glsl: "...",         必须定义 vec3 radiance(vec3 ro, vec3 rd)；可用下面 LIB 里的函数
 *   setup(rt) {},        可选：建贴图、额外的 pass
 *   frame(t, rt) { return { cam: [x,y,z], tgt: [x,y,z], uniforms: {...} } },   可再返回 glsl，中途换场景（会缓存）
 * })
 * uniforms 的值：数字 → float；[a,b] / [a,b,c] / [a,b,c,d] → vec2/3/4；{int: n}；{tex: 贴图}；{vec4s: Float32Array} → vec4 数组
 * frame 必须只由 t 决定（不能用 Math.random、Date），每帧会被调用 spp 次，每次 t 略有不同，这就是运动模糊的来源。
 */
(function () {
  const Q = new URLSearchParams(location.search);
  const RENDER = Q.has("render");
  const DRAFT = Q.has("draft") || !RENDER; // render.cjs --draft 或直接用浏览器打开：半分辨率、低采样

  const LIB = `
uint _st;
float rnd(){ _st=_st*747796405u+2891336453u; uint w=((_st>>((_st>>28u)+4u))^_st)*277803737u; return float((w>>22u)^w)/4294967296.; }
// 菲涅尔反射率：c = 入射角余弦，n1 → n2 是两侧折射率（空气 1，水 1.33，玻璃 1.52）
float fresnel(float c,float n1,float n2){ float s=n1/n2*sqrt(max(0.,1.-c*c)); if(s>=1.) return 1.; float ct=sqrt(1.-s*s); float a=(n1*c-n2*ct)/(n1*c+n2*ct),b=(n1*ct-n2*c)/(n1*ct+n2*c); return .5*(a*a+b*b); }
// 射线与球求交：返回进、出的距离；没打中时 x = 1e9。用的时候要同时判断 x > 0 和 x < 当前最近距离
vec2 sphere(vec3 ro,vec3 rd,vec3 c,float r){ vec3 q=ro-c; float b=dot(q,rd),h=b*b-dot(q,q)+r*r; if(h<0.) return vec2(1e9,-1e9); h=sqrt(h); return vec2(-b-h,-b+h); }
// 柔光箱：中心 c，朝外法线 n（背对场景），u 是一条边的方向，s 半宽半高，soft 边缘虚化。返回 0..1，乘上颜色和亮度用
float softbox(vec3 ro,vec3 rd,vec3 c,vec3 n,vec3 u,vec2 s,float soft){ float k=dot(rd,n); if(k<=.02) return 0.; float t=dot(c-ro,n)/k; if(t<0.) return 0.; vec3 q=ro+rd*t-c; vec2 a=vec2(dot(q,u),dot(q,cross(n,u))); a=1.-smoothstep(s-soft,s+soft,abs(a)); return a.x*a.y; }
// 平滑合并两个距离场，k 是过渡宽度
float smin(float a,float b,float k){ float h=max(k-abs(a-b),0.)/k; return min(a,b)-h*h*k*.25; }
// 以 n 为轴的余弦分布随机方向（漫反射用）
vec3 cosDir(vec3 n){ float a=rnd()*6.2831853,z=rnd()*2.-1.; vec3 v=vec3(sqrt(1.-z*z)*vec2(cos(a),sin(a)),z); return normalize(n+v*.999); }
`;
  const HEAD = "#version 300 es\nprecision highp float; precision highp sampler2D; precision highp int;\n";
  const MAIN = `
in vec2 uv; out vec4 _o; uniform vec2 _res; uniform float _seed,_focal,_ap,_max; uniform vec3 _cam,_tgt;
void main(){ _st=uint(gl_FragCoord.x);rnd();_st^=uint(gl_FragCoord.y)*2654435769u;rnd();
  float a=fract(rnd()+_seed*.7548776662),b=fract(rnd()+_seed*.5698402910),c=fract(rnd()+_seed*.8191725134),d=fract(rnd()+_seed*.6710436067);
  _st^=uint(_seed)*3266489917u;rnd();rnd();
  vec2 q=(gl_FragCoord.xy+vec2(a,b)-.5*_res)/min(_res.x,_res.y); vec3 f=normalize(_tgt-_cam),r=normalize(cross(vec3(0,1,0),f)),u=cross(f,r);
  vec3 rd=normalize(f*_focal+r*q.x+u*q.y),fp=_cam+rd*length(_tgt-_cam)/dot(rd,f); float m=sqrt(d)*_ap; c*=6.2831853;
  vec3 ro=_cam+(r*cos(c)+u*sin(c))*m; vec3 L=radiance(ro,normalize(fp-ro));
  if(any(isnan(L))||any(isinf(L))) L=vec3(0); _o=vec4(clamp(L,vec3(0),vec3(_max)),1.);}`;
  const POST = HEAD + `
in vec2 uv; out vec4 o; uniform sampler2D A; uniform float fade,seed,expo,bloom,vig,grain,asp;
vec3 aces(vec3 x){ return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.); }
void main(){ vec4 a=texture(A,uv); vec3 c=a.rgb/a.a; ivec2 q=ivec2(gl_FragCoord.xy),m=textureSize(A,0)-1; vec3 mn=vec3(1e3),av=vec3(0); float hi=0.,h2=0.;
  for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){ if(x==0&&y==0)continue; vec3 n=texelFetch(A,clamp(q+ivec2(x,y),ivec2(0),m),0).rgb/a.a; mn=min(mn,n); av+=n/8.; if(n.g>hi){h2=hi;hi=n.g;}else h2=max(h2,n.g);}
  if(c.g>h2) c=mix(c*(h2/max(c.g,1e-4)),av,.35); c=max(c,mn); // 去掉比邻居都亮的孤立点
  vec3 b=vec3(0); float w=0.;
  for(int i=0;i<40;i++){ float k=float(i),r=sqrt(k+.5)*.0075,g=exp(-k*.05); vec4 s=textureLod(A,uv+vec2(cos(k*2.39996),sin(k*2.39996)*asp)*r,3.); b+=max(s.rgb/max(s.a,1e-3)-.9,0.)*g; w+=g; }
  c+=b/w*bloom; vec2 v=uv-.5; c*=1.-dot(v,v)*vig; c=pow(aces(c*expo),vec3(1./2.2));
  c+=(fract(sin(dot(gl_FragCoord.xy+seed*7.13,vec2(12.9898,78.233)))*43758.5453)-.5)*grain; o=vec4(c*fade,1);}`;
  const VS = "#version 300 es\nout vec2 uv;void main(){uv=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(uv*2.-1.,0,1);}";
  const smooth = (a, b, x) => { x = Math.min(1, Math.max(0, (x - a) / (b - a))); return x * x * (3 - 2 * x); };

  const RT = (window.RT = { RENDER, DRAFT, smooth });
  RT.mix = (a, b, k) => a + (b - a) * k;
  // 带种子的随机数生成器：每次运行结果相同
  RT.random = (seed = 1) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

  // 噪声函数，materials.js、world.js、lights.js 共用；重复拼接也不会重复定义
  RT.NOISE = `
#ifndef RT_NOISE
#define RT_NOISE
// ================= 噪声 =================
float hash1(vec3 p){ uvec3 q=uvec3(ivec3(floor(p)))*uvec3(1597334673u,3812015801u,2798796415u); uint n=(q.x^q.y^q.z)*1597334673u; n^=n>>15; n*=2246822519u; n^=n>>13; return float(n)/4294967296.; }
vec3 hash3(vec3 p){ return vec3(hash1(p),hash1(p+57.),hash1(p+131.)); }
float noise(vec3 p){ vec3 i=floor(p),f=p-i; f=f*f*f*(f*(f*6.-15.)+10.); vec2 e=vec2(0,1);
  return mix(mix(mix(hash1(i),hash1(i+e.yxx),f.x),mix(hash1(i+e.xyx),hash1(i+e.yyx),f.x),f.y),mix(mix(hash1(i+e.xxy),hash1(i+e.yxy),f.x),mix(hash1(i+e.xyy),hash1(i+e.yyy),f.x),f.y),f.z); }
float fbm(vec3 p){ float s=0.,a=.5; for(int i=0;i<5;i++){ s+=a*noise(p); p=p.yzx*2.03+17.1; a*=.5; } return s/.97; }
// 细胞噪声：x 最近距离，y 次近距离，z 这个细胞的随机数
vec3 cells(vec3 p){ vec3 i=floor(p),r=vec3(9.,9.,0.); for(int x=-1;x<=1;x++)for(int y=-1;y<=1;y++)for(int z=-1;z<=1;z++){ vec3 c=i+vec3(x,y,z); float d=length(c+hash3(c)-p); if(d<r.x) r=vec3(d,r.x,hash1(c+31.)); else if(d<r.y) r.y=d; } return r; }
// 高度函数 h 在 p 处的梯度，e 是采样间距（取纹理细节大小的 1/5 左右）
#define GRAD(h,p,e) ((vec3(h((p)+vec3(e,0,0)),h((p)+vec3(0,e,0)),h((p)+vec3(0,0,e)))-h(p))/(e))
#endif
`;
  RT.run = function (o) {
    o = { size: [1920, 1080], spp: 40, shutter: 0.5, fps: 30, focal: 2, aperture: 0.03, maxLight: 3, exposure: 1.1, bloom: 0.2, vignette: 0.75, grain: 0.012, fade: [0.4, 0.7], bands: 6, ...o };
    const scale = DRAFT ? 0.5 : 1;
    const W = Math.round(o.size[0] * scale), H = Math.round(o.size[1] * scale);
    const spp = DRAFT ? (RENDER ? Math.max(8, Math.round(o.spp / 4)) : 4) : o.spp;
    const cv = document.body.appendChild(Object.assign(document.createElement("canvas"), { width: W, height: H }));
    cv.style.cssText = "display:block;position:absolute;left:0;top:0";
    const gl = cv.getContext("webgl2", { preserveDrawingBuffer: true, antialias: false, alpha: false });
    if (!gl) throw Error("这个浏览器没有 WebGL2");
    for (const e of ["EXT_color_buffer_float", "OES_texture_float_linear", "EXT_float_blend"]) if (!gl.getExtension(e)) throw Error("显卡不支持 " + e);
    gl.bindVertexArray(gl.createVertexArray());

    const rt = { gl }, sync = new Float32Array(4);
    // 编译一个全屏 pass。出错时抛出带行号的 GLSL 错误
    rt.program = (fs) => {
      const p = gl.createProgram();
      for (const [type, src] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, fs.startsWith("#version") ? fs : HEAD + fs]]) {
        const s = gl.createShader(type);
        gl.shaderSource(s, src); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
          const log = gl.getShaderInfoLog(s), n = +(/ERROR: \d+:(\d+)/.exec(log) || [])[1];
          throw Error("GLSL 编译失败：" + log + (n ? "\n>>> " + src.split("\n")[n - 1].slice(0, 300) : ""));
        }
        gl.attachShader(p, s);
      }
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
      return { p, loc: {} };
    };
    // 浮点贴图。channels 1/2/4；data 可以之后用 rt.upload 更新；repeat 只影响横向
    rt.texture = (w, h, channels = 4, { linear = true, repeat = false, mip = false } = {}) => {
      const [i, f] = { 1: [gl.R32F, gl.RED], 2: [gl.RG32F, gl.RG], 4: [gl.RGBA32F, gl.RGBA] }[channels];
      const t = { t: gl.createTexture(), w, h, f, mip }, F = linear ? gl.LINEAR : gl.NEAREST;
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t.t);
      gl.texImage2D(gl.TEXTURE_2D, 0, i, w, h, 0, f, gl.FLOAT, null);
      for (const [k, v] of [["MIN_FILTER", mip ? gl.LINEAR_MIPMAP_LINEAR : F], ["MAG_FILTER", F], ["WRAP_S", repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE], ["WRAP_T", gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, gl["TEXTURE_" + k], v);
      return t;
    };
    rt.upload = (t, data) => { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t.t); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, t.w, t.h, t.f, gl.FLOAT, data); };
    // 用 program 画满 target（贴图；null = 画布）
    rt.pass = (prog, target, uniforms, add = false, bands = 1) => {
      if (target && !target.fb) {
        target.fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, target.fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target.t, 0);
      }
      gl.useProgram(prog.p);
      let unit = 0;
      for (const [k, v] of Object.entries(uniforms)) {
        const l = (prog.loc[k] ??= gl.getUniformLocation(prog.p, k));
        if (typeof v === "number") gl.uniform1f(l, v);
        else if (Array.isArray(v)) gl["uniform" + v.length + "fv"](l, v);
        else if (v.vec4s) gl.uniform4fv(l, v.vec4s);
        else if (v.tex) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, v.tex.t); gl.uniform1i(l, unit++); }
        else gl.uniform1i(l, v.int);
      }
      if (add) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); } else gl.disable(gl.BLEND);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
      gl.viewport(0, 0, target ? target.w : W, target ? target.h : H);
      if (bands === 1) return gl.drawArrays(gl.TRIANGLES, 0, 3);
      // 横向切成几条分别画：复杂场景一次画满会超过系统给显卡的时限，被中断成黑屏
      gl.enable(gl.SCISSOR_TEST);
      for (let b = 0, h = Math.ceil(target.h / bands); b < bands; b++) { gl.scissor(0, b * h, target.w, h); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, sync); }
      gl.disable(gl.SCISSOR_TEST);
    };

    const progs = {}, tracer = (g) => (progs[g] ??= rt.program(HEAD + LIB + g + MAIN)), post = rt.program(POST), acc = rt.texture(W, H, 4, { mip: true });
    if (o.glsl) tracer(o.glsl);
    o.setup?.(rt);
    const px = new Uint8Array(4), bands = o.bands;
    const draw = (T) => {
      const n = Math.round(T * o.fps);
      for (let i = 0; i < spp; i++) {
        // 每次采样错开一点时间，叠起来就是真实的运动模糊
        const f = o.frame(T + (((i * 0.6180339887) % 1) - 0.5) * (o.shutter / o.fps), rt);
        rt.pass(tracer(f.glsl || o.glsl), acc, { _res: [W, H], _seed: i + (n % 200) * spp, _focal: o.focal, _ap: o.aperture, _max: o.maxLight, _cam: f.cam, _tgt: f.tgt, ...f.uniforms }, i > 0, bands);
      }
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, acc.t); gl.generateMipmap(gl.TEXTURE_2D);
      const [fi, fo] = o.fade, fade = (fi ? smooth(0, fi, T + 1 / o.fps) : 1) * (fo ? smooth(o.duration, o.duration - fo, T) : 1);
      rt.pass(post, null, { A: { tex: acc }, fade, seed: n, expo: o.exposure, bloom: o.bloom, vig: o.vignette, grain: o.grain, asp: W / H });
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const e = gl.getError();
      if (e || gl.isContextLost()) throw Error("WebGL 出错 " + e + "：显存不足或单次绘制太久，降低 size 或简化场景");
    };
    window.__seek = async (t) => draw(t);
    window.__duration = o.duration;
    window.__size = [W, H];
    window.__ready = Promise.resolve();
    if (RENDER) return;

    // 浏览器预览：空格暂停，← → 跳 0.5 秒，?t=3 从第 3 秒开始
    document.body.style.cssText = "margin:0;background:#000;overflow:hidden";
    const fit = () => { const s = Math.min(innerWidth / W, innerHeight / H); cv.style.transformOrigin = "0 0"; cv.style.transform = `scale(${s})`; };
    addEventListener("resize", fit); fit();
    let t = +(Q.get("t") || 0), paused = Q.has("t"), last = null, dirty = true;
    addEventListener("keydown", (e) => {
      if (e.code === "Space") paused = !paused;
      if (e.code === "ArrowRight") t += 0.5;
      if (e.code === "ArrowLeft") t -= 0.5;
      t = ((t % o.duration) + o.duration) % o.duration; dirty = true;
    });
    const loop = (now) => {
      if (last != null && !paused) t = (t + Math.min(0.2, (now - last) / 1000)) % o.duration;
      last = now;
      if (!paused || dirty) draw(t);
      dirty = false; document.title = t.toFixed(2) + "s"; requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  };
})();
