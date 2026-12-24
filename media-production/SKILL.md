---
name: media-production
description: 做图片、音频、视频时用。用户说「做张图」「设计个封面」「做个海报」「来段音乐」「配个音效」「做个视频」「剪一下」「弄成动图」都算，在别的任务里顺带要一张图也算。图片：海报、封面、卡片、长图、信息图、数据图、徽标、3D 产品图和风景图，裁剪、转格式、批量出图。音频：背景音乐、音效、剪辑、降噪、混音。视频：宣传片、演示教程、数据动画、竖屏短视频、照片回顾、片头、文字动画、3D 画面、动画短片、GIF，拼接、加字幕配乐、改比例、压缩。文字转语音用 moss-tts。
---

# 音视频图片制作

用代码做图片、音频和视频。三者共用一套引擎：画面是网页，浏览器截一帧就是图片，逐帧截下来就是视频；音乐和音效由脚本合成。

## 先分清要交付什么

| 用户要的 | 走哪条路 | 先读 |
|---|---|---|
| **图片**：海报、封面、卡片、信息图、徽标、处理照片 | `new.sh <目录> --image` → `image.cjs` | `references/image.md`，照它的流程做，**不走视频流程** |
| **音频**：背景音乐、片头音乐、音效、播客、剪音频 | `new.sh <目录> --audio` → `music.cjs`、`sfx.cjs`，或 ffmpeg | `references/audio.md` 的「单独做音频」；音效读 `references/sfx.md`，**不走视频流程** |
| **视频**：从零制作，含 3D 写实、人物动作 | `new.sh <目录>` → `render.cjs` | `references/video.md`，照它的 8 步做，**不要跳步** |
| **剪已有的视频** | 直接用 ffmpeg | `references/ffmpeg-recipes.md` |
| **一整套**：比如视频 + 封面 + 配乐 | 先定统一的颜色、字体、主标题，再先做主件；封面单独排版，不要直接截视频的一帧 | 各自对应的文档 |

说不清要哪种时，按用途推断：发朋友圈、小红书的一句话多半是图片，「有点动感」「能播放」才是视频。推断不出再问一句。

三条路都遵守：
- **事实只来自用户给的素材**，不编数字、日期、功能、人名。
- **先选方向再动手**：看 `references/styles1.jpg`、`styles2.jpg` 选风格，看 `contrast1.jpg`–`contrast3.jpg` 避开反面教材；做完按 `references/taste.md` 评审，不过关就返工。不选方向就开工，出来的多半是紫蓝渐变加圆角卡片。只做音频时跳过。
- **用户说过的喜好优先**：项目目录里有 `偏好.md` 就先读。
- **先给用户看小样再做全套**：图片 2 个方向，音乐 2 个版本，视频先看分镜或定稿画面。
- **自己先检查再交付**：图片和画面用 Read 打开看；声音你听不到，只能测数据，要如实说。
- **先动手，不要先说做不了**：软件能画的，代码就能算，差别只在复杂度。库里没有的，按 `references/hard.md` 拆开做；做出一版、看过图，再告诉用户现在像到什么程度、下一步怎么更像。不要没试就让用户换工具，也不要把风格化的结果说成照片级。
- 第一次用先运行 `bash "${SKILL_DIR}/scripts/setup.sh"`。
- **出图、渲染一律走 `image.cjs`、`render.cjs`**：它们自己开 Riot 内置浏览器（独立的临时数据，不影响用户正在看的页面），没有或放不了 H.264 才退回系统 Chrome。不要自己去启动 Chrome，也不用为了截图先起预览服务。要指定时设 `MEDIA_BROWSER=riot` 或 `chrome`。

## 文件

| 文件 | 是什么 | 什么时候读 |
|---|---|---|
| `references/video.md` | **视频流程**：原理、选路线、分镜、定稿画面、写场景、检查、声音、交付。视频专用的模板和手册也列在里面 | 从零做视频时**必读** |
| `scripts/setup.sh` | 安装依赖到 `~/.cache/video-production` | 第一次用时运行 |
| `scripts/new.sh <目录>` | 新建工程；`--image` 图片，`--audio` 音频，`--3d`、`--action` 见下；不加选项是视频工程：`video.html`（模板）、`motion.js`、`cues.json`（和模板对应的配乐编排）、两份风格示例 | 开工时 |
| `scripts/render.cjs` | 渲染：`--check` 转场对照图、`--stills` 静帧、`--timeline` 时间表、默认出 MP4 | 做视频时 |
| `scripts/music.cjs` | 按配置作曲并合成配乐：6 种曲风（科技、企业、温暖、木吉他、大片、lofi），可换旋律、可给旁白让位 | 需要配乐时 |
| `scripts/image.cjs` | 把网页画板导出成 PNG / JPG / WebP / PDF，自动查溢出、字太小、图没加载；也能导出 3D 页面的一帧 | 做图片时 |
| `references/styles.md`、`styles1.jpg`、`styles2.jpg`、`assets/styles/` | 24 种风格：样图、配方（颜色、字体、构图、动法、配乐、禁忌）和模板 | 图片、视频定风格时**必读** |
| `references/taste.md`、`contrast1.jpg`–`contrast3.jpg` | 24 组好坏对照、评审打分、记录用户偏好 | 动手前看图，做完**必须**评审 |
| `references/image.md`、`assets/image.html` | 图片手册（尺寸、排版、处理现成图片）和 5 种画板模板 | 做图片、视频封面时**必读** |
| `scripts/sfx.cjs`、`scripts/sfx/` | 280 多个内置音效，中文搜索；按时刻混成一轨；加载自造音效；把找来的录音整理入库 | 做音效，或视频要点缀声时 |
| `references/sfx.md` | 音效手册：怎么挑、怎么排、库里没有时怎么造、去哪找、怎么录 | 用到音效时**必读** |
| `references/checklist.md` | 逐项检查清单 | 做视频时**必读** |
| `references/audio.md` | 单独做音频；视频的配乐、卡点、旁白、字幕、响度 | 做音频、给视频配声音时 |
| `references/3d.md` | 写实 3D：光线追踪引擎、打光、材质、慢镜头、噪点与耗时 | 走 3D 路线时**必读** |
| `references/materials.md`、`materials.jpg`、`materials2.jpg` | 72 种物理材质的色板、用法和自定义方法 | 做 3D 近景、产品时**必读** |
| `references/lighting.md`、`lighting.jpg` | 12 套布光的色板、光影叙事、聚光、窗光、光束 | 做 3D 近景、产品时**必读** |
| `references/world.md`、`world.jpg` | 天空、云、星空、极光、8 种地形、海、雾、雨雪 | 做户外风景，或把产品放到户外时**必读** |
| `references/places.md`、`places.jpg` | 实景：城市、街道、古塔、公路、河流、瀑布、卷浪、龙卷风、近景大树、奔马、飞鸟，以及怎么自己写新场景 | 画面里有建筑、道路、流水、树、动物时**必读** |
| `references/hard.md` | **复杂的东西怎么拆**：真人、动物、布料、流体、烟火、演唱、抠图等，每样给出做法 | 库里没有现成的时**必读**，不要直接说做不了 |
| `references/raytracing.md` | 光线追踪原理、降噪、提速、自定义形状、排错 | 要写库里没有的效果或画面出错时 |
| `assets/3d/` | `rt.js` 引擎，`materials.js`、`lights.js`、`world.js`、`places.js` 四个库，`scene3d.html`（近景）、`landscape.html`（大场景）、`place.html`（实景）起步模板，四个色板页面，`splash.html` 玻璃球落水示例 | 走 3D 路线时 |
| `references/action.md`、`motions.jpg` | 人物动作与对打：82 段动作总览、编排、打击感、镜头、造型、检查 | 画面里有人物动作时**必读** |
| `assets/action/` | 人物动作引擎、动作库，`duel.html`（双人对打）和 `solo.html`（单人）起步模板，`motions.html` 动作总览页 | 走人物动作路线时 |
| `scripts/action-sfx.cjs` | 按画面里的交锋、挥击、脚步自动生成对齐的音效 | 走人物动作路线时 |
| `references/ffmpeg-recipes.md` | 剪辑已有素材、转码、各平台导出参数 | 需要时 |
| `references/pitfalls.md` | 踩过的坑 | 出现奇怪现象时 |

## 命令里的路径

本 skill 的目录是 `${SKILL_DIR}`。`references/` 里的手册用 Read 打开时，命令里的 `SKILL_DIR` 变量不会自动替换，运行前把它换成上面这个绝对路径。路径里可能有空格，命令里的引号不要去掉。
