#!/usr/bin/env node
// 人物动作片的音效：时刻全部来自画面（交锋、挥击、脚步），自动对齐。
// 用法：
//   node render.cjs duel.html --info info.json
//   node action-sfx.cjs info.json sfx.wav              音效 + 铺底（古琴式拨弦、鼓点、风声）
//   node action-sfx.cjs info.json sfx.wav --no-music   只要音效，另配 music.cjs 的音乐时用
const fs=require("fs");const [inp,outp]=process.argv.slice(2);if(!inp||!outp){console.error("用法：node action-sfx.cjs info.json out.wav [--no-music]");process.exit(1)}
const MUSIC=!process.argv.includes("--no-music"),info=JSON.parse(fs.readFileSync(inp)),SR=48000,D=info.dur,n=Math.ceil(D*SR),L=new Float32Array(n),R=new Float32Array(n),WL=new Float32Array(n),WR=new Float32Array(n);
let sd=7;const rn=()=>{sd=(sd*16807)%2147483647;return sd/1073741823.5-1};
const put=(t,d,f,g=1,pan=0,wet=.3)=>{const s=Math.max(0,Math.round(t*SR)),gl=g*Math.cos((pan+1)*Math.PI/4),gr=g*Math.sin((pan+1)*Math.PI/4);for(let i=0;i<d*SR&&s+i<n;i++){const v=f(i/SR,i);L[s+i]+=v*gl;R[s+i]+=v*gr;WL[s+i]+=v*gl*wet;WR[s+i]+=v*gr*wet}};
const bp=(f0,Q)=>{let a=0,b=0;return(x,f=f0)=>{const g=2*Math.sin(Math.PI*Math.min(f,9000)/SR);const h=x-a-b/Q;b+=g*h;a+=g*b;return b}};
const clang=(t,p,pan)=>{const P=[[1870,1,.9],[2710,.8,.7],[3390,.7,.55],[4480,.55,.42],[5830,.4,.3],[7360,.3,.2],[940,.35,.5]].map(x=>[x[0]*(1+.03*rn()),x[1],x[2]*(.7+.35*p),rn()*3]);put(t,1.6,x=>P.reduce((s,[f,a,d,ph])=>s+a*Math.sin(6.2832*f*x+ph)*Math.exp(-x/d*3.2),0)*Math.min(1,x*4000)*.20,p*.55,pan,.6);const b=bp(4200,.8);put(t,.07,x=>b(rn())*Math.exp(-x*70),p*.8,pan,.3);
 put(t,.7,x=>Math.sin(6.2832*(48*x+34*(1-Math.exp(-x*28))/28*1.6))*Math.exp(-x*6.5)*Math.min(1,x*900),p*.75,0,.12);const l=bp(230,.9);put(t,.25,x=>l(rn())*Math.exp(-x*20),p*1.1,0,.25)};
const whoosh=(t,d,lo,hi,g,pan)=>{const b=bp(lo,1.6);put(t-d*.7,d,x=>{const u=x/d,e=Math.sin(Math.PI*Math.min(1,u))**2.2;return b(rn(),lo+(hi-lo)*Math.sin(Math.PI*u*.8))*e},g,pan,.35)};
const splash=(t,a,pan)=>{const b=bp(1500,.6),c=bp(3800,.7);put(t,.5,x=>(b(rn(),900+1400*Math.exp(-x*9))*Math.exp(-x*11)+.5*c(rn())*Math.exp(-x*6)*(.5+.5*Math.sin(x*90)))*Math.min(1,x*300),a*.34,pan,.4)};
// 古琴式拨弦（Karplus–Strong）
const pluck=(t,f,g,pan=0)=>{const N=SR/f,b=new Float32Array(Math.ceil(N)+2);let lp=0;for(let i=0;i<b.length;i++){lp+=.45*(rn()-lp);b[i]=lp}let i=0,y=0;const M=Math.floor(N);put(t,4,()=>{const a=b[i%M],c=b[(i+1)%M];const v=.4985*(a+c);b[i%M]=v;i++;y+=.35*(a-y);return y},g,pan,.75)};
const drum=(t,g)=>{put(t,1.1,x=>Math.sin(6.2832*(58*x+60*(1-Math.exp(-x*22))/22))*Math.exp(-x*4.2),g,0,.4);const b=bp(420,1);put(t,.12,x=>b(rn())*Math.exp(-x*32),g*.9,0,.4)};
// 拳脚打在身上：低沉的一声，加布料拍击
const thud=(t,p,pan)=>{put(t,.5,x=>Math.sin(6.2832*(62*x+70*(1-Math.exp(-x*40))/40))*Math.exp(-x*13)*Math.min(1,x*1200),p*.95,pan*.4,.15);const b=bp(900,.7);put(t,.09,x=>b(rn())*Math.exp(-x*48),p*1.1,pan,.25)};
// 实地脚步
const step=(t,a,pan)=>{const b=bp(480,.8);put(t,.12,x=>b(rn())*Math.exp(-x*42)*Math.min(1,x*900),a*.5,pan,.15);put(t,.1,x=>Math.sin(6.2832*85*x)*Math.exp(-x*45),a*.22,pan,.1)};
const xs=info.steps.map(e=>e.x),cx=xs.length?(Math.min(...xs)+Math.max(...xs))/2:0,pan=x=>Math.max(-.7,Math.min(.7,(x-cx)*.2));
const H=info.hits;for(const h of H)(h.kind==="clash"?clang:thud)(h.u,.85*Math.min(1.8,h.pow),pan(h.x)*.4);
for(const w of info.swings)whoosh(w.u,.40,450,1500+Math.min(40,w.v)*45,Math.min(.9,w.v/60),pan(w.x));
for(const e of info.steps)(info.ground==="water"?splash:step)(e.u,Math.min(1,e.a),pan(e.x));
const wn=bp(420,.7),wn2=bp(420,.7);for(let i=0;i<n;i++){const t=i/SR,f=330+170*Math.sin(t*.9)+90*Math.sin(t*2.3),e=.055*Math.min(1,t*2)*Math.min(1,(D-t)*1.2);L[i]+=wn(rn(),f)*e;R[i]+=wn2(rn(),f*1.08)*e}
if(MUSIC){ // D 羽调式：开头起势，每次切镜落一声鼓，最重的一击留低音余韵，结尾收束
 const big=H.length?H.reduce((a,b)=>b.pow>a.pow?b:a):null,last=info.shots.length>1?info.shots.at(-1):D*.75;
 [[.05,73.4,.9,0],[.05,146.8,.7,-.2],[.55,220,.6,.2],[.80,293.7,.5,.2]].forEach(p=>pluck(...p));
 if(big&&big.u>3)[[-1.7,146.8,.8,-.2],[-1.45,174.6,.6,.1],[-1.25,220,.7,.2]].forEach(([d,...p])=>pluck(big.u+d,...p));
 [[.1,73.4,1,0],[.17,146.8,.8,-.2],[.5,220,.6,.2],[.78,196,.45,.1],[1.0,146.8,.5,0]].forEach(([d,...p])=>last+d<D-.2&&pluck(last+d,...p));
 info.shots.slice(1).forEach((u,i,a)=>drum(u,i===a.length-1?.75:.5));for(const h of H)drum(Math.max(0,h.u-.22),.35);
 if(big)for(const[f,a]of[[36.7,.5],[73.4,.22],[110,.10]])put(big.u,2.2,x=>Math.sin(6.2832*f*x)*Math.exp(-x*1.6)*Math.min(1,x*200),a*.6*big.pow,0,.3)}
// 混响
const comb=(x,ds,g)=>{const o=new Float32Array(n);for(const d of ds){const b=new Float32Array(d);let k=0,lp=0;for(let i=0;i<n;i++){const y=b[k];lp+=.42*(y-lp);b[k]=x[i]+lp*g;k=(k+1)%d;o[i]+=y/ds.length}}return o},ap=(x,d,g=.6)=>{const b=new Float32Array(d);let k=0;for(let i=0;i<n;i++){const y=b[k],v=x[i]+y*g;b[k]=v;k=(k+1)%d;x[i]=y-v*g}return x};
const rl=ap(ap(comb(WL,[2473,2767,3217,3571],.88),347),113),rr=ap(ap(comb(WR,[2531,2843,3163,3677],.88),379),127);let pk=1e-6;for(let i=0;i<n;i++){L[i]=Math.tanh((L[i]+rl[i]*.9)*.85);R[i]=Math.tanh((R[i]+rr[i]*.9)*.85);const f=Math.min(1,(n-i)/SR/.5);L[i]*=f;R[i]*=f;pk=Math.max(pk,Math.abs(L[i]),Math.abs(R[i]))}
const b=Buffer.alloc(44+n*4);b.write("RIFF",0);b.writeUInt32LE(36+n*4,4);b.write("WAVEfmt ",8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(2,22);b.writeUInt32LE(SR,24);b.writeUInt32LE(SR*4,28);b.writeUInt16LE(4,32);b.writeUInt16LE(16,34);b.write("data",36);b.writeUInt32LE(n*4,40);for(let i=0;i<n;i++){b.writeInt16LE(L[i]/pk*19500,44+i*4);b.writeInt16LE(R[i]/pk*19500,46+i*4)}fs.writeFileSync(outp,b);console.log(`${outp}：${D.toFixed(2)} 秒，交锋 ${H.length}、挥击 ${info.swings.length}、脚步 ${info.steps.length}`);
