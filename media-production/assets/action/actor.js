// actor.js —— 人物：动作编排 → 手臂 IK → 布料 → 蒙皮。用法见 references/action.md
(function(){
const {N,P,O,q,add,sub,mul,fk,I}=RIG,len=a=>Math.hypot(a[0],a[1],a[2]),mix=(a,b,t)=>a+(b-a)*t,lerp3=(a,b,t)=>[mix(a[0],b[0],t),mix(a[1],b[1],t),mix(a[2],b[2],t)],clamp=(x,a=0,b=1)=>Math.min(b,Math.max(a,x)),ss=(a,b,x)=>{x=clamp((x-a)/(b-a));return x*x*(3-2*x)};
const Y=a=>[0,Math.sin(a/2),0,Math.cos(a/2)];
function sample(clip,f){const c=CLIPS[clip];f=clamp(f,0,c.length-1);const i=Math.floor(f),j=Math.min(i+1,c.length-1),u=f-i;return{p:lerp3(c[i][0],c[j][0],u),r:c[i][1].map((r,k)=>q.slerp(r,c[j][1][k],u))}}
// 编排：segs=[{at,clip,from,to,speed,blend,loop,move,yaw,warp:{t,x,z},jump:{t0,t1,h},lift}]
class Track{constructor(x,z,yaw,segs){this.s=segs;let base=[x,0,z],prev=null;for(const s of segs){if(!CLIPS[s.clip])throw new Error("动作库里没有 "+s.clip);s.loop??=MOTIONS[s.clip].loop;s.speed??=1;s.blend??=.14;s.from??=0;s.to??=CLIPS[s.clip].length-1;s.yaw??=yaw;s.o=sample(s.clip,s.from).p;if(prev){const p=this.raw(prev,s.at).p;base=[p[0],0,p[2]]}s.base=base;prev=s}}
raw(s,t){let f=s.from+(t-s.at)*30*s.speed;if(s.loop){const L=s.to-s.from;f=s.from+((f-s.from)%L+L)%L}else f=clamp(f,s.from,s.to);const c=sample(s.clip,f),d=q.rot(Y(s.yaw),[c.p[0]-s.o[0],0,c.p[2]-s.o[2]]);const p=[s.base[0]+d[0],c.p[1]+(s.lift||0),s.base[2]+d[2]];if(s.move){const m=(s.move===true?MOTIONS[s.clip].v:s.move)*s.speed*Math.max(0,t-s.at);p[0]+=Math.sin(s.yaw)*m;p[2]+=Math.cos(s.yaw)*m}
 if(s.warp){for(const w of [].concat(s.warp)){if(!w.d){const e=this.rawNo(s,w.t,w);w.d=[w.x-e[0],(w.z??0)-e[2]]}const k=ss(w.t0??s.at,w.t,t);p[0]+=w.d[0]*k;p[2]+=w.d[1]*k}}
 if(s.jump){const u=(t-s.jump.t0)/(s.jump.t1-s.jump.t0);if(u>0&&u<1)p[1]+=4*s.jump.h*u*(1-u)}
 return{p,r:c.r.map(r=>q.mul(Y(s.yaw),r))}}
rawNo(s,t,skip){const w=[].concat(s.warp),keep=s.warp;s.warp=w.slice(0,w.indexOf(skip));if(!s.warp.length)s.warp=null;const r=this.raw(s,t).p;s.warp=keep;return r}
at(t){let i=0;while(i<this.s.length-1&&this.s[i+1].at<=t)i++;let a=this.raw(this.s[i],t);const s=this.s[i];if(i>0&&t<s.at+s.blend){const b=this.raw(this.s[i-1],t),k=ss(0,1,(t-s.at)/s.blend);a={p:lerp3(b.p,a.p,k),r:a.r.map((r,m)=>q.slerp(b.r[m],r,k))}}return a}}
// 两段式 IK：把手腕移到 T，手的朝向不变
function armIK(pose,side,T){const J=fk(pose),a=I[side+"arm"],e=I[side+"fore"],h=I[side+"hand"],S=J[a],E=J[e],W=J[h],l1=len(sub(E,S)),l2=len(sub(W,E));let D=sub(T,S),d=clamp(len(D),Math.abs(l1-l2)+.02,l1+l2-.004);D=mul(D,1/(len(D)||1));
 let b=sub(E,S);const k=b[0]*D[0]+b[1]*D[1]+b[2]*D[2];b=sub(b,mul(D,k));const lb=len(b);b=lb>1e-3?mul(b,1/lb):[0,-1,0];const c=(l1*l1+d*d-l2*l2)/(2*d),s=Math.sqrt(Math.max(0,l1*l1-c*c)),E2=add(S,add(mul(D,c),mul(b,s))),W2=add(S,mul(D,d));
 pose.r[a]=q.mul(q.from(sub(E,S),sub(E2,S)),pose.r[a]);pose.r[e]=q.mul(q.from(sub(W,E),sub(W2,E2)),pose.r[e])}
// 右手握持：g 握点，d 兵器朝向
const grip=(pose,J)=>{const r=pose.r[I.rhand],g=add(J[I.rhand],q.rot(r,[-.075,-.02,.02])),d=q.rot(r,[-.12,.0,.99]);return{g,d,r}};
function closest(p1,d1,a0,a1,p2,d2,b0,b1){let best=[1e9];for(let i=0;i<=24;i++)for(let j=0;j<=24;j++){const s=mix(a0,a1,i/24),u=mix(b0,b1,j/24),A=add(p1,mul(d1,s)),B=add(p2,mul(d2,u)),l=len(sub(A,B));if(l<best[0])best=[l,A,B]}return best}
// ---- 布料（Verlet，固定步长，可重复）
class Cloth{constructor(o){Object.assign(this,o);const n=this.cols*this.rows;this.x=new Float32Array(n*3);this.v=new Float32Array(n*3);this.first=true}
 step(dt,anchor,caps,wind){const{cols:C,rows:R,x,v}=this,A=this.shape(anchor);if(this.first){x.set(A.flat());v.set(x);this.first=false}
  const pin=this.pin||1;for(let i=C*pin;i<C*R;i++){const k=i*3,g=-9.8*(this.g??1)*dt*dt,damp=this.damp??.985;const w=wind(x[k],x[k+1],x[k+2]);for(let a=0;a<3;a++){const p=x[k+a],nv=(p-v[k+a])*damp;v[k+a]=p;x[k+a]=p+Math.max(-.09,Math.min(.09,nv))+(a==1?g:0)+w[a]*dt*dt}
   if(this.keep){const s=this.keep;for(let a=0;a<3;a++)x[k+a]+=(A[i][a]-x[k+a])*s}
   if(this.dev){const m=.05+this.dev*Math.floor(i/C)/(R-1),e=[x[k]-A[i][0],x[k+1]-A[i][1],x[k+2]-A[i][2]],l=len(e);if(l>m)for(let a=0;a<3;a++)x[k+a]=A[i][a]+e[a]*m/l}}
  for(let i=0;i<C*pin;i++)for(let a=0;a<3;a++){x[i*3+a]=A[i][a];v[i*3+a]=A[i][a]}
  const con=(i,j,L,s,only)=>{const a=i*3,b=j*3;let dx=x[b]-x[a],dy=x[b+1]-x[a+1],dz=x[b+2]-x[a+2],d=Math.hypot(dx,dy,dz)||1e-6;if(only&&d<L)return;const wi=i<C*pin?0:1,wj=j<C*pin?0:1,W=wi+wj;if(!W)return;const m=(d-L)/d*s/W;x[a]+=dx*m*wi;x[a+1]+=dy*m*wi;x[a+2]+=dz*m*wi;x[b]-=dx*m*wj;x[b+1]-=dy*m*wj;x[b+2]-=dz*m*wj};
  if(!this.L){this.L=[];const S=this.rest().flat(),d=(i,j)=>Math.hypot(S[i*3]-S[j*3],S[i*3+1]-S[j*3+1],S[i*3+2]-S[j*3+2]);for(let r=0;r<R;r++)for(let c=0;c<C;c++){const i=r*C+c;if(r<R-1)this.L.push([i,i+C,d(i,i+C),1]);const c2=this.closed?(c+1)%C:c+1;if(c2<C){const j=r*C+c2;this.L.push([i,j,d(i,j),.7,this.closed]);if(r<R-1)this.L.push([i,j+C,d(i,j+C),.25])}if(r<R-2)this.L.push([i,i+2*C,d(i,i+2*C),this.bend??.12])}}
  for(let it=0;it<(this.iter||7);it++){for(const c of this.L)con(...c);if(caps)for(let i=C*pin;i<C*R;i++){const k=i*3,p=[x[k],x[k+1],x[k+2]];for(const[a,b,r]of caps){const ab=sub(b,a),t=clamp(((p[0]-a[0])*ab[0]+(p[1]-a[1])*ab[1]+(p[2]-a[2])*ab[2])/(ab[0]**2+ab[1]**2+ab[2]**2+1e-9)),c=add(a,mul(ab,t)),d=sub(p,c),l=len(d);if(l<r&&l>1e-5){const m=r/l;p[0]=c[0]+d[0]*m;p[1]=c[1]+d[1]*m;p[2]=c[2]+d[2]*m}}if(p[1]<.015)p[1]=.015;x[k]=p[0];x[k+1]=p[1];x[k+2]=p[2]}}}}
// ---- 静态网格（T 字站姿下建模，按骨头权重蒙皮）
class Skin{constructor(){this.p=[];this.n=[];this.w=[];this.idx=[];this.rest=[];this.part=[]}
 tube(rings,seg,part,weight,cap=true){const b=this.p.length;rings.forEach((r,ri)=>{const u=q.norm([1,0,0,0]);for(let i=0;i<=seg;i++){const a=i/seg*2*Math.PI;const pt=r(a);this.p.push(pt);this.w.push(weight(pt));this.part.push(part)}});const W=seg+1;for(let r=0;r<rings.length-1;r++)for(let i=0;i<seg;i++){const a=b+r*W+i;this.idx.push(a,a+W,a+1,a+1,a+W,a+W+1)}
  if(cap)for(const[r,f]of[[0,1],[rings.length-1,0]]){const o=this.p.length,c=[0,0,0];for(let i=0;i<seg;i++)for(let k=0;k<3;k++)c[k]+=this.p[b+r*W+i][k]/seg;this.p.push(c);this.w.push(weight(c));this.part.push(part);for(let i=0;i<seg;i++)f?this.idx.push(o,b+r*W+i,b+r*W+i+1):this.idx.push(o,b+r*W+i+1,b+r*W+i)}}}
const REST=fk({p:[0,.95,0],r:N.map(()=>[0,0,0,1])});
const bl=(stops,v)=>{for(let i=0;i<stops.length-1;i++){const[a,A]=stops[i],[b,B]=stops[i+1];if(v<=b||i==stops.length-2){const k=ss(a,b,v);return[[I[A],1-k],[I[B],k]]}}};
function body(o){const s=new Skin(),yR=(y,rx,rz,oz=0,pw=1)=>a=>{const c=Math.cos(a),d=Math.sin(a);return[Math.sign(c)*Math.abs(c)**pw*rx,y,oz+d*rz]};
 const T=[[.84,.150,.115],[.90,.148,.112],[.96,.138,.104],[1.02,.132,.102],[1.08,.138,.105,.005],[1.15,.152,.112,.008],[1.22,.168,.118,.008],[1.29,.182,.118,.004],[1.36,.186,.108,0],[1.41,.165,.094,-.004],[1.445,.115,.080,-.006],[1.47,.076,.070,-.006],[1.50,.062,.062,-.004]];
 s.tube(T.map(t=>yR(t[0],t[1]*o.w,t[2]*o.w,t[3]||0,.86)),32,0,p=>bl([[.93,"hips"],[1.02,"spine"],[1.16,"chest"],[1.5,"chest"]],p[1]));
 for(const S of[1,-1]){const sd=S>0?"l":"r",AY=REST[I[sd+"arm"]][1];const slim=o.skirt?1:.74,X=[[.07,.085],[.12,.088],[.17,.086],[.22,.082],[.28,.078],[.34,.078],[.40,.080],[.45,.082],[.50,.080]];
  s.tube(X.map(([x,r])=>[x,r*mix(1,slim,ss(.08,.24,x))]).map(t=>a=>[S*t[0],AY-.005+Math.cos(a)*t[1]*S,-.008+Math.sin(a)*t[1]*.95]),20,1,p=>{const x=Math.abs(p[0]);return bl([[.06,"chest"],[.13,sd+"clav"],[.21,sd+"arm"],[.40,sd+"arm"],[.50,sd+"fore"]],x)});
  s.tube([[.44,.046],[.55,.044],[.64,.036],[.70,.031]].map(t=>a=>[S*t[0],AY+Math.cos(a)*t[1]*S,-.01+Math.sin(a)*t[1]]),14,2,p=>bl([[.43,sd+"arm"],[.49,sd+"fore"],[.66,sd+"fore"],[.72,sd+"hand"]],Math.abs(p[0])));
  const HX=Math.abs(REST[I[sd+"hand"]][0]);// 半握的手
  s.tube([[-.02,.028,.020],[.01,.036,.022],[.05,.044,.026],[.09,.043,.034],[.115,.034,.032],[.13,.012,.014]].map(t=>a=>[S*(HX+t[0]),AY-.008-(t[0]>.06?.014:0)+Math.cos(a)*t[2]*S,.002+Math.sin(a)*t[1]]),14,3,()=>[[I[sd+"hand"],1]]);
  const LX=S*.095;s.tube([[.94,.098],[.85,o.skirt?.100:.106],[.75,.092],[.62,.078],[.52,.070],[.46,.068],[.38,.070],[.28,.062],[.18,.050],[.10,.046]].map(t=>a=>[LX+Math.cos(a)*t[1],t[0],-.004+Math.sin(a)*t[1]]),18,4,p=>bl([[.92,"hips"],[.83,sd+"thigh"],[.55,sd+"thigh"],[.43,sd+"shin"]].map(x=>[-x[0],x[1]]),-p[1]));
  s.tube([[-.075,.030,.045],[-.055,.044,.075],[-.01,.050,.105],[.05,.050,.075],[.11,.048,.052],[.17,.040,.040],[.215,.022,.026],[.235,.006,.012]].map(t=>a=>[LX-Math.cos(a)*t[1],.006+t[2]*(.5+.5*Math.sin(a)),t[0]]),16,5,p=>bl([[.10,sd+"foot"],[.16,sd+"toe"]],p[2]));
  s.tube([[.30,.066],[.22,.062],[.14,.056],[.08,.054],[.04,.050]].map(t=>a=>[LX+Math.cos(a)*t[1],t[0],-.006+Math.sin(a)*t[1]*1.06]),16,5,p=>bl([[-.12,sd+"shin"],[-.07,sd+"foot"]],-p[1]))}
 s.tube([[1.43,.060],[1.50,.052],[1.56,.050],[1.60,.052]].map(t=>a=>[Math.cos(a)*t[1],t[0],-.004+Math.sin(a)*t[1]]),16,3,p=>bl([[1.45,"chest"],[1.50,"neck"],[1.57,"head"]],p[1]));
 return s}
const invBind=REST;
function skinTo(s,pose,J,out){const M=N.map((_,i)=>{const[x,y,z,w]=pose.r[i];return[1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w),2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w),2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y)]});
 for(let i=0;i<s.p.length;i++){let X=0,Yy=0,Z=0;const p=s.p[i];for(const[b,w]of s.w[i]){if(w<1e-4)continue;const m=M[b],r=invBind[b],a=p[0]-r[0],c=p[1]-r[1],d=p[2]-r[2],j=J[b];X+=w*(j[0]+m[0]*a+m[1]*c+m[2]*d);Yy+=w*(j[1]+m[3]*a+m[4]*c+m[5]*d);Z+=w*(j[2]+m[6]*a+m[7]*c+m[8]*d)}out[i*3]=X;out[i*3+1]=Yy;out[i*3+2]=Z}}
// 每个人的布料清单
function cloths(o){const L=[];const on=(pose,J,b,v)=>add(J[I[b]],q.rot(pose.r[I[b]],v));const rp={p:[0,.95,0],r:N.map(()=>[0,0,0,1])};const mk=(d,f)=>{d.shape=a=>f(a.pose,a.J);d.rest=()=>f(rp,REST);L.push(new Cloth(d))};
 if(o.skirt){const SC=26,SR=11;mk({name:"skirt",cols:SC,rows:SR,closed:true,part:10,legs:1,damp:.972,bend:.22,keep:.010,iter:9,dev:.62},(p,J)=>{const A=[];for(let r=0;r<SR;r++)for(let c=0;c<SC;c++){const u=r/(SR-1),a=c/SC*2*Math.PI,rx=mix(.146,o.hem,u**.85),rz=mix(.112,o.hem*.92,u**.85),pl=1+.05*u*Math.cos(a*13);A.push(on(p,J,"hips",[Math.cos(a)*rx*pl,.03-u*o.skirt,Math.sin(a)*rz*pl]))}return A})}
 if(o.sleeve)for(const S of[1,-1]){const sd=S>0?"l":"r",C=16,R=8;mk({name:"sleeve"+sd,cols:C,rows:R,closed:true,part:11,arm:sd,damp:.965,keep:.012,pin:2},(p,J)=>{const A=[];for(let r=0;r<R;r++)for(let c=0;c<C;c++){const u=r/(R-1),a=c/C*2*Math.PI,x=-.045+u*o.sleeve,rad=mix(.080,o.cuff,u*u*.7+u*.3);A.push(on(p,J,sd+"fore",[S*x,(Math.cos(a)*rad*.95-(u*u)*o.cuff*.72)*1,Math.sin(a)*rad*.55*S]))}return A})}
 const strip=(name,bone,at,dir,w,L0,R,part,ex={})=>mk({name,cols:3,rows:R,part,damp:.97,...ex},(p,J)=>{const A=[];for(let r=0;r<R;r++)for(let c=0;c<3;c++)A.push(on(p,J,bone,add(add(at,mul(dir,r/(R-1)*L0)),mul(w,(c-1)*(ex.taper?1-.8*(r/(R-1)):1)))));return A});
 const n=x=>mul(x,1/len(x));
 if(o.ribbon)for(const s of[-1,1])strip("ribbon"+s,"head",[s*.02,.155,-.105],n([s*.25,-.35,-1]),[.004,.016,0],o.ribbon,10,12,{g:.45});
 if(o.sash)strip("sash1","hips",[.045,-.01,.118],n([.1,-1,.25]),[.024,0,0],.62,9,12,{legs:1});if(o.sash)strip("sash2","hips",[.095,-.01,.105],n([.2,-1,.2]),[.022,0,0],.50,8,12,{legs:1});
 if(o.hair)strip("hair","head",[0,.13,-.10],n([0,-1,-.35]),[.035,0,0],.46,9,13,{taper:1,back:1,g:.8});
 if(o.beard)strip("beard","head",[0,-.005,.098],n([0,-1,.18]),[.028,0,0],.25,7,13,{taper:1,back:1});
 return L}
class Actor{constructor(track,o){this.t=track;this.o=o;this.skin=body(o);this.cl=cloths(o)}}
window.ACTOR={Track,Actor,armIK,grip,closest,skinTo,sample,len,mix,lerp3,clamp,ss,Y};
})();
