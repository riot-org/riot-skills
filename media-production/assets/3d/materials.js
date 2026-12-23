/*
 * materials.js —— 物理材质库（配合 rt.js）。说明和选用方法见 references/materials.md，全部材质的样子见 materials.html。
 *
 * 用法：RT.run({ glsl: RT.MATERIALS + 你的场景, ... })。库里已经写好 radiance()，场景只要定义下面 6 个函数：
 *   vec2 map(vec3 p)                    返回 (到最近表面的距离, 物体编号)
 *   Mat material(float id,vec3 p,vec3 n) 每个物体用什么材质；p 换算成物体自己的坐标再传给预设，纹理才会跟着物体走
 *   vec3 background(vec3 rd)            环境光颜色
 *   int lightCount()                    柔光箱数量
 *   void light(int i,out vec3 c,out vec3 u,out vec3 v,out vec3 e)  中心、两条半边向量、亮度
 *   float fog(vec3 p)                   0..1，远处融进背景的比例，不需要就返回 0.
 * 所有尺度按「主体半径 = 1」设定。物体差很多时，把 p 乘上缩放再传给预设，并按比例改 absorb、scatter。
 */
RT.MATERIALS = RT.NOISE + `
struct Mat{
  vec3 col;       // 漫反射颜色；金属的反射颜色；透明体的入射染色
  float metal;    // 1 = 金属
  float rough;    // 金属层的粗糙度
  float aniso;    // 0..1 拉丝程度，沿 tang 方向
  vec3 tang;      // 拉丝方向
  float coat;     // 0..1 表面那层透明反射（清漆、釉、玻璃表面）的强度
  float coatRough;// 这层的粗糙度，磨砂玻璃也用它
  float ior;      // 折射率
  float trans;    // 1 = 光能进到内部（玻璃、水、玉、蜡、皮肤）
  vec3 absorb;    // 内部每单位长度吸收多少红绿蓝
  float scatter;  // 内部每单位长度散射几次：0 清澈，1 浑浊，10 以上像玉和蜡
  float g;        // 散射方向：0 均匀，0.8 大多向前
  float disp;     // 色散（钻石的彩光）
  float film;     // 薄膜厚度（纳米），0 = 没有；产生彩虹色
  float thin;     // 1 = 空心薄壳（肥皂泡）
  float sheen;    // 布料边缘的绒光
  vec3 sheenCol;
  vec3 bump;      // 凹凸：高度的梯度，用 GRAD 算
  vec3 emit;      // 自发光
};
vec2 map(vec3 p); Mat material(float id,vec3 p,vec3 n); vec3 background(vec3 rd); int lightCount(); void light(int i,out vec3 c,out vec3 u,out vec3 v,out vec3 e); float fog(vec3 p);
uniform float uMist; // 空气里的薄雾浓度，光束靠它显形。0 = 没有，0.03 淡，0.1 浓

// ================= 预设 =================
Mat base(){ Mat m; m.col=vec3(.5); m.metal=0.; m.rough=.3; m.aniso=0.; m.tang=vec3(1,0,0); m.coat=1.; m.coatRough=.3; m.ior=1.5; m.trans=0.; m.absorb=vec3(0); m.scatter=0.; m.g=0.; m.disp=0.; m.film=0.; m.thin=0.; m.sheen=0.; m.sheenCol=vec3(1); m.bump=vec3(0); m.emit=vec3(0); return m; }

// ---- 金属 ----
Mat metal(vec3 f0,float rough){ Mat m=base(); m.metal=1.; m.coat=0.; m.col=f0; m.rough=rough; return m; }
float hSmudge(vec3 p){ return fbm(p*3.); }
// 真实金属总有指纹和擦痕：让粗糙度轻微变化
Mat worn(Mat m,vec3 p){ m.rough=clamp(m.rough+.10*smoothstep(.45,.75,hSmudge(p)),0.,1.); return m; }
const vec3 GOLD=vec3(1.,.66,.25),SILVER=vec3(.97,.96,.91),COPPER=vec3(.95,.60,.47),ALUMINIUM=vec3(.91,.92,.92),IRON=vec3(.56,.57,.58),TITANIUM=vec3(.54,.50,.45),CHROME=vec3(.64,.65,.66),BRASS=vec3(.89,.71,.38);
Mat gold(vec3 p){ return worn(metal(GOLD,.08),p); }
Mat copper(vec3 p){ return worn(metal(COPPER,.14),p); }
Mat chrome(){ return metal(CHROME,.015); }
Mat brushedSteel(vec3 p,vec3 n){ Mat m=metal(vec3(.66,.65,.63),.26); m.aniso=.88; vec3 t=cross(n,vec3(0,1,0)); m.tang=dot(t,t)<.001?vec3(1,0,0):normalize(t); m.rough+=.10*(noise(vec3(p.y*160.,0.,0.))-.5); return m; }
float hHammer(vec3 p){ vec3 c=cells(p*4.2); return .055*smoothstep(0.,.8,c.x)*c.x; }
Mat hammeredSilver(vec3 p){ Mat m=metal(SILVER,.10); m.bump=GRAD(hHammer,p,.01)*1.1; return m; }
Mat anodizedTitanium(vec3 p){ Mat m=metal(vec3(.62,.60,.58),.16); m.film=190.+130.*(p.y*.5+.5)+30.*fbm(p*2.); return m; }
float hRust(vec3 p){ return .05*fbm(p*9.)+.012*noise(p*60.); }
Mat rustyIron(vec3 p){ float k=smoothstep(.44,.56,fbm(p*2.3+3.)+.12*(noise(p*22.)-.5)); Mat m=metal(IRON*.8,.32); if(rnd()<k){ m=base(); m.coat=.25; m.coatRough=.7; float t=fbm(p*7.+9.); m.col=mix(vec3(.10,.028,.010),vec3(.42,.135,.035),smoothstep(.3,.72,t)); } m.bump=GRAD(hRust,p,.004)*mix(.12,1.,k); return m; }
// 车漆：清漆下面是带金属碎片的底漆
Mat carPaint(vec3 p,vec3 col){ Mat m=base(); m.metal=1.; m.col=col; m.rough=.36; m.coat=1.; m.coatRough=.0; vec3 c=floor(p*95.); m.bump=(hash3(c)-.5)*.5*step(.45,hash1(c+7.)); m.col*=.75+.7*hash1(c+3.); return m; }

// ---- 玻璃与液体 ----
Mat clear(float ior,vec3 absorb){ Mat m=base(); m.col=vec3(1); m.trans=1.; m.ior=ior; m.coatRough=0.; m.absorb=absorb; return m; }
Mat glass(){ return clear(1.52,vec3(.035,.010,.018)); }
Mat tintedGlass(vec3 absorb){ return clear(1.52,absorb); }
Mat frostedGlass(){ Mat m=clear(1.5,vec3(.04,.015,.02)); m.coatRough=.34; return m; }
Mat diamond(){ Mat m=clear(2.42,vec3(.0)); m.disp=.044; return m; }
Mat crystal(){ Mat m=clear(1.65,vec3(.005)); m.disp=.035; return m; }
Mat soapBubble(vec3 p){ Mat m=clear(1.33,vec3(0)); m.thin=1.; m.film=260.+330.*(.5-.5*p.y)+150.*(fbm(p*1.6+vec3(0.,p.y*2.,0.))-.5); return m; }
float hIce(vec3 p){ return .035*fbm(p*3.2)+.006*noise(p*18.); }
Mat ice(vec3 p){ Mat m=clear(1.31,vec3(.22,.07,.035)); m.scatter=.10+1.5*smoothstep(.52,.75,fbm(p*2.+4.)); m.g=.6; m.coatRough=.05+.16*smoothstep(.45,.65,fbm(p*5.)); m.bump=GRAD(hIce,p,.01); return m; }
Mat water(){ return clear(1.33,vec3(.20,.05,.03)); }
Mat honey(){ Mat m=clear(1.49,vec3(.10,.60,3.4)); m.scatter=.12; m.g=.8; return m; }
Mat redWine(){ return clear(1.35,vec3(.55,5.5,4.4)); }
Mat milk(){ Mat m=clear(1.35,vec3(.010,.022,.075)); m.scatter=24.; m.coatRough=.02; return m; }

// ---- 透光的实体（次表面散射） ----
Mat translucent(vec3 absorb,float scatter,float rough){ Mat m=clear(1.5,absorb); m.scatter=scatter; m.coatRough=rough; return m; }
Mat jade(vec3 p){ float v=fbm(p*1.5+fbm(p*2.1)*1.3); return translucent(mix(vec3(2.6,.34,1.7),vec3(.75,.12,.52),smoothstep(.30,.72,v)),10.,.05); }
Mat wax(){ return translucent(vec3(.03,.13,.42),9.,.32); }
Mat marble(vec3 p){ Mat m=translucent(vec3(.05,.055,.07),22.,.05); float a=fbm(p*1.7+2.2*fbm(p*1.3+5.)),v=abs(a-.5); float k=exp(-v*62.)*.85+.35*exp(-abs(fbm(p*4.+a*3.)-.5)*50.); m.col=mix(vec3(1),vec3(.20,.21,.24),clamp(k,0.,.9)); return m; }
float hSkin(vec3 p){ vec3 c=cells(p*26.); return .006*(c.y-c.x)+.012*fbm(p*8.); }
Mat skin(vec3 p){ Mat m=translucent(vec3(.13,.62,1.05),17.,.38); m.ior=1.4; m.col=mix(vec3(1.,.97,.95),vec3(.97,.82,.78),smoothstep(.25,.8,fbm(p*2.2)))*(.95+.08*noise(p*30.)); m.bump=GRAD(hSkin,p,.004)*.9; return m; }

// ---- 不透明 ----
Mat plastic(vec3 col,float rough){ Mat m=base(); m.col=col; m.coatRough=rough; return m; }
float hRubber(vec3 p){ return .0009*noise(p*70.); }
Mat rubber(vec3 p){ Mat m=base(); m.col=vec3(.022); m.coatRough=.55; m.coat=.8; m.bump=GRAD(hRubber,p,.003); return m; }
float hGlaze(vec3 p){ return .010*fbm(p*2.6); }
Mat porcelain(vec3 p){ Mat m=translucent(vec3(.035,.04,.055),38.,.0); m.bump=GRAD(hGlaze,p,.01); return m; }
// 青瓷釉：釉薄处发白、厚处发深
Mat celadon(vec3 p){ Mat m=base(); m.coatRough=.02; float c=cells(p*3.6+.35*fbm(p*4.)).y-cells(p*3.6+.35*fbm(p*4.)).x; m.col=mix(vec3(.22,.36,.30),vec3(.42,.58,.49),fbm(p*2.)); m.col*=mix(.42,1.,smoothstep(.0,.022,c)); m.bump=GRAD(hGlaze,p,.01); return m; }
float hClay(vec3 p){ return .010*fbm(p*14.)+.006*noise(vec3(p.y*34.,0,0)); }
Mat terracotta(vec3 p){ Mat m=base(); m.coat=.3; m.coatRough=.75; m.col=mix(vec3(.44,.155,.075),vec3(.60,.27,.15),fbm(p*5.)); m.bump=GRAD(hClay,p,.005); return m; }
float hConcrete(vec3 p){ vec3 c=cells(p*7.); return .022*fbm(p*11.)-.05*smoothstep(.20,.05,c.x)*step(.55,c.z); }
Mat concrete(vec3 p){ Mat m=base(); m.coat=.3; m.coatRough=.8; m.col=vec3(.36,.35,.335)*(.62+.72*fbm(p*3.))*(.9+.2*noise(p*50.)); vec3 c=cells(p*7.); m.col*=1.-.55*smoothstep(.2,.08,c.x)*step(.55,c.z); m.bump=GRAD(hConcrete,p,.005); return m; }
Mat granite(vec3 p){ Mat m=base(); m.coatRough=.03; vec3 a=cells(p*11.+.5*noise(p*20.)),b=cells(p*23.+9.); m.col=a.z<.38?vec3(.52,.40,.36):a.z<.72?vec3(.60,.58,.55):vec3(.24,.235,.24); if(b.z>.76) m.col=vec3(.025); m.col*=.8+.4*noise(p*40.); return m; }
// 木纹：树干中心在物体旁边，切面上看到的是拉长的年轮
float woodRing(vec3 p){ vec3 q=p*vec3(1.,.10,1.)+vec3(2.4,0.,.9); q+=.30*(fbm(p*vec3(1.1,.30,1.1))-.5); float r=length(q.xz); return r*5.5+1.1*fbm(vec3(r*4.,p.y*.25,0.))+.25*fbm(p*vec3(6.,.6,6.)); }
float woodPore(vec3 p){ return smoothstep(.70,.86,noise(p*vec3(75.,5.,75.))); }
float hWood(vec3 p){ return -.004*woodPore(p); }
Mat wood(vec3 p){ Mat m=base(); float r=fract(woodRing(p)),k=smoothstep(.1,.85,r)*(1.-smoothstep(.90,1.,r)); m.col=mix(vec3(.235,.112,.050),vec3(.105,.043,.019),k*.85); m.col*=.70+.60*fbm(p*vec3(38.,1.6,38.)); m.col*=1.-.45*woodPore(p); m.coat=.9; m.coatRough=.14; m.bump=GRAD(hWood,p,.004); return m; }
float hLeather(vec3 p){ vec3 q=p+.045*vec3(fbm(p*6.),fbm(p*6.+7.),fbm(p*6.+13.)); vec3 a=cells(q*13.),b=cells(q*31.+4.); return .017*(1.-exp(-7.*(a.y-a.x)))+.005*(1.-exp(-6.*(b.y-b.x)))+.012*fbm(p*3.); }
Mat leather(vec3 p){ Mat m=base(); float h=smoothstep(.006,.024,hLeather(p)); m.col=mix(vec3(.085,.030,.014),vec3(.21,.080,.036),h)*(.75+.5*fbm(p*2.)); m.coat=.8; m.coatRough=.36; m.bump=GRAD(hLeather,p,.004); return m; }
Mat velvet(vec3 p,vec3 col){ Mat m=base(); m.coat=0.; m.col=col*.22; m.sheen=1.; m.sheenCol=min(col*2.6+.10,vec3(.95)); vec3 g=vec3(fbm(p*2.5),fbm(p*2.5+5.),fbm(p*2.5+11.))-.5; m.bump=g*.7+(hash3(p*130.)-.5)*.35; return m; }
// 平面纹理坐标：取最朝向的那个轴做投影
vec2 planar(vec3 p,vec3 n){ vec3 a=abs(n); return a.z>a.x&&a.z>a.y?p.xy:a.x>a.y?p.zy:p.xz; }
vec2 ballUV(vec3 p){ return vec2(atan(p.x,-p.z)*max(.25,sqrt(max(0.,1.-p.y*p.y))>.0?1.:1.),asin(clamp(p.y/length(p),-1.,1.))); }
// 织物：uv 是布面坐标（球用 ballUV，平面用 planar），一格一根纱
Mat fabric(vec2 uv,vec3 warp,vec3 weft,float threads){ Mat m=base(); vec2 q=uv*threads,i=floor(q),f=fract(q)-.5; bool over=mod(i.x+i.y,2.)<1.; vec2 a=over?f:f.yx; float lum=(1.-2.6*a.x*a.x)*(1.-1.1*a.y*a.y); m.col=(over?warp:weft)*(.35+.75*lum)*(.8+.4*hash1(vec3(over?i.x:i.y,over?1.:2.,floor((over?i.y:i.x)*.25)))); m.coat=0.; m.sheen=.45; m.sheenCol=mix(warp,vec3(1),.35)*.7; vec2 g=over?vec2(-a.x*1.5,-a.y*.8):vec2(-a.y*.8,-a.x*1.5); m.bump=vec3(-g.x,-g.y,0.)*1.0; return m; }
// 碳纤维：斜纹编织，每束纤维是方向不同的拉丝，外面一层清漆
Mat carbonFiber(vec2 uv,vec3 n){ Mat m=base(); m.metal=1.; m.col=vec3(.085,.09,.10); m.rough=.34; m.aniso=.86; vec2 q=uv*15.,i=floor(q); bool w=mod(i.x+i.y,4.)<2.; vec3 t=normalize(cross(vec3(0,1,0),n)+vec3(1e-4,0,0)); m.tang=w?t:normalize(cross(n,t)); vec2 f=fract(q); float e=w?f.x:f.y; m.col*=.55+.9*smoothstep(0.,.25,e)*smoothstep(1.,.75,e); m.coat=1.; m.coatRough=.0; return m; }
Mat pearl(vec3 p){ Mat m=translucent(vec3(.03,.045,.06),30.,.13); m.film=310.+60.*fbm(p*1.5); m.ior=1.62; return m; }
float hSnow(vec3 p){ return .045*fbm(p*5.)+.012*noise(p*42.); }
Mat snow(vec3 p){ Mat m=translucent(vec3(.035,.018,.008),26.,.65); m.ior=1.31; m.bump=GRAD(hSnow,p,.006); if(hash1(p*160.)>.993) m.coatRough=.05,m.bump=(hash3(p*160.)-.5)*1.6; return m; }
float hLava(vec3 p){ vec3 c=cells(p*2.6+.7*fbm(p*3.)); return .12*smoothstep(0.,.3,c.y-c.x)+.05*fbm(p*9.); }
Mat lava(vec3 p){ Mat m=base(); vec3 c=cells(p*2.6+.7*fbm(p*3.)); float k=1.-smoothstep(.0,.05+.14*fbm(p*4.),c.y-c.x); m.col=vec3(.022,.019,.018); m.coat=.5; m.coatRough=.5; m.emit=vec3(3.2,.62,.055)*k*k*1.7+vec3(1.,.9,.35)*pow(k,8.)*1.2; m.bump=GRAD(hLava,p,.008); return m; }

// ================= 第二批预设 =================
// ---- 金属 ----
Mat roseGold(vec3 p){ return worn(metal(vec3(.97,.58,.44),.10),p); }
Mat goldLeaf(vec3 p){ vec3 c=cells(p*2.2+.25*fbm(p*5.)); Mat m=metal(GOLD*(.85+.2*c.z),.20+.15*c.z); vec3 g=vec3(fbm(p*9.),fbm(p*9.+4.),fbm(p*9.+9.))-.5; m.bump=g*.5; if(c.y-c.x<.018*fbm(p*8.)*3.){ m=base(); m.col=vec3(.24,.05,.025); m.coatRough=.35; } return m; } // 金箔：片与片的缝里露出红底
Mat bronzePatina(vec3 p){ float k=smoothstep(.42,.60,fbm(p*2.6+7.)+.10*fbm(p*14.)); Mat m=metal(vec3(.60,.38,.20),.28); if(rnd()<k){ m=base(); m.coat=.3; m.coatRough=.7; m.col=mix(vec3(.10,.30,.25),vec3(.26,.52,.44),fbm(p*8.)); } m.bump=GRAD(hRust,p,.004)*mix(.15,.7,k); return m; }
Mat damascus(vec3 p){ float a=fbm(p*1.6)*2.4+p.y*1.8+.5*fbm(p*4.); float k=smoothstep(.35,.65,.5+.5*sin(a*26.)); Mat m=metal(mix(vec3(.20,.20,.215),vec3(.62,.62,.63),k),mix(.34,.16,k)); return m; }
Mat galvanized(vec3 p){ vec3 c=cells(p*4.5+.3*fbm(p*6.)); Mat m=metal(vec3(.60,.63,.66)*(.62+.6*c.z),.24+.16*c.z); m.bump=(hash3(vec3(c.z*91.))-.5)*.22; return m; }
Mat liquidMetal(vec3 p){ Mat m=metal(vec3(.78,.79,.81),.01); m.bump=vec3(fbm(p*1.7),fbm(p*1.7+6.),fbm(p*1.7+13.))*1.6-.8; return m; }
// ---- 宝石与石材 ----
Mat obsidian(vec3 p){ Mat m=base(); m.col=vec3(.006,.006,.008); m.coatRough=.0; m.coat=1.; m.bump=(vec3(fbm(p*1.4),fbm(p*1.4+3.),fbm(p*1.4+8.))-.5)*.35; return m; }
Mat amber(vec3 p){ Mat m=clear(1.54,mix(vec3(.10,.75,3.6),vec3(.22,1.5,5.),fbm(p*2.))); m.scatter=.12+.9*smoothstep(.56,.75,fbm(p*3.+5.)); m.g=.6; return m; }
Mat turquoise(vec3 p){ Mat m=base(); vec3 q=p+.18*fbm(p*3.); vec3 c=cells(q*2.8); float v=smoothstep(.0,.05,c.y-c.x+.05*(fbm(p*12.)-.45)); m.col=mix(vec3(.07,.045,.03),mix(vec3(.05,.40,.42),vec3(.14,.56,.54),fbm(p*4.)),v); m.coatRough=.12; return m; }
Mat lapis(vec3 p){ Mat m=base(); m.col=mix(vec3(.012,.03,.20),vec3(.04,.10,.42),fbm(p*5.)); m.col=mix(m.col,vec3(.55,.56,.60),smoothstep(.62,.74,fbm(p*3.+9.))*.7); m.coatRough=.06; if(noise(p*26.)*fbm(p*4.+2.)>.50){ m=metal(GOLD,.25); } return m; }
Mat agate(vec3 p){ float r=length(p*vec3(1.,1.25,1.)-vec3(.35,.1,-.75))+.22*fbm(p*2.2)+.03*fbm(p*9.); float b=r*13.,k=hash1(vec3(floor(b),3.,1.)),k2=hash1(vec3(floor(b)+1.,3.,1.)); k=mix(k,k2,smoothstep(.75,1.,fract(b))); Mat m=translucent(mix(vec3(.05,.35,.9),vec3(.35,1.9,3.2),k),12.,.03); m.col=mix(vec3(1.),vec3(.95,.62,.42),k); return m; }
Mat opal(vec3 p){ Mat m=translucent(vec3(.05,.03,.02),20.,.02); vec3 c=cells(p*5.5+.6*fbm(p*3.)); m.film=220.+330.*c.z+60.*fbm(p*6.); m.ior=1.75; m.bump=(hash3(vec3(c.z*57.))-.5)*.5; return m; }
Mat terrazzo(vec3 p){ Mat m=base(); m.col=vec3(.66,.64,.60)*(.93+.12*fbm(p*9.)); for(int i=0;i<3;i++){ float s=4.5+float(i)*4.; vec3 c=cells(p*s+float(i)*19.); if(c.x<.34+.12*c.z&&c.z>.35){ float h=fract(c.z*17.3); m.col=h<.3?vec3(.44,.17,.11):h<.55?vec3(.12,.16,.17):h<.8?vec3(.62,.44,.22):vec3(.24,.33,.28); } } m.coatRough=.05; return m; }
float hStone(vec3 p){ return .03*fbm(p*8.)+.010*noise(p*45.); }
Mat sandstone(vec3 p){ Mat m=base(); m.coat=.2; m.coatRough=.8; float s=p.y*7.+1.6*fbm(p*1.6); m.col=mix(vec3(.40,.17,.075),vec3(.68,.46,.28),smoothstep(-.5,.6,sin(s)+.8*(noise(vec3(s*.7,0,0))-.5)))*(.82+.36*noise(p*60.)); m.bump=GRAD(hStone,p,.005); return m; }
// ---- 陶瓷、漆器 ----
Mat blueWhite(vec3 p){ Mat m=porcelain(p); float a=atan(p.x,-p.z),y=p.y; vec2 q=vec2(a*5./3.14159*1.,y*3.6); float v=0.; // 青花：上下弦纹 + 缠枝卷草
  v=max(v,smoothstep(.03,.015,abs(abs(y)-.66))); v=max(v,smoothstep(.022,.010,abs(abs(y)-.72)));
  if(abs(y)<.62){ float st=y-.24*sin(a*4.); v=max(v,smoothstep(.030,.014,abs(st))); vec2 g=vec2(fract(a*4./3.14159+.5)-.5,0.); float sg=mod(floor(a*4./3.14159+.5),2.)<1.?1.:-1.; vec2 c=vec2(g.x*.785,y-sg*.02); float r=length(c),an=atan(c.y,c.x); float pet=.15+.055*cos(an*6.); v=max(v,smoothstep(pet+.012,pet-.012,r)*(.55+.45*smoothstep(.02,.05,abs(r-pet*.55)))); }
  else if(abs(y)>.76){ v=max(v,smoothstep(.45,.6,sin(a*14.)*.5+.5)*smoothstep(.95,.80,abs(y))*.8); }
  if(v>.02&&rnd()<v*(.72+.35*fbm(p*7.))){ m=base(); m.col=mix(vec3(.018,.045,.26),vec3(.06,.12,.42),fbm(p*9.)); m.coatRough=.0; } return m; }
Mat lacquer(vec3 p,vec3 col){ Mat m=base(); m.col=col; m.coatRough=.015; m.bump=GRAD(hGlaze,p,.01)*.5; return m; }
// ---- 塑料与新材料 ----
Mat acrylic(vec3 col){ return clear(1.49,-log(clamp(col,vec3(.02),vec3(.98)))*.75); }
Mat silicone(vec3 col){ Mat m=translucent(-log(clamp(col,vec3(.02),vec3(.97)))*1.1,14.,.42); m.ior=1.42; return m; }
Mat gummy(vec3 col){ Mat m=translucent(-log(clamp(col,vec3(.02),vec3(.97)))*1.5,1.6,.10); m.g=.5; m.ior=1.42; return m; }
Mat holographic(vec3 p,vec3 n){ Mat m=metal(vec3(.86),.13); m.film=280.+420.*fract(dot(p,vec3(.55,.8,.2))*.55+.25*fbm(p*1.5)); m.aniso=.5; m.tang=normalize(cross(n,vec3(.3,1.,.1))+1e-4); return m; }
Mat glitter(vec3 p,vec3 col){ Mat m=base(); m.metal=1.; vec3 c=cells(p*48.); m.col=mix(col,vec3(1),.35*c.z); m.rough=.16; m.coat=1.; m.coatRough=0.; m.bump=(hash3(vec3(c.z*733.,c.z*91.,7.))-.5)*1.5; return m; }
Mat velvetPaint(vec3 col){ Mat m=base(); m.col=col; m.coat=.35; m.coatRough=.55; m.sheen=.25; m.sheenCol=mix(col,vec3(1),.4); return m; } // 哑光喷漆、肤感涂层
// ---- 木、纸、食物、植物 ----
Mat oak(vec3 p){ Mat m=wood(p); m.col=pow(m.col,vec3(.62))*vec3(1.12,1.02,.86); m.col=min(m.col,vec3(.75)); m.coat=.6; m.coatRough=.38; return m; }
Mat cork(vec3 p){ Mat m=base(); vec3 c=cells(p*9.); m.coat=.15; m.coatRough=.8; m.col=mix(vec3(.36,.20,.10),vec3(.58,.37,.20),c.z)*(.75+.4*fbm(p*20.)); if(c.z>.86) m.col*=.35; m.bump=GRAD(hStone,p,.005)*.8; return m; }
float hPaper(vec3 p){ return .006*fbm(p*16.)+.004*fbm(p*vec3(5.,40.,5.)); }
Mat paper(vec3 p){ Mat m=base(); m.coat=.1; m.coatRough=.9; m.col=vec3(.78,.74,.65)*(.92+.12*fbm(p*12.)); m.col*=1.-.25*smoothstep(.62,.70,fbm(p*vec3(9.,30.,9.)+4.)); m.bump=GRAD(hPaper,p,.004); return m; }
Mat chocolate(vec3 p){ Mat m=base(); m.col=vec3(.060,.022,.010)*(.85+.3*fbm(p*3.)); m.coat=1.; m.coatRough=.24; m.bump=GRAD(hGlaze,p,.01)*1.2; return m; }
float hPeel(vec3 p){ vec3 c=cells(p*14.); return .022*smoothstep(0.,.45,c.x); }
Mat orangePeel(vec3 p){ Mat m=translucent(vec3(.02,2.1,7.),17.,.22); m.col=vec3(1.,.93,.8); m.bump=GRAD(hPeel,p,.006); return m; }
float hMoss(vec3 p){ return .05*fbm(p*7.)+.03*noise(p*34.)+.02*noise(p*80.); }
Mat moss(vec3 p){ Mat m=base(); m.coat=0.; m.col=mix(vec3(.022,.060,.010),vec3(.15,.24,.035),smoothstep(.3,.75,fbm(p*6.)*.6+.4*noise(p*50.))); m.sheen=.5; m.sheenCol=vec3(.25,.36,.08); m.bump=GRAD(hMoss,p,.004); return m; }
// ---- 织物 ----
Mat silk(vec3 p,vec3 n,vec3 col){ Mat m=base(); m.metal=.55; m.col=col; m.rough=.36; m.aniso=.75; m.tang=normalize(cross(n,vec3(.2,1.,.15))+1e-4); m.coat=0.; m.sheen=.5; m.sheenCol=mix(col,vec3(1),.3); m.bump=(vec3(fbm(p*1.5),fbm(p*1.5+4.),fbm(p*1.5+9.))-.5)*.9; return m; }
Mat denim(vec2 uv){ Mat m=base(); vec2 q=uv*42.; float d=fract((q.x+q.y)*.5),w=hash1(vec3(floor(q),4.)); m.col=mix(vec3(.022,.045,.12),vec3(.30,.36,.45),smoothstep(.60,.75,d)*(.35+.5*w)); m.col*=.75+.5*fbm(vec3(uv*3.,1.)); m.coat=0.; m.sheen=.3; m.sheenCol=vec3(.35,.42,.55); m.bump=vec3(1.,1.,0.)*(smoothstep(0.,.3,d)-smoothstep(.6,.9,d)-.4)*.5; return m; }
Mat knit(vec2 uv,vec3 col){ Mat m=base(); vec2 q=uv*vec2(9.,11.); float cx=fract(q.x)-.5,sx=abs(cx),y=fract(q.y+sx*1.3); float r=length(vec2((sx-.25)*2.1,(y-.5)*1.15)); float h=sqrt(max(0.,1.-r*r*1.9)); float fib=.75+.5*noise(vec3(q.x*26.+sign(cx)*q.y*9.,q.y*26.,1.)); m.col=col*(.16+.95*h)*fib; m.coat=0.; m.sheen=.8; m.sheenCol=mix(col,vec3(1),.35); m.bump=vec3(sign(cx)*(sx-.25)*2.6,(y-.5)*-1.4,0.)*h; return m; }
// ---- 地面与墙面（传平面坐标 planar(q,n)，1 个单位约等于主体半径）----
float hSandG(vec3 p){ float a=p.x*9.+2.2*fbm(p*.9)*3.; return .030*(1.-abs(sin(a)))+.006*noise(p*60.); }
Mat sand(vec3 p){ Mat m=base(); m.coat=.1; m.coatRough=.8; m.col=mix(vec3(.50,.34,.19),vec3(.68,.51,.32),noise(p*90.))*(.85+.25*fbm(p*2.)); m.bump=GRAD(hSandG,p,.005); if(hash1(p*140.)>.996){ m.coat=1.; m.coatRough=.06; m.bump=(hash3(p*140.)-.5)*1.5; } return m; }
float hAsphalt(vec3 p){ return .016*noise(p*38.)+.010*noise(p*75.); }
// 湿沥青：低处积水成镜面，高处粗糙；wet 0..1
Mat wetAsphalt(vec3 p,float wet){ Mat m=base(); float pud=smoothstep(.62-.32*wet,.70-.30*wet,fbm(p*.55+3.)); m.col=vec3(.045)*(.6+.9*noise(p*60.))*mix(1.,.45,wet); m.coat=1.; m.coatRough=mix(mix(.75,.30,wet),.0,pud); m.bump=GRAD(hAsphalt,p,.004)*(1.-pud); m.ior=1.4; return m; }
Mat brick(vec2 uv){ Mat m=base(); vec2 q=uv*vec2(2.4,6.4); q.x+=.5*mod(floor(q.y),2.); vec2 i=floor(q),f=fract(q); float ed=min(min(f.x,1.-f.x)*2.6,min(f.y,1.-f.y)); float k=smoothstep(.05,.10,ed+.03*(fbm(vec3(uv*14.,1.))-.5)*2.); float h=hash1(vec3(i,2.)); m.col=mix(vec3(.42,.40,.37),mix(vec3(.27,.075,.04),vec3(.48,.18,.10),h),k)*(.65+.6*fbm(vec3(uv*11.,h*9.))); m.coat=.2; m.coatRough=.8; m.bump=vec3(f.x<.06?-1.:f.x>.94?1.:0.,f.y<.12?-1.:f.y>.88?1.:0.,0.)*.5*k; return m; }
Mat woodFloor(vec2 uv){ float r=floor(uv.x*2.2); vec2 f=vec2(fract(uv.x*2.2),fract(uv.y*.33+hash1(vec3(r,1.,1.)))); float id=hash1(vec3(r,floor(uv.y*.33+hash1(vec3(r,1.,1.))),5.)); Mat m=wood(vec3(uv.x*.9+id*31.,uv.y*.8,id*17.)); m.col*=.8+.6*id; m.coatRough=.2; float g=min(min(f.x,1.-f.x)/2.2,min(f.y,1.-f.y)*3.); m.col*=smoothstep(0.,.012,g); return m; }
// 瓷砖：size 每块边长，gap 缝宽
Mat tiles(vec2 uv,vec3 col,float size){ Mat m=base(); vec2 q=uv/size,i=floor(q),f=fract(q); float e=min(min(f.x,1.-f.x),min(f.y,1.-f.y)); float h=hash1(vec3(i,8.)); if(e<.025){ m.col=vec3(.34); m.coat=.2; m.coatRough=.8; } else { m.col=col*(.82+.3*h); m.coatRough=.02; m.bump=vec3(hash1(vec3(i,1.))-.5,hash1(vec3(i,2.))-.5,hash1(vec3(i,3.))-.5)*.05; } return m; }
// ---- 发光 ----
Mat neon(vec3 col){ Mat m=base(); m.col=vec3(.02); m.coatRough=.05; m.emit=col*1.7+.06; return m; }
Mat ember(vec3 p){ Mat m=base(); m.coat=.15; m.coatRough=.8; float k=smoothstep(.46,.68,fbm(p*3.)+.18*(noise(p*17.)-.5)); m.col=mix(vec3(.02),vec3(.26,.25,.24),smoothstep(.5,.8,fbm(p*8.+3.))); m.emit=vec3(3.,.55,.05)*k*k*(.5+noise(p*26.)); m.bump=GRAD(hLava,p,.008)*.8; return m; }
Mat screenGlow(vec2 uv,vec3 a,vec3 b){ Mat m=base(); m.col=vec3(.01); m.coatRough=.03; m.emit=mix(a,b,smoothstep(-.6,.6,uv.y+.3*sin(uv.x*2.)))*1.2; return m; }

// ================= 光与表面 =================
// 薄膜干涉：厚度 d 纳米、折射率 n 的膜，返回红绿蓝各反射多少（0..1 的条纹）
vec3 filmTint(float d,float n,float c){ float ct=sqrt(1.-(1.-c*c)/(n*n)); vec3 s=vec3(0); for(int i=-1;i<=1;i++){ vec3 l=vec3(630.,532.,455.)+float(i)*vec3(24.,20.,16.); s+=.5-.5*cos(12.566*n*d*ct/l); } return s/3.; }
vec3 toWorld(vec3 l,vec3 t,vec3 b,vec3 n){ return l.x*t+l.y*b+l.z*n; }
// 按 GGX 可见法线分布抽一个微表面朝向
vec3 microNormal(vec3 v,vec3 n,vec3 tang,float rough,float an,out vec2 a,out vec3 t,out vec3 b){
  t=tang-n*dot(tang,n); if(dot(t,t)<1e-4) t=abs(n.x)<.7?cross(n,vec3(1,0,0)):cross(n,vec3(0,1,0)); t=normalize(t); b=cross(n,t);
  float r=max(rough*rough,1e-4); a=vec2(r*(1.-an*.97),r*(1.+an)); a=clamp(a,vec2(2e-4),vec2(1.));
  vec3 ve=normalize(vec3(a.x*dot(v,t),a.y*dot(v,b),max(dot(v,n),1e-3))); float l=dot(ve.xy,ve.xy); vec3 T1=l>1e-7?vec3(-ve.y,ve.x,0)/sqrt(l):vec3(1,0,0),T2=cross(ve,T1);
  float q=sqrt(rnd()),f=6.2831853*rnd(),x=q*cos(f),y=q*sin(f),s=.5*(1.+ve.z); y=(1.-s)*sqrt(max(0.,1.-x*x))+s*y;
  vec3 h=x*T1+y*T2+sqrt(max(0.,1.-x*x-y*y))*ve; return normalize(toWorld(vec3(a*h.xy,max(1e-6,h.z)),t,b,n)); }
float maskG(vec3 l,vec3 n,vec3 t,vec3 b,vec2 a){ float z=dot(l,n); if(z<=0.) return 0.; vec2 q=a*vec2(dot(l,t),dot(l,b)); return 2./(1.+sqrt(1.+dot(q,q)/(z*z))); }

vec3 normalAt(vec3 p){ const vec2 e=vec2(.0008,-.0008); return normalize(e.xyy*map(p+e.xyy).x+e.yyx*map(p+e.yyx).x+e.yxy*map(p+e.yxy).x+e.xxx*map(p+e.xxx).x); }
float march(vec3 ro,vec3 rd,float side,float far,out float id){ float t=.002; id=-1.;
  for(int i=0;i<180;i++){ vec2 d=map(ro+rd*t); d.x*=side; if(d.x<.0004*(1.+t*.2)){ id=d.y; return t; } t+=d.x*.95; if(t>far) break; } return 1e9; }
bool lightHit(vec3 ro,vec3 rd,float tMax,out vec3 e){ float best=tMax; e=vec3(0); bool hit=false; for(int i=0;i<lightCount();i++){ vec3 c,u,v,k; light(i,c,u,v,k); vec3 n=cross(u,v); float d=dot(rd,n); if(abs(d)<1e-5) continue; float t=dot(c-ro,n)/d; if(t<0.||t>best) continue; vec3 q=ro+rd*t-c; if(abs(dot(q,u))<dot(u,u)&&abs(dot(q,v))<dot(v,v)){ best=t; e=k; hit=true; } } return hit; }
// 灯的附加控制（lights.js 会设置，不设就是普通柔光箱）：x 聚光程度，y 百叶窗条数密度，z 百叶窗离灯多远，w 窗框半宽
uniform vec4 uFocus[8];
float gate(int i,vec3 p,vec3 d,vec3 c,vec3 u,vec3 v,vec3 ln){ if(i>7) return 1.; vec4 k=uFocus[i]; float g=1.; vec3 n=normalize(ln); if(k.x>0.) g*=pow(max(abs(dot(d,n)),1e-4),k.x)*(1.+k.x*.12);
  if(k.y>0.){ vec3 q=c-n*k.z; float t=dot(q-p,n)/dot(d,n); vec3 h=p+d*t-q; float y=dot(h,normalize(v)),x=dot(h,normalize(u)); g*=step(.42,fract(y*k.y))*step(abs(x),k.w)*step(abs(y),k.w*1.1)*step(.035*k.w,abs(x)); } return g; }
// 从 p 点随机挑一盏灯直接采样
vec3 direct(vec3 p,vec3 n){ int k=lightCount(); int i=min(int(rnd()*float(k)),k-1); vec3 c,u,v,e; light(i,c,u,v,e); vec3 d=c+u*(rnd()*2.-1.)+v*(rnd()*2.-1.)-p; float r2=dot(d,d); d/=sqrt(r2); float cn=dot(n,d); if(cn<=0.) return vec3(0);
  vec3 ln=cross(u,v); float id,t=march(p+n*.004,d,1.,sqrt(r2)-.01,id); float vis=1.; if(id>=0.){ vec3 q=p+n*.004+d*t; Mat m=material(id,q,normalAt(q)); vis=m.trans>.5&&m.scatter<2.?(m.thin>.5?.92:.5):0.; }
  return e*vis*cn*abs(dot(d,ln))*4./(r2*3.14159265)*float(k)*gate(i,p,d,c,u,v,ln); }

// 空气里一点受到的灯光，偏向前散射，逆光时光束更亮
vec3 beam(vec3 p,vec3 rd){ int k=lightCount(); int i=min(int(rnd()*float(k)),k-1); vec3 c,u,v,e; light(i,c,u,v,e); vec3 d=c+u*(rnd()*2.-1.)+v*(rnd()*2.-1.)-p; float r2=dot(d,d); d/=sqrt(r2);
  vec3 ln=cross(u,v); float id,t=march(p,d,1.,sqrt(r2)-.01,id); if(id>=0.) return vec3(0); float g=.45,x=1.+g*g-2.*g*dot(rd,d); return min(e*abs(dot(d,ln))*4./r2*float(k)*gate(i,p,d,c,u,v,ln)*(1.-g*g)/(12.566*x*sqrt(x)),vec3(12.)); }

vec3 radiance(vec3 ro,vec3 rd){
  vec3 L=vec3(0),T=vec3(1); bool inside=false,see=false,scat=false; Mat med=base(); int surf=0,chan=-1;
  for(int b=0;b<96;b++){
    if(b>5){ float q=min(max(T.x,max(T.y,T.z)),.98); if(rnd()>q) return L; T/=q; }
    float id,t,s=1e9;
    if(inside&&med.scatter>0.){ // 在浑浊介质里走：走一小段就换个方向
      s=-log(1.-rnd())/med.scatter; bool hit=true; if(s<-map(ro).x*.9) hit=false; else { t=march(ro,rd,-1.,s,id); hit=id>=0.&&t<s; }
      if(!hit){ ro+=rd*s; T*=exp(-med.absorb*s); float g=med.g,x=rnd(),c=abs(g)<.01?1.-2.*x:(1.+g*g-pow((1.-g*g)/(1.-g+2.*g*x),2.))/(2.*g),f=6.2831853*rnd(),sn=sqrt(max(0.,1.-c*c)); vec3 a=normalize(abs(rd.x)<.7?cross(rd,vec3(1,0,0)):cross(rd,vec3(0,1,0))); rd=normalize(rd*c+sn*(a*cos(f)+cross(rd,a)*sin(f))); scat=true; continue; }
    } else t=march(ro,rd,inside?-1.:1.,70.,id);
    vec3 e; if(!inside&&see&&lightHit(ro,rd,t,e)) return L+T*e;
    if(!inside&&uMist>0.){ // 空气散射：在这段路上随机挑一点，看灯能不能照到它
      float d=min(t,24.),q=rnd()*d; vec3 x=ro+rd*q; L+=T*exp(-uMist*q)*uMist*d*beam(x,rd); T*=exp(-uMist*d); }
    if(id<0.) return inside?L:L+T*background(rd);
    if(++surf>12) return L;
    vec3 p=ro+rd*t,ng=normalAt(p)*(inside?-1.:1.),n=ng,v=-rd,a1,a2,h; vec2 al; Mat m=med;
    if(inside) T*=exp(-med.absorb*t);
    else { m=material(id,p,ng); float k=fog(p); if(k>0.){ L+=T*k*background(normalize(vec3(rd.x,abs(rd.y)*.3,rd.z))); T*=1.-k; } L+=T*m.emit; n=normalize(ng-(m.bump-ng*dot(m.bump,ng))); if(dot(n,v)<.02) n=normalize(n+v*(.03-dot(n,v))); }
    if(m.thin>.5){ // 肥皂泡：要么反射出彩色，要么直接穿过去
      float c=abs(dot(v,n)); vec3 R=min(filmTint(m.film,1.33,c)*4.*fresnel(c,1.,1.33),vec3(1)); float q=clamp(max(R.x,max(R.y,R.z)),.02,.95);
      if(rnd()<q){ T*=R/q; rd=reflect(rd,n); ro=p+ng*.003; } else { T*=(1.-R)/(1.-q); ro=p-ng*.004; inside=!inside; med=m; } see=true; continue; }
    if(m.coat>0.||m.trans>0.){ // 透明的表面层：先决定反射还是进去
      float ior=m.ior; if(m.disp>0.){ if(chan<0){ chan=int(rnd()*2.999); T*=3.*vec3(chan==0,chan==1,chan==2); } ior+=m.disp*float(chan-1); }
      float n1=inside?ior:1.,n2=inside?1.:ior; h=m.coatRough>.01?microNormal(v,n,vec3(0),m.coatRough,0.,al,a1,a2):n; float F=fresnel(clamp(dot(v,h),0.,1.),n1,n2)*(m.trans>0.?1.:m.coat);
      vec3 tint=vec3(1); if(m.film>0.&&m.metal<.5&&!inside){ tint=filmTint(m.film,1.5,clamp(dot(v,h),0.,1.))*2.4+.25; F=min(F*1.7,1.); }
      vec3 q=refract(rd,h,n1/n2); bool tir=m.trans>0.&&dot(q,q)<.1;
      if(tir||rnd()<F){ rd=reflect(rd,h); if(dot(rd,ng)<=0.) rd=reflect(rd,ng); T*=tint; if(m.coatRough>.01) T*=maskG(rd,n,a1,a2,al); ro=p+ng*.003; see=true; continue; }
      if(rnd()<m.trans){
        if(inside&&med.scatter>2.&&scat){ // 散射过很多次再出来的光，方向已经乱了，当漫反射处理，噪点少
          vec3 o=-ng; L+=T*direct(p+o*.002,o); rd=cosDir(o); ro=p+o*.003; inside=false; see=false; scat=false; continue; }
        if(!inside){ T*=m.col; med=m; scat=false; } rd=q; if(dot(rd,ng)>=0.) rd=normalize(rd-ng*(dot(rd,ng)+.02)); ro=p-ng*.003; inside=!inside; see=true; continue; }
    }
    if(rnd()<m.metal){
      h=microNormal(v,n,m.tang,m.rough,m.aniso,al,a1,a2); float c=clamp(dot(v,h),0.,1.); vec3 F=m.col+(1.-m.col)*pow(1.-c,5.)*step(.2,m.col.g+m.col.r); if(m.film>0.) F*=.25+1.15*filmTint(m.film,2.2,c);
      rd=reflect(rd,h); if(dot(rd,ng)<=0.) return L; T*=F*maskG(rd,n,a1,a2,al); ro=p+ng*.003; see=true; continue; }
    float c=clamp(dot(v,n),0.,1.); T*=mix(m.col,m.sheenCol,m.sheen*pow(1.-c,2.5)); L+=T*direct(p,n); rd=cosDir(n); if(dot(rd,ng)<=0.) return L; ro=p+ng*.003; see=false;
  }
  return L; }
`;
