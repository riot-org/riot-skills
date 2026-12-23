/*
 * action.js —— 导演层：把人物、交锋、镜头排成一段能逐帧渲染的视频
 *
 *   ACTION.run({ end, env, ground, actors:[…], hits:[…], slow:[…], shots:[…] })
 *
 * 所有时间写「动作时间」（秒）。顿帧和慢动作会让成片变长，引擎自动换算；
 * 换算后的时刻在 window.__info 里（render.cjs --info 导出，配音效用）。
 * 参数说明见 references/action.md，完整例子见 duel.html（对打）、solo.html（单人日常）。
 */
(function(){
const {Track,Actor,armIK,grip,closest,len,mix,lerp3,clamp,ss}=ACTOR,{q,add,sub,mul,fk,I}=RIG,{T,G,U,ENV,PROPS,NOISE,SKY,setEnv,Visual}=STAGE;
const LOOKS={ // 衣着预设，actors[].look 里的字段可以逐项覆盖
 robe:{w:1,hem:.40,skirt:.80,sleeve:.44,cuff:.205,ribbon:.6,sash:1,head:"bun",hair:1,cA:[.93,.95,.95],cB:[.55,.72,.80],cTrim:[.20,.38,.50],cPant:[.78,.84,.87],cSkin:[.93,.78,.68],cBoot:[.16,.20,.26],cHair:[.06,.07,.10]},
 plain:{w:1,skirt:0,sleeve:0,ribbon:0,sash:0,head:"short",cA:[.30,.48,.62],cB:[.30,.48,.62],cTrim:[.20,.33,.45],cPant:[.24,.26,.32],cSkin:[.93,.77,.66],cBoot:[.92,.92,.90],cHair:[.10,.08,.08]}};
function run(o){
const [W,H]=o.size||[1920,1080],END=o.end,HITS=o.hits||[],SLOW=o.slow||[],SHOTS=o.shots,FPS=30;
const E=setEnv(o.env||"moon"),floor=o.ground==="floor",fall=o.fall===undefined?E.fall:o.fall,draft=/[?&]draft/.test(location.search),live=!/[?&]render/.test(location.search);
const AS=o.actors.map(a=>{const lk={...LOOKS[a.outfit||"robe"],weapon:a.weapon,...a.look};const x=new Actor(new Track(a.x||0,a.z||0,(a.yaw||0)*Math.PI/180,a.segs.map(s=>({...s,...(s.yaw!==undefined?{yaw:s.yaw*Math.PI/180}:{})}))),lk);x.watch=a.watch;x.prop=a.weapon?PROPS[a.weapon]:null;return x}),NA=AS.length;
const wpn=(pose,J)=>{const{g,d,r}=grip(pose,J);return{g,d,wr:q.mul(q.from(q.rot(r,[0,0,1]),d),r)}};
const ptOf=(p,J,n)=>n in RIG.TIP?RIG.tip(p,J,n):J[I[n]];
const pose0=(k,t)=>{const p=AS[k].t.at(t);return p};
// 视线锁定：头转向对手，背对时不硬扭
function look(p,o){const J=fk(p),h=J[I.head],r=p.r[I.head],f=q.rot(r,[0,0,1]);let d=sub(o,h);const l=len(d)||1;d=mul(d,1/l);const c=f[0]*d[0]+f[1]*d[1]+f[2]*d[2],w=.7*ss(-.25,.35,c)*ss(.3,.8,l);if(w>0){const e=q.slerp([0,0,0,1],q.from(f,d),w);p.r[I.head]=q.mul(e,r);p.r[I.neck]=q.mul(q.slerp([0,0,0,1],e,.4),p.r[I.neck])}}
// 打在身上时，落点取身体朝向攻方的那一面，不是骨头中心
const skin=(c,from,n)=>{const d=sub(from,c),l=Math.hypot(d[0],d[2])||1,r={chest:.13,spine:.13,hips:.14,head:.10}[n]||.06;return[c[0]+d[0]/l*r,c[1]+(n==="head"?.01:0),c[2]+d[2]/l*r]};
// 交锋：a 打 b。默认兵器碰兵器；limb=用肢体打（rhand、rfoot…），to=打在对方哪根骨头上
for(const h of HITS){h.a??=0;h.b??=1;h.pow??=1;h.stop??=.11;const s=[h.a,h.b].map(k=>{const p=pose0(k,h.t);return{p,J:fk(p),k}});
 const seg=(x,limb)=>{if(limb||!AS[x.k].prop){const c=ptOf(x.p,x.J,limb||"rhand");return[c,[0,0,1],0,0]}const w=wpn(x.p,x.J),r=AS[x.k].prop.hit;return[w.g,w.d,r[0],r[1]]};
 const sb=seg(s[1],h.to);if(h.to)sb[0]=skin(sb[0],s[0].J[0],h.to);const c=closest(...seg(s[0],h.limb),...sb);h.gap=c[0];h.C=h.to?c[2]:lerp3(c[1],c[2],.5);
 const lim=v=>{const l=len(v),m=h.reach??.42;return l>m?mul(v,m/l):v};const arm=x=>/hand|fore/.test(x||"rhand");
 h.d={};if(arm(h.limb))h.d[h.a]=[lim(sub(h.C,c[1])),h.limb&&h.limb[0]==="l"?"l":"r"];if(!h.to)h.d[h.b]=[lim(sub(h.C,c[2])),"r"];h.clash=!h.to&&!h.limb}
function states(t){const base=AS.map((_,k)=>pose0(k,t)),hd=base.map(p=>fk(p)[I.head]);return AS.map((f,k)=>{const p=base[k],w0=f.watch;if(w0!==undefined&&w0!==null)look(p,Array.isArray(w0)?w0:hd[w0]);
 for(const h of HITS){const e=h.d[k];if(!e)continue;const w=ss(h.t-.10,h.t,t)*(1-ss(h.t+.04,h.t+.22,t));if(w>0){const J=fk(p);armIK(p,e[1],add(J[I[e[1]+"hand"]],mul(e[0],w)))}}const J=fk(p);return{pose:p,J,w:wpn(p,J)}})}
for(const h of HITS){const s=states(h.t),sg=(k,limb)=>{const x=s[k];if(limb||!AS[k].prop){const c=ptOf(x.pose,x.J,limb||"rhand");return[c,[0,0,1],0,0]}return[x.w.g,x.w.d,...AS[k].prop.hit]};const sb=sg(h.b,h.to);if(h.to)sb[0]=skin(sb[0],s[h.a].J[0],h.to);const c=closest(...sg(h.a,h.limb),...sb);h.left=c[0];h.off=sub(c[2],c[1])}
// ===== 预先算好布料（固定步长，任何一帧都能单独取）=====
const DT=1/120,NB=Math.ceil(END/DT)+3,bake=AS.map(()=>[]),tips=AS.map(()=>[]),EV=[];
{const pv=AS.map(()=>({}));for(let s=-150;s<NB;s++){const t=Math.max(0,s*DT),st=states(t);st.forEach((x,k)=>{const f=AS[k],J=x.J,cap=[];for(const d of["l","r"]){cap.push([J[I[d+"thigh"]],J[I[d+"shin"]],.112],[J[I[d+"shin"]],J[I[d+"foot"]],.082])}const K=(b,u)=>lerp3(J[I["l"+b]],J[I["r"+b]],u);cap.push([J[I.lshin],J[I.rshin],.10],[J[I.lfoot],J[I.rfoot],.075],[lerp3(J[I.lthigh],J[I.lshin],.5),lerp3(J[I.rthigh],J[I.rshin],.5),.115],[lerp3(J[I.lshin],J[I.lfoot],.5),lerp3(J[I.rshin],J[I.rfoot],.5),.085]);cap.push([J[0],add(J[0],q.rot(x.pose.r[0],[0,-.05,0])),.13]);
 const torso=[[J[1],add(J[2],q.rot(x.pose.r[2],[0,.16,0])),.135]];const wind=(a,b,c)=>[.9+.9*Math.sin(t*1.7+b*2.+a),.15*Math.sin(t*3+a*4),.7*Math.sin(t*2.3+c*3+a*2)];
 f.cl.forEach(c=>{const caps=c.legs?cap:c.arm?[[J[I[c.arm+"fore"]],J[I[c.arm+"hand"]],.05]]:c.back?[...torso,[add(J[4],q.rot(x.pose.r[4],[0,.08,0])),add(J[4],q.rot(x.pose.r[4],[0,.081,0])),.092]]:torso;c.step(DT,{pose:x.pose,J},caps,wind)});
 if(s>=0){bake[k].push(f.cl.map(c=>c.x.slice()));if(f.prop)tips[k].push(f.prop.tip.map(z=>add(x.w.g,mul(x.w.d,z))));
  for(const d of["l","r"]){const p=J[I[d+"toe"]],o=pv[k][d];if(o){const v=Math.hypot(p[0]-o.p[0],p[2]-o.p[2])/DT;const down=p[1]<.075;if(down&&!o.down)EV.push({t,p:[p[0],0,p[2]],a:clamp(.35+(o.p[1]-p[1])/DT*.22,.3,1.3)});else if(down&&v>2.5&&t-(o.l||0)>.07){EV.push({t,p:[p[0],0,p[2]],a:clamp(v*.11,.2,.7)});o.l=t}pv[k][d]={p,down,l:o.l}}else pv[k][d]={p,down:true}}}})}}
(o.splash||[]).forEach(e=>EV.push({t:e.t,p:[e.x,0,e.z||0],a:e.a||1}));EV.sort((a,b)=>a.t-b.t);
// ===== 成片时间 → 动作时间（顿帧、慢动作）=====
const MAP=[[0,0]];{let u=0;const ds=.001;for(let t=0;t<END;t+=ds){let sp=1;for(const h of HITS)if(t>=h.t&&t<h.t+.006)sp=.006/h.stop;for(const[a,b,v]of SLOW)if(t>=a&&t<b)sp=Math.min(sp,v);u+=ds/sp;MAP.push([u,t+ds])}}
const DUR=Math.floor(MAP[MAP.length-1][0]*30)/30;const t2u=t=>MAP[Math.min(MAP.length-1,Math.max(0,Math.round(t/.001)))][0];
function u2t(u){let a=0,b=MAP.length-1;while(b-a>1){const m=(a+b)>>1;MAP[m][0]<=u?a=m:b=m}return mix(MAP[a][1],MAP[b][1],clamp((u-MAP[a][0])/(MAP[b][0]-MAP[a][0]||1)))}
// ===== 场景 =====
const R=new T.WebGLRenderer({antialias:false,preserveDrawingBuffer:true});R.setSize(W,H,false);R.outputColorSpace=T.LinearSRGBColorSpace;R.autoClear=false;document.body.append(R.domElement);R.domElement.style.cssText=live?"max-width:100vw;max-height:100vh;display:block;margin:auto":"display:block";
const world=new T.Group(),scene=new T.Scene();scene.add(world);const cam=new T.PerspectiveCamera(34,W/H,.05,400);
const cast=new T.Group();world.add(cast);const vis=AS.map(a=>new Visual(cast,a));
const skyM=new T.ShaderMaterial({side:T.DoubleSide,depthWrite:false,uniforms:{uT:G.uT,...U},vertexShader:`varying vec3 d;void main(){d=position;vec4 p=projectionMatrix*viewMatrix*vec4((modelMatrix*vec4(position,0.)).xyz*200.+cameraPosition,1.);gl_Position=p;}`,fragmentShader:SKY+`varying vec3 d;void main(){gl_FragColor=vec4(sky(normalize(d)),1.);}`});
const sky=new T.Mesh(new T.SphereGeometry(1,64,40),skyM);sky.frustumCulled=false;sky.renderOrder=-10;world.add(sky);
const rt=(w,h,s=0)=>new T.WebGLRenderTarget(w,h,{type:T.HalfFloatType,samples:s,minFilter:T.LinearFilter,magFilter:T.LinearFilter});
const RF=rt(W/2,H/2,4),MA=rt(W,H,4),AC=new T.WebGLRenderTarget(W,H,{type:T.FloatType}),B1=rt(W/4,H/4),B2=rt(W/4,H/4);
const RN=20,rings=Array.from({length:RN},()=>new T.Vector4(0,0,-1,0));
const waterM=new T.ShaderMaterial({uniforms:{...U,uT:G.uT,tR:{value:RF.texture},uRes:{value:new T.Vector2(W,H)},uRing:{value:rings},uFlash:G.uFlash,uFlashP:G.uFlashP},vertexShader:`varying vec3 p;void main(){p=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);}`,
fragmentShader:NOISE+`uniform float uT,uFlash;uniform vec3 deep,mist;uniform vec3 uFlashP;uniform sampler2D tR;uniform vec2 uRes;uniform vec4 uRing[${RN}];varying vec3 p;
float hh(vec2 x){return vn(x*2.1+vec2(uT*.35,uT*.2))*.5+vn(x*5.3-vec2(uT*.5,-uT*.3))*.22+vn(x*13.+uT*.8)*.06;}
void main(){vec2 x=p.xz;float ds=distance(cameraPosition,p);float e=.02+ds*.003;float h0=hh(x);vec2 g=vec2(hh(x+vec2(e,0.))-h0,hh(x+vec2(0.,e))-h0)/e*.045;float foam=0.;
 for(int i=0;i<${RN};i++){vec4 r=uRing[i];if(r.w<=0.)continue;vec2 d=x-r.xy;float l=length(d)+1e-4,a=r.z;float w=1.35*a+.05;float k=exp(-pow((l-w)/(.07+.16*a),2.))*r.w*exp(-a*1.9)/(1.+l*.8);g+=d/l*cos((l-w)*42.)*k*.55;foam+=k*smoothstep(.72,1.,cos((l-w)*42.))*.5;}
 vec3 n=normalize(vec3(-g.x,1.,-g.y)),V=normalize(cameraPosition-p);vec2 uv=gl_FragCoord.xy/uRes;vec2 o=n.xz*vec2(.22,.42)/(1.+ds*.06);vec3 rf=texture2D(tR,clamp(uv+vec2(o.x,-abs(o.y)*.0+o.y),.002,.998)).rgb;
 float fr=.42+.58*pow(1.-max(dot(n,V),0.),3.);vec3 c=mix(deep,rf*vec3(.86,.94,.97),fr);c+=foam*mist*1.05;float fd=distance(uFlashP,p);c+=vec3(1.,.75,.45)*uFlash*.35/(1.+fd*fd*2.5);
 c=mix(c,mist*1.07,1.-exp(-max(ds-6.,0.)*.022));gl_FragColor=vec4(c,1.);}`});
const water=new T.Mesh(new T.PlaneGeometry(600,600).rotateX(-Math.PI/2),waterM);
// 实地：同一束光照下的投影阴影
const SHN=1024,SH=new T.WebGLRenderTarget(SHN,SHN),lcam=new T.OrthographicCamera(-6,6,6,-6,.1,60),shM=new T.MeshBasicMaterial({color:0xffffff,side:T.DoubleSide}),LVP=new T.Matrix4();
const floorM=new T.ShaderMaterial({uniforms:{...U,tS:{value:SH.texture},uL:{value:LVP},uFlash:G.uFlash,uFlashP:G.uFlashP},vertexShader:`varying vec3 p;void main(){p=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);}`,
fragmentShader:NOISE+`uniform sampler2D tS;uniform mat4 uL;uniform float uFlash;uniform vec3 floor_,mist,shade,uFlashP;varying vec3 p;void main(){vec4 l=uL*vec4(p,1.);vec2 u=l.xy*.5+.5;float s=0.;for(int i=0;i<16;i++){float a=float(i)*2.4,r=sqrt(float(i)+.5)/4.;s+=texture2D(tS,u+vec2(cos(a),sin(a))*r*.0045).r/16.;}
 if(u.x<0.||u.x>1.||u.y<0.||u.y>1.)s=0.;float ds=distance(cameraPosition,p);vec3 c=floor_*(.93+.10*fbm(p.xz*1.3)+.05*(vn(p.xz*24.)-.5)*exp(-ds*.12));c*=mix(vec3(1.),shade*.85,s);float fd=distance(uFlashP,p);c+=vec3(1.,.75,.45)*uFlash*.2/(1.+fd*fd*2.5);c=mix(c,mist*1.07,1.-exp(-max(ds-7.,0.)*.045));gl_FragColor=vec4(c,1.);}`.replace(/floor_/g,"flr")});floorM.uniforms.flr=U.floor;
if(floor)water.material=floorM;scene.add(water);

// 刀光与墨痕
const TN=26,trails=AS.map((ac,ix)=>{if(!ac.prop)return null;const k=(ac.o.trail||ac.prop.trail)==="ink"?1:0;const g=new T.BufferGeometry();g.setAttribute("position",new T.BufferAttribute(new Float32Array(TN*6),3));g.setAttribute("a",new T.BufferAttribute(new Float32Array(TN*4),2));const id=[];for(let i=0;i<TN-1;i++)id.push(i*2,i*2+1,i*2+2,i*2+2,i*2+1,i*2+3);g.setIndex(id);
 const m=new T.ShaderMaterial({side:T.DoubleSide,transparent:true,depthWrite:false,blending:k?T.NormalBlending:T.AdditiveBlending,vertexShader:`attribute vec2 a;varying vec2 v;varying float s;void main(){v=vec2(a.x,mod(float(gl_VertexID),2.));s=a.y;gl_Position=projectionMatrix*viewMatrix*modelMatrix*vec4(position,1.);}`,
 fragmentShader:NOISE+(k?`varying vec2 v;varying float s;void main(){float f=max(1.-v.x,0.);float b=fbm(vec2(v.x*3.,v.y*26.));float a=smoothstep(v.x*.8-.12,v.x*.8+.3,b+.12)*smoothstep(1.,.45,v.x)*smoothstep(0.,.12,v.y)*smoothstep(1.,.93,v.y)*s*pow(f,.55);gl_FragColor=vec4(vec3(.02,.025,.035),a*.93);}`:`varying vec2 v;varying float s;void main(){float f=max(1.-v.x,0.);float e=pow(v.y,3.);float b=.6+.4*vn(vec2(v.x*4.,v.y*30.));gl_FragColor=vec4((vec3(.45,.75,.85)*.55*v.y+vec3(1.,1.05,1.)*e)*b*f*f*s,1.);}`)});
 const o=new T.Mesh(g,m);o.frustumCulled=false;o.renderOrder=5;world.add(o);o.k=k;return o});
const rnd=s=>{const x=Math.sin(s*127.1+311.7)*43758.5453;return x-Math.floor(x)};
// 水珠、火花、落花：都由时间直接算出位置
const PN=2600,pg=new T.BufferGeometry();for(const[n,s]of[["position",3],["col",4],["sz",1]])pg.setAttribute(n,new T.BufferAttribute(new Float32Array(PN*s),s));
const pts=new T.Points(pg,new T.ShaderMaterial({transparent:true,depthWrite:false,uniforms:{},vertexShader:`attribute vec4 col;attribute float sz;varying vec4 c;void main(){c=col;gl_Position=projectionMatrix*viewMatrix*modelMatrix*vec4(position,1.);gl_PointSize=sz*${H}./gl_Position.w;}`,fragmentShader:`varying vec4 c;void main(){float d=length(gl_PointCoord-.5);gl_FragColor=vec4(c.rgb,c.a*smoothstep(.5,.25,d));}`}));pts.frustumCulled=false;pts.renderOrder=6;world.add(pts);
const SN=90,sg=new T.BufferGeometry();sg.setAttribute("position",new T.BufferAttribute(new Float32Array(SN*18),3));sg.setAttribute("a",new T.BufferAttribute(new Float32Array(SN*6),1));const sparks=new T.Mesh(sg,new T.ShaderMaterial({side:T.DoubleSide,transparent:true,depthWrite:false,blending:T.AdditiveBlending,vertexShader:`attribute float a;varying float v;void main(){v=a;gl_Position=projectionMatrix*viewMatrix*modelMatrix*vec4(position,1.);}`,fragmentShader:`varying float v;void main(){gl_FragColor=vec4(vec3(1.6,1.15,.6)*v,1.);}`}));sparks.frustumCulled=false;sparks.renderOrder=7;world.add(sparks);
function particles(t){let n=0;const P0=pg.attributes.position.array,C=pg.attributes.col.array,S=pg.attributes.sz.array;const put=(p,c,s)=>{if(n>=PN)return;P0.set(p,n*3);C.set(c,n*4);S[n++]=s};
 EV.forEach((e,i)=>{const a=t-e.t;if(a<0||a>1)return;const m=floor?(e.a>.6?Math.round(e.a*16):0):Math.round(14+e.a*34);for(let j=0;j<m;j++){const s=i*97+j*3.7,an=rnd(s)*6.283,sp=(.3+rnd(s+1))*e.a*1.5,vy=(1.0+2.2*rnd(s+2))*Math.sqrt(e.a),y=vy*a-4.9*a*a;if(y<0)continue;put([e.p[0]+Math.cos(an)*(.05+sp*a),y,e.p[2]+Math.sin(an)*(.05+sp*a)],floor?[...E.floor.map(x=>x*1.12),.5*(1-a)]:[.86,.94,.95,.85],(floor?.02:.010)+.014*rnd(s+3))}});
 if(fall)for(let j=0;j<fall.n;j++){const s=j*5.13+900,L=9,ph=(rnd(s)*L+t*fall.speed*(.9+.5*rnd(s+1)))%L,x=(fall.x||0)-7+rnd(s+2)*15+t*.55+.3*Math.sin(t*1.6+s),y=5.2-ph*.6+.12*Math.sin(t*2+s*2),z=-6+rnd(s+3)*10;if(y<.02)continue;put([x,y,z],[...fall.color,.9],fall.size*(1+.55*rnd(s+4)))}
 pg.setDrawRange(0,n);for(const k of["position","col","sz"])pg.attributes[k].needsUpdate=true;
 const A=sg.attributes.position.array,al=sg.attributes.a.array;A.fill(0);al.fill(0);const h=HITS.find(h=>t>=h.t&&t<h.t+.32);if(h){const a=t-h.t+.012;for(let j=0;j<SN;j++){const s=j*2.3+h.t*77,an=rnd(s)*6.283,el=(rnd(s+1)-.35)*2,sp=(2.2+7*rnd(s+2)**2)*h.pow**.5,life=.10+.2*rnd(s+3);if(a>life)continue;const d=[Math.cos(an)*Math.cos(el),Math.sin(el),Math.sin(an)*Math.cos(el)*.8],pos=b=>[h.C[0]+d[0]*sp*b,h.C[1]+d[1]*sp*b-4.9*b*b,h.C[2]+d[2]*sp*b],p1=pos(a),p0=pos(Math.max(0,a-.025)),w=.0045*(1-a/life)+.001,ax=[-d[1],d[0],0],l=len(ax)||1,o=mul(ax,w/l),f=1-a/life;const Q=[add(p0,o),sub(p0,o),add(p1,o),add(p1,o),sub(p0,o),sub(p1,o)];Q.forEach((v,m)=>{A.set(v,(j*6+m)*3);al[j*6+m]=m==2||m==3||m==5?f:f*.1})}}sg.attributes.position.needsUpdate=sg.attributes.a.needsUpdate=true}
// ===== 镜头：shots=[{at, cam:c=>({p:[x,y,z], a:[x,y,z], f:视角})}] =====
const CUT=SHOTS.slice(1).map(s=>s.at),shotAt=t=>CUT.filter(c=>c<=t).length;
function camera(t,u){const n=shotAt(t),t0=SHOTS[n].at||0,t1=n<CUT.length?CUT[n]:END,k=clamp((u-t2u(t0))/(t2u(t1)-t2u(t0)));
 // sm(f)：对时间函数取平滑，跟拍不抖；x(i)/z(i)：第 i 个人的平滑位置；mid/gap：前两人的中点和距离
 const sm=f=>{let s=0;for(let i=-4;i<=4;i++)s+=f(clamp(t+i*.03,t0,t1));return s/9},pos=(i,z)=>AS[i].t.at(z).p;
 const c={k,t,u,fit:(w,f=36)=>w/2/Math.tan(f*Math.PI/360)/(W/H),sm,mix,ss,pos,x:i=>sm(z=>pos(i,z)[0]),y:i=>sm(z=>pos(i,z)[1]),z:i=>sm(z=>pos(i,z)[2])};c.mid=NA>1?sm(z=>(pos(0,z)[0]+pos(1,z)[0])/2):c.x(0);c.gap=NA>1?sm(z=>Math.hypot(pos(0,z)[0]-pos(1,z)[0],pos(0,z)[2]-pos(1,z)[2])):0;
 const{p,a,f}=SHOTS[n].cam(c);let sh=[0,0];for(const h of HITS){const d=u-t2u(h.t);if(d>=0&&d<.38){const A=.045*h.pow*(o.shake??1)*Math.exp(-d*11);sh[0]+=A*Math.sin(d*95+h.t*9);sh[1]+=A*Math.cos(d*83+h.t*5)}}
 cam.position.set(p[0]+sh[0],Math.max(.12,p[1]+sh[1]),p[2]);cam.fov=f||36;cam.updateProjectionMatrix();cam.lookAt(a[0]+sh[0]*.6,a[1]+sh[1]*.6,a[2]);cam.updateMatrixWorld();return c}
// ===== 后期 =====
const quad=new T.Mesh(new T.PlaneGeometry(2,2)),qs=new T.Scene(),qc=new T.Camera();quad.frustumCulled=false;qs.add(quad);
const pass=(fs,un,ex={})=>new T.ShaderMaterial({depthTest:false,depthWrite:false,uniforms:un,vertexShader:`varying vec2 v;void main(){v=uv;gl_Position=vec4(position.xy,0.,1.);}`,fragmentShader:`varying vec2 v;`+fs,...ex});
const addM=pass(`uniform sampler2D t;uniform float w;void main(){gl_FragColor=vec4(texture2D(t,v).rgb*w,1.);}`,{t:{value:MA.texture},w:{value:1}},{blending:T.CustomBlending,blendSrc:T.OneFactor,blendDst:T.OneFactor,transparent:true});
const blur=pass(`uniform sampler2D t;uniform vec2 d;uniform float th;void main(){vec3 s=vec3(0.);float W=0.;for(int i=-9;i<=9;i++){float g=exp(-float(i*i)/32.);vec3 c=texture2D(t,v+d*float(i)).rgb;if(th>0.)c=max(c-th,0.);s+=c*g;W+=g;}gl_FragColor=vec4(s/W,1.);}`,{t:{value:null},d:{value:new T.Vector2()},th:{value:0}});
const fin=pass(NOISE+`uniform sampler2D t,b;uniform float uF,uFade;void main(){vec3 c=texture2D(t,v).rgb+texture2D(b,v).rgb*.9;c=mix(vec3(dot(c,vec3(.3,.59,.11))),c,1.10);c=c*c*(3.-2.*clamp(c,0.,1.))*.35+c*.65;vec2 q=v-.5;c*=1.-.55*dot(q,q)*1.3;c*=.975+.05*vn(v*vec2(960.,540.));c+=(h21(v*vec2(1920.,1080.)+uF)-.5)*.022;gl_FragColor=vec4(c*uFade,1.);}`,{t:{value:AC.texture},b:{value:B2.texture},uF:{value:0},uFade:{value:1}});
const run=(m,target)=>{quad.material=m;R.setRenderTarget(target);R.render(qs,qc)};
function draw(u,w){const t=clamp(u2t(u),0,END);G.uT.value=t;const st=states(t);const x=clamp(t/DT,0,NB-2),i=Math.floor(x),f=x-i;vis.forEach((v,k)=>v.update(st[k],bake[k][i].map((A,m)=>{const B=bake[k][i+1][m],o=new Float32Array(A.length);for(let j=0;j<A.length;j++)o[j]=A[j]+(B[j]-A[j])*f;return o})));
 trails.forEach((o,k)=>{if(!o)return;const L=o.k?.26:.13,P0=o.geometry.attributes.position.array,A=o.geometry.attributes.a.array;for(let j=0;j<TN;j++){const s=clamp((t-j/(TN-1)*L)/DT,0,NB-2),a=Math.floor(s),g=s-a,p=lerp3(tips[k][a][0],tips[k][a+1][0],g),e=lerp3(tips[k][a][1],tips[k][a+1][1],g),v=len(sub(tips[k][a+1][1],tips[k][a][1]))/DT;P0.set([...p,...e],j*6);const q0=ss(9,24,v);A.set([j/(TN-1),q0,j/(TN-1),q0],j*4)}o.geometry.attributes.position.needsUpdate=o.geometry.attributes.a.needsUpdate=true});
 particles(t);let fl=0;for(const h of HITS){const d=u-t2u(h.t);if(d>=0&&d<.4){fl=h.pow*1.1*Math.exp(-d*13)*(h.clash?1:.35);G.uFlashP.value.set(...h.C)}}G.uFlash.value=fl;
 const act=EV.filter(e=>t>=e.t&&t-e.t<2.2).sort((a,b)=>b.a*Math.exp(-(t-b.t)*1.5)-a.a*Math.exp(-(t-a.t)*1.5));for(let j=0;j<RN;j++){const e=act[j];e?rings[j].set(e.p[0],e.p[2],t-e.t,e.a):rings[j].set(0,0,0,0)}
 const cc=camera(t,u);if(floor){const off=world.children.filter(x=>x!==cast&&x.visible);off.forEach(x=>x.visible=false);water.visible=false;const L=U.sun.value,cx=cc.mid,cz=NA?pos0z(t):0;lcam.position.set(cx+L.x*20,L.y*20,cz+L.z*20);lcam.lookAt(cx,0,cz);lcam.updateMatrixWorld();LVP.multiplyMatrices(lcam.projectionMatrix,lcam.matrixWorldInverse);scene.overrideMaterial=shM;R.setRenderTarget(SH);R.clear();R.render(scene,lcam);scene.overrideMaterial=null;off.forEach(x=>x.visible=true);water.visible=true}
 else{world.scale.y=-1;water.visible=false;R.setRenderTarget(RF);R.clear();R.render(scene,cam);world.scale.y=1;water.visible=true}R.setRenderTarget(MA);R.clear();R.render(scene,cam);addM.uniforms.w.value=w;run(addM,AC)}
const pos0z=t=>AS.reduce((s,a)=>s+a.t.at(t).p[2],0)/NA;const shotOf=u=>shotAt(u2t(u));
window.SUB=live?1:draft?3:14;window.__size=[W,H];window.__duration=DUR;window.__ready=Promise.resolve();
window.__seek=u=>{R.setRenderTarget(AC);R.setClearColor(0,0);R.clear();const s0=shotOf(u);const us=[];for(let i=0;i<SUB;i++){const v=u+(i/SUB-.0)*.5/30;us.push(shotOf(v)==s0?v:u)}for(const v of us)draw(Math.min(v,DUR),1/SUB);
 blur.uniforms.t.value=AC.texture;blur.uniforms.th.value=.80;blur.uniforms.d.value.set(1.6/(W/4),0);run(blur,B1);blur.uniforms.t.value=B1.texture;blur.uniforms.th.value=0;blur.uniforms.d.value.set(0,1.6/(H/4));run(blur,B2);
 fin.uniforms.uF.value=Math.round(u*30);fin.uniforms.uFade.value=(o.fadeIn===0?1:ss(-.05,o.fadeIn??.35,u))*(o.fadeOut===0?1:1-ss(DUR-(o.fadeOut??.5),DUR-.05,u));run(fin,null);R.getContext().finish()};
// ===== 给配音和检查用的信息 =====
const swings=[];AS.forEach((a,k)=>{if(!a.prop)return;const v=i=>len(sub(tips[k][i+1][1],tips[k][i][1]))/DT;let last=-1;for(let i=6;i<NB-8;i++){const s=v(i);if(s>22&&s>=v(i-3)&&s>v(i+3)&&i*DT-last>.18){last=i*DT;swings.push({u:+t2u(i*DT).toFixed(3),v:+s.toFixed(1),x:+tips[k][i][1][0].toFixed(2)})}}});
window.__info={dur:DUR,hits:HITS.map(h=>({t:h.t,u:+t2u(h.t).toFixed(3),pow:h.pow,kind:h.clash?"clash":"body",x:+h.C[0].toFixed(2),gap:+h.gap.toFixed(2),left:+h.left.toFixed(2)})),shots:SHOTS.map(s=>+t2u(s.at||0).toFixed(2)),swings,steps:EV.map(e=>({u:+t2u(e.t).toFixed(3),a:+e.a.toFixed(2),x:+e.p[0].toFixed(2)})),ground:floor?"floor":"water"};
for(const h of HITS)if(h.left>.12)console.warn(`交锋 t=${h.t}：接触误差 ${h.left.toFixed(2)} 米（没碰到或穿过去了）。把 ${h.a} 号的 warp x 改 ${h.off[0]>=0?"+":""}${h.off[0].toFixed(2)}、z 改 ${h.off[2]>=0?"+":""}${h.off[2].toFixed(2)}${Math.abs(h.off[1])>.15?`；高度还差 ${h.off[1].toFixed(2)}，换打击部位或动作`:""}`);
if(live){let u=+(new URLSearchParams(location.search).get("t")||0),on=true,z=performance.now();addEventListener("keydown",e=>{if(e.key===" ")on=!on;if(e.key==="ArrowRight")u+=.1;if(e.key==="ArrowLeft")u-=.1});const lp=n=>{if(on)u+=(n-z)/1000;z=n;u=(u%DUR+DUR)%DUR;__seek(u);requestAnimationFrame(lp)};requestAnimationFrame(lp)}
}
window.ACTION={run,LOOKS};
})();
