// stage.js —— 环境、卡通材质、头发帽子兵器。用法见 references/action.md
(function(){
const T=THREE,{sub,add,mul,q,N,I,fk}=RIG;
const NOISE=`float h21(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+1.),f.x),f.y);}
float fbm(vec2 p){float a=.5,s=0.;for(int i=0;i<5;i++){s+=a*vn(p);p=mat2(1.6,1.2,-1.2,1.6)*p+3.1;a*=.5;}return s;}`;
// 环境：天空、远山、日月、雾、人物受光。新环境照着加一条，颜色是 0–1 的线性显示值
const ENV={
 moon:{low:[.47,.60,.66],high:[.13,.24,.33],glow:[.41,.41,.34],disk:[1.04,1.004,.884],dir:[.03,.235,-1],r:.150,crater:1,mist:[.50,.62,.68],hillA:[.36,.49,.56],hillB:[.10,.19,.25],hills:1,cloud:[.60,.68,.69],cl:.55,deep:[.05,.13,.18],floor:[.30,.38,.43],shade:[.36,.47,.60],lit:[.97,1,1.02],rim:[.62,.72,.70],sun:[-.45,.75,.62],fall:{n:130,color:[.93,.80,.80],size:.022,speed:.6},expo:1},
 dusk:{low:[.96,.66,.44],high:[.27,.33,.50],glow:[.62,.34,.14],disk:[1.35,1.08,.74],dir:[.12,.085,-1],r:.052,crater:0,mist:[.82,.60,.48],hillA:[.60,.44,.44],hillB:[.17,.14,.21],hills:1,cloud:[.95,.60,.46],cl:.6,deep:[.13,.11,.16],floor:[.46,.36,.32],shade:[.46,.40,.52],lit:[1.10,.95,.82],rim:[1.0,.66,.40],sun:[.35,.55,.55],fall:null,expo:1},
 day:{low:[.80,.88,.91],high:[.36,.57,.80],glow:[.25,.23,.16],disk:[1.3,1.28,1.2],dir:[-.6,.62,-1],r:.032,crater:0,mist:[.78,.86,.90],hillA:[.60,.72,.76],hillB:[.24,.38,.36],hills:1,cloud:[1,1,1],cl:.8,deep:[.12,.26,.30],floor:[.58,.60,.54],shade:[.55,.62,.74],lit:[1.06,1.04,.98],rim:[.60,.62,.60],sun:[-.5,.8,.55],fall:null,expo:1},
 ink:{low:[.93,.91,.86],high:[.86,.84,.79],glow:[0,0,0],disk:[.74,.17,.12],dir:[.22,.27,-1],r:.085,crater:0,mist:[.92,.90,.85],hillA:[.74,.73,.70],hillB:[.20,.20,.21],hills:1,cloud:[.97,.96,.93],cl:.5,deep:[.55,.55,.53],floor:[.90,.88,.83],shade:[.50,.50,.54],lit:[1,.99,.96],rim:[.2,.2,.2],sun:[-.45,.75,.62],fall:null,expo:1},
 studio:{low:[.88,.89,.91],high:[.64,.68,.74],glow:[0,0,0],disk:[1,1,1],dir:[0,-1,-1],r:.001,crater:0,mist:[.88,.89,.91],hillA:[1,1,1],hillB:[1,1,1],hills:0,cloud:[1,1,1],cl:0,deep:[.4,.45,.5],floor:[.80,.81,.83],shade:[.58,.62,.72],lit:[1.04,1.02,1],rim:[.4,.42,.45],sun:[-.5,.8,.55],fall:null,expo:1}};
const U={};function setEnv(e){const E=typeof e==="string"?ENV[e]:{...ENV[e.base||"moon"],...e};if(!E)throw new Error("没有这个环境："+e);for(const k in E){const v=E[k];if(Array.isArray(v))(U[k]??={}).value=new T.Vector3(...v);else if(typeof v==="number")(U[k]??={}).value=v}return E}
const SKY=NOISE+`uniform float uT,r,crater,hills,cl;uniform vec3 low,high,glow,disk,dir,mist,hillA,hillB,cloud;
vec3 sky(vec3 d){float e=max(d.y,0.);float az=atan(d.x,-d.z);
 vec3 c=mix(low,high,smoothstep(0.,.55,e));
 vec3 M=normalize(dir);float a=acos(clamp(dot(d,M),-1.,1.));float az0=atan(M.x,-M.z);
 c+=glow*exp(-a*3.6);
 float cf=fbm(vec2(az*2.2+uT*.012,e*9.));float dk=smoothstep(r,r-.004,a);
 vec2 mp=vec2(az-az0,e-M.y)*9.;vec3 mc=disk*(1.-crater*(.07-.07*smoothstep(.35,.7,fbm(mp*1.7+4.))));mc-=crater*.13*smoothstep(.45,.75,fbm(mp+9.));
 c=mix(c,mc,dk);
 c=mix(c,cloud,smoothstep(.50,.80,cf)*cl*smoothstep(.62,.05,e));
 if(hills>.5){for(int i=0;i<4;i++){float fi=float(i);float k=1.5+fi*1.1;float h=.215-fi*.050+(.12-.018*fi)*(fbm(vec2(az*k+fi*7.3,fi))-.5)*2.+.03*abs(sin(az*(3.+fi)+fi*2.));
  h*=mix(.42,1.,smoothstep(.08,.75,abs(az-.03)));float m=smoothstep(h+.0035,h-.0035,d.y);
  vec3 mcol=mix(hillA,hillB,fi/3.);float wash=smoothstep(h-.13,h,d.y);mcol=mix(mist*.98,mcol,wash*(.65+.35*fbm(vec2(az*18.,d.y*40.+fi))));c=mix(c,mcol,m);}
 c=mix(c,mist*1.07,.75*exp(-e*26.));}else c=mix(c,mist,exp(-e*9.));return c;}`;
const VS=`attribute float part;attribute vec3 rest;attribute vec2 cuv;varying vec3 vN,vP,vR;varying float vPart;varying vec2 vU;uniform float uOut;
void main(){vN=normalize(mat3(modelMatrix)*normal);vec4 w=modelMatrix*vec4(position,1.);float ds=length(cameraPosition-w.xyz);w.xyz+=vN*uOut*(.6+.16*ds);vP=w.xyz;vR=rest;vPart=part;vU=cuv;gl_Position=projectionMatrix*viewMatrix*w;}`;
const FS=NOISE+`uniform float uOut,uRobe;uniform vec3 shade,lit,rim,sun,mist;uniform vec3 cA,cB,cTrim,cPant,cSkin,cBoot,cHair;uniform float uKind,uFlash;uniform vec3 uFlashP;varying vec3 vN,vP,vR;varying float vPart;varying vec2 vU;
void main(){float k=vPart+.5;vec3 V=normalize(cameraPosition-vP);
 if(uOut>0.){gl_FragColor=vec4(cTrim*.0+vec3(.025,.045,.065),1.);return;}
 vec3 n=normalize(vN);if(dot(n,V)<0.)n=-n;vec3 c=cA;float ink=0.;
 if(k<1.&&uRobe<.5){c=cA;if(vR.y<.975)c=cTrim;if(vR.y<.945)c=cPant;if(vR.y>1.462)c=cTrim;}else if(k<1.){float d=1.46-vR.y;float s1=vR.x-(.070-d*.27),s2=vR.x+(.070-d*.27);if(vR.z>.0){float b1=smoothstep(.017,.013,abs(s1)),b2=smoothstep(.017,.013,abs(s2))*step(0.,-s1+.0);c=mix(c,cTrim,max(b1,b2));if(s1<0.&&s2>0.&&d<.27)c=cB;}
  if(vR.y<.985&&vR.y>.905){c=cTrim*.8;if(abs(vR.y-.945)<.005)c=cB;}}
 else if(k<2.)c=cA;else if(k<3.)c=uRobe>.5?cB:cA;else if(k<4.)c=cSkin;else if(k<5.)c=cPant;else if(k<6.)c=uRobe<.5&&vR.y>.085?cPant:cBoot;
 else if(k<11.){float v=vU.y;c=mix(cA,cB,smoothstep(.35,1.05,v+.25*(fbm(vec2(vU.x*22.,v*3.))-.5)));if(v>.945)c=cTrim;ink=.16*(vn(vec2(vU.x*60.,v*1.5))-.5);}
 else if(k<12.){float v=vU.y;c=mix(cA,cB,smoothstep(.3,1.1,v));if(v>.90)c=cTrim;}
 else if(k<13.)c=cTrim;else if(k<14.)c=cHair;
 else if(k<21.){c=cSkin;vec3 p=vR;float ax=abs(p.x);if(p.z>.03){float br=smoothstep(.0050,.0030,abs(p.y-(.104+(uRobe>.5?.10:-.16)*(ax-.030)+(uKind>.5?.004:0.)+(uRobe>.5?0.:.004))))*step(.012,ax)*step(ax,.054);float ey=smoothstep(.0052,.0034,abs(p.y-(.084+.07*(ax-.03)))*.62)*step(.017,ax)*step(ax,.046);if(uRobe<.5)ey=smoothstep(1.15,.85,length(vec2((ax-.031)/.0068,(p.y-.083)/.0088)));float mo=smoothstep(.0034,.002,abs(p.y-(uRobe>.5?.022:.019+22.*p.x*p.x)))*step(ax,.018);c=mix(c,vec3(.05,.05,.07),max(br,ey));c=mix(c,vec3(.45,.20,.18),mo*.8);
   if(uKind>.5){float mu=smoothstep(.007,.004,abs(p.y-(.033-.35*(ax-.004))))*step(ax,.04);c=mix(c,cHair,mu);}}}
 else if(k<22.){c=cHair;}else if(k<23.)c=cTrim;else if(k<24.)c=vec3(.80,.90,.95);else if(k<25.)c=vec3(.62,.42,.20);else if(k<26.)c=vec3(.04,.04,.05);else c=cB;
 vec3 L=normalize(sun),B=normalize(vec3(.05,.45,-1.));
 float t=dot(n,L)*.5+.5;t+=.10*(fbm(vP.xy*9.+vP.z*7.)-.5)+ink;float lt=smoothstep(.40,.50,t)*.5+smoothstep(.66,.76,t)*.5;
 vec3 col=mix(c*shade,c*lit,lt);
 float fr=pow(1.-clamp(dot(n,V),0.,1.),2.6);float rm=smoothstep(.22,.55,fr*(dot(n,B)*.5+.75));col+=rm*rim*(.35+.4*dot(c,vec3(.33)));
 if(k>23.&&k<24.){vec3 R=reflect(-V,n);col=mix(vec3(.28,.40,.48),vec3(1.05,1.08,1.05),smoothstep(-.1,.6,R.y+.4*dot(R,B)));}
 float fd=distance(uFlashP,vP);col+=mix(c,vec3(.45),.35)*vec3(.80,.55,.26)*uFlash/(1.+fd*fd*7.);
 float ds=distance(cameraPosition,vP);col=mix(col,mist,1.-exp(-ds*.018));col=mix(col,mist,.20*exp(-max(vP.y,0.)*5.));
 gl_FragColor=vec4(col,1.);}`;
function mat(o,k,out){return new T.ShaderMaterial({vertexShader:VS,fragmentShader:FS,side:out?T.BackSide:T.DoubleSide,uniforms:{...U,uRobe:{value:o.skirt?1:0},uOut:{value:out||0},cA:{value:new T.Vector3(...o.cA)},cB:{value:new T.Vector3(...o.cB)},cTrim:{value:new T.Vector3(...o.cTrim)},cPant:{value:new T.Vector3(...o.cPant)},cSkin:{value:new T.Vector3(...o.cSkin)},cBoot:{value:new T.Vector3(...o.cBoot)},cHair:{value:new T.Vector3(...o.cHair)},uKind:{value:k},uFlash:G.uFlash,uFlashP:G.uFlashP}})}
const G={uT:{value:0},uFlash:{value:0},uFlashP:{value:new T.Vector3()}};
function geo(n,idx){const g=new T.BufferGeometry();g.setAttribute("position",new T.BufferAttribute(new Float32Array(n*3),3));g.setAttribute("normal",new T.BufferAttribute(new Float32Array(n*3),3));g.setAttribute("part",new T.BufferAttribute(new Float32Array(n),1));g.setAttribute("rest",new T.BufferAttribute(new Float32Array(n*3),3));g.setAttribute("cuv",new T.BufferAttribute(new Float32Array(n*2),2));g.setIndex(idx);return g}
// 刚性零件：头、发、帽、兵器、葫芦
function rigid(parts){let P0=[],Id=[],Pt=[];for(const[g,part,f]of parts){const p=g.attributes.position,b=P0.length;for(let i=0;i<p.count;i++){let v=[p.getX(i),p.getY(i),p.getZ(i)];v=f?f(v):v;P0.push(v);Pt.push(part)}for(const i of g.index.array)Id.push(b+i)}return{p:P0,idx:Id,part:Pt}}
function headParts(head){const bald=head==='bald',bun=head==='bun',hat=head==='hat';const S=new T.SphereGeometry(1,56,40),L=[];
 L.push([S,20,v=>{let[x,y,z]=v;const jaw=y<0?1-.30*(-y)**1.5:1;let X=x*.074*jaw,Yy=.078+y*.110,Z=.006+z*(z>0?.088:.092)*(y<0?1-.10*y*y:1);if(z>0){const nz=Math.exp(-((x*.074)**2)/.00011-((Yy-.060)**2)/.00055);Z+=.019*nz;const br=Math.exp(-((Yy-.103)**2)/.00012);Z+=.004*br*z;for(const s of[-1,1])Z-=.007*Math.exp(-((X-s*.030)**2)/.00016-((Yy-.084)**2)/.00010);Z+=.006*Math.exp(-(X**2)/.0004-((Yy-.022)**2)/.0002)}return[X,Yy,Z]}]);
 for(const s of[-1,1])L.push([new T.SphereGeometry(1,14,10),20,v=>[s*.076+v[0]*.010,.076+v[1]*.026,-.004+v[2]*.016]]);
 if(!bald)L.push([S,21,v=>{const[x,y,z]=v,Yy=.092+y*.112;let Z=-.006+z*.100,X=x*.084;const front=z>0&&Yy<.140;if(front){Z=Math.min(Z,.02);if(Yy<.10)Z=Math.min(Z,-.004)}return[X,Math.max(Yy,.0),Z]}]);
 if(bun){L.push([new T.SphereGeometry(1,24,18),21,v=>[v[0]*.034,.222+v[1]*.036,-.030+v[2]*.034]]);L.push([new T.CylinderGeometry(.026,.032,.028,20),22,v=>[v[0],v[1]+.196,v[2]-.028]]);L.push([new T.CylinderGeometry(.0035,.0035,.16,8),22,v=>[v[1],v[0]+.214,v[2]-.028]]);
  for(const s of[-1,1])L.push([new T.CylinderGeometry(.009,.002,.15,8),21,v=>[s*(.071-.006*(v[1]<0?1:0))+v[0],.055+v[1],.032+v[2]]])}
 if(hat){const box=(r0,r1,y0,h)=>[new T.CylinderGeometry(1,1,1,40,6),22,v=>{const u=v[1]+.5,a=Math.atan2(v[2],v[0]),R=Math.hypot(v[0],v[2]),k=Math.pow(Math.abs(Math.cos(a))**5+Math.abs(Math.sin(a))**5,-1/5),r=(r0+(r1-r0)*u)*k*R;return[Math.cos(a)*r*.92,y0+u*h,-.008+Math.sin(a)*r]}];const a=box(.084,.088,.128,.185),b=box(.097,.104,.128,.110),c=box(.099,.099,.118,.020);a[1]=b[1]=25;L.push(a,b,c)}
 return rigid(L)}
function sword(){return rigid([[new T.CylinderGeometry(1,1,1,4,12),23,v=>{const u=v[1]+.5,t=u>.93?1-(u-.93)/.07*.95:1;return[v[0]*.017*t,v[2]*.0045*t,.06+u*.92]}],[new T.CylinderGeometry(1,1,1,20,2),22,v=>[v[0]*.050,v[2]*.018,.045+v[1]*.026]],[new T.CylinderGeometry(.013,.013,.20,14),25,v=>[v[0],v[2],v[1]-.055]],[new T.SphereGeometry(.019,14,10),22,v=>[v[0],v[1],v[2]-.165]]])}
function brush(){return rigid([[new T.CylinderGeometry(.015,.013,1.12,16,4),24,v=>[v[0],v[2],v[1]+.16]],[new T.CylinderGeometry(.027,.018,.10,18),22,v=>[v[0],v[2],v[1]+.75]],[new T.SphereGeometry(.018,12,10),22,v=>[v[0],v[1],v[2]-.41]],[new T.SphereGeometry(1,24,24),25,v=>{const u=(v[2]+1)/2,r=.052*Math.pow(Math.sin(Math.PI*Math.pow(Math.min(u,.999),.62)),.9);const l=Math.hypot(v[0],v[1])||1;return[v[0]/l*r,v[1]/l*r,.79+u*.27]}]])}
function shaft(L,back,head){return [[new T.CylinderGeometry(.014,.014,L,14,4),24,v=>[v[0],v[2],v[1]+L/2-back]]].concat(head||[])}
function blade(){return rigid([[new T.CylinderGeometry(1,1,1,4,14),23,v=>{const u=v[1]+.5,w=.022+.020*u,t=u>.9?1-(u-.9)/.1*.9:1;return[v[0]*w*t,v[2]*.005+.10*u*u,.06+u*.80]}],[new T.CylinderGeometry(1,1,1,20,2),22,v=>[v[0]*.045,v[2]*.045,.045+v[1]*.014]],[new T.CylinderGeometry(.014,.014,.22,14),25,v=>[v[0],v[2],v[1]-.065]]])}
function spear(){return rigid(shaft(2.1,.75,[[new T.CylinderGeometry(1,1,1,4,8),23,v=>{const u=v[1]+.5,w=.030*Math.sin(Math.PI*Math.min(.98,.25+u*.75));return[v[0]*w,v[2]*.007,1.34+u*.24]}],[new T.SphereGeometry(1,16,12),22,v=>[v[0]*.036,v[1]*.036,1.31+v[2]*.05]]]))}
function staff(){return rigid(shaft(1.8,.70,[[new T.CylinderGeometry(.019,.019,.10,14),22,v=>[v[0],v[2],v[1]+1.05]],[new T.CylinderGeometry(.019,.019,.10,14),22,v=>[v[0],v[2],v[1]-.65]]]))}
// 兵器表：mesh 沿 +z 从握点伸出（米）；hit=能碰撞的一段；tip=拖尾的内外沿；trail=刀光 light / 墨痕 ink
const PROPS={sword:{mesh:sword,hit:[.30,.93],tip:[.30,.97],trail:"light"},blade:{mesh:blade,hit:[.25,.80],tip:[.28,.84],trail:"light"},spear:{mesh:spear,hit:[.35,1.45],tip:[1.0,1.56],trail:"light"},staff:{mesh:staff,hit:[.25,1.05],tip:[.75,1.09],trail:"light"},brush:{mesh:brush,hit:[.20,.98],tip:[.72,1.05],trail:"ink"}};
function gourd(){return rigid([[new T.SphereGeometry(1,24,18),24,v=>[v[0]*.062,v[1]*.062,v[2]*.062]],[new T.SphereGeometry(1,20,14),24,v=>[v[0]*.038,.078+v[1]*.040,v[2]*.038]],[new T.CylinderGeometry(.010,.012,.03,10),22,v=>[v[0],v[1]+.122,v[2]]]])}
class Mesh2{constructor(world,n,idx,part,rest,m,mo){this.g=geo(n,idx);const a=this.g.attributes;for(let i=0;i<n;i++)a.part.array[i]=Array.isArray(part)?part[i]:part;if(rest)rest.forEach((v,i)=>{a.rest.array.set(v,i*3)});this.m=new T.Mesh(this.g,m);this.m.frustumCulled=false;world.add(this.m);if(mo){this.o=new T.Mesh(this.g,mo);this.o.frustumCulled=false;world.add(this.o)}}
 up(normals=true){const a=this.g.attributes;a.position.needsUpdate=true;if(normals)this.g.computeVertexNormals();a.normal.needsUpdate=true}}
class Visual{constructor(world,F){this.F=F;const o=F.o,kind=o.beard?1:0,m=mat(o,kind),mo=mat(o,kind,.0030);const s=F.skin;this.b=new Mesh2(world,s.p.length,s.idx,s.part,s.p,m,mo);
 // 合并管子接缝的法线
 this.seam=[];const key={};s.p.forEach((p,i)=>{const k=s.part[i]+"|"+p.map(x=>x.toFixed(5)).join();if(k in key)this.seam.push([key[k],i]);else key[k]=i});
 const R=(r)=>{const x=new Mesh2(world,r.p.length,r.idx,r.part,r.p,m,mo);x.r=r;return x};this.h=R(headParts(o.head));if(o.weapon)this.w=R(PROPS[o.weapon].mesh());if(o.gourd)this.gd=R(gourd());
 this.c=F.cl.map(c=>{const K=c.cols>3?3:2,C=c.closed?c.cols*K+1:(c.cols-1)*K+1,Rw=(c.rows-1)*3+1,idx=[];for(let r=0;r<Rw-1;r++)for(let i=0;i<C-1;i++){const a=r*C+i;idx.push(a,a+C,a+1,a+1,a+C,a+C+1)}const x=new Mesh2(world,C*Rw,idx,c.part,null,m,mo);for(let r=0;r<Rw;r++)for(let i=0;i<C;i++)x.g.attributes.cuv.array.set([i/(C-1),r/(Rw-1)],(r*C+i)*2);return Object.assign(x,{c,C,Rw,K})})}
 put(x,pos,r){const a=x.g.attributes.position.array;x.r.p.forEach((v,i)=>{const p=add(pos,q.rot(r,v));a[i*3]=p[0];a[i*3+1]=p[1];a[i*3+2]=p[2]});x.up()}
 update(st,cl){const{pose,J}=st;ACTOR.skinTo(this.F.skin,pose,J,this.b.g.attributes.position.array);this.b.up();const n=this.b.g.attributes.normal.array;for(const[a,b]of this.seam){for(let k=0;k<3;k++){const v=n[a*3+k]+n[b*3+k];n[a*3+k]=n[b*3+k]=v}}
  this.put(this.h,J[I.head],pose.r[I.head]);const w=st.w;if(this.w)this.put(this.w,w.g,w.wr);if(this.gd)this.put(this.gd,add(J[0],q.rot(pose.r[0],[.17,-.13,.03])),q.slerp(pose.r[0],[0,0,0,1],.5));
  this.c.forEach((x,m)=>{const S=cl[m],{c,C,Rw,K}=x,P=x.g.attributes.position.array,cr=(a,b,d,e,t)=>.5*(2*b+(d-a)*t+(2*a-5*b+4*d-e)*t*t+(3*b-a-3*d+e)*t*t*t),n=c.cols,R=c.rows;
   const ci=i=>c.closed?((i%n)+n)%n:Math.max(0,Math.min(n-1,i)),ri=i=>Math.max(0,Math.min(R-1,i));const tmp=[];
   for(let r=0;r<R;r++)for(let i=0;i<C;i++){const b=Math.floor(i/K),t=i/K-b;for(let k=0;k<3;k++)tmp.push(cr(...[-1,0,1,2].map(d=>S[(r*n+ci(b+d))*3+k]),t))}
   for(let r=0;r<Rw;r++){const b=Math.floor(r/3),t=r/3-b;for(let i=0;i<C;i++)for(let k=0;k<3;k++)P[(r*C+i)*3+k]=cr(...[-1,0,1,2].map(d=>tmp[(ri(b+d)*C+i)*3+k]),t)}
   x.up();if(c.closed){const N0=x.g.attributes.normal.array;for(let r=0;r<Rw;r++)for(let k=0;k<3;k++){const a=(r*C)*3+k,b=(r*C+C-1)*3+k,v=N0[a]+N0[b];N0[a]=N0[b]=v}}})}}
window.STAGE={T,G,U,ENV,PROPS,NOISE,SKY,setEnv,rigid,Visual};
})();
