/*
 * world.js —— 户外世界：天空、太阳、云、星空、极光、地形、海面、雾和雨雪（配合 rt.js）。样子见 references/world.jpg，讲解见 references/world.md。
 *
 * 两种用法：
 *   1. 大场景（山、沙漠、海、星球）：RT.run({ glsl: RT.WORLD, maxLight: 8, frame: (t) => ({ cam, tgt, uniforms: RT.world({ terrain: "alps", sun: [az, el], ... }) }) })
 *      1 个单位约 100 米。镜头钻进山里会自动抬到地面以上。
 *   2. 只借天空给近景产品用：glsl: RT.MATERIALS + RT.OUTDOOR + 场景（只写 map 和 material），uniforms: RT.world({...})
 *
 * RT.world 的参数（都可以每帧变，做日出、起雾、云动）：
 *   terrain  alps 雪山 | dunes 沙丘 | canyon 峡谷台地 | hills 丘陵 | islands 海岛 | ocean 只有海 | moon 月面 | volcano 火山
 *   sun      [方位角, 仰角]。方位 0 = +z 方向（镜头朝 +z 看时在正前方，逆光），90 = 右侧，180 = 背后（顺光）。仰角 -4 暮光，3 日出，12 黄金时刻，50 正午
 *   night    0..1 夜晚：太阳换成月亮，出现星空；aurora 0..1 极光
 *   haze     空气浑浊度：1 清澈，3 有霾；fog 贴地雾浓度 0..1，fogTop 雾顶高度；godrays 0..1 光束
 *   clouds   云量 0..1，cloudBase 云底高度，wind [x,z] 云移动的速度
 *   sea      海平面高度（不写就没有水）；waves 浪高 0..1.5；water [r,g,b] 水体颜色
 *   snow     雪线高度（不写按地形默认）；green 0..1 植被；trees 0..1 针叶林
 *   rain, snowfall 0..1；flash 0..1 闪电亮度；rainbow 0..1；expo 亮度倍数；time 秒（驱动水、云、雨雪）
 */
(function () {
  const TERRAIN = ["alps", "dunes", "canyon", "hills", "islands", "ocean", "moon", "volcano"];
  const DEF = { alps: { snow: 3.4, green: 0.6 }, dunes: {}, canyon: { green: 0.15 }, hills: { green: 1 }, islands: { green: 1, sea: 0, waves: 0.25, water: [0.0, 0.1, 0.13] }, ocean: { sea: 0, waves: 0.8 }, moon: {}, volcano: { green: 0.1 } };
  const R = Math.PI / 180;
  // 太阳光穿过大气后的颜色：越低越红（和 GLSL 里的天空用同一套系数）
  const sunColor = (el, haze) => { const m = 1 / (Math.max(0, Math.sin(el * R)) + 0.15 * Math.pow(Math.max(0.1, el + 3.885), -1.253)); return [[5.8, 0.65], [13.5, 1.88], [33.1, 0.085]].map(([r, o]) => Math.exp(-m * (r * 0.008 + 0.0044 * haze * 1.2 + o * 0.015))); };
  RT.world = (o = {}) => {
    const T = o.terrain || "alps"; if (!TERRAIN.includes(T)) throw Error(`没有这种地形：${T}。可选：${TERRAIN.join("、")}`);
    o = { sun: [60, 25], night: 0, aurora: 0, haze: 1, fog: 0, fogTop: 1.5, godrays: 0, clouds: 0, cloudBase: 22, wind: [0.6, 0.25], waves: 0.4, water: [0.004, 0.03, 0.045], snow: 1e3, green: 0, trees: 0, rain: 0, snowfall: 0, flash: 0, rainbow: 0, birds: [0, 0, 12, 1], expo: 1, time: 0, ...DEF[T], ...o };
    const [az, el] = o.sun, dir = [Math.sin(az * R) * Math.cos(el * R), Math.sin(el * R), Math.cos(az * R) * Math.cos(el * R)];
    const dim = RT.smooth(-5, 0.5, el) * (1 - 0.8 * RT.smooth(0.55, 1, o.clouds)), day = sunColor(el, o.haze).map((v) => v * 5 * dim), moon = [0.055, 0.08, 0.13], air = T === "moon" ? 0 : 1;
    const E = air ? day.map((v, i) => RT.mix(v, moon[i], o.night)) : [4.2, 4.1, 3.9];
    // 自动曝光：太阳越低画面越暗，像相机一样补回来一部分
    const auto = air ? RT.mix(RT.mix(0.85, 0.42, RT.smooth(-3, 20, el)), 3.6, o.night) : 0.55;
    return { uSun: dir, uSunE: E, uAir: [air, o.haze, o.night, o.aurora], uFogK: [o.fog * 0.16, o.fogTop, o.godrays, o.rainbow], uCloud: [o.clouds, o.cloudBase, o.wind[0] * o.time, o.wind[1] * o.time], uSea: [o.sea ?? -1e3, o.waves, o.time, 0], uDeep: o.water, uCover: [o.snow, o.green, o.trees, 0], uFall: [o.rain, o.snowfall, o.flash, 0], uExpo: auto * o.expo, uBirds: o.birds, uTerrain: { int: TERRAIN.indexOf(T) } };
  };
  RT.TERRAINS = TERRAIN;

  // ================= 天空（两种用法都需要）=================
  RT.SKY = RT.NOISE + `
uniform vec3 uSun,uSunE,uDeep; uniform vec4 uAir,uFogK,uCloud,uSea,uCover,uFall; uniform float uExpo; uniform int uTerrain;
// 大气散射：空气分子把蓝光散开（天蓝），阳光斜穿厚空气只剩红光（日落），灰尘在太阳周围形成光晕
vec3 atmosphere(vec3 rd,vec3 sd){
  const float Re=6360.,Ra=6420.; vec3 ro=vec3(0,Re+.3,0),bR=vec3(5.8,13.5,33.1)*1e-3,bO=vec3(.65,1.88,.085)*1e-3; float bM=.0044*uAir.y;
  float b=dot(ro,rd),L=-b+sqrt(b*b-dot(ro,ro)+Ra*Ra),mu=dot(rd,sd); vec3 sum=vec3(0),msum=vec3(0); vec2 od=vec2(0); float t0=0.;
  for(int i=0;i<14;i++){ float x=(float(i)+1.)/14.,t1=L*x*x,dt=t1-t0; vec3 p=ro+rd*(t0+dt*.5); float h=max(length(p)-Re,0.); vec2 d=exp(-h/vec2(8.,1.2))*dt; od+=d; t0=t1;
    float bs=dot(p,sd),Ls=-bs+sqrt(max(bs*bs-dot(p,p)+Ra*Ra,0.)); vec2 os=vec2(0); float s0=0.; bool dark=false; for(int j=0;j<5;j++){ float y=(float(j)+1.)/5.,s1=Ls*y*y; vec3 q=p+sd*(s0+(s1-s0)*.5); float hs=length(q)-Re; if(hs<-1.5) dark=true; os+=exp(-max(hs,0.)/vec2(8.,1.2))*(s1-s0); s0=s1; }
    vec3 tau=bR*(od.x+os.x)+bM*1.1*(od.y+os.y)+bO*(od.x+os.x*2.6)*1.6; vec3 a=exp(-tau); if(dark) a*=0.; float g=.78; float pm=.1194*(1.-g*g)*(1.+mu*mu)/((2.+g*g)*pow(1.+g*g-2.*g*mu,1.5));
    sum+=a*(d.x*bR*.0597*(1.+mu*mu)+d.y*bM*pm); msum+=exp(-(bR*od.x+bM*od.y)*.7)*(d.x*bR+d.y*bM*.6)*exp(-(bR*os.x*.62+bM*os.y*.3)); }
  return (sum*22.+msum*.85*smoothstep(-.14,.12,sd.y)*vec3(.95,1.,1.08))*mix(vec3(1.16,.84,1.08),vec3(1),smoothstep(.0,.30,sd.y)); }
vec3 stars(vec3 rd){ vec3 c=vec3(0); for(int k=0;k<2;k++){ float s=k==0?90.:190.; vec3 q=rd*s,i=floor(q); vec3 h=hash3(i+float(k)*7.); if(h.x>.965){ float d=length(q-i-.5-(h-.5)*.6); float m=pow(h.y,6.)*2.2+.12; c+=mix(vec3(1.,.78,.6),vec3(.7,.84,1.),h.z)*m*smoothstep(.30,.0,d); } }
  float b=dot(rd,normalize(vec3(.55,.35,-.62))); vec3 q=rd*3.; float w=exp(-b*b*16.)*(fbm(q*1.6)*.9+.25),dust=smoothstep(.42,.68,fbm(q*2.7+4.))*exp(-b*b*60.); return c*1.1+w*w*vec3(.26,.27,.38)*.6*(1.-.85*dust); }
vec3 auroraLight(vec3 rd){ if(rd.y<.03) return vec3(0); vec3 c=vec3(0); for(int i=0;i<26;i++){ float h=8.+(float(i)+rnd())*.55; vec2 p=rd.xz/rd.y*h*.09; p+=.5*vec2(noise(vec3(p*.9,uSea.z*.05)),noise(vec3(p*.9+7.,uSea.z*.05))); float r=1.-abs(2.*noise(vec3(p*vec2(.8,1.7)+3.,uSea.z*.03))-1.); r=pow(r,14.)*(.35+noise(vec3(p*14.,uSea.z*.4))); float k=float(i)/26.; c+=r*mix(mix(vec3(.05,1.,.42),vec3(.05,.6,.75),smoothstep(.1,.5,k)),vec3(.55,.08,.7),smoothstep(.4,1.,k))*exp(-k*2.6); } return c*.10*smoothstep(.03,.22,rd.y); }
// 不带云的天空；disk = 是否画出太阳或月亮本身
vec3 skyBase(vec3 rd,bool disk){ if(uAir.x<.5){ vec3 c=stars(rd)*.25; if(disk&&dot(rd,uSun)>.99996) c+=60.; return c; }
  vec3 d=normalize(vec3(rd.x,max(rd.y,.004),rd.z)); vec3 c=vec3(0); float n=uAir.z; if(n<1.) c+=atmosphere(d,uSun)*(1.-n);
  if(n>0.){ vec3 k=mix(vec3(.0075,.012,.022),vec3(.0016,.0030,.0080),smoothstep(0.,.5,d.y)); k+=vec3(.02,.028,.045)*pow(max(dot(d,uSun),0.),24.)*.6; k+=stars(d)*.16*smoothstep(.0,.25,d.y); if(uAir.w>0.) k+=auroraLight(d)*uAir.w*.55; c+=k*n; }
  if(disk){ float m=dot(rd,uSun); if(n<.5){ c+=uSunE*(smoothstep(.99990,.99996,m)*12.); } else if(m>.99985){ vec3 u=normalize(cross(uSun,vec3(0,1,0))),v=cross(u,uSun); vec2 q=vec2(dot(rd,u),dot(rd,v))/.0173; c=mix(c,vec3(.62,.66,.70)*(.55+.6*fbm(vec3(q*2.2,1.))),smoothstep(1.,.93,length(q))*n); } }
  if(uFogK.w>0.){ float a=degrees(acos(clamp(dot(rd,-uSun),-1.,1.))),x=(a-40.2)/2.6; if(x>0.&&x<1.) c+=uFogK.w*.22*smoothstep(0.,.2,x)*smoothstep(1.,.8,x)*clamp(vec3(1.5-abs(x*4.-3.4),1.5-abs(x*4.-2.),1.5-abs(x*4.-.7)),0.,1.); }
  return c+uFall.z*vec3(.5,.55,.8)*.5; }
// 环境光：云多时天空变成灰白色，不再发蓝
vec3 dome(vec3 d){ vec3 c=skyBase(d,false); float l=dot(c,vec3(.3,.5,.2)); return mix(c,vec3(.94,1.,1.08)*l*1.05,uCloud.x*uCloud.x*.92); }
// ---- 体积云 ----
float cloudD(vec3 p,bool fine){ float h=(p.y-uCloud.y)/9.; if(h<0.||h>1.) return 0.; vec3 q=vec3(p.x+uCloud.z,p.y,p.z+uCloud.w)*.045; float b=noise(q)*.55+noise(q*2.1+5.)*.28+noise(q*4.3+9.)*.17; float cov=mix(.72,.30,uCloud.x); float d=smoothstep(cov,cov+.24,b*(1.-.55*h*h))*smoothstep(0.,.08,h)*smoothstep(1.,.55,h); if(fine&&d>0.){ d-=(1.-d)*.62*(noise(q*9.5)*.6+noise(q*20.)*.4); } return max(d,0.); }
vec4 clouds(vec3 ro,vec3 rd){ // rgb 云的光，a 透过率
  if(uCloud.x<=0.||rd.y<.012) return vec4(0,0,0,1); float a=(uCloud.y-ro.y)/rd.y,b=(uCloud.y+9.-ro.y)/rd.y; if(a<0.) a=0.; if(b<0.||a>420.) return vec4(0,0,0,1); b=min(b,a+90.); float dt=(b-a)/36.,t=a+dt*rnd(),T=1.; vec3 L=vec3(0); float mu=dot(rd,uSun);
  float ph=mix(.6/(pow(1.36-1.2*mu,1.5)),.35,.45)*.5+.18; vec3 amb=dome(normalize(vec3(rd.x*.3,.8,rd.z*.3)))*1.15+uFall.z*vec3(1.6,1.7,2.2);
  for(int i=0;i<36;i++){ vec3 p=ro+rd*t; float d=cloudD(p,true); if(d>.004){ float od=0.; for(int j=1;j<=4;j++) od+=cloudD(p+uSun*float(j*j)*.42,false)*float(j)*.75; float sh=exp(-od*1.25)+.22*exp(-od*.28); float h=(p.y-uCloud.y)/9.; float s=exp(-d*dt*1.35); L+=T*(1.-s)*(uSunE*sh*ph*(1.-.55*exp(-d*7.))+amb*(.35+.65*h)*mix(1.,.45+1.1*noise(vec3(p.x+uCloud.z,0.,p.z+uCloud.w)*.10),uCloud.x*uCloud.x)); T*=s; if(T<.015) break; } t+=dt; }
  float f=exp(-a*.0045); return vec4(L*f,mix(1.,T,f)); }
vec3 sky(vec3 ro,vec3 rd,bool disk){ vec3 c=skyBase(rd,disk); vec4 k=clouds(ro,rd); return c*k.a+k.rgb; }
`;

  // 大场景和 places.js 共用：起伏噪声、波浪、雨雪、飞鸟
  RT.FIELD = `
uniform vec4 uBirds;
vec2 h2(vec2 p){ return vec2(hash1(vec3(p,1.)),hash1(vec3(p,2.))); }
vec3 noised(vec2 p){ vec2 i=floor(p),f=p-i,u=f*f*f*(f*(f*6.-15.)+10.),du=30.*f*f*(f*(f-2.)+1.); float a=hash1(vec3(i,0.)),b=hash1(vec3(i+vec2(1,0),0.)),c=hash1(vec3(i+vec2(0,1),0.)),d=hash1(vec3(i+1.,0.)); return vec3(a+(b-a)*u.x+(c-a)*u.y+(a-b-c+d)*u.x*u.y,du*(vec2(b-a,c-a)+(a-b-c+d)*u.yx)); }
const mat2 M2=mat2(.8,-.6,.6,.8);
// 侵蚀地形：坡度大的地方少叠细节，自然形成山脊和冲沟
float eroded(vec2 p,int o){ float a=0.,b=1.; vec2 d=vec2(0); for(int i=0;i<o;i++){ vec3 n=noised(p); d+=n.yz; a+=b*n.x/(1.+dot(d,d)); b*=.5; p=M2*p*2.; } return a; }
float rolling(vec2 p,int o){ float a=0.,b=.5; for(int i=0;i<o;i++){ a+=b*noised(p).x; b*=.48; p=M2*p*2.03; } return a; }
float waveH(vec2 p,int n,float tm){ float f=1.,a=1.,s=0.,w=0.,an=0.; vec2 q=p*.55; for(int i=0;i<n;i++){ vec2 d=vec2(sin(an),cos(an)); float x=dot(d,q)*f+tm*(1.1+.35*f*.3)*1.6,e=exp(sin(x)-1.); q-=d*e*cos(x)*a*.38; s+=e*a; w+=a; a*=.81; f*=1.19; an+=1232.399963; } return s/w; }
// ---- 雨雪：一层层贴在镜头周围的圆柱面上，近大远小 ----
vec3 falling(vec3 rd,float tm){ vec3 c=vec3(0); if(uFall.x+uFall.y<=0.) return c; float az=atan(rd.x,rd.z),el=rd.y/length(rd.xz); vec3 lit=skyBase(vec3(0,.7,.7),false)*.7+uSunE*.06+uFall.z*vec3(1.);
  if(uFall.x>0.) for(int k=0;k<6;k++){ float z=2.+float(k)*1.5; vec2 q=vec2((az+el*.05)*z*19.,el*z*.75+tm*(5.5+.5*float(k))); vec2 i=floor(q),f=q-i; float h=hash1(vec3(i,float(k))); if(h<uFall.x*.55) c+=lit*.50/z*smoothstep(.10,.0,abs(f.x-.15-.7*fract(h*77.)))*smoothstep(0.,.5,f.y)*smoothstep(1.,.85,f.y); }
  if(uFall.y>0.) for(int k=0;k<9;k++){ float z=1.4+float(k)*1.25; vec2 q=vec2(az*z*3.2+.45*sin(tm*.7+float(k)*2.+el*2.),el*z*3.2+tm*(1.15+.12*float(k))); vec2 i=floor(q),f=q-i; vec2 o=h2(i+float(k)*17.); if(hash1(vec3(i,float(k)+40.))<uFall.y*.6){ float r=.045+.05*o.x; c+=lit*1.6*smoothstep(r,r*.25,length(f-.2-.6*o))/(1.+.22*z); } } return c; }
// ---- 飞鸟：一群远处的剪影，扇翅、滑翔交替。uBirds = [数量, 方位角, 仰角, 大小] ----
vec3 birds(vec3 c,vec3 rd,float tm){ if(uBirds.x<.5) return c; vec2 a=vec2(atan(rd.x,rd.z),asin(rd.y)); for(int i=0;i<24;i++){ if(float(i)>=uBirds.x) break; float k=float(i); vec2 r=h2(vec2(k,3.)),q2=h2(vec2(k,9.)); float s=uBirds.w*.012*(.6+.7*r.y); vec2 o=radians(uBirds.yz)+vec2((r.x-.5)*.42+tm*.012*(.8+.4*q2.x),(q2.y-.5)*.16+.006*sin(tm*.8+k)); vec2 q=(a-o)/s; float b=.25*sin(tm*.4+k); q=mat2(cos(b),-sin(b),sin(b),cos(b))*q; if(abs(q.x)>1.2||abs(q.y)>1.2) continue; float x=abs(q.x),g=smoothstep(-.3,.5,sin(tm*.9+k*2.)),fl=mix(.18,.62*sin(tm*8.5+k*1.7),g); float y=fl*x*(1.6-.9*x)+.10*x*(1.-x); float th=.075*(1.-x)+.012; float m=smoothstep(.035,.0,abs(q.y-y+.04*x)-th)*step(x,1.); m=max(m,smoothstep(.04,.0,length(q*vec2(1.,.55)-vec2(0.,.0))-.085)); c=mix(c,c*.10+vec3(.004),m*.93); } return c; }
`;

  // ================= 近景产品借用天空 =================
  RT.OUTDOOR = RT.SKY + `
vec3 background(vec3 rd){ vec3 c=sky(vec3(0),normalize(vec3(rd.x,abs(rd.y)+.003,rd.z)),false); if(rd.y<0.) c*=.55; return min(c*uExpo,vec3(6.)); }
int lightCount(){ return 1; }
void light(int i,out vec3 c,out vec3 u,out vec3 v,out vec3 e){ c=uSun*60.; u=normalize(cross(vec3(0,1,0),uSun)); v=cross(uSun,u)*.9; u*=.9; e=uSunE*uExpo*3.14159*60.*60./(4.*.81); } // 太阳当作很远的一盏小灯
float fog(vec3 p){ return smoothstep(14.,55.,length(p.xz)); }
`;

  // ================= 大场景 =================
  RT.WORLD = RT.SKY + RT.FIELD + `
// 山峰：先把噪声折成尖脊，再侵蚀
float peaks(vec2 p,int o){ float a=0.,b=.62; vec2 d=vec2(0); p+=.35*vec2(noised(p*.7).x,noised(p*.7+5.).x); for(int i=0;i<o;i++){ vec3 n=noised(p); float k=n.x*2.-1.,v=1.-sqrt(k*k+.007); vec2 g=-2.*k/sqrt(k*k+.007)*n.yz; d+=g*(i<2?.32:.5)*(i==0?.6:1.)*b*2.; a+=b*(i<2?v*v:v*.8)/(1.+dot(d,d)*.9); b*=.49; p=M2*p*2.02+3.1; } return a; }
float duneH(vec2 p){ float h=0.; vec2 w=p+3.5*vec2(rolling(p*.10,3),rolling(p*.10+9.,3)); for(int i=0;i<2;i++){ float s=i==0?.10:.23,x=w.y*s+1.5*noised(w*s*vec2(.35,.2)+float(i)*5.).x*(i==0?1.:.7)+w.x*s*(i==0?.22:-.3),f=fract(x); float pr=f<.70?pow(f/.70,1.55):pow((1.-f)/.30,1.12); h+=pr*(i==0?3.1:.75)*(.35+.9*noised(w*s*.5+float(i)*3.+2.).x); } return h; }
float craters(vec2 p,int o){ float h=0.; for(int k=0;k<o;k++){ float s=.045*pow(2.3,float(k)); vec2 q=p*s+float(k)*3.7,i=floor(q); for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){ vec2 c=i+vec2(x,y),r=h2(c); if(hash1(vec3(c,5.))<.45) continue; float R0=.16+.30*hash1(vec3(c,3.)),d=length(q-c-.25-.5*r)/R0; if(d<1.9) h+=(d<1.?(d*d-1.)*.95+.28:.28*pow(max(0.,1.-(d-1.)/.9),2.4))*R0*.34/s; } } return h; }
float H(vec2 p,int o){
  if(uTerrain==0) return peaks(p*.055,o)*(7.5+6.*noised(p*.03+2.).x)-2.6;
  if(uTerrain==1) return duneH(p);
  if(uTerrain==2){ float n=rolling(p*.075+vec2(3.,8.),4),e=rolling(p*.32,o-2),k=n+.10*e; float h=smoothstep(.455,.50,k)*2.6+smoothstep(.505,.535,k)*2.8+smoothstep(.55,.57,k)*2.4; h+=e*.9; float st=h*2.6; h=(floor(st)+smoothstep(.25,.95,fract(st)))/2.6; return h+.10*rolling(p*1.6,3)*float(o>6)+.04; }
  if(uTerrain==3) return rolling(p*.06,3)*10.5-3.2+.16*rolling(p*.7,o-3);
  if(uTerrain==4){ float m=smoothstep(.40,.72,rolling(p*.035+vec2(11.3,4.1),2)*1.28); return m*(eroded(p*.11+4.,o)*6.8)-1.15+.35*rolling(p*.3,3); }
  if(uTerrain==5) return -60.;
  if(uTerrain==6) return craters(p,o>8?5:o>6?4:3)+.7*rolling(p*.12,4)*2.+.05*rolling(p*2.4,3)*float(o>5);
  float r=length(p),an=atan(p.y,p.x),rd=rolling(vec2(an*5.+.6*sin(r*.5),r*.16),4); float cone=11.*exp(-r*.13)-1.4; cone=min(cone,8.4-(3.-min(r,3.))*.9); return cone+(rd-.5)*2.4*smoothstep(1.5,8.,r)*exp(-r*.05)+eroded(p*.14,o-1)*1.6-.8; }
const float TREE=.17;
float trees(vec2 p,float h,out float id){ id=0.; float best=0.; if(uCover.z<=0.) return 0.; vec2 q=p/.085,i=floor(q); float dens=smoothstep(.62-.5*uCover.z,.80-.5*uCover.z,rolling(p*.35+3.,3)+.12); if(dens<=0.) return 0.; for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){ vec2 c=i+vec2(x,y),r=h2(c); if(r.x>dens) continue; vec2 w=q-c-.2-.6*h2(c+91.); float d=length(w)*(.72+.62*noise(vec3(q*5.5,1.))); float s=.55+.6*r.y,t=TREE*s*(1.-d/(.62*s)); if(t>best){ best=t; id=hash1(vec3(c,7.)); } } return best; }
float maxH(){ return uTerrain==0?10.5:uTerrain==1?5.5:uTerrain==2?9.5:uTerrain==3?6.5:uTerrain==4?7.:uTerrain==6?6.:uTerrain==7?11.:-50.; }
// 沿光线找地面。返回距离，-1 = 没碰到
float hitLand(vec3 ro,vec3 rd,float far,int o,int steps,bool wood){ float top=maxH()+TREE; if(ro.y>top){ if(rd.y>=0.) return -1.; } float t=ro.y>top?(ro.y-top)/-rd.y:.01,last=t,ld=1e3; if(rd.y>0.) far=min(far,(top-ro.y)/rd.y); float id;
  for(int i=0;i<steps;i++){ if(t>far) return -1.; vec3 p=ro+rd*t; float h=H(p.xz,t>45.?min(o,7):o),d=p.y-h; if(wood&&d<TREE*1.3&&t<70.) { d-=trees(p.xz,h,id); d=min(d,TREE*.6+.004*t); } if(d<.0006*t){ float a=last,b=t; for(int k=0;k<6;k++){ float m=.5*(a+b); vec3 q=ro+rd*m; float hh=H(q.xz,o); if(wood&&m<70.) hh+=trees(q.xz,hh,id); if(q.y<hh) b=m; else a=m; } return b; } last=t; ld=d; t+=max(d*(uTerrain==2||uTerrain==0?.24:uTerrain==3&&!wood?.75:uTerrain==1?.6:.42),(uTerrain==3||uTerrain==1?.0022:.0009)*t+.0015); } return ld<.08*t?t:-1.; }
float shadowSun(vec3 p){ float s=1.; if(uSun.y<-.02) return 0.; if(uTerrain!=5){ vec3 d=normalize(uSun+.006*(vec3(rnd(),rnd(),rnd())-.5)); if(hitLand(p,d,60.,7,70,uCover.z>0.)>0.) return 0.; }
  if(uCloud.x>0.&&uSun.y>.03){ vec3 q=p+uSun*((uCloud.y+2.5-p.y)/uSun.y); s*=exp(-cloudD(q,false)*4.5); } return s; }
// ---- 海面：很多方向不同的尖顶波浪叠加 ----
float seaH(vec2 p,int n){ return uSea.x+(waveH(p*3.2,n,uSea.z)-.38)*.36*uSea.y; }
float hitSea(vec3 ro,vec3 rd){ if(uSea.x<-900.||rd.y>=0.&&ro.y>uSea.x+.4*uSea.y) return -1.; float top=uSea.x+.23*uSea.y,t=max(0.,(ro.y-top)/-min(rd.y,-1e-4)); if(t>400.) return -1.; if(t>26.) return (ro.y-uSea.x)/-rd.y; for(int i=0;i<44;i++){ vec3 p=ro+rd*t; float d=p.y-seaH(p.xz,12); if(d<.001*(1.+t*.2)) break; t+=max(d*.55,.0015); if(p.y<uSea.x-.3*uSea.y-.02) break; } return t; }
vec3 seaN(vec2 p,float t){ float e=.0025+t*.0010; int n=t<14.?30:t<60.?22:14; float h=seaH(p,n); vec3 g=normalize(vec3(h-seaH(p+vec2(e,0),n),e,h-seaH(p+vec2(0,e),n))); return normalize(mix(g,vec3(0,1,0),smoothstep(20.,260.,t)*.82)); }
vec3 landN(vec3 p,float t,int o){ float e=.0012+.0011*t,h=H(p.xz,o); return normalize(vec3(h-H(p.xz+vec2(e,0),o),e,h-H(p.xz+vec2(0,e),o))); }
// 地表颜色：由坡度、高度和噪声决定长草、露岩、积雪还是积沙
vec3 ground(vec3 p,inout vec3 n,float t,out vec3 em,out float wet){ em=vec3(0); wet=0.; float sl=n.y,a=rolling(p.xz*1.3,5),b=rolling(p.xz*9.,4); vec3 c;
  if(uTerrain==1){ float r=sin((p.x*.55+p.z)*46.+7.*rolling(p.xz*1.1,3)); float k=smoothstep(40.,3.,t); n=normalize(n+vec3(.5,0.,1.)*r*.085*k*smoothstep(.75,.95,sl)); return mix(vec3(.56,.29,.12),vec3(.70,.43,.21),a)*(.93+.14*b); }
  if(uTerrain==6){ return vec3(.135,.13,.125)*(.62+.75*a)*(.8+.4*b); }
  vec3 rock=mix(vec3(.10,.088,.078),vec3(.27,.235,.20),a)*(.55+.9*b);
  if(uTerrain==2){ float y=p.y*3.1+.5*a; rock=mix(vec3(.40,.13,.055),vec3(.66,.36,.19),noise(vec3(y*1.7,0.,3.)))*(.72+.5*b); rock=mix(rock,vec3(.70,.55,.40),smoothstep(.62,.8,noise(vec3(y*2.9,4.,1.)))*.6); }
  if(uTerrain==7){ rock=vec3(.030,.027,.026)*(.5+1.3*b); float r=length(p.xz),an=atan(p.z,p.x),v=rolling(vec2(an*5.+.6*sin(r*.5),r*.16),4); float f=smoothstep(.40,.30,v)*smoothstep(19.,5.,r)*smoothstep(1.2,2.2,r); float cr=smoothstep(.45,.62,rolling(p.xz*3.+vec2(0,-uSea.z*.15),4)); em=vec3(3.4,.50,.035)*(f*(.25+1.6*cr)+smoothstep(2.6,1.4,r)*(1.4+cr)); }
  c=rock; float gr=uCover.y*smoothstep(uTerrain==2?.90:.62,uTerrain==2?.97:.84,sl+.12*(a-.5)); vec3 g=mix(vec3(.045,.075,.018),vec3(.15,.165,.045),smoothstep(.3,.7,a+.3*(b-.5))); g=mix(g,vec3(.23,.18,.075),smoothstep(.5,.75,rolling(p.xz*.4+7.,3))*.55); if(uTerrain==0) gr*=smoothstep(uCover.x*.95,uCover.x*.45,p.y+a); c=mix(c,g*(.6+.8*b),gr);
  if(uTerrain==2) c=mix(c,vec3(.52,.27,.14)*(.8+.4*b),smoothstep(.9,.98,sl)*.75*(1.-gr));
  if(uSea.x>-900.){ float d=p.y-uSea.x; float sd=smoothstep(.20+.16*a,.06,d)*smoothstep(.6,.85,sl); c=mix(c,vec3(.62,.51,.35)*(.85+.3*b),sd); wet=smoothstep(.045,.0,d); c*=1.-.45*wet; }
  float sn=smoothstep(-.5,.5,p.y-uCover.x+2.2*(a-.5))*smoothstep(.50,.72,sl+.2*(b-.5)); if(uFall.y>0.) sn=max(sn,uFall.y*smoothstep(.55,.8,sl)); c=mix(c,vec3(.80,.83,.88),sn); return c; }
float fogOD(vec3 ro,vec3 rd,float t){ float k=1./max(uFogK.y,.05); float a=exp(-(ro.y-max(uSea.x,0.))*k*1.6),dy=rd.y*k*1.6; return uFogK.x*a*(abs(dy*t)<1e-3?t:(1.-exp(-dy*t))/dy); }
// 空气透视：越远越淡、越偏天空的颜色
vec3 aerial(vec3 c,vec3 ro,vec3 rd,float t){ if(uAir.x<.5) return c; vec3 flat_=normalize(vec3(rd.x,max(rd.y,0.)*.3+.05,rd.z)); vec3 s=dome(flat_); vec3 T=exp(-t*vec3(.0022,.0032,.0052)*(.5+.5*uAir.y)); c=c*T+s*(1.-T)*.9;
  if(uFogK.x>0.){ float f=exp(-min(fogOD(ro,rd,t),30.)); float mu=dot(rd,uSun); vec3 am=dome(normalize(vec3(rd.x*.4,.6,rd.z*.4)))*1.1; vec3 su=uSunE*(.05+.22*pow(max(mu,0.),6.)); if(uFogK.z>0.){ float x=rnd()*min(t,45.); vec3 p=ro+rd*x; su*=mix(1.,shadowSun(p)*1.9,uFogK.z); } c=c*f+(am+su)*(1.-f); }
  else if(uFogK.z>0.){ float x=rnd()*min(t,60.); float mu=dot(rd,uSun); c+=uSunE*shadowSun(ro+rd*x)*(1.-exp(-min(t,60.)*.006))*(.10+.9*pow(max(mu,0.),10.))*.55*uFogK.z; } return c; }
vec3 landLight(vec3 p,vec3 n,vec3 alb,vec3 em){ // 太阳直射 + 天光 + 地面互相反射一次
  vec3 L=em; float nl=dot(n,uSun); vec3 q=p+n*.012; if(nl>0.) L+=alb*uSunE*nl*shadowSun(q); L+=alb*uFall.z*vec3(1.2,1.3,1.7)*max(n.y,0.);
  vec3 d=cosDir(n); float t=uTerrain==5?-1.:hitLand(q,d,14.,6,26,false); if(t>0.){ vec3 r=q+d*t,m=landN(r,4.,6),e2; float w; float l=max(dot(m,uSun),0.); vec3 a2=ground(r,m,60.,e2,w); L+=alb*(a2*(uSunE*l*.8+skyBase(vec3(0,1,0),false)*.5)+min(e2,vec3(2.))); } else L+=alb*dome(d); return L; }
vec3 shadeLand(vec3 ro,vec3 rd,float t,bool wood){ vec3 p=ro+rd*t,em; float wet,id=0.,h=H(p.xz,9); int o=t<12.?11:t<45.?9:8; vec3 n=landN(p,t,o); float tr=wood&&t<70.?trees(p.xz,h,id):0.; vec3 alb=ground(p,n,t,em,wet);
  if(tr>.012){ float e=.006+.0007*t,i2; vec3 m=normalize(vec3(tr-trees(p.xz+vec2(e,0),h,i2),e*.9,tr-trees(p.xz+vec2(0,e),h,i2))); n=normalize(m+.35*n); alb=mix(vec3(.012,.030,.010),vec3(.055,.085,.022),id)*(.45+.9*tr/TREE); if(uCover.x<50.||uFall.y>0.) alb=mix(alb,vec3(.75,.78,.83),max(uFall.y*.8,smoothstep(-1.2,.3,p.y-uCover.x))*smoothstep(.3,.6,n.y)); }
  vec3 c=landLight(p,n,alb,em); if(wet>0.||uFall.x>0.){ float w=max(wet*.7,uFall.x*.5)*smoothstep(.7,.95,n.y); vec3 r=reflect(rd,n); r.y=abs(r.y); c+=w*fresnel(max(dot(-rd,n),.02),1.,1.33)*skyBase(r,false); } return c; }
vec3 shadeSea(vec3 ro,vec3 rd,float t){ vec3 p=ro+rd*t; p.y=max(p.y,uSea.x-.3); vec3 n=seaN(p.xz,t),v=-rd; if(dot(n,v)<.02) n=normalize(n+v*(.03-dot(n,v))); float rough=.0015+.0006*min(t,120.)*min(uSea.y,1.); n=normalize(n+(vec3(rnd(),rnd(),rnd())-.5)*rough*2.2); float F=fresnel(max(dot(v,n),.01),1.,1.33);
  vec3 r=reflect(rd,n); r.y=abs(r.y)+.002; r=normalize(r); vec3 q=p+vec3(0,.02,0); float tl=uTerrain==5?-1.:hitLand(q,r,70.,6,60,false); vec3 R; if(tl>0.){ vec3 x=q+r*tl,m=landN(x,tl+t,7),e; float w; vec3 a=ground(x,m,tl+t,e,w); R=aerial(a*(uSunE*max(dot(m,uSun),0.)+skyBase(vec3(0,1,0),false)*.7)+e,q,r,tl); } else { R=sky(q,r,false); float m=max(dot(r,uSun),0.); R+=uSunE*(pow(m,1400.)*22.+pow(m,180.)*.7)*shadowSun(q)*(uAir.z>.5?.8:1.); }
  // 水体：阳光进水后被吸收，浅处看见水底，浪尖透出绿光
  float sh=.35+.65*shadowSun(q); vec3 up=dome(vec3(0,1,0)); vec3 body=uDeep*(uSunE*max(uSun.y,.03)*1.3*sh+up*1.4); float hh=clamp((p.y-uSea.x)/(.2*uSea.y+1e-3),0.,1.); body+=uSunE*sh*vec3(.01,.085,.07)*hh*hh*uSea.y*.35*(.4+pow(max(dot(rd,uSun),0.),3.)*1.6)*exp(-t*.02);
  float foam=0.; if(uTerrain!=5){ vec3 d=refract(rd,n,.75); float dep=max(p.y-H(p.xz,8),0.),len=dep/max(-d.y,.25); if(dep<4.){ vec3 b=p+d*len; vec3 bn=vec3(0,1,0),e; float w; vec3 a=ground(vec3(b.x,uSea.x+.03,b.z),bn,t,e,w)*1.5; float ca=waveH(b.xz*9.,8,uSea.z*1.3); a*=.75+1.1*smoothstep(.45,.8,ca)*exp(-dep*1.5); vec3 tr=exp(-len*vec3(3.4,.62,.44)*1.1); body=mix(body,a*(uSunE*max(uSun.y,.05)*sh+up),tr); } float sw=.5+.5*sin(dep*34.-uSea.z*1.4+5.*rolling(p.xz*1.5,2)); foam=smoothstep(.10,.0,dep-.035*sw)*smoothstep(.35,.62,rolling(p.xz*16.+uSea.z*.2,4)+.22*sw); }
  float cr=smoothstep(.66,.98,hh+.32*(rolling(p.xz*5.+uSea.z*.12,4)-.5))*smoothstep(.55,1.2,uSea.y); foam=max(foam,cr*smoothstep(.42,.66,rolling(p.xz*22.,4))*exp(-t*.012)); vec3 c=mix(body,R,F); return mix(c,vec3(.78)*(uSunE*max(uSun.y,.05)*sh+up),clamp(foam,0.,1.)*.85); }
vec3 radiance(vec3 ro,vec3 rd){ float g=max(H(ro.xz,5),uSea.x+.02)+.10; ro.y=max(ro.y,g+(uTerrain==5?.12:.22)); bool wood=uCover.z>0.; float tl=uTerrain==5?-1.:hitLand(ro,rd,230.,10,uTerrain==0?420:260,wood),ts=hitSea(ro,rd); vec3 c;
  if(ts>0.&&(tl<0.||ts<tl)) c=aerial(shadeSea(ro,rd,ts),ro,rd,ts); else if(tl>0.) c=aerial(shadeLand(ro,rd,tl,wood),ro,rd,tl); else { c=sky(ro,rd,true); if(uFogK.x>0.||uFogK.z>0.){ c=aerial(c,ro,rd,160.)*.6+c*.4*exp(-min(fogOD(ro,rd,160.),30.)); } }
  return (birds(c,rd,uSea.z)+falling(rd,uSea.z))*uExpo; }
`;
})();
