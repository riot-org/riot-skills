// 标准骨架：T 字站姿，面朝 +z，左手在 +x。单位：米（身高约 1.75）
(function(g){
const B=[["hips",-1,[0,.95,0]],["spine",0,[0,.10,0]],["chest",1,[0,.17,0]],["neck",2,[0,.25,-.01]],["head",3,[0,.10,.015]],
["lclav",2,[.03,.20,0]],["larm",5,[.145,0,0]],["lfore",6,[.275,0,0]],["lhand",7,[.255,0,0]],
["rclav",2,[-.03,.20,0]],["rarm",9,[-.145,0,0]],["rfore",10,[-.275,0,0]],["rhand",11,[-.255,0,0]],
["lthigh",0,[.095,-.04,0]],["lshin",13,[0,-.43,0]],["lfoot",14,[0,-.41,0]],["ltoe",15,[0,-.055,.135]],
["rthigh",0,[-.095,-.04,0]],["rshin",17,[0,-.43,0]],["rfoot",18,[0,-.41,0]],["rtoe",19,[0,-.055,.135]]];
const N=B.map(b=>b[0]),P=B.map(b=>b[1]),O=B.map(b=>b[2]);
const TIP={head:[0,.2,0],lhand:[.1,0,0],rhand:[-.1,0,0],ltoe:[0,0,.07],rtoe:[0,0,.07]};
const q={mul:(a,b)=>[a[3]*b[0]+a[0]*b[3]+a[1]*b[2]-a[2]*b[1],a[3]*b[1]-a[0]*b[2]+a[1]*b[3]+a[2]*b[0],a[3]*b[2]+a[0]*b[1]-a[1]*b[0]+a[2]*b[3],a[3]*b[3]-a[0]*b[0]-a[1]*b[1]-a[2]*b[2]],
inv:a=>[-a[0],-a[1],-a[2],a[3]],norm:a=>{const l=Math.hypot(...a)||1;return a.map(x=>x/l)},
rot:(a,v)=>{const[x,y,z,w]=a,tx=2*(y*v[2]-z*v[1]),ty=2*(z*v[0]-x*v[2]),tz=2*(x*v[1]-y*v[0]);return[v[0]+w*tx+y*tz-z*ty,v[1]+w*ty+z*tx-x*tz,v[2]+w*tz+x*ty-y*tx]},
axis:(ax,an)=>{const l=Math.hypot(...ax)||1,s=Math.sin(an/2)/l;return[ax[0]*s,ax[1]*s,ax[2]*s,Math.cos(an/2)]},
from:(a,b)=>{const la=Math.hypot(...a),lb=Math.hypot(...b);a=a.map(x=>x/la);b=b.map(x=>x/lb);const d=a[0]*b[0]+a[1]*b[1]+a[2]*b[2];if(d<-.9999){const p=Math.abs(a[0])<.9?[1,0,0]:[0,1,0];return q.axis([a[1]*p[2]-a[2]*p[1],a[2]*p[0]-a[0]*p[2],a[0]*p[1]-a[1]*p[0]],Math.PI)}return q.norm([a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0],1+d])},
slerp:(a,b,t)=>{let d=a[0]*b[0]+a[1]*b[1]+a[2]*b[2]+a[3]*b[3],s=d<0?-1:1;d=Math.abs(d);let u=1-t,v=t;if(d<.9995){const h=Math.acos(d),k=Math.sin(h);u=Math.sin(u*h)/k;v=Math.sin(v*h)/k}return q.norm([0,1,2,3].map(i=>u*a[i]+v*s*b[i]))},
ang:(a,b)=>2*Math.acos(Math.min(1,Math.abs(a[0]*b[0]+a[1]*b[1]+a[2]*b[2]+a[3]*b[3])))};
const add=(a,b)=>[a[0]+b[0],a[1]+b[1],a[2]+b[2]],sub=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]],mul=(a,k)=>[a[0]*k,a[1]*k,a[2]*k];
// 姿势 = {p:髋位置, r:[每根骨头的世界旋转]} → 关节世界坐标
function fk(pose){const J=[];for(let i=0;i<N.length;i++)J[i]=P[i]<0?pose.p.slice():add(J[P[i]],q.rot(pose.r[P[i]],O[i]));return J}
const tip=(pose,J,name)=>{const i=N.indexOf(name);return add(J[i],q.rot(pose.r[i],TIP[name]))};
g.RIG={N,P,O,TIP,q,add,sub,mul,fk,tip,I:Object.fromEntries(N.map((n,i)=>[n,i]))};
})(typeof window==="undefined"?globalThis:window);
