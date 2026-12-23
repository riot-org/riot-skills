# 材质手册

`assets/3d/materials.js` 里有 72 种按物理规律写的材质，一个函数名就能用。先看色板图 **`references/materials.jpg`** 和 **`references/materials2.jpg`**（用 Read 打开），挑好再写代码。

## 目录
- 怎么用
- 按感觉挑材质
- 预设清单
- 材质为什么像：六条规律
- 自己写新材质
- 常用数值
- 每种材质要配什么光
- 常见问题

## 怎么用

页面依次引入 `rt.js`、`materials.js`，把 `RT.MATERIALS` 拼在场景前面。库里已经写好光线追踪，场景只定义 6 个函数（完整例子见 `scene3d.html`）。后 4 个可以交给现成的布光（`RT.LIGHTS`，见 lighting.md）或户外天空（`RT.OUTDOOR`，见 world.md），那样只写前 2 个：

```glsl
vec2 map(vec3 p)                      // 形状：(距离, 物体编号)
Mat material(float id,vec3 p,vec3 n)  // 每个物体用什么材质
vec3 background(vec3 rd)              // 环境光
int lightCount()                      // 柔光箱数量
void light(int i,out vec3 c,out vec3 u,out vec3 v,out vec3 e)
float fog(vec3 p)                     // 远处融进背景的比例，不用就返回 0.
```

```glsl
Mat material(float id,vec3 p,vec3 n){
  if(id<.5) return plastic(vec3(.05),.1);          // 地面
  if(id<1.5) return jade(p-vec3(0,1,0));           // 传物体自己的坐标，不是世界坐标
  return leather(p-vec3(2,1,0)); }
```

三条必须遵守：
1. **传物体自己的坐标**：物体移动、旋转时，把 `p` 做和 `map` 里相同的反向变换再传进去，否则纹理会在表面上滑动。传进去的坐标转过时，凹凸方向也要转回来：`m.bump = m.bump * 旋转矩阵`（写法见 `scene3d.html`）。
2. **尺度按主体半径 = 1**：物体大一倍，就传 `p*.5`，并把 `absorb`、`scatter` 减半，不然纹理会太密、透光会太浑。
3. 透光材质（玻璃、玉、蜡等）的形状必须是**封闭的**，而且不能和别的物体相交。

预设返回的 `Mat` 可以再改：`Mat m=gold(q); m.rough=.3; return m;`

## 按感觉挑材质

| 想要的感觉 | 用这些 |
|---|---|
| 高级、贵重 | gold、roseGold、celadon、jade、marble、obsidian、velvet、silk、深色 wood |
| 东方、古典 | blueWhite、celadon、lacquer、goldLeaf、jade、paper、bronzePatina |
| 科技、精密 | brushedSteel、chrome、carbonFiber、anodizedTitanium、frostedGlass、velvetPaint |
| 潮流、夜店 | holographic、glitter、neon、liquidMetal、acrylic |
| 好吃 | chocolate、honey、gummy、orangePeel、milk |
| 清新、干净 | glass、water、ice、porcelain、soapBubble |
| 温暖、亲切 | wood、oak、leather、wax、knit、cork、terracotta、fabric |
| 粗犷、工业 | concrete、rustyIron、galvanized、damascus、brick、wetAsphalt、rubber |
| 梦幻 | pearl、opal、soapBubble、crystal、diamond |
| 力量、危险 | lava、carPaint、carbonFiber |

一个画面用 **2–3 种材质**，而且要有反差：光滑配粗糙、透明配实心、冷金属配暖木头。全是亮面会显得廉价。

## 预设清单

`q` 是物体自己的坐标，`n` 是法线。

| 类别 | 预设 |
|---|---|
| 金属 | `gold(q)` `copper(q)` `chrome()` `brushedSteel(q,n)` `hammeredSilver(q)` `anodizedTitanium(q)` `rustyIron(q)` `carPaint(q,颜色)`；通用：`metal(反射色,粗糙度)`，反射色有 `GOLD SILVER COPPER ALUMINIUM IRON TITANIUM CHROME BRASS`；`worn(m,q)` 加指纹和擦痕 |
| 金属（二） | `roseGold(q)` `goldLeaf(q)` `bronzePatina(q)` `damascus(q)` `galvanized(q)` `liquidMetal(q)` |
| 宝石、石材 | `obsidian(q)` `amber(q)` `opal(q)` `turquoise(q)` `lapis(q)` `agate(q)` `terrazzo(q)` `sandstone(q)` |
| 陶瓷、漆 | `blueWhite(q)`（只适合球形和罐形，花纹按经纬画） `lacquer(q,颜色)` |
| 塑料、新材料 | `acrylic(颜色)` `silicone(颜色)` `gummy(颜色)` `holographic(q,n)` `glitter(q,颜色)` `velvetPaint(颜色)` 哑光肤感 |
| 木、纸、食物、植物 | `oak(q)` `cork(q)` `paper(q)` `chocolate(q)` `orangePeel(q)` `moss(q)` |
| 地面、墙面 | `sand(q)` `wetAsphalt(q,湿度)` `brick(uv)` `woodFloor(uv)` `tiles(uv,颜色,边长)`，uv 用 `planar(q,n)` |
| 玻璃、晶体 | `glass()` `tintedGlass(吸收)` `frostedGlass()` `crystal()` `diamond()` `ice(q)` `soapBubble(q)` |
| 液体 | `water()` `honey()` `redWine()` `milk()` |
| 透光实体 | `jade(q)` `wax()` `marble(q)` `skin(q)` `porcelain(q)` `pearl(q)` `snow(q)`；通用：`translucent(吸收,散射,粗糙度)` |
| 不透明 | `plastic(颜色,粗糙度)` `rubber(q)` `celadon(q)` `terracotta(q)` `concrete(q)` `granite(q)` `wood(q)` `leather(q)` |
| 织物、纤维 | `velvet(q,颜色)` `fabric(uv,经线色,纬线色,密度)` `carbonFiber(uv,n)` `silk(q,n,颜色)` `denim(uv)` `knit(uv,颜色)`；uv 用 `ballUV(q)`（球）或 `planar(q,n)`（平面、方块） |
| 发光 | `lava(q)` `ember(q)` `neon(颜色)` `screenGlow(uv,色1,色2)`；任何材质都可以设 `m.emit`。要照亮周围，在同一位置再加一盏同色的灯 |

## 材质为什么像：六条规律

写新材质时，先想清楚这种东西的光是怎么走的，再调颜色。

1. **金属和非金属是两类东西**。金属没有漫反射，颜色就是反射光的颜色。非金属的反射永远是白色的，只有约 4%，颜色来自内部。把金属写成「黄色加高光」一定假。
2. **越斜着看，反射越强**（菲涅尔）。所有材质边缘都比中间亮，库里自动处理。
3. **粗糙度决定高光的形状**：镜面是清晰的灯箱倒影，粗糙后变成一团柔光。它比颜色更能说明「这是什么」。
4. **光会钻进去再出来**（次表面散射）。皮肤、玉、蜡、牛奶、大理石都是这样。写成普通不透明材质就像塑料。`scatter` 越大越像石头，越小越像果冻；`absorb` 决定颜色，吸收红光少就偏红。
5. **厚度产生颜色**。液体和有色玻璃薄处浅、厚处深，靠 `absorb` 按路程计算，不是直接染色。
6. **没有完美的表面**。指纹、磨损、细微起伏、颜色不匀。粗糙度的变化比颜色的变化更自然，幅度要小。

## 自己写新材质

从最接近的预设开始改，或从 `base()` 写起。每次只改一项，在 `materials.html` 的 `LIST` 里加一行，用 `--draft --stills 1` 看。

```glsl
// 例：旧黄铜门把手 —— 磨亮的地方是金属，凹处有暗色氧化层
float hKnob(vec3 p){ return .02*fbm(p*4.); }
Mat oldBrass(vec3 p){
  Mat m=metal(BRASS,.12);
  float k=smoothstep(.45,.65,fbm(p*3.));     // 0 磨亮，1 氧化
  m.col=mix(BRASS,vec3(.16,.10,.05),k);
  m.rough=mix(.12,.5,k);
  m.bump=GRAD(hKnob,p,.01);
  return m; }
```

顺序：① 金属 / 不透明 / 透光，三选一 → ② 粗糙度 → ③ 基础颜色 → ④ 大块变化（`fbm` 低频）→ ⑤ 细节凹凸（`GRAD`）→ ⑥ 特殊效果（拉丝、薄膜、绒光）。前两步不对，后面怎么加细节都没用。

花纹工具：`noise` 平滑随机，`fbm` 云雾状，`cells` 细胞状（`y-x` 是裂缝和皮纹，`x` 是凹坑，`z` 是每块的随机数），`fract(距离)` 是年轮和条纹。先用 `fbm` 把坐标扭一下再取花纹，就不会显得规则。

## 常用数值

| 折射率 | | 金属反射色 | |
|---|---|---|---|
| 水、冰 | 1.33、1.31 | 金 | (1.0, .66, .25) |
| 皮肤 | 1.40 | 银 | (.97, .96, .91) |
| 玻璃、塑料、清漆 | 1.50 | 铜 | (.95, .60, .47) |
| 水晶玻璃 | 1.65 | 铝 | (.91, .92, .92) |
| 钻石 | 2.42 | 铁 | (.56, .57, .58) |

| 粗糙度 | 像什么 |
|---|---|
| 0–0.03 | 镜子、釉面、新车漆 |
| 0.08–0.2 | 抛光金属、清漆木头、塑料外壳 |
| 0.25–0.4 | 拉丝金属、皮革、磨砂玻璃 |
| 0.5–0.8 | 橡胶、水泥、陶土 |

漫反射颜色：煤炭约 .03，深色木头 .05–.2，水泥 .3，白纸 .8。任何通道都不要超过 .85。

## 每种材质要配什么光

| 材质 | 光 |
|---|---|
| 金属 | 大块柔光箱加暗处对比，它拍的就是环境的倒影 |
| 玻璃、液体 | 背后有亮的渐变，边缘才出得来；液体从后面打光才通透 |
| 玉、蜡、皮肤 | 侧后方强光，让光从薄处透出来 |
| 皮革、木头、水泥、织物 | 低角度侧光，凹凸才看得见；正面光会把细节拍平 |
| 丝绒 | 侧后方光，边缘的绒光才亮 |
| 珍珠、肥皂泡、阳极氧化 | 大面积柔光，彩色才连续 |

## 常见问题

- **编译报错 ternary operator is not allowed**：不能用 `条件 ? 材质A : 材质B`，改用 `if`。两种材质混合用 `if(rnd()<k) return 材质A; return 材质B;`，k 是混合比例。
- **透光材质噪点多、慢**：光要在里面拐很多次弯。灯做大、用 `spp` 100 以上，或者让它在画面里小一点。`scatter` 越大越慢。
- **钻石不闪**：闪光来自切面。球形的钻石只是个玻璃球，形状要用多个平面切出来：`max` 若干个 `dot(p,方向)-距离`。
- **表面有闪烁的亮点**：凹凸太细、太强。减小 `bump`，或把花纹频率降低；远景里不要用细纹理。
- **纹理在球的两极挤成一团**：`ballUV` 的固有问题，把极点转到看不见的方向，或用三维花纹的材质。
- **金属发黑、发灰**：缺少可反射的东西，去调灯和环境，不要调颜色。
- **皮肤**：单靠材质不够像，形状和毛孔、绒毛、眼睛的水光更要紧，做法见 `hard.md`「人」。
- **布料**：材质只管表面织纹，褶皱和飘动要做在形状里，见 `hard.md`「布料」。
