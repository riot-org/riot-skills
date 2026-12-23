# 声音：单独做音频、给视频配声音

## 目录
- 单独做音频（背景音乐、短音乐、音效、播客、剪辑）
- 声音的优先级
- 用户自带音乐
- 合成配乐（music.cjs）
- 卡点
- 旁白
- 字幕
- 响度标准
- 不靠耳朵的检查

## 单独做音频

没有画面时走这里。交付给用户听时用 `![](路径.wav)` 内嵌；**你听不到，所以音乐至少给 2 版**，并说明只测过响度和时长。

### 背景音乐、短音乐

```bash
bash "${SKILL_DIR}/scripts/new.sh" audio --audio      # 得到 bgm.json（约 1 分钟）和 jingle.json（6 秒）
node "${SKILL_DIR}/scripts/music.cjs" audio/bgm.json audio/a.wav
node "${SKILL_DIR}/scripts/music.cjs" audio/bgm.json audio/b.wav --genre warm --seed 5
```

先问用途和情绪，按下文「先选曲风」的表定 `genre`。没有画面要对，所以：
- `bar` 按想要的速度定（BPM = 240 / bar），`anchor` 写 0，`duration` 和每段长度都取 `bar` 的整数倍，段落按 4 或 8 小节分。
- 结构：1 分钟以内 `intro → groove → drop → outro`；2–3 分钟重复一遍主体，中间用 `calm` 或 `break` 隔开，第二遍 `drop` 更长。同一段不要超过 16 小节。
- 片头、播客开场 3–8 秒：先起势，名字出现的时刻落在长和弦上，照 `jingle.json` 改。

**无缝循环**（游戏、直播间、等待音）：从主体里截整数个和弦循环，把结尾和开头叠化。例：`bgm.json` 里 9.6–28.8 秒正好 8 小节：

```bash
A=9.6; B=28.8; X=0.08
ffmpeg -v error -y -i bgm.wav -filter_complex "[0]atrim=$(echo "$A+$X"|bc):$(echo "$B+$X"|bc),asetpts=PTS-STARTPTS[a];[0]atrim=$A:$(echo "$A+$X"|bc),asetpts=PTS-STARTPTS[b];[a][b]acrossfade=d=${X}:c1=tri:c2=tri" loop.wav
ffmpeg -v error -y -stream_loop 2 -i loop.wav -c copy loop-x3.wav      # 连放 3 遍给用户听接缝
```

循环用 WAV 或 OGG，MP3 首尾会带一小段空白。

### 音效

见 `references/sfx.md`：280 多个内置音效（`sfx.cjs find 门` 用中文搜）、按时间排音效、自己造、去网站找、录音入库。

### 播客、有声内容

1. 人声：用户录音，或用 `moss-tts` 技能逐句合成。
2. 清理录音：`-af "highpass=f=80,afftdn=nf=-25,acompressor=threshold=-20dB:ratio=3:attack=10:release=120"`；去长停顿加 `silenceremove=stop_periods=-1:stop_duration=0.7:stop_threshold=-38dB`。噪音大时降噪别太狠，人声会发闷。
3. 拼接：开场短音乐 → 人声（音乐压到人声下 15–18 dB 再淡出）→ 段落间 1 秒过门 → 结尾音乐。配方见 ffmpeg-recipes 的「音频」。
4. 响度：播客 -16 LUFS，真峰值 ≤ -1 dBTP。

### 剪辑与导出

```bash
ffmpeg -i in.wav -ss 12.5 -to 48 -af "afade=in:d=0.02,afade=out:st=35.2:d=0.3" cut.wav   # 剪一段，首尾淡化防爆音
ffmpeg -i in.wav -c:a libmp3lame -b:a 192k out.mp3                                        # MP3
ffmpeg -i in.wav -c:a aac -b:a 192k out.m4a                                               # M4A，手机铃声、公众号
```

原文件不覆盖。减弱人声、修音见 `hard.md`「声音」。

## 声音的优先级

有旁白时：**旁白 > 音效 > 音乐**。音乐在旁白下压低 10–15 dB（ducking）。
没旁白时：音乐承担情绪和节奏，重音对准画面的关键时刻。
平台默认静音时（竖屏短视频）：声音是加分项，信息不能只靠声音。

## 用户自带音乐

- 找节拍：问用户 BPM，或者看波形找鼓点（`showwavespic`，见下文），或用 `ebur128` / `astats` 按时间看能量峰值。
- 画面迁就音乐：把镜头切换放在小节或拍子上，高潮镜头对齐副歌，结尾对齐乐句结束。
- 音乐比视频长：在乐句结尾处剪，最后 1.5–3 秒淡出；不要在一个音的中间截断。

## 合成配乐（music.cjs）

```bash
node "${SKILL_DIR}/scripts/music.cjs" cues.json music.wav
```

纯代码合成，结果可复现，没有版权问题。它会自己作曲（旋律、和声、鼓、过门）并混音到 -14 LUFS，一首只要几秒。

### 先选曲风，再给用户挑

| `genre` | 乐器 | 适合 | 小节长度 | 和弦建议 |
|---|---|---|---|---|
| `tech` | 合成器、电子鼓、厚贝斯，随底鼓起伏 | 科技产品、App、发布会 | 1.9–2.5s（96–126 BPM） | `Am F C G`、`F G Am C` |
| `uplift` | 钢琴、闷音吉他、弦乐、钟琴、拍手 | 企业介绍、成果展示、积极向上 | 1.9–2.4s | `C G Am F`、`F C G Am` |
| `warm` | 毛毡钢琴、弦乐、原声贝斯，鼓很轻 | 回顾、感谢、品牌故事、公益 | 2.8–3.6s（67–86 BPM） | `C G Am F`、`F C/E Dm C` |
| `acoustic` | 木吉他分解与扫弦、马林巴、拍手 | 生活方式、美食、旅行、亲子 | 2.1–2.6s | `G D Em C`、`C Am F G` |
| `cinematic` | 弦乐跳弓、太鼓、铜管、钢琴 | 大片感、开场、3D 产品特写 | 2.4–3.4s | `Am F C G`、`Dm Bb F C` |
| `lofi` | 电钢琴、摇摆鼓、原声贝斯、黑胶底噪 | 教程、学习、日常、竖屏口播垫乐 | 2.8–3.3s（73–86 BPM） | `Dm7 G7 Cmaj7 Am7`、`Fmaj7 Em7 Am7 C` |

**你听不到声音，所以不要只交一版。** 选 2 种合适的曲风（或同一曲风换 2–3 个 `seed`，换一个数字就是另一条旋律），各生成一版给用户试听，选定再混进视频：

```bash
node "${SKILL_DIR}/scripts/music.cjs" cues.json a.wav --genre uplift
node "${SKILL_DIR}/scripts/music.cjs" cues.json b.wav --genre warm --seed 3
```

**有旁白时加 `--voiceover`**（或在 cues 里写 `"voiceover": true`）：去掉主旋律、压低中频乐器，人声才听得清。

用户说不好听时，问清是哪一种，再对症改：

| 用户说 | 改什么 |
|---|---|
| 旋律不好听、太跳 | 换 `seed`；还不行就 `--voiceover` 去掉旋律，只留伴奏 |
| 太土、像手机铃声 | 换 `genre`；和弦换成带 7 或 9 的（`Am7 Fmaj7 Cadd9 G6`） |
| 太吵、太满 | `drop` 改成 `groove`，或缩短 `drop` |
| 太平、没感觉 | 高潮前加一段 `break`，加 `riser`；段落至少有一次明显的起落 |
| 太急、太慢 | 改 `bar`，画面的切换间隔要一起改 |

cue 文件字段：

| 字段 | 说明 |
|---|---|
| `duration` | 总时长（秒） |
| `genre` | 曲风，见上表，默认 `tech` |
| `seed` | 换数字 = 换旋律，默认 1 |
| `voiceover` | `true` = 有旁白，去掉主旋律 |
| `lufs` | 整体响度，默认 -14 |
| `bar` | 一小节的长度（秒），BPM = 240 / bar |
| `anchor` | 某个强拍的时刻，用来对齐网格 |
| `progression` | 和弦循环，按小节轮换，如 `["Am","F","C","G"]`。支持 `m 7 maj7 m7 9 maj9 m9 sus2 sus4 add9 6 dim` 和转位 `C/E`。**同一首里的和弦要属于同一个调**，用上表的建议最稳。4 个和弦一循环最好，旋律按 4 小节一句写 |
| `endChord` | 结尾停留的和弦 |
| `sections` | `[{from,to,style}]`，style 见下表 |
| `hits` | `[{t,type,gain}]`：`impact` 低频冲击、`crash` 镲（前面自带倒放镲）、`click` 点击、`chime` 提示音；`{type:"riser",from,to}` 渐强。音高会自动跟着和弦走 |

段落（乐器随曲风变，强弱关系不变）：

| style | 内容 | 适合 |
|---|---|---|
| `intro` | 只有一两件乐器，基本没有鼓 | 开场、Logo |
| `groove` | 鼓和贝斯进来；3 小节以上时后半段加乐器和旋律 | 铺垫、介绍 |
| `break` | 抽掉大部分乐器，多数曲风最后一小节滚奏渐强 | 金句、转折前的蓄力 |
| `drop` | 全编制，旋律加厚 | 高潮、功能轮播、快剪 |
| `calm` | 收回来，轻而亲近 | 讲道理、信任、温情 |
| `outro` | 先收，再落到一个长和弦自然消失 | 结尾 |

好听的配乐靠**对比**：`drop` 只留给最重要的一段，不超过全片 40%。`outro` 留 2 小节以上，结尾和弦才散得完。温情的片子不用 `drop`。

示例：`assets/cues.promo.json`（48 秒产品宣传，有冲劲）、`assets/cues.calm.json`（30 秒温暖回顾）。`new.sh` 会把它们复制进工程。

### 从画面时间轴写 cues（一步步来）

1. `node render.cjs video.html --timeline`，得到每个场景的分界点和每个转场的时刻。
2. `duration` = 总时长；`bar` = 时间轴里的 `opts.bar`；`anchor` = 任意一个分界点（比如最规律那段的第一个场景）。
3. `sections`：按场景的分界点切段。开场场景 → `intro`；铺垫 → `groove`；金句前的一个场景 → `break`；功能轮播、快剪 → `drop`；讲信任、温情的 → `calm`；最后一个场景 → `outro`。相邻段首尾时间必须相接。
4. `hits`：
   - 每个 `flash` 转场的分界点 → `impact`（gain 1）；
   - 开场大字（`slam`）的入场时刻 → `impact`（gain 0.7）；
   - 进入 `drop` 段的分界点 → `crash`，前一小节放 `riser`；
   - 光标点击时刻 → `click`；操作成功 → `chime`；
   - 结尾 Logo 入场时刻 → `impact`（0.85）+ `crash`（0.6）。
5. 生成后画波形图，确认尖峰和这些时刻对得上。

`music.cjs` 里没有的音色（哼唱、小提琴独奏、萨克斯、失真吉他），按 `hard.md`「声音」合成，先做 5 秒给用户听；用户有现成的音乐文件时，直接用更快。

## 卡点

- **选小节长度**：画面里最常见的切换间隔 = 一小节（或半小节）。例如功能轮播 2.45 秒一项 → bar = 2.45（≈98 BPM），每次切换都在强拍上。
- **anchor**：设成那段轮播开始的时刻。
- **网格外的重音**：大字砸下、闪屏、Logo 落定、点击，不在网格上也没关系，用 `hits` 单独打。
- **蓄力和释放**：重要镜头前一小节放 `riser`，或用 `break` 抽掉鼓，镜头出现时 `crash` / `impact` 加鼓回来。
- **反过来也行**：先定音乐，再按小节时间调画面的时间轴。

## 旁白

- 先写稿，按 4–5 字/秒（中文）或 2.5 词/秒（英文）估时长，再定画面。
- 有真人录音最好。其次是装好的语音合成技能（技能列表里有 TTS / 配音类的，比如 moss-tts）：音色和语速远好于系统自带的，按那个技能的说明合成。它要的 API key 用 `RequestEnv` 向用户要，**不要让用户把 key 贴进对话**，也不要写进脚本或文件。
- 都没有时，用 macOS TTS 做占位（音质一般，要告诉用户）：
  ```bash
  say -v "Tingting" -r 200 -o vo.aiff "第一句旁白。"     # 中文；用 say -v '?' | grep zh_ 查可用音色
  say -v "Samantha" -o vo.aiff "English narration."
  ```
- 一句一个文件，记下每句时长（`ffprobe`），在时间轴上排好位置，再用 `adelay` + `amix` 拼起来（见 ffmpeg-recipes）。字幕的起止直接用这份时长算（每句开始 -0.1s、结束 +0.2s），别凭感觉估。
- 换音色、换语速要先给用户试听：同一句合成两三个版本，用 `![](路径)` 放进回复（Riot 会内嵌播放器），让用户选定再整段合成。
- 旁白和音乐混音时用侧链压缩，让音乐自动给旁白让路。

## 字幕

- 有旁白就一定加字幕；竖屏平台没旁白也要有画面文字。
- **一句旁白一条字幕，放得下就一行。** 1920 宽、40px 字号时一行能放约 24 个汉字（模板 `#captions span` 的 `max-width: 24em`）；竖屏 1080 宽约 18 个。
- **文本里不要手写 `<br>`。** 换行交给 CSS：模板的 `text-wrap: balance` 会在需要时自动折成长短均匀的两行。手写断行会把本来一行放得下的句子硬拆成两行，改了字号、比例后断点也不对了。
- 一句长到两行还放不下，就拆成两条字幕（按意群断开，各自对齐各自那半句旁白），而不是挤成三行。
- 两种做法：
  - **画进 HTML**：`M.captions(box, t, list)`，时间用 `tl.at("s-xxx") + 秒数` 写，场景时长改了也不会错位。推荐。
  - **SRT 烧录或封装**：配方见 ffmpeg-recipes；封装（软字幕）可以让用户在播放器里关掉。
- 字幕时间跟旁白对齐，提前 0.1s 出现，延后 0.2s 消失。

## 响度标准

| 用途 | 目标 |
|---|---|
| 网络视频、社交平台 | 整体 -14 LUFS，真峰值 ≤ -1 dBTP |
| 带旁白的讲解 | -16 LUFS，旁白清晰，音乐比旁白低 10–15 dB |
| 广播电视 | -23 LUFS（EBU R128） |

统一响度用 `loudnorm`（配方见 ffmpeg-recipes），推荐两遍法，更准。

## 不靠耳朵的检查

你听不到声音，所以用测量代替，并且交付时如实告诉用户「数据正常，但听感需要你确认」。

```bash
# music.cjs 生成时已经打印整体和各段响度；这里查成片或用户给的音乐
# 整体响度（LUFS）和真峰值
ffmpeg -i music.wav -af ebur128=peak=true -f null - 2>&1 | tail -12
# 分段响度：开场、结尾应明显轻于主体
ffmpeg -ss 18 -to 38 -i music.wav -af volumedetect -f null /dev/null
# 倍频程频谱（注意 width_type=o，默认是 Q 值）：从 60Hz 往上每倍频程降 3–5 dB 算均衡
for f in 60 125 250 500 1000 2000 4000 8000; do
  ffmpeg -i music.wav -af "bandpass=f=$f:width_type=o:w=1,volumedetect" -f null /dev/null 2>&1 | grep mean_volume
done
# 波形图：看重音位置和段落起伏是否和画面对得上
ffmpeg -i music.wav -lavfi "showwavespic=s=1600x300:colors=#c83e29" -frames:v 1 wave.png
```

要查的问题：
- 有没有削波（峰值贴着 0 dB）；
- 段落之间有没有起伏（全程同一个响度会很累）；
- 低频是不是太重（60Hz 比 1kHz 高 12 dB 以上就偏闷）；
- 重音的时间点是不是落在画面关键帧上（把波形图和时间码对照着看）。
