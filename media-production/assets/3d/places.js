/*
 * places.js —— 有建筑、道路、流水、树和动物的实景（配合 rt.js + world.js）。样子见 references/places.jpg，讲解见 references/places.md。
 *
 *   RT.run({ aperture: 0, maxLight: 8, spp: 48, glsl: RT.place("city"),
 *     frame: (t) => ({ cam, tgt, uniforms: RT.placeWorld("city", { sun: [-60, 8], time: t }) }) });
 *
 * 1 个单位 = 1 米（world.js 的大场景是 100 米，两者不能混用）。镜头默认朝 +z 看。
 * RT.placeWorld 接受 RT.world 的天空和天气参数：sun night haze fog fogTop clouds wind rain snowfall flash rainbow birds expo time；fogTop 单位是米
 * 另有 p: [a,b,c,d]，每种场景含义不同：
 *   city       城市天际线，z<0 是水面      p: [中心楼高倍数, 夜间亮灯比例, 0, 0]
 *   street     街道，沿 z 走              p: [积水 0..1, 招牌亮度, 行人和车的密度 0..1, 0]
 *   pagoda     古塔和庭院，塔在原点        p: [层数 1..7, 灯火亮度, 0, 0]
 *   road       山间公路                   p: [草的枯黄 0..1, 树的密度 0..1, 车 0/1, 0]
 *   river      河谷                       p: [水流速度, 树的密度 0..1, 秋色 0..1, 0]
 *   waterfall  瀑布，崖在 z=0              p: [水量 0..1, 高度(米), 0, 0]
 *   surf       卷浪，浪向镜头推来          p: [浪高(米), 卷曲 0..1, 破碎位置(米), 0]
 *   tornado    平原龙卷风                 p: [粗细倍数, 弯曲, 0, 0]
 *   oak        近景阔叶树                 p: [秋色 0..1, 风 0..1, 叶量 0..1, 0]
 *   horse      草原上的马                 p: [步频(圈/秒), 毛色 0 棕 1 黑 2 白, 数量 1..3, 0]
 * 自己写新场景：照任意一段的写法给出 map、surf，用 RT.placeFrom(glsl) 编译。
 */
(function () {
  const COMMON = RT.SKY + RT.FIELD + `
uniform vec4 uPl;
#define TM uSea.z
struct S{ vec3 alb; float f0; float rough; vec3 em; };           // 颜色、镜面反射率（0 = 不反射）、粗糙度、自发光
const vec3 LAMP=vec3(1.,.62,.30);
float lampsOn(){ return max(uAir.z,smoothstep(.10,-.02,uSun.y)); } // 天黑后灯亮
float box(vec3 p,vec3 b){ p=abs(p)-b; return length(max(p,0.))+min(max(p.x,max(p.y,p.z)),0.); }
float box2(vec2 p,vec2 b){ p=abs(p)-b; return length(max(p,0.))+min(max(p.x,p.y),0.); }
float cap(vec3 p,vec3 a,vec3 b,float r){ p-=a; b-=a; return length(p-b*clamp(dot(p,b)/dot(b,b),0.,1.))-r; }
float cone(vec3 p,vec3 a,vec3 b,float r1,float r2){ p-=a; b-=a; float h=clamp(dot(p,b)/dot(b,b),0.,1.); return length(p-b*h)-mix(r1,r2,h); }
float cyl(vec3 p,float r,float h){ vec2 d=vec2(length(p.xz)-r,abs(p.y)-h); return min(max(d.x,d.y),0.)+length(max(d,0.)); }
mat2 rot(float a){ float c=cos(a),s=sin(a); return mat2(c,-s,s,c); }
void add(inout vec2 r,float d,float id){ if(d<r.x) r=vec2(d,id); }
float gT=0.; // 当前光线走了多远：越远，跨格子的步子越大
vec2 map(vec3 p); void surf(vec3 p,float id,float t,inout vec3 n,inout S s);
`;
  const COMMON2 = `
#ifndef FAR
#define FAR 900.
#endif
#ifndef STEPS
#define STEPS 200
#endif
#ifndef FAR_ID
#define FAR_ID 1.   // 远得算不动的地面当成哪种材质
#endif
#ifndef HAZE
#define HAZE .00045
#endif
float march(vec3 ro,vec3 rd,float far,int n,out float id){ float t=.03; id=0.; vec2 h; for(int i=0;i<n;i++){ gT=t; h=map(ro+rd*t); if(h.x<.0004*t+.0012){ id=h.y; return t; } t+=h.x; if(t>far) return -1.; } id=h.y; return (rd.y<0.||t>25.&&rd.y<.09)&&h.x<.015*t&&h.y>0.?t:-1.; }
vec3 nrm(vec3 p,float t){ float e=.002+.0006*t; vec2 k=vec2(1,-1); return normalize(k.xyy*map(p+k.xyy*e).x+k.yyx*map(p+k.yyx*e).x+k.yxy*map(p+k.yxy*e).x+k.xxx*map(p+k.xxx*e).x); }
float sunVis(vec3 p){ if(uSun.y<-.02) return 0.; float id; vec3 d=normalize(uSun+.010*(vec3(rnd(),rnd(),rnd())-.5)); if(march(p,d,min(FAR,400.),90,id)>0.) return 0.; float s=1.; if(uCloud.x>0.&&uSun.y>.03){ vec3 q=p*.01+uSun*((uCloud.y+2.5)/uSun.y); s*=exp(-cloudD(q,false)*4.5); } return s; }
#ifndef HAS_LAMPS
vec3 lamps(vec3 p,vec3 n){ return vec3(0); }
#endif
#ifndef HAS_VOLUME
vec4 volume(vec3 ro,vec3 rd,float t){ return vec4(0,0,0,1); }
#endif
// 第二次弹射、倒影里看到的东西：不再追阴影，省时间
vec3 cheap(vec3 p,vec3 rd,float id,float t){ vec3 n=nrm(p,t); S s=S(vec3(.3),0.,1.,vec3(0)); surf(p,id,t,n,s); return s.em+s.alb*(uSunE*max(dot(n,uSun),0.)*.6+dome(normalize(n+vec3(0,.6,0)))*.55+lamps(p,n))+s.f0*skyBase(normalize(vec3(rd.x,abs(rd.y)+.1,rd.z)),false); }
vec3 air(vec3 c,vec3 ro,vec3 rd,float t){ vec3 s=dome(normalize(vec3(rd.x,max(rd.y,0.)*.3+.05,rd.z))),T=exp(-t*HAZE*uAir.y*vec3(.75,.95,1.3)); c=c*T+s*(1.-T)*.92;
  if(uFogK.x>0.){ float k=1./max(uFogK.y,.5),a=uFogK.x*.11*exp(-max(ro.y,0.)*k),dy=rd.y*k,od=a*(abs(dy*t)<1e-3?t:(1.-exp(-dy*t))/dy),f=exp(-clamp(od,0.,30.)); float mu=dot(rd,uSun); vec3 am=dome(normalize(vec3(rd.x*.4,.6,rd.z*.4)))*1.05+uSunE*(.04+.20*pow(max(mu,0.),6.))+LAMP*.012*lampsOn(); c=c*f+am*(1.-f); } return c; }
vec3 shade(vec3 ro,vec3 rd,float t,float id){ vec3 p=ro+rd*t,n=nrm(p,t); S s=S(vec3(.3),0.,1.,vec3(0)); surf(p,id,t,n,s); if(dot(n,rd)>-.02) n=normalize(n-rd*(dot(n,rd)+.03)); vec3 q=p+n*(.012+.0012*t),L=s.em; float nl=dot(n,uSun); float vis=nl>0.||s.f0>.03?sunVis(q):0.;
  L+=s.alb*(uSunE*max(nl,0.)*vis+lamps(p,n)+uFall.z*vec3(1.2,1.3,1.7)*max(n.y,0.)); float i2; vec3 d=cosDir(n); float b=march(q,d,60.,28,i2); L+=s.alb*(b>0.?min(cheap(q+d*b,d,i2,b+t),vec3(4.)):dome(d));
  if(s.f0>0.){ float F=s.f0+(1.-s.f0)*pow(1.-max(dot(n,-rd),0.),5.)*(1.-s.rough*.8); vec3 r=normalize(reflect(rd,n)+s.rough*s.rough*(vec3(rnd(),rnd(),rnd())-.5)*1.6); if(dot(r,n)<.01) r=normalize(r+n*(.02-dot(r,n))); float tr=march(q,r,FAR,90,i2); vec3 R=tr>0.?air(cheap(q+r*tr,r,i2,tr+t),q,r,tr):sky(q*.01,normalize(vec3(r.x,abs(r.y)+.003,r.z)),false); float m=max(dot(r,uSun),0.); if(tr<0.) R+=uSunE*vis*(pow(m,900.)*16.+pow(m,120.)*.5)*(1.-s.rough); L=mix(L,R,F); }
  return L; }
vec3 radiance(vec3 ro,vec3 rd){ float id,t=march(ro,rd,FAR,STEPS,id); vec3 c; if(t<0.&&rd.y<-.0005){ float g=max(ro.y,.5)/-rd.y; vec3 n=vec3(0,1,0),q=vec3(ro.x+rd.x*g,0.,ro.z+rd.z*g); S s=S(vec3(.1),0.,1.,vec3(0)); surf(q,FAR_ID,g,n,s); float F=s.f0>0.?s.f0+(1.-s.f0)*pow(1.-max(dot(n,-rd),0.),5.)*.75:0.; c=mix(s.alb*(uSunE*max(uSun.y,0.)+dome(vec3(0,1,0)))+s.em,skyBase(normalize(vec3(rd.x,abs(rd.y)+.06,rd.z)),false),F); c=air(c,ro,rd,g); } else if(t>0.) c=air(shade(ro,rd,t,id),ro,rd,t); else { c=sky(ro*.01,normalize(vec3(rd.x,max(rd.y,.002),rd.z)),true); if(uFogK.x>0.) c=air(c,ro,rd,1500.); c=birds(c,rd,TM); } vec4 v=volume(ro,rd,t>0.?t:FAR); c=c*v.a+v.rgb; return (c+falling(rd,TM))*uExpo; }
`;
  // ---- 几种场景共用的零件 ----
  const TREES = `
// 中远景阔叶树：树干 + 几团树冠，边缘用噪声打碎。k 是随机种子，s 是高度（米）
vec2 blobTree(vec3 p,float k,float s){ p/=s; float b=length(p-vec3(0,.62,0))-.56; if(b>.25) return vec2(b*s,11.); vec2 r=vec2(cone(p,vec3(0,-.1,0),vec3(.03,.5,.0),.035,.018),10.); float c=1e3; for(int i=0;i<6;i++){ vec3 h=hash3(vec3(k,float(i),2.)); float a=float(i)*1.05+h.x*1.4; c=smin(c,length(p-vec3(cos(a)*(.12+.14*h.y),.45+.40*h.z*(i==0?1.2:.9),sin(a)*(.12+.14*h.y)))-(.15+.09*h.x),.09); } c+=(noise(p*9.+k)-.5)*.13+(noise(p*24.+k)-.5)*.075+(noise(p*62.)-.5)*.028; add(r,c*.6,11.); return vec2(r.x*s,r.y); }
vec3 leafCol(vec3 p,float autumn,float k){ vec3 g=mix(vec3(.030,.062,.012),vec3(.105,.15,.030),noise(p*1.7)*.6+.4*noise(p*7.)); vec3 a=mix(vec3(.42,.10,.018),vec3(.55,.33,.03),fract(k*7.3)); return mix(g,a*(.5+.7*noise(p*5.)),autumn*smoothstep(.15,.6,fract(k*3.7)+autumn*.35)); }
`;
  const CAR = `
vec2 carSdf(vec3 p){ vec2 r=vec2(1e3,0.); float b=box(p-vec3(0,1.,0),vec3(1.1,1.1,2.5)); if(b>.6) return vec2(b,20.); float x=abs(p.x); float body=box(p-vec3(0,.62,0),vec3(.80,.22,2.05))-.10; body=max(body,-(length(vec2(p.y-.34,abs(p.z)-1.32))-.40)); float cab=box(p-vec3(0,1.12,-.15),vec3(.66-.28*clamp(p.y-.95,0.,1.),.26,1.05-.75*clamp(p.y-.9,0.,1.)))-.09; add(r,body,20.); add(r,cab*.8,21.); vec3 w=vec3(x-.80,p.y-.34,abs(p.z)-1.32); add(r,max(length(w.yz)-.33,abs(w.x)-.11),22.); return r; }
void carSurf(vec3 p,float id,vec3 col,inout S s){ if(id<20.5){ s.alb=col; s.f0=.05; s.rough=.1; if(p.z>2.0&&abs(p.x)>.45&&abs(p.y-.68)<.09){ s.alb=vec3(.8); s.em=vec3(1.,.9,.7)*6.*lampsOn(); } if(p.z<-2.0&&abs(p.x)>.45&&abs(p.y-.70)<.09){ s.alb=vec3(.4,.01,.01); s.em=vec3(1.,.03,.02)*2.*lampsOn(); } } else if(id<21.5){ bool g=p.y<1.36&&p.y>.96; s.alb=g?vec3(.012):col; s.f0=.06; s.rough=.05; } else { s.alb=length(vec2(p.y-.34,abs(p.z)-1.32))<.20?vec3(.45):vec3(.015); s.f0=.02; s.rough=.5; } }
`;
  const PERSON = `
vec2 person(vec3 p,float ph,float k){ p/=.92+.12*k; float b=cap(p,vec3(0,.3,0),vec3(0,1.5,0),.5); if(b>.4) return vec2(b,30.); float w=sin(ph)*.42; vec2 r=vec2(1e3,30.); add(r,cone(p,vec3(0,.95,0),vec3(0,1.40,0),.15,.17)-.02,30.); add(r,length(p-vec3(0,1.64,.01))-.105,31.); for(int i=0;i<2;i++){ float s=i==0?1.:-1.,a=w*s,kn=max(0.,sin(ph*1.+(i==0?1.3:4.44)))*.5; vec3 h=vec3(.08*s,.92,0),q=h+.45*vec3(0,-cos(a),sin(a)),f=q+.45*vec3(0,-cos(a-kn),sin(a-kn)); add(r,min(cone(p,h,q,.085,.06),cone(p,q,f,.06,.045)),32.); vec3 e=vec3(.21*s,1.38,0),el=e+.29*vec3(.12*s,-cos(a),-sin(a)); add(r,min(cap(p,e,el,.05),cap(p,el,el+.26*vec3(-.05*s,-cos(a*.6-.5),sin(.5-a*.6)),.04)),30.); } return vec2(r.x*.85,r.y); }
void personSurf(float id,float k,inout S s){ vec3 c=mix(vec3(.05,.06,.09),mix(vec3(.45,.10,.06),vec3(.50,.42,.28),fract(k*5.)),step(.5,fract(k*3.))); s.alb=id<30.5?c:id<31.5?vec3(.10,.06,.045):vec3(.035,.04,.055); }
`;
  const WATER = `
vec3 waterN(vec2 p,float f,float a,float t){ float e=.02/f+.0012*t; int n=t<30.?22:14; float h=waveH(p*f,n,TM); return normalize(vec3(-(waveH((p+vec2(e,0))*f,n,TM)-h)/e*a,1.,-(waveH((p+vec2(0,e))*f,n,TM)-h)/e*a)); }
`;
  const P = {};
  P.city = { def: { sun: [-70, 9], clouds: 0.3, p: [1, 0.36, 0, 0] }, glsl: WATER + `
#define FAR 3200.
#define STEPS 260
#define HAZE .00028
#define HAS_LAMPS
const float CE=62.;
float towerH(vec2 c,out vec2 r){ r=h2(c+13.); float d=length((c-vec2(.5,5.))*vec2(1.,.8)); return (16.+46.*r.x*r.x+(60.+190.*r.y*r.y)*exp(-d*d*.055)*uPl.x)*(.9+.2*r.x); }
vec2 map(vec3 p){ vec2 r=vec2(max(p.y,-p.z),1.); add(r,p.y+2.6,2.); if(p.y>330.) return vec2(min(r.x,p.y-300.),1.); if(p.z<-1.){ r.x=min(r.x,max(-p.z+.6,.6)); return r; }
  vec2 c=floor(p.xz/CE),q=p.xz-(c+.5)*CE,k; float h=towerH(c,k),st=fract(k.x*17.),w=18.+5.*fract(k.y*9.),e=CE*.5-max(abs(q.x),abs(q.y)),d;
  if(h>90.&&st>.72){ d=cyl(vec3(q.x,p.y-h*.5,q.y),w*.82,h*.5); d=min(d,cap(vec3(q.x,p.y,q.y),vec3(0,h,0),vec3(0,h*1.16,0),.5)); }
  else if(h>90.&&st>.48){ vec2 a=rot(p.y*.0045)*q; float b=w*(1.-.32*p.y/h); d=box(vec3(a.x,p.y-h*.5,a.y),vec3(b,h*.5,b))*.8; }
  else { float h1=h*(.55+.3*fract(k.y*5.)); d=box(vec3(q.x,p.y-h1*.5,q.y),vec3(w,h1*.5,w*(.7+.3*k.x))); d=min(d,box(vec3(q.x,p.y-h*.5,q.y),vec3(w*.72,h*.5,w*.55))); d=min(d,box(vec3(q.x-3.,p.y-h-1.5,q.y+2.),vec3(4.,2.,3.))); if(h>120.) d=min(d,cap(vec3(q.x,p.y,q.y),vec3(0,h,0),vec3(0,h+26.,0),.4)); }
  add(r,d,3.); r.x=min(r.x,max(e,0.)+.7+.003*gT); return r; }
vec3 lamps(vec3 p,vec3 n){ return LAMP*lampsOn()*.35*exp(-max(p.y,0.)*.10)*(p.z>0.?1.:0.); }
void surf(vec3 p,float id,float t,inout vec3 n,inout S s){ float on=lampsOn(); vec2 c=floor(p.xz/CE),q=p.xz-(c+.5)*CE,k; float h=towerH(c,k);
  if(id<1.5){ float e=CE*.5-max(abs(q.x),abs(q.y)); vec2 g=abs(q); bool alongZ=g.x>g.y; float u=alongZ?p.z:p.x,l=CE*.5-(alongZ?g.x:g.y),sd=alongZ?sign(q.x):sign(q.y); s.alb=e<7.?vec3(.045)*(.8+.4*noise(p*2.)):vec3(.20,.195,.185)*(.8+.4*noise(p*.6)); if(e<7.&&l<.18) s.alb=vec3(.45,.36,.08); if(e<7.&&abs(l-3.4)<.09&&fract(u*.12)<.5) s.alb=vec3(.55); if(e<7.){ float z=u*.055*sd-TM*.55,f=fract(z)-.5,hh=hash1(vec3(floor(z),c*7.+sd)); float car=smoothstep(2.2,.3,length(vec2(f/.055,l-2.4))); if(hh>.35) s.em=(sd>0.?vec3(1.,.80,.52):vec3(1.,.07,.03))*car*on*2.2; } if(n.y<.5) s.alb=vec3(.22); return; }
  if(id<2.5){ n=waterN(p.xz,.22,.16,t); s.alb=vec3(.008,.022,.028); s.f0=.025; s.rough=.12; return; }
  if(n.y>.6){ s.alb=vec3(.16,.155,.15)*(.7+.6*noise(p*.8)); return; }
  float st=fract(k.x*17.),u=h>90.&&st>.72?atan(q.x,q.y)*18.:(abs(n.x)>abs(n.z)?q.y:q.x)+.7,fl=3.9,ww=fract(k.y*31.)>.5?1.5:2.6; vec2 g=vec2(u/ww,p.y/fl),i=floor(g),f=fract(g); float r=hash1(vec3(i,c.x*31.+c.y*7.+sign(n.x+n.z)*3.)); bool curtain=fract(k.y*13.)>.38; vec3 tint=mix(vec3(.02,.035,.05),vec3(.035,.045,.042),fract(k.x*5.)),wall=mix(vec3(.34,.29,.24),vec3(.42,.42,.41),fract(k.y*7.))*(.75+.35*fract(k.x*3.)); wall*=.85+.3*noise(vec3(p.xz*.2,p.y*.05));
  bool glass=curtain?(f.x>.05&&f.y>.10):(f.x>.22&&f.x<.78&&f.y>.28&&f.y<.82); if(glass){ s.alb=tint; s.f0=curtain?.30:.10; s.rough=.03; n=normalize(n+(vec3(r,fract(r*7.),fract(r*13.))-.5)*.022); float busy=hash1(vec3(i.y,c)); float lit=step(1.-uPl.y,fract(r*3.1)*.75+busy*.25); vec3 w=mix(vec3(1.,.66,.34),vec3(.85,.93,1.),step(.72,fract(r*19.))); s.em=w*lit*on*(.06+.42*pow(fract(r*11.),2.))*(.5+.5*f.y); } else s.alb=curtain?vec3(.13,.14,.15):wall; }
`};
  P.street = { def: { sun: [160, -8], night: 1, rain: 0.45, p: [0.8, 1, 0.7, 0] }, glsl: CAR + PERSON + `
#define FAR 260.
#define STEPS 220
#define HAZE .0012
#define HAS_LAMPS
const float BL=15.;
vec2 bInfo(float s,float z,out float iz){ iz=floor(z/BL); return h2(vec2(iz,s*3.+7.)); }
vec3 hue(float h){ return h<.2?vec3(1.,.10,.16):h<.4?vec3(.10,.75,1.):h<.6?vec3(1.,.55,.10):h<.8?vec3(.95,.15,.85):vec3(.25,1.,.55); }
vec2 map(vec3 p){ float sx=p.x>0.?1.:-1.,x=abs(p.x),iz; vec2 r=vec2(p.y+(x<5.?.02*x*x*.04:0.),1.); add(r,box(vec3(x-7.6,p.y,p.z*0.),vec3(2.5,.15,9.)),2.);
  vec2 k=bInfo(sx,p.z,iz); float H=11.+floor(k.x*5.)*3.5,X=9.+.5*k.y,u=p.z-(iz+.5)*BL,e=BL*.5-abs(u),d=max(X-x,p.y-H);
  float gy=p.y-4.4,fy=(gy>0.?mod(gy,3.5):0.)-1.85,wu=mod(u+BL*.5,2.5)-1.25; float w2=gy>0.?box2(vec2(wu,fy),vec2(.62,.98)):box2(vec2(mod(u+BL*.5,5.)-2.5,p.y-1.95),vec2(2.05,1.5)); if(e<.7) w2=1.; d=max(d,-max(w2,x-X-.28)); 
  d=min(d,box2(vec2(x-X,p.y-4.25),vec2(.28,.14))); d=min(d,box2(vec2(x-X,p.y-H),vec2(.40,.28))); if(gy>0.) d=min(d,max(box(vec3(x-X,fy+1.06,wu),vec3(.13,.06,.75)),p.y-H)); add(r,d,3.);
  if(k.y>.25){ vec3 q=vec3(x-X+.75,p.y-6.6-k.x*1.5,u-3.4*(k.x-.5)); add(r,box(q,vec3(.55,1.7,.10))-.03,5.); } add(r,box(vec3(x-X+.12,p.y-3.95,u),vec3(.10,.34,BL*.42)),6.);
  float lz=mod(p.z+9.,18.)-9.; vec3 l=vec3(x-5.75,p.y,lz); add(r,min(cone(l,vec3(0),vec3(0,6.2,0),.09,.055),cap(l,vec3(0,6.2,0),vec3(-1.5,6.5,0),.045)),7.); add(r,box(l-vec3(-1.6,6.42,0),vec3(.32,.05,.12)),8.);
  float cz=floor(p.z/7.),ch=hash1(vec3(cz,sx,4.)); if(ch<uPl.z*.75) add(r,carSdf(vec3(x-4.1,p.y,(p.z-(cz+.5)*7.)*sx)).x,20.); 
  float sp=1.1*sx,pz=p.z-TM*sp,iz2=floor(pz/5.),ph=hash1(vec3(iz2,sx,9.)); if(ph<uPl.z*.6){ vec3 q=vec3(p.x-sx*(7.0+.9*fract(ph*41.)),p.y-.15,(pz-(iz2+.5)*5.)*sx); vec2 m=person(q,TM*6.5+ph*40.,fract(ph*17.)); add(r,m.x,m.y); }
  r.x=min(r.x,max(max(e+.25,.25),X-1.4-x)); return r; }
vec3 lamps(vec3 p,vec3 n){ float on=lampsOn(); if(on<=0.) return vec3(0); vec3 c=vec3(0); float z0=floor((p.z+9.)/18.)*18.; for(int i=-1;i<=1;i++)for(int k=-1;k<=1;k+=2){ vec3 l=vec3(float(k)*4.2,6.35,z0+float(i)*18.)-p; float d=dot(l,l); c+=LAMP*4.2*max(dot(n,l),0.)/(d*sqrt(d)+.4); }
  float b0=floor(p.z/BL); for(int i=-1;i<=1;i++)for(int k=-1;k<=1;k+=2){ float s=float(k); vec2 h=h2(vec2(b0+float(i),s*3.+7.)); if(h.y<=.25) continue; vec3 l=vec3(s*(8.25),6.2,(b0+float(i)+.5)*BL+3.4*(h.x-.5))-p; float d=dot(l,l); c+=hue(fract(h.x*9.))*3.2*uPl.y*max(dot(n,l),0.)/(d*sqrt(d)+.6); l.y=3.0-p.y; d=dot(l,l); c+=mix(vec3(1.,.75,.45),hue(fract(h.y*9.)),.35)*1.3*uPl.y*max(dot(n,l),0.)/(d*sqrt(d)+.8); } return c*on; }
void surf(vec3 p,float id,float t,inout vec3 n,inout S s){ float sx=p.x>0.?1.:-1.,x=abs(p.x),iz,on=lampsOn(); vec2 k=bInfo(sx,p.z,iz); float u=p.z-(iz+.5)*BL,X=9.+.5*k.y;
  if(id<2.5){ float g=noise(p*38.); if(id<1.5){ s.alb=vec3(.050,.050,.053)*(.6+.8*g); if(x<.09&&fract(p.z*.16)<.55||abs(x-3.05)<.05) s.alb=vec3(.5)*(.6+.4*g); } else { vec2 q=fract(p.xz/vec2(.8,.8)); s.alb=vec3(.17,.165,.155)*(.7+.5*g)*(min(q.x,q.y)<.03?.5:1.); } float pu=uPl.x*smoothstep(.62-.35*uPl.x,.72-.25*uPl.x,fbm(p*vec3(.55,1.,.30))+.0); if(n.y>.8){ s.f0=mix(uPl.x*.022,.03,pu); s.rough=mix(.42,.03,pu); n=normalize(n+(vec3(g,0,noise(p*31.+7.))-.5)*vec3(1,0,1)*mix(.16,.0,pu)); if(uFall.x>0.) n=normalize(n+pu*.05*(vec3(noise(vec3(p.xz*9.,TM*7.)),0,noise(vec3(p.xz*9.+5.,TM*7.)))-.5)*vec3(1,0,1)); s.alb*=1.-.45*uPl.x; } return; }
  if(id<3.5){ if(x>X+.2){ float gy=p.y-4.4; vec2 i=vec2(floor((u+BL*.5)/(gy>0.?2.5:5.)),gy>0.?floor(gy/3.5):-1.); float r=hash1(vec3(i,iz*5.+sx)); s.alb=vec3(.015,.02,.024); s.f0=.06; s.rough=.03; if(gy<0.){ vec3 cc=mix(vec3(1.,.70,.40),vec3(.75,.90,1.),step(.6,r)); float sh=.55+.7*noise(vec3(u*2.4,p.y*3.2,r*9.)); sh*=step(.10,fract(p.y*1.25)); s.em=cc*on*.34*sh; } else if(r>.50){ float cur=smoothstep(.2,.5,abs(fract((u+BL*.5)/2.5)-.5)*2.-.05); s.em=mix(vec3(1.,.60,.28),vec3(.80,.85,1.),step(.86,r))*on*(.05+.26*fract(r*13.))*(1.-.55*cur); } float mf=abs(fract((u+BL*.5)/2.5)-.5)*2.5; if(gy>0.&&mf<.035){ s=S(vec3(.25),0.,1.,vec3(0)); } return; }
    vec3 c=mix(vec3(.30,.13,.085),vec3(.42,.36,.28),step(.45,fract(k.x*7.))); c=mix(c,vec3(.24,.26,.27),step(.75,fract(k.y*5.))); vec2 b=vec2(u*4.2,p.y*13.); b.x+=.5*mod(floor(b.y),2.); vec2 f=fract(b); float m=step(.06,f.x)*step(.14,f.y); s.alb=c*(.65+.5*hash1(vec3(floor(b),1.)))*(fract(k.x*7.)<.45?mix(.6,1.,m):1.)*(.75+.4*noise(vec3(p.z*.6,p.y*.25,3.))); if(uPl.x>.3){ s.f0=.02; s.rough=.55; } return; }
  if(id<5.5){ vec3 h=hue(fract(k.x*9.)); vec3 q=vec3(x-X+.75,p.y-6.6-k.x*1.5,0.); float b=box2(q.xy,vec2(.42,1.55)); float gl=0.; vec2 cq=vec2(q.x/.62,(q.y+1.4)/.70); vec2 ci=floor(cq+vec2(.5,0.)),cf=fract(cq+vec2(.5,0.)); if(b<-.05){ for(int j=0;j<5;j++){ vec3 r=hash3(vec3(ci.y+float(j)*3.,iz,sx+float(j))); vec2 o=cf-.15-.7*r.xy; gl=max(gl,r.z<.5?smoothstep(.05,.02,abs(o.x))*step(abs(cf.y-.5),.38):smoothstep(.05,.02,abs(o.y))*step(abs(cf.x-.5),.36)); } } gl=max(gl,smoothstep(.035,.01,abs(b))); s.alb=vec3(.02); s.em=(h*.05+mix(h,vec3(1),.18)*gl*1.5)*uPl.y*on; if(on<.1) s.alb=mix(h*.25,vec3(.8),gl); return; }
  if(id<6.5){ vec3 h=mix(hue(fract(k.y*9.)),vec3(1.,.9,.7),.4); float g=smoothstep(.40,.5,fract(u*.9))*step(abs(p.y-3.95),.22); s.alb=h*.3; s.em=h*on*uPl.y*(.10+.5*g); return; }
  if(id<7.5){ s.alb=vec3(.05,.055,.055); s.f0=.04; s.rough=.3; return; } if(id<8.5){ s.alb=vec3(.4); s.em=LAMP*5.*on; return; }
  if(id<22.5){ float cz=floor(p.z/7.),ch=hash1(vec3(cz,sx,4.)); vec3 q=vec3(x-4.1,p.y,(p.z-(cz+.5)*7.)*sx); vec3 c=ch<.2?vec3(.30,.02,.02):ch<.3?vec3(.34,.35,.36):vec3(.02,.03,.05); float w=carSdf(q).y; carSurf(q,w,c,s); s.em*=.0; return; }
  float pz=p.z-TM*1.1*sx; personSurf(id,hash1(vec3(floor(pz/5.),sx,9.)),s); }
`};
  P.pagoda = { def: { sun: [-55, 11], fog: 0.35, fogTop: 7, p: [5, 1, 0, 0] }, glsl: TREES + `
#define FAR 900.
#define STEPS 220
#define HAS_LAMPS
float hillY(vec2 p){ float r=length(p); return smoothstep(38.,300.,r)*(rolling(p*.0065+3.,5)*150.-22.)-.0; }
vec4 tier(int i){ float f=float(i); float s=pow(.86,f); float y=1.6; for(int j=0;j<i;j++) y+=5.4*pow(.90,float(j)); return vec4(y,5.0*s,4.0*pow(.90,f),s); } // 底高、墙半宽、墙高、比例
vec2 map(vec3 p){ float h=hillY(p.xz); vec2 r=vec2((p.y-h)*.7,1.); float m=max(abs(p.x),abs(p.z)); 
  add(r,box(p-vec3(0,.4,0),vec3(11.,.4,11.)),5.); add(r,box(p-vec3(0,1.1,0),vec3(8.2,.5,8.2)),5.); for(int i=0;i<4;i++) add(r,box(p-vec3(0,.2+.4*float(i)*.5,-11.4+.8*float(i)-float(i/2)*0.),vec3(2.2,.2+.2*float(i)*.5,.8)),5.);
  { vec2 q=abs(p.xz); float a=max(q.x,q.y),b=min(q.x,q.y); float u=mod(b,1.5)-.75; float post=max(max(abs(a-10.6)-.09,abs(u)-.09),abs(p.y-1.35)-.55); float rail=max(max(abs(a-10.6)-.05,abs(p.y-1.55)-.06),b-10.7); float gate=2.4-abs(p.x); if(p.z<0.&&q.y>q.x) rail=max(rail,gate),post=max(post,gate); add(r,min(post,rail),5.); }
  int N=int(clamp(uPl.x,1.,7.)); vec4 top=tier(N-1); float bb=max(m-9.5,p.y-(top.x+16.)); if(bb>3.){ r.x=min(r.x,bb); } else for(int i=0;i<N;i++){ vec4 t=tier(i); float y=p.y-t.x,W=t.y,HH=t.z,k=t.w; if(y<-3.||y>HH+5.) { r.x=min(r.x,max(abs(y-HH*.5)-HH*.5-3.,.4)); continue; } vec2 q=abs(p.xz); float a=max(q.x,q.y),b=min(q.x,q.y);
    float wl=max(a-W*.86,abs(y-HH*.5)-HH*.5); add(r,wl,4.); float st=W*2./5.,u=mod(b+st*.5,st)-st*.5; add(r,max(length(vec2(a-W*.98,u))-.20*k-.04,abs(y-HH*.5)-HH*.5),3.); add(r,max(max(abs(a-W*.98)-.13,abs(y-HH+.35*k)-.18*k),b-W),3.); 
    float D=mod(b+st*.25,st*.5)-st*.25; add(r,max(max(abs(D)-.13*k,abs(y-HH-.02)-.20*k),max(a-W*1.22,W*.8-a)),3.);  // 斗拱
    float R=W+2.55*k,x=clamp(a/R,0.,1.2); bool last=i==N-1; float rise=last?5.2*k:2.5*k; float in0=last?0.:W*.78/R; float s=clamp((1.-x)/(1.-in0),0.,1.); float yt=HH+.05+rise*pow(s,1.55)+.95*k*pow(b/R,5.)*smoothstep(.55,1.,x)*1.25; float tile=.055*k*abs(sin(b*3.14159/(.30*k+.06))); float d=max(abs(y-yt+.02)-.13*k-tile,a-R-.35*k*pow(b/R,4.)); if(!last) d=max(d,W*.74-a); add(r,d*.52,2.); 
    float rd=length(vec2((a-b)*.707,y-yt-.18*k)); add(r,max(rd-.17*k,max(a-R-.3*k,(last?0.:W*.74)-a))*.55,2.); add(r,length(vec3(p.x,p.y,p.z)-vec3(sign(p.x)*(R+.1*k),t.x+HH+1.0*k*1.25-.55*k,sign(p.z)*(R+.1*k)))-.13*k,6.);
    if(i>0) add(r,max(max(abs(a-W*1.16)-.05,abs(y-.55*k)-.06*k),b-W*1.18),3.); }
  float ty=top.x+top.z+5.2*top.w; add(r,cone(p,vec3(0,ty-.4,0),vec3(0,ty+4.6*top.w,0),.30*top.w,.05),6.); for(int i=0;i<4;i++) add(r,cyl(p-vec3(0,ty+(.9+.75*float(i))*top.w,0),(.62-.12*float(i))*top.w,.07),6.);
  for(int i=0;i<2;i++){ float s=i==0?1.:-1.; vec3 q=p-vec3(s*3.6,0.,-14.); add(r,min(min(box(q-vec3(0,.25,0),vec3(.42,.25,.42)),cyl(q-vec3(0,.95,0),.16,.6)),min(box(q-vec3(0,2.12,0),vec3(.5,.08,.5)),box(q-vec3(0,1.55,0),vec3(.32,.05,.32)))),5.); add(r,box(q-vec3(0,1.82,0),vec3(.2,.23,.2)),7.); }
  if(max(abs(p.x),abs(p.z+4.))>16.&&p.y-h<16.){ vec2 c=floor(p.xz/13.),k=h2(c+3.),q=p.xz-(c+.25+.5*k)*13.; float e=6.5-max(abs(p.x-(c.x+.5)*13.),abs(p.z-(c.y+.5)*13.)); bool path=abs(p.x)<8.&&p.z<0.; vec2 ce=(c+.5)*13.; if(k.x>.22&&max(abs(ce.x),abs(ce.y+4.))>20.&&!(abs(ce.x)<9.&&ce.y<0.)){ vec2 tr=blobTree(vec3(q.x,p.y-hillY((c+.25+.5*k)*13.),q.y),k.y*50.,7.+6.*k.x); add(r,tr.x,tr.y); } r.x=min(r.x,max(e,0.)+.5+.006*gT); } else if(p.y-h>=16.) r.x=min(r.x,max(p.y-h-15.,1.)*.7); else r.x=min(r.x,max(16.-max(abs(p.x),abs(p.z+4.)),0.)+.5);
  return r; }
vec3 lamps(vec3 p,vec3 n){ float on=lampsOn(); vec3 c=vec3(0); if(on<=0.) return c; for(int i=0;i<2;i++){ vec3 l=vec3(i==0?3.6:-3.6,1.8,-14.)-p; float d=dot(l,l); c+=LAMP*5.*max(dot(n,l),0.)/(d*sqrt(d)+.2); } float a=max(abs(p.x),abs(p.z)); c+=LAMP*.8*smoothstep(4.,0.,a-5.)*exp(-max(p.y-1.6,0.)*.03)*(.3+.7*max(-n.y,0.))*step(1.,p.y); return c*on*uPl.y; }
void surf(vec3 p,float id,float t,inout vec3 n,inout S s){ float a=max(abs(p.x),abs(p.z)),b=min(abs(p.x),abs(p.z)),g=noise(p*6.),on=lampsOn();
  if(id<1.5){ float pa=smoothstep(.6,.0,max(abs(p.x)-3.,p.z)); float co=smoothstep(17.,16.6,max(abs(p.x),abs(p.z+2.))); vec2 q=fract(p.xz*vec2(.8,1.2)+vec2(.5*mod(floor(p.z*1.2),2.),0.)); vec3 st=vec3(.27,.255,.235)*(.6+.55*hash1(vec3(floor(p.xz*vec2(.8,1.2)+vec2(.5*mod(floor(p.z*1.2),2.),0.)),1.)))*(min(q.x,q.y)<.05?.45:1.); vec3 gr=mix(vec3(.04,.065,.015),vec3(.12,.14,.035),fbm(p*.7)); s.alb=mix(gr*(.6+.8*g),st,max(pa,co)); s.alb=mix(s.alb,vec3(.05,.075,.02),max(pa,co)*smoothstep(.55,.75,fbm(p*.9+5.))*.6); return; }
  if(id<2.5){ s.alb=mix(vec3(.045,.052,.060),vec3(.085,.095,.10),noise(p*2.1))*(.75+.5*g); s.f0=.03; s.rough=.42; return; }
  if(id<3.5){ s.alb=vec3(.30,.040,.022)*(.65+.5*noise(p*vec3(9.,.9,9.))); s.f0=.03; s.rough=.4; return; }
  if(id<4.5){ int N=int(clamp(uPl.x,1.,7.)); vec4 q=vec4(0); for(int i=0;i<N;i++){ vec4 k=tier(i); if(p.y>=k.x-.05) q=k; } float y=(p.y-q.x)/q.z,st=q.y*.4,u=mod(b+st*.5,st)-st*.5; bool win=y>.22&&y<.80&&abs(u)<st*.40; if(win){ vec2 l=fract(vec2(u,p.y)*3.6/q.w); float bar=step(min(min(l.x,1.-l.x),min(l.y,1.-l.y)),.11); s.alb=mix(vec3(.52,.44,.30),vec3(.16,.03,.018),bar); s.em=vec3(1.,.55,.20)*1.5*on*uPl.y*(1.-bar)*(.6+.6*noise(vec3(floor((b+st*.5)/st)*7.,q.x,1.))); } else s.alb=y>.86?vec3(.03,.12,.13):vec3(.26,.042,.026); s.alb*=.7+.5*g; return; }
  if(id<5.5){ s.alb=vec3(.40,.385,.36)*(.6+.55*fbm(p*2.2)); s.alb=mix(s.alb,vec3(.09,.11,.04),smoothstep(.55,.75,fbm(p*1.3+9.))*.5*max(n.y,.2)); return; }
  if(id<6.5){ s.alb=vec3(.50,.30,.07); s.f0=.55; s.rough=.35; return; } if(id<7.5){ s.alb=vec3(.7,.6,.4); s.em=LAMP*7.*on*uPl.y; return; }
  if(id<10.5){ s.alb=vec3(.055,.040,.028); return; } vec2 c=floor(p.xz/13.),k=h2(c+3.); s.alb=leafCol(p,0.,k.y); n=normalize(n+.5*(vec3(noise(p*11.),noise(p*11.+9.),noise(p*11.+21.))-.5)); }
`};
  P.road = { def: { sun: [-62, 13], clouds: 0.35, p: [0.35, 0.6, 1, 0] }, glsl: TREES + CAR + `
#define FAR 1400.
#define STEPS 260
#define HAZE .00040
float cx(float z){ return 34.*sin(z*.0105)+13.*sin(z*.026+1.); }
float cdx(float z){ return .357*cos(z*.0105)+.338*cos(z*.026+1.); }
float ry(float z){ return 7.*sin(z*.009+.6)+3.*sin(z*.021); }
float hgt(vec2 p){ float e=abs(p.x-cx(p.y))/sqrt(1.+cdx(p.y)*cdx(p.y)); float hl=rolling(p*.0062+vec2(4.,1.),5)*95.-44.+smoothstep(160.,900.,p.y)*75.; float r=ry(p.y); return mix(r-.02*min(e,5.)-smoothstep(5.2,7.5,e)*.7,r*.6+hl,smoothstep(6.5,46.,e)); }
float carZ(){ return mod(TM*17.+30.,420.)+8.; }
vec3 carP(vec3 p){ float z=carZ(); vec3 o=vec3(cx(z),ry(z),z); float a=atan(cdx(z)); p-=o; p.x-=1.9; p.xz=rot(a)*p.xz; p.y-=p.z*.03; return p; }
vec2 map(vec3 p){ float h=hgt(p.xz); vec2 r=vec2((p.y-h)*.72,1.); float k0=sqrt(1.+cdx(p.z)*cdx(p.z)),e=(p.x-cx(p.z))/k0,yr=ry(p.z); if(abs(p.y-yr)<4.&&abs(e)<12.){ float g=abs(e)-5.3; float rail=box2(vec2(g,p.y-yr-.62),vec2(.035,.15)); float pz=mod(p.z*k0,3.)-1.5; add(r,min(rail,max(box2(vec2(g-.08,pz),vec2(.05,.07)),abs(p.y-yr-.3)-.45))*.85,2.); }
  if(uPl.z>.5){ vec2 c=carSdf(carP(p)); add(r,c.x*.95,c.y); }
  if(p.y-h<15.&&uPl.y>0.){ vec2 c=floor(p.xz/17.),k=h2(c+3.),o=(c+.25+.5*k)*17.; float eb=8.5-max(abs(p.x-(c.x+.5)*17.),abs(p.z-(c.y+.5)*17.)); if(k.x<uPl.y*smoothstep(.35,.62,noise(vec3(c*.33,2.))+.12)&&abs(o.x-cx(o.y))>15.){ vec2 t=blobTree(vec3(p.x-o.x,p.y-hgt(o),p.z-o.y),k.y*50.,6.5+7.*fract(k.x*9.)); add(r,t.x,t.y); } r.x=min(r.x,max(eb,0.)+.5+.006*gT); } else if(uPl.y>0.) r.x=min(r.x,max((p.y-h-14.)*.72,.5)); return r; }
void surf(vec3 p,float id,float t,inout vec3 n,inout S s){ float g=noise(p*7.),e=(p.x-cx(p.z))/sqrt(1.+cdx(p.z)*cdx(p.z)),x=abs(e);
  if(id<1.5){ if(x<4.7){ float w=noise(vec3(e*3.,p.z*.10,1.)); s.alb=vec3(.070,.069,.070)*(.65+.45*noise(p*30.)+.35*w)*(1.-.22*smoothstep(.5,.0,abs(x-1.9)-.35)); if(abs(x-4.05)<.07) s.alb=vec3(.62)*(.6+.5*g); if(abs(x-.13)<.055) s.alb=vec3(.60,.38,.05)*(.6+.5*g); s.f0=.02; s.rough=.7; return; } if(x<6.3){ s.alb=vec3(.22,.19,.15)*(.5+.9*noise(p*17.)); return; }
    float f=fbm(p*.10),f2=fbm(p*1.1); vec3 a=mix(vec3(.050,.085,.016),vec3(.13,.165,.035),f2),b=mix(vec3(.27,.21,.075),vec3(.40,.31,.13),f2); s.alb=mix(a,b,smoothstep(.75-.8*uPl.x,1.-.6*uPl.x,f+.25*f2))*(.55+.8*g); s.alb=mix(vec3(.19,.165,.14)*(.5+.9*f2),s.alb,smoothstep(.70,.86,n.y+.1*(f2-.5))); n=normalize(n+.55*exp(-t*.01)*(vec3(noise(p*13.),.5,noise(p*13.+7.))-.5)); return; }
  if(id<2.5){ s.alb=vec3(.42,.43,.44); s.f0=.25; s.rough=.4; return; } if(id>19.) { carSurf(carP(p),id,vec3(.50,.025,.015),s); return; } if(id<10.5){ s.alb=vec3(.06,.045,.032); return; }
  vec2 k=h2(floor(p.xz/17.)+3.); s.alb=leafCol(p,uPl.x*.6,k.y); n=normalize(n+.5*(vec3(noise(p*9.),noise(p*9.+9.),noise(p*9.+21.))-.5)); }
`};
  P.river = { def: { sun: [-48, 14], fog: 0.12, fogTop: 9, p: [1, 0.8, 0, 0] }, glsl: TREES + WATER + `
#define FAR 1100.
#define STEPS 260
float cx(float z){ return 17.*sin(z*.024)+8.*sin(z*.051+2.); }
float cdx(float z){ return .408*cos(z*.024)+.408*cos(z*.051+2.); }
float hgt(vec2 p){ float e=abs(p.x-cx(p.y))/sqrt(1.+cdx(p.y)*cdx(p.y)),w=8.+2.5*noise(vec3(p.y*.05,1.,1.)); float hl=rolling(p*.0085+vec2(2.,5.),5)*120.-28.+smoothstep(140.,700.,p.y)*70.; return -1.5+smoothstep(w-5.,w+1.5,e)*2.0+max(0.,hl+16.)*smoothstep(w+2.,w+62.,e)*.8+.30*rolling(p*.5,3)*smoothstep(w-3.,w+3.,e); }
float rocks(vec3 p,bool bound,out float k){ float d=1e3; k=0.; for(int l=0;l<2;l++){ float C=l==0?4.6:1.9; vec2 c=floor(p.xz/C),h=h2(c+float(l)*31.+2.); vec2 o=(c+.3+.4*h)*C; float e=abs(o.x-cx(o.y)),pr=hash1(vec3(c,5.+float(l))); float eb=C*.5-max(abs(p.x-(c.x+.5)*C),abs(p.z-(c.y+.5)*C)); if(e<15.&&pr<(l==0?.42:.55)*smoothstep(1.,9.,e+3.)){ float R=C*(.14+.13*h.x); vec3 q=p-vec3(o.x,max(hgt(o),-.9)+R*.15,o.y); q.y*=1.35; q+=.22*R*(vec3(noise(q*1.6/R+h.x*9.),noise(q*1.6/R+20.),noise(q*1.6/R+40.))-.5)*2.; float a=length(q)-R; a=max(a,dot(q,normalize(vec3(h-.5,.8).xzy))-R*.62); if(a*.7<d){ d=a*.7; k=pr; } } if(bound) d=min(d,max(eb+.25,.25)); } return d; }
vec2 map(vec3 p){ float h=hgt(p.xz); vec2 r=vec2((p.y-h)*.62,1.); add(r,p.y,2.); if(p.y<4.&&abs(p.x-cx(p.z))<18.){ float k; add(r,rocks(p,true,k),3.); } else r.x=min(r.x,max(max(p.y-3.5,abs(p.x-cx(p.z))-17.)*.6,.4));
  if(p.y-h<16.&&uPl.y>0.){ vec2 c=floor(p.xz/9.),k=h2(c+3.),o=(c+.25+.5*k)*9.; float eb=4.5-max(abs(p.x-(c.x+.5)*9.),abs(p.z-(c.y+.5)*9.)); if(k.x<uPl.y&&abs(o.x-cx(o.y))>16.){ vec2 t=blobTree(vec3(p.x-o.x,p.y-hgt(o),p.z-o.y),k.y*50.,7.+7.*fract(k.x*9.)); add(r,t.x,t.y); } r.x=min(r.x,max(eb,0.)+.4+.006*gT); } else if(uPl.y>0.) r.x=min(r.x,max((p.y-h-15.)*.62,.5)); return r; }
void surf(vec3 p,float id,float t,inout vec3 n,inout S s){ float g=noise(p*6.);
  if(id>1.5&&id<2.5){ vec2 dir=normalize(vec2(cdx(p.z),1.)); vec2 q=vec2((p.x-cx(p.z))*dir.y,p.z*1.12)+.6*vec2(noise(p*.35),noise(p*.35+9.)); float v=uPl.x*2.2; float ph=fract(TM*.35),w=abs(ph*2.-1.); vec2 f1=vec2(q.x*1.5,(q.y+v*ph/.35)*.62),f2=vec2(q.x*1.5+3.,(q.y+v*fract(ph+.5)/.35)*.62); 
    #define FL(o) mix(rolling(f1*1.6+o,4),rolling(f2*1.6+o,4),w)
    float e=.05+.001*t,a=FL(vec2(0)); float dep=clamp(-hgt(p.xz),0.,3.),rough=uPl.x*(.35+.65*smoothstep(1.2,.4,dep)); n=normalize(vec3(-(FL(vec2(e,0))-a)/e*.16*rough,1.,-(FL(vec2(0,e))-a)/e*.10*rough)); float rk,rd=1e3; { float k; rd=rocks(p+vec3(0,.05,0),false,k); float k2; rd=min(rd,rocks(p+vec3(dir.x,0.,dir.y)*1.1,false,k2)+.10); } float fo=smoothstep(.40,.0,rd-.22*a)*smoothstep(.38,.62,a+.12)*min(uPl.x,1.5); fo=max(fo,smoothstep(.62,.76,a)*smoothstep(.9,.35,dep)*.8*uPl.x); vec3 bed=vec3(.20,.165,.11)*(.35+.9*cells(vec3(p.xz*2.6,1.)).x); vec3 T=exp(-dep*2.2*vec3(1.5,.55,.62)); s.alb=mix(vec3(.012,.040,.036),bed,T); s.alb=mix(s.alb,vec3(.82),clamp(fo,0.,1.)); s.f0=.02*(1.-clamp(fo,0.,1.)); s.rough=.06; return; }
  if(id<1.5){ float e=abs(p.x-cx(p.z)),f=fbm(p*.9); vec3 gr=mix(vec3(.045,.080,.016),vec3(.125,.155,.035),f)*(.55+.8*g),pe=vec3(.27,.25,.22)*(.35+.95*cells(p*3.1).x); s.alb=mix(pe,gr,smoothstep(.45,1.3,p.y+.7*(f-.5))); s.alb=mix(vec3(.17,.155,.14)*(.5+f),s.alb,smoothstep(.62,.80,n.y)); s.alb*=mix(.5,1.,smoothstep(.0,.22,p.y)); n=normalize(n+.45*exp(-t*.02)*(vec3(noise(p*11.),.5,noise(p*11.+7.))-.5)); return; }
  if(id<3.5){ float f=fbm(p*2.7); s.alb=mix(vec3(.11,.105,.10),vec3(.30,.285,.26),f)*(.7+.5*noise(p*21.)); s.alb=mix(s.alb,vec3(.055,.085,.016),smoothstep(.5,.7,fbm(p*1.4+8.))*smoothstep(.5,.9,n.y)*.9); float w=smoothstep(.22,.03,p.y); s.alb*=1.-.6*w; s.f0=.03*w; s.rough=.35; n=normalize(n+.35*(vec3(noise(p*9.),noise(p*9.+4.),noise(p*9.+8.))-.5)); return; }
  if(id<10.5){ s.alb=vec3(.06,.045,.032); return; } vec2 k=h2(floor(p.xz/9.)+3.); s.alb=leafCol(p,uPl.z,k.y); n=normalize(n+.5*(vec3(noise(p*9.),noise(p*9.+9.),noise(p*9.+21.))-.5)); }
`};
  P.waterfall = { def: { sun: [-112, 40], p: [0.8, 34, 0, 0] }, glsl: TREES + WATER + `
#define FAR 500.
#define STEPS 260
#define HAS_VOLUME
float cliffZ(vec3 p){ float a=abs(p.x+3.*sin(p.y*.05)); float s=p.y*.42+1.3*noise(p*.12); float led=floor(s)+smoothstep(.55,1.,fract(s)); return -.012*max(a-9.,0.)*max(a-9.,0.)*step(a,60.)-.40*max(a-13.,0.)+(led/.42-p.y)*.35-(1.-p.y/uPl.y)*3.-5.*(rolling(vec2(p.x*.14,p.y*.10),4)-.5)-1.2*(noise(p*.9)-.5)-.5*(noise(p*2.7)-.5); }
float sheetZ(float y){ float d=max(uPl.y-y,0.); return -1.6-1.15*sqrt(d)*.62; }
float strk(vec2 q,float y){ float d=max(uPl.y-y,0.),v=sqrt(d+1.); float u=v*1.55-TM*2.6; return noise(vec3(q.x*1.3,u*1.0,1.))*.5+noise(vec3(q.x*3.7,u*2.1,5.))*.3+noise(vec3(q.x*9.,u*4.6,9.))*.2; }
float shW(float y){ return (2.+4.2*uPl.x)*(.86+.02*(uPl.y-y))+1.3*(noise(vec3(y*.25,1.,3.))-.5); }
float bank(vec2 p){ float r=length((p-vec2(0,-22.))*vec2(.75,1.)); return -1.8+smoothstep(15.,27.,r)*3.6+.9*rolling(p*.25,4)-.45; }
float rock1(vec3 p,out float k){ k=0.; float C=5.5; vec2 c=floor(p.xz/C),h=h2(c+4.); vec2 o=(c+.3+.4*h)*C; float pr=hash1(vec3(c,3.)),eb=C*.5-max(abs(p.x-(c.x+.5)*C),abs(p.z-(c.y+.5)*C)),d=1e3; if(pr<.55&&(length((o-vec2(0,-22.))*vec2(.75,1.))>11.||o.y>-9.)&&o.y<0.&&o.y>-60.){ float R=C*(.17+.17*h.x); vec3 q=p-vec3(o.x,max(bank(o),-.8)+.1*R,o.y); q.y*=1.3; q+=.25*R*(vec3(noise(q*1.5/R+h.x*9.),noise(q*1.5/R+20.),noise(q*1.5/R+40.))-.5)*2.; d=(length(q)-R)*.7; k=pr; } return min(d,max(eb+.3,.3)); }
vec2 map(vec3 p){ float top=uPl.y+1.5*(rolling(p.xz*.12,3)-.5)-1.3*smoothstep(11.,6.,abs(p.x)); float cz=cliffZ(p); vec2 r=vec2(max(cz-p.z,p.y-top-smoothstep(4.,60.,p.z)*7.)*.5,1.); add(r,(p.y-bank(p.xz))*.65,4.); add(r,p.y,2.);
  float w=shW(p.y); float sx=abs(p.x)-w; if(p.y<uPl.y+1.&&p.z<8.){ float s=abs(p.z-sheetZ(p.y))-.12; float d=max(max(s,sx+.5*noise(vec3(p.y*.7+TM*4.,1.,1.))),p.y-uPl.y); if(d<1.2) d-=1.1*(strk(p.xy,p.y)-.50)+.55*(noise(vec3(p.x*.55,sqrt(max(uPl.y-p.y,0.))*.35,3.))-.52); add(r,d*.42,3.); } add(r,max(box(p-vec3(0,uPl.y-.35,8.),vec3(w,.2,9.8)),-1e3)*.8,5.);
  if(p.y<5.){ float k; add(r,rock1(p,k),1.); } else r.x=min(r.x,p.y-4.5);
  if(p.y>uPl.y-6.&&p.y<uPl.y+18.||p.y<18.&&p.z<-8.){ vec2 c=floor(p.xz/7.),k=h2(c+3.),o=(c+.25+.5*k)*7.; float eb=3.5-max(abs(p.x-(c.x+.5)*7.),abs(p.z-(c.y+.5)*7.)); bool up=o.y>3.&&abs(o.x)>12.; bool dn=o.y<-8.&&abs(o.x)>25.&&o.y>-48.; if(up&&p.y>uPl.y-7.||dn&&p.y<18.){ vec2 t=blobTree(vec3(p.x-o.x,p.y-(up?uPl.y-.3:1.3),p.z-o.y),k.y*50.,6.+6.*k.x); add(r,t.x,t.y); } r.x=min(r.x,max(eb,0.)+.4+.006*gT); } else r.x=min(r.x,p.y>uPl.y?max(p.y-uPl.y-17.5,.5):p.y<18.?max(p.z+8.4,.4):max(min(p.y-17.6,uPl.y-5.6-p.y),.4)); return r; }
vec4 volume(vec3 ro,vec3 rd,float t){ float tz=(-26.-ro.z)/max(rd.z,1e-3),a=max(0.,tz),b=min(t,a+32.),dt=(b-a)/18.,T=1.; if(b<=a) return vec4(0,0,0,1); vec3 L=vec3(0),li=dome(vec3(0,1,0))*.62+uSunE*.10; for(int i=0;i<18;i++){ vec3 p=ro+rd*(a+dt*(float(i)+rnd())); vec3 q=p-vec3(0,0,sheetZ(0.)); float d=exp(-dot(q.xz,q.xz)*.010)*exp(-max(p.y,0.)*.20)*(.15+1.6*pow(fbm(q*.30+vec3(0,-TM*.35,TM*.4)),1.6))*.55*uPl.x; float s=exp(-d*dt); L+=T*(1.-s)*li; T*=s; } return vec4(L,T); }
void surf(vec3 p,float id,float t,inout vec3 n,inout S s){ float g=noise(p*5.);
  if(id<1.5||id>3.5&&id<4.5){ float f=fbm(p*.8); s.alb=mix(vec3(.060,.055,.050),vec3(.21,.19,.165),f)*(.6+.7*g); float mo=smoothstep(.42,.62,fbm(p*.6+9.)+.25*(n.y-.3)); s.alb=mix(s.alb,mix(vec3(.030,.060,.010),vec3(.10,.15,.026),g),mo*.85); if(id>3.5) s.alb=mix(vec3(.16,.15,.135)*(.4+cells(p*2.4).x),mix(vec3(.045,.08,.015),vec3(.12,.16,.035),f)*(.6+.7*g),smoothstep(.6,1.5,p.y)); float w=max(smoothstep(6.,0.,abs(p.x)-shW(p.y))*step(p.z,6.),smoothstep(.4,.05,p.y)); s.alb*=1.-.5*w; s.f0=.035*w; s.rough=.35; n=normalize(n+.5*(vec3(noise(p*6.),noise(p*6.+4.),noise(p*6.+8.))-.5)); return; }
  if(id<2.5||id>4.5&&id<5.5){ float r=length(p.xz-vec2(0,sheetZ(0.))); n=waterN(p.xz,.9,.16+.45*exp(-r*.10),t); if(id<2.5) n=normalize(n+vec3(p.x,0,p.z-sheetZ(0.))/max(r,1.)*.12*sin(r*2.2-TM*5.)*exp(-r*.10)); float fo=smoothstep(.40,.66,rolling(p.xz*1.1+vec2(0,TM*.5),4)+.55*exp(-r*.16)); fo*=exp(-r*.045); float dep=max(-bank(p.xz),0.); s.alb=mix(vec3(.12,.10,.07),vec3(.010,.050,.045),1.-exp(-dep*1.6)); s.alb=mix(s.alb,vec3(.85),clamp(fo,0.,1.)); s.f0=.02*(1.-fo); s.rough=.08; return; }
  if(id<3.5){ float k=strk(p.xy,p.y); float fall_=smoothstep(uPl.y+.5,uPl.y-9.,p.y); s.alb=mix(vec3(.10,.17,.18),vec3(.74,.78,.80),smoothstep(.34,.70,k+.14*fall_)); s.em=s.alb*dome(vec3(0,.6,-.8))*.10; n=normalize(mix(n,vec3(0,.3,-1.),.45)); return; }
  if(id<10.5){ s.alb=vec3(.06,.045,.032); return; } s.alb=leafCol(p,0.,h2(floor(p.xz/7.)+3.).y); n=normalize(n+.5*(vec3(noise(p*9.),noise(p*9.+9.),noise(p*9.+21.))-.5)); }
`};
  P.surf = { def: { sun: [-28, 14], clouds: 0.3, p: [2.6, 1, 0, 0] }, glsl: WATER + `
#define FAR 1200.
#define STEPS 320
#define HAS_VOLUME
// 浪的剖面：先做一个前陡后缓的水丘，再把越高的部分越往前推，最后让伸出去的唇往下弯，就成了卷浪
float brk(float x){ return uPl.y*smoothstep(9.,-3.,x-uPl.z+1.2*sin(x*.35)); }          // 0 还没破，1 已经卷下
float crestZ(float x){ return 9.+.016*x*x*.6+.10*x+.7*sin(x*.13); }
vec4 wave(vec3 p){ float A=uPl.x*(1.-.10*smoothstep(4.,30.,abs(p.x-uPl.z)))*(.95+.08*sin(p.x*.21+1.)),k=brk(p.x),s=p.z-crestZ(p.x); float tip=max(-s-A*.55,0.); float y=p.y+.26/A*k*tip*tip*2.; float s0=s+k*A*1.55*pow(clamp(y/A,0.,1.15),3.); float w=s0<0.?A*mix(.95,.50,k):A*2.6; float h=A*exp(-s0*s0/(w*w)); return vec4(h,y,s0,k); }
float white(vec3 p){ float x=p.x-uPl.z+9.; float s=p.z-crestZ(p.x)+uPl.x*1.0; return smoothstep(1.,-6.,x)*exp(-s*s/(uPl.x*uPl.x*1.7)); } // 已经砸下来的白水
vec2 map(vec3 p){ if(p.y>uPl.x*1.5) return vec2(max((p.y-uPl.x*1.45)*.8,.05),1.); vec4 w=wave(p); float bump=.10*(waveH(p.xz*.8+vec2(0,p.y*.8),12,TM)-.4); float wh=white(p); float d=w.y-w.x-bump*2.2-wh*uPl.x*(.45*fbm(vec3(p.xz*.9,TM*.7))+.35*fbm(p*2.6+vec3(0,TM,0))); return vec2(d*mix(.8,mix(.55,.24,w.w),smoothstep(uPl.x*5.,uPl.x*3.,abs(p.z-crestZ(p.x))))*(1.-.35*smoothstep(0.,.3,wh)),1.); }
float foamP(vec3 p){ return fbm(vec3(p.x*1.3,p.y*2.2,p.z*1.3)+vec3(0,0,TM*.3)); }
void surf(vec3 p,float id,float t,inout vec3 n,inout S s){ vec4 w=wave(p); float A=uPl.x,wh=white(p),y=clamp(p.y/A,0.,1.2); vec3 m=waterN(p.xz+vec2(0,p.y),1.6,.22,t); n=normalize(n+vec3(m.x,0,m.z)*.9);
  float st=noise(vec3(p.x*3.6+p.y*.6,p.y*.55+p.z*.35-TM*.5,2.))*.6+noise(vec3(p.x*8.,p.y*1.3+p.z*.8-TM,7.))*.4; float lip=smoothstep(.78,1.02,y+.22*(st-.5))*w.w; vec3 lq=p*vec3(1.1,1.5,1.1)+.9*vec3(noise(p*1.3),noise(p*1.3+7.),noise(p*1.3+15.)); float lace=smoothstep(.085,.01,abs(noise(lq*1.5)-.5))*smoothstep(.45,.62,noise(p*.45+3.))*.75; float front=smoothstep(.5,-2.5,p.z-crestZ(p.x)); float fo=max(max(lip,smoothstep(.10,.32,wh+.25*(foamP(p*2.)-.5))),lace*front*.8); fo=max(fo,.35*smoothstep(.55,.75,st)*w.w*smoothstep(.3,.8,y)); fo=clamp(fo,0.,1.);
  float thin=smoothstep(.15,1.,y)*(1.-.4*w.w*smoothstep(.0,-A,w.z)); vec3 through=uSunE*(.35+.65*max(uSun.z,0.))*vec3(.020,.21,.165)*thin*.55; s.alb=mix(vec3(.006,.050,.058),vec3(.88),fo); s.em=through*(1.-fo)+dome(vec3(0,1,0))*vec3(.006,.060,.055)*(1.-fo)*(.3+thin); s.f0=.02*(1.-fo); s.rough=.05; if(fo>.3) n=normalize(n+.7*(vec3(noise(p*11.),noise(p*11.+4.),noise(p*11.+8.))-.5)); }
vec4 volume(vec3 ro,vec3 rd,float t){ float A=uPl.x,T=1.; vec3 L=vec3(0),li=dome(vec3(0,1,0))*.8+uSunE*(.12+.8*pow(max(dot(rd,uSun),0.),6.)); float a=max(0.,(crestZ(ro.x)-A*2.6-ro.z)/max(rd.z,.05)),b=min(t,a+A*5.); if(b<=a) return vec4(0,0,0,1); float dt=(b-a)/20.; for(int i=0;i<20;i++){ vec3 p=ro+rd*(a+dt*(float(i)+rnd())); float s=p.z-crestZ(p.x); vec2 q=vec2(s+A*.2,p.y-A*1.02); float top=exp(-q.x*q.x*.9)*exp(-max(q.y,0.)*1.9)*step(-.25,q.y)*brk(p.x); vec2 q2=vec2(s+A*1.25,p.y-.35); float bot=exp(-dot(q2*vec2(.8,1.),q2*vec2(.8,1.))*1.1)*brk(p.x+3.); float d=(top*.55+bot*.5)*pow(noise(p*vec3(3.,3.5,3.)+vec3(0,-TM*3.,TM*2.))*.6+.4*noise(p*9.+vec3(0,-TM*5.,0)),3.)*2.6; float e=exp(-d*dt); L+=T*(1.-e)*li; T*=e; } return vec4(L,T); }
`};
  P.tornado = { def: { sun: [100, 12], clouds: 0.95, haze: 1.6, expo: 0.85, p: [1, 1, 0, 0] }, glsl: TREES + `
#define FAR 3000.
#define STEPS 200
#define HAZE .00022
#define HAS_VOLUME
vec2 map(vec3 p){ float h=3.*(rolling(p.xz*.012,3)-.5)+smoothstep(500.,2600.,p.z)*30.*rolling(p.xz*.0016,3); vec2 r=vec2((p.y-h)*.85,1.); vec3 q=p-vec3(-26.,0.,95.); float b=box(q-vec3(0,3.2,0),vec3(5.,3.6,7.)); add(r,b,3.); vec3 o=q-vec3(0,6.8,0); float rf=max(abs(o.x)*.62+o.y-3.6,max(-o.y,abs(o.z)-7.6)); add(r,rf*.8,4.); add(r,max(cyl(q-vec3(9.5,6.,3.),2.4,6.4),-1e3),5.); add(r,length((q-vec3(9.5,12.4,3.))*vec3(1.,1.3,1.))-2.4,5.);
  if(p.z>10.&&p.z<90.){ float pz=mod(p.z,4.)-2.; add(r,min(max(length(vec2(p.x-10.,pz))-.07,p.y-h-1.25),min(length(vec2(p.x-10.,p.y-h-1.05)),length(vec2(p.x-10.,p.y-h-.6)))-.025),6.); } if(p.y<18.){ vec3 c=p-vec3(24.,0.,120.); vec2 t=blobTree(c,4.,14.); add(r,t.x,t.y); t=blobTree(p-vec3(-46.,0.,130.),9.,12.); add(r,t.x,t.y); } return r; }
vec3 ax(float y){ float k=y/300.; return vec3(70.+uPl.y*(46.*sin(k*2.6+.5+.15*TM)-60.*k*k),y,620.+30.*sin(k*3.+1.)); }
float funR(float y){ return uPl.x*(9.+13.*pow(y/110.,1.25)+150.*pow(clamp((y-150.)/160.,0.,1.),2.2)); }
float dens(vec3 p){ vec3 c=ax(clamp(p.y,0.,330.)); vec2 q=p.xz-c.xz; float d=length(q),R=funR(p.y),a=atan(q.y,q.x); float sw=a*2.+p.y*.030-TM*2.6+d*.02; vec3 u=vec3(cos(sw)*1.2,p.y*.028-TM*.25,sin(sw)*1.2)*vec3(1.6,1.,1.6); float n=fbm(u+d/R)-.5; float f=smoothstep(1.12,.72,d/R+n*.75)*(.55+.45*smoothstep(.2,1.,d/R)); 
  float D=uPl.x*(52.+.5*p.y),g=smoothstep(1.,.35,d/D+(fbm(vec3(cos(sw*.5)*2.,p.y*.05-TM*.4,sin(sw*.5)*2.)+d*.03)-.5)*1.1)*exp(-p.y*.030); float w=smoothstep(170.,300.,p.y+60.*(fbm(p*.012+vec3(TM*.05,0,0))-.5))*smoothstep(520.,180.,d)*.6; return (f*.075+g*.040+w*.022); }
vec4 volume(vec3 ro,vec3 rd,float t){ float a=(620.-460.-ro.z)/max(rd.z,.1),b=min(t,(620.+460.-ro.z)/max(rd.z,.1)); if(rd.y>0.) b=min(b,(340.-ro.y)/rd.y); if(b<=a) return vec4(0,0,0,1); vec3 L=vec3(0),am=dome(vec3(0,1,0))*.34; float dt=(b-a)/54.,T=1.; for(int i=0;i<54;i++){ vec3 p=ro+rd*(a+dt*(float(i)+rnd())); if(p.y<0.) break; float d=dens(p); if(d>.0008){ float o=dens(p+uSun*14.)*22.+dens(p+uSun*38.)*34.; float gr=exp(-p.y*.020); vec3 col=mix(vec3(.62,.64,.68),vec3(.50,.36,.24),gr); float s=exp(-d*dt); L+=T*(1.-s)*col*(am*(1.1+.9*exp(-p.y*.006))+uSunE*(.42*exp(-o)+.05)+uFall.z*vec3(1.,1.05,1.3)); T*=s; if(T<.01) break; } } vec3 at=dome(normalize(vec3(rd.x,.05,rd.z))); float f=exp(-a*.0005); return vec4(L*f+at*(1.-T)*(1.-f),T); }
void surf(vec3 p,float id,float t,inout vec3 n,inout S s){ float g=noise(p*4.); if(id<1.5){ float f=fbm(p*.05),row=.5+.5*sin(p.x*4.2+2.*f); vec3 wh=mix(vec3(.30,.22,.085),vec3(.44,.34,.15),f)*(.5+.5*row+.35*g),gr=mix(vec3(.06,.085,.022),vec3(.13,.15,.045),fbm(p*.4))*(.6+.7*g); float fi=step(.5,noise(vec3(floor(p.xz/vec2(180.,240.)),1.))); s.alb=mix(gr,wh,p.x<10.&&p.z<480.?1.:fi); n=normalize(n+.6*exp(-t*.012)*(vec3(noise(p*vec3(9.,1.,3.)),.5,noise(p*7.+5.))-.5)); return; }
  if(id<3.5){ float b=step(.08,fract(p.z*1.8+p.x*1.8)); s.alb=vec3(.33,.055,.035)*(.6+.5*g)*mix(.5,1.,b); vec3 q=p-vec3(-26.,0.,95.); if(q.z<-6.9&&abs(q.x)<1.7&&q.y<4.2) s.alb=abs(abs(q.x)-1.6)<.12||abs(q.y-4.1)<.12||abs(abs(q.x)-q.y*.4)<.1?vec3(.7):vec3(.10,.03,.02); return; } if(id<4.5){ s.alb=vec3(.12,.12,.125)*(.7+.5*g); return; } if(id<5.5){ s.alb=vec3(.45,.46,.47)*(.85+.15*step(.5,fract(p.y*1.2))); s.f0=.12; s.rough=.4; return; } if(id<6.5||id<10.5){ s.alb=vec3(.10,.08,.06); return; } s.alb=leafCol(p,0.,.3); }
`};
  P.oak = { def: { sun: [-50, 22], clouds: 0.25, p: [0, 0.4, 0.85, 0] }, glsl: TREES + `
#define FAR 700.
#define STEPS 300
float gy(vec2 p){ return 1.2*(rolling(p*.05,3)-.45)*smoothstep(2.,20.,length(p))+smoothstep(60.,400.,p.y)*45.*rolling(p*.008,4); }
vec3 sway(vec3 p){ float k=uPl.y*smoothstep(1.5,9.,p.y); p.x+=k*(.10*sin(TM*1.1+p.y*.3)+.05*sin(TM*2.3+p.z)); p.z+=k*.06*sin(TM*1.5+p.x*.6); return p; }
vec3 bend(vec3 d){ return normalize(d); }
float limbs(vec3 p){ float d=smin(cone(p,vec3(0,-.3,0),vec3(.15,2.6,.1),.62,.40),cone(p,vec3(.15,2.6,.1),vec3(-.1,5.2,0),.40,.20),.3); d=smin(d,cone(p,vec3(-.1,5.2,0),vec3(.25,8.2,.2),.20,.03),.12); float a0=atan(p.z,p.x); d-=.06*sin(a0*7.+p.y*.8)*smoothstep(2.6,.0,p.y); d=smin(d,length((p-vec3(0,-.25,0))*vec3(1.,1.9,1.))-.95+.16*sin(a0*5.),.45); for(int i=0;i<8;i++){ float f=float(i),a=f*2.4+.4,l=2.7+1.2*fract(f*.37),y0=2.1+.42*f; vec3 b0=vec3(.12,y0,.05),b1=b0+vec3(cos(a)*l*.55,.75+.10*f,sin(a)*l*.55),b2=b1+vec3(cos(a+.35)*l*.55,.9,sin(a+.35)*l*.55); float r0=.21-.014*f; d=smin(d,min(cone(p,b0,b1,r0,r0*.62),cone(p,b1,b2,r0*.62,r0*.25)),.12); float a2=a-.8; d=min(d,cone(p,b1,b1+vec3(cos(a2)*1.3,1.1,sin(a2)*1.3),r0*.5,.02)); d=min(d,cone(p,b2,b2+vec3(cos(a+1.2)*.9,.7,sin(a+1.2)*.9),r0*.26,.015)); } return d; }
float crown(vec3 p){ float d=1e3; for(int i=0;i<13;i++){ float f=float(i),a=f*2.4+.75,l=i<8?(2.7+1.2*fract(f*.37))*1.05:1.5; float y=i<8?2.1+.42*f+1.9+.10*f:6.6+.35*(f-8.); d=min(d,length((p-vec3(cos(a)*l,y,sin(a)*l))*vec3(1.,1.22,1.))-(1.35+.45*fract(f*.61))); } return d+(noise(p*1.1)-.5)*1.1+(noise(p*2.7+5.)-.5)*.55; }
float leaves(vec3 p,out float id){ // 每个小格子一片叶子：椭圆薄片，朝向随机
  const float C=.17; id=0.; p=mat3(.36,.48,-.8,-.8,.6,0.,.48,.64,.6)*p; p+=.10*sin(p.yzx*2.3+1.)+.05*sin(p.zxy*5.1); vec3 i=floor(p/C),f=p-(i+.5)*C; float best=1e3; vec3 h=hash3(i); vec3 o=(h-.5)*C*.42; vec3 N=normalize(hash3(i+71.)-vec3(.5,.1,.5)),U=normalize(cross(N,vec3(h.y-.5,.3,h.z-.5))),V=cross(N,U),q=f-o; vec3 l=vec3(dot(q,U),dot(q,V),dot(q,N)); l.z+=l.x*l.x*3.; float d=length(max(abs(vec3(0,0,l.z))-.002,0.)); float e=length(l.xy*vec2(1.,1.8))-.084; d=max(e*.6,abs(l.z)-.004); id=h.x; float eb=C*.5-max(abs(f.x),max(abs(f.y),abs(f.z))); return min(d,eb+.022); }
vec2 map(vec3 p){ vec2 r=vec2((p.y-gy(p.xz)-.10*noise(vec3(p.xz*5.,1.))-.09*noise(vec3(p.xz*17.,2.)))*.55,1.); float b=length(p-vec3(0,5.,0))-6.9; if(b<.5){ vec3 q=sway(p); add(r,limbs(q)*.8,10.); float c=crown(q); if(c<.14){ float i,l=leaves(q,i); float cut=(noise(q*4.7)*.5+noise(q*1.9+4.)*.5-uPl.z*.72)*.5; l=max(l,min(c,.2)*.8); if(cut<.0) add(r,l,11.); else r.x=min(r.x,.075); } else r.x=min(r.x,max((c-.10)*.55,.03)); } else r.x=min(r.x,b); 
  if(p.z>45.){ vec2 c=floor(p.xz/22.),k=h2(c+3.),o=(c+.25+.5*k)*22.; float eb=11.-max(abs(p.x-(c.x+.5)*22.),abs(p.z-(c.y+.5)*22.)); if(k.x<.6&&p.y<60.){ vec2 t=blobTree(vec3(p.x-o.x,p.y-gy(o),p.z-o.y),k.y*50.,8.+5.*k.x); add(r,t.x,t.y); } r.x=min(r.x,max(eb,0.)+.5+.006*gT); } else r.x=min(r.x,45.6-p.z); return r; }
void surf(vec3 p,float id,float t,inout vec3 n,inout S s){ float g=noise(p*7.); if(id<1.5){ float f=fbm(p*.6); vec3 a=mix(vec3(.040,.075,.013),vec3(.13,.175,.035),f)*(.45+1.*noise(vec3(p.xz*21.,1.))); float r=length(p.xz); a=mix(a,mix(vec3(.10,.07,.045),leafCol(p*9.,1.,hash1(p*13.)),uPl.x)*(.6+.7*g),smoothstep(.45,.62,noise(p*4.+3.))*smoothstep(8.,2.,r)*(.35+.65*uPl.x)); s.alb=a; n=normalize(n+.5*exp(-t*.03)*(vec3(noise(p*25.),.5,noise(p*25.+7.))-.5)); return; }
  if(id<10.5){ vec3 q=vec3(atan(p.z,p.x)*2.6,p.y*1.1,1.); float c=cells(q*vec3(2.4,1.3,1.)).y-cells(q*vec3(2.4,1.3,1.)).x; s.alb=mix(vec3(.035,.026,.020),vec3(.17,.135,.105),smoothstep(.0,.35,c))*(.6+.7*fbm(p*7.)); s.alb=mix(s.alb,vec3(.07,.10,.025),smoothstep(.55,.72,fbm(p*1.7+3.))*smoothstep(3.,.5,p.y)*.7); n=normalize(n+.6*(vec3(noise(p*14.),noise(p*vec3(14.,4.,14.)+4.),noise(p*14.+8.))-.5)); return; }
  float k; if(p.z<45.) leaves(sway(p),k); if(p.z>45.) k=h2(floor(p.xz/22.)+3.).y; vec3 gr=mix(vec3(.040,.085,.012),vec3(.13,.19,.030),k),au=k<.4?vec3(.50,.14,.02):k<.75?vec3(.58,.32,.03):vec3(.36,.07,.02); vec3 c=mix(gr,au,smoothstep(k*.8,k*.8+.2,uPl.x)); s.alb=c; if(p.z<45.){ s.f0=.03; s.rough=.4; s.em=c*c*2.6*uSunE*(.10+.25*max(-dot(n,uSun),0.))*smoothstep(-2.4,.2,crown(p))+c*dome(vec3(0,1,0))*.10; } else n=normalize(n+.5*(vec3(noise(p*9.),noise(p*9.+9.),noise(p*9.+21.))-.5)); }
`};
  P.horse = { def: { sun: [-128, 14], clouds: 0.3, p: [1.7, 0, 1, 0] }, glsl: TREES + `
#define FAR 1200.
#define STEPS 320
float gy(vec2 p){ return .5*(rolling(p*.05,3)-.45)+smoothstep(40.,700.,p.y)*(95.*rolling(p*.0045+2.,5)-14.); }
vec2 ik(vec2 a,vec2 b,float l1,float l2,float s){ vec2 d=b-a; float L=clamp(length(d),.05,l1+l2-.002); d=normalize(d); float x=(L*L+l1*l1-l2*l2)/(2.*L); return a+d*x+s*vec2(-d.y,d.x)*sqrt(max(l1*l1-x*x,0.)); }
// 马：身体沿 +x。ph 是步态相位，跑步时四条腿依次落地，身体跟着起伏
vec2 horse(vec3 p,float ph){ float b=box(p-vec3(.15,1.1,0),vec3(1.75,1.4,.5)); if(b>.5) return vec2(b,2.); float tau=6.28318,bob=.055*sin(ph*tau+.6),pit=.055*sin(ph*tau-1.); vec3 q=p; q.y-=1.42+bob; q.xy=rot(pit)*q.xy; float d=1e3; vec2 r=vec2(1e3,2.);
  d=length((q-vec3(-.05,.03,0))*vec3(.50,1.05,1.12))-.335; d=smin(d,length((q-vec3(.42,.02,0))*vec3(.92,.80,1.12))-.31,.16); d=smin(d,length((q-vec3(-.60,.10,0))*vec3(.88,.86,1.02))-.325,.16); d=smin(d,length((q-vec3(.10,-.16,0))*vec3(.62,1.,1.12))-.22,.14); d=smin(d,length((q-vec3(.34,.30,0))*vec3(.6,1.,1.7))-.10,.18);
  float nod=.05*sin(ph*tau+2.2); vec3 n1=vec3(.92,.52+nod*.5,0),hd=vec3(1.14,.86+nod,0),ns=vec3(1.50,.56+nod,0),qz=q*vec3(1.,1.,1.3); d=smin(d,cone(qz,vec3(.52,.10,0),n1,.29,.175),.16); d=smin(d,cone(qz,n1,hd,.175,.125),.10); float he=cone(q*vec3(1.,1.,1.15),hd,ns,.125,.068); he=smin(he,length((q-(hd+vec3(.06,-.07,0)))*vec3(1.,1.,1.25))-.125,.06); d=smin(d,he,.05); vec3 e=q; e.z=abs(e.z); d=smin(d,cone(e,hd+vec3(-.03,.09,.055),hd+vec3(-.03,.235,.075),.034,.008),.02);
  for(int i=0;i<4;i++){ bool fr=i<2; float sd=(i==0||i==2)?1.:-1.,o=i==0?.50:i==1?.62:i==2?.0:.13,c=fract(ph+o); float st=.40; float x,y; if(c<st){ x=mix(.42,-.46,c/st); y=0.; } else { float u=(c-st)/(1.-st); x=mix(-.46,.42,u*u*(3.-2.*u)); y=.36*sin(u*3.14159)*(1.-.25*u); } vec2 hip=fr?vec2(.50,-.08):vec2(-.62,-.02),ft=vec2((fr?.56:-.60)+x*(fr?1.05:1.),-1.35-bob+y); vec2 an=ft+vec2(-.05-.10*smoothstep(0.,.3,y),.13); vec2 kn=ik(hip,an,fr?.61:.65,fr?.62:.68,fr?-1.:1.)*1.; float z=sd*(fr?.14:.155); vec3 A=vec3(hip,z*1.05),K=vec3(kn,z),N=vec3(an,z),F=vec3(ft,z); d=smin(d,cone(q,A,K,fr?.15:.225,.066),.12); d=smin(d,cone(q,K,N,.062,.038),.04); d=smin(d,cone(q,N,F+vec3(.03,.05,0),.040,.046),.02); add(r,max(cone(q,F+vec3(.02,.055,0),F+vec3(.045,.0,0),.046,.062),-(q.y-F.y+.01)),3.); }
  add(r,d*.75,2.); float wv=.05*sin(ph*tau*1.+q.x*5.); { vec2 a=vec2(.36,.27),c2=vec2(1.08,.97+nod),ab=c2-a; float h=clamp(dot(q.xy-a,ab)/dot(ab,ab),0.,1.); vec2 on=a+ab*h+vec2(.03,-.03)*sin(h*3.14),nn=normalize(vec2(-ab.y,ab.x)),dv=q.xy-on; float lift=dot(dv,nn),hl=.07+.03*sin(ph*tau+h*4.)+.05*noise(vec3(h*14.-TM*2.,1.,1.)); float al=length(q.xy-a-ab*h-(on-a-ab*h)-nn*clamp(lift,0.,hl)); float hair=al-.045-.018*noise(vec3(q.x*30.+q.y*12.,q.y*10.,q.z*50.)); add(r,max(hair,abs(q.z)-.05)*.6,4.); }
  vec3 t0=vec3(-.88,.26,0),t1=vec3(-1.18,.30+wv,.02),t2=vec3(-1.62,.02+wv*2.,.05*sin(ph*tau)); float ta=min(cone(q,t0,t1,.05,.09),cone(q,t1,t2,.09,.02))-.010*noise(vec3(q.x*9.,q.y*40.,q.z*40.)); add(r,ta*.6,4.); return r; }
vec3 hp(vec3 p,int i,out float ph){ float f=float(i); float v=uPl.x*3.4; vec3 o=vec3(TM*v-f*2.6,0.,8.+f*2.3); ph=fract(TM*uPl.x+f*.37); vec3 q=p-o; q.y-=gy(o.xz); return q; }
vec2 map(vec3 p){ vec2 r=vec2((p.y-gy(p.xz)-.05*noise(vec3(p.xz*4.,1.))-.07*noise(vec3(p.xz*vec2(21.,16.),2.)))*.6,1.); for(int i=0;i<3;i++){ if(float(i)>=uPl.z) break; float ph; vec3 q=hp(p,i,ph); vec2 h=horse(q,ph); add(r,h.x,h.y); }
  if(p.z>70.){ vec2 c=floor(p.xz/20.),k=h2(c+3.),o=(c+.25+.5*k)*20.; float eb=10.-max(abs(p.x-(c.x+.5)*20.),abs(p.z-(c.y+.5)*20.)); if(k.x<.7*smoothstep(.45,.6,noise(vec3(c*.25,2.)))&&p.y-gy(p.xz)<16.){ vec2 t=blobTree(vec3(p.x-o.x,p.y-gy(o),p.z-o.y),k.y*50.,8.+5.*k.x); add(r,t.x,t.y); } r.x=min(r.x,max(eb,0.)+.5+.006*gT); } else r.x=min(r.x,70.6-p.z); return r; }
void surf(vec3 p,float id,float t,inout vec3 n,inout S s){ float g=noise(p*7.); if(id<1.5){ float f=fbm(p*.45),b=noise(vec3(p.xz*vec2(24.,15.),1.)); vec3 a=mix(vec3(.11,.105,.028),vec3(.33,.255,.095),smoothstep(.3,.7,f)); s.alb=a*(.40+1.05*b); if(p.z>200.) s.alb=mix(s.alb,vec3(.085,.10,.035),.5); n=normalize(n+.7*exp(-t*.03)*(vec3(noise(p*vec3(23.,1.,15.)),.5,noise(p*19.+7.))-.5)); return; }
  float i=0.; vec3 c=uPl.y<.5?vec3(.115,.045,.018):uPl.y<1.5?vec3(.022,.019,.018):vec3(.50,.47,.43); if(id<2.5){ float ph; vec3 q=hp(p,0,ph); float lo=smoothstep(.75,.35,p.y-gy(p.xz)); s.alb=c*(.8+.35*noise(p*vec3(5.,5.,5.)))*(uPl.y<1.5?mix(1.,.22,lo):mix(1.,.6,lo)); s.f0=.03; s.rough=.62; return; } if(id<3.5){ s.alb=vec3(.03,.026,.022); return; } if(id<4.5){ s.alb=uPl.y<1.5?vec3(.014,.011,.010):vec3(.55,.52,.48); s.alb*=.6+.8*noise(p*vec3(60.,20.,60.)); s.f0=.03; s.rough=.45; return; } if(id<10.5){ s.alb=vec3(.06,.045,.032); return; } s.alb=leafCol(p,.15,h2(floor(p.xz/20.)+3.).y); n=normalize(n+.5*(vec3(noise(p*9.),noise(p*9.+9.),noise(p*9.+21.))-.5)); }
`};

  RT.PLACES = Object.keys(P);
  RT.placeFrom = (glsl) => COMMON + glsl + COMMON2;
  const get = (n) => { if (!P[n]) throw Error(`没有这种场景：${n}。可选：${RT.PLACES.join("、")}`); return P[n]; };
  RT.place = (n) => RT.placeFrom(get(n).glsl);
  RT.placeWorld = (n, o = {}) => { const d = { ...get(n).def, ...o }; return { ...RT.world({ terrain: "ocean", ...d, sea: undefined }), uPl: d.p }; };
  // 自己写的场景用这些零件：blobTree、carSdf、person、waterN
  RT.PLACE_PARTS = { TREES, CAR, PERSON, WATER };
})();
