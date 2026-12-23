#!/usr/bin/env bash
# 新建一个工程：把模板、动画库、配乐示例复制到指定目录。
# 用法：bash new.sh <目录>           视频工程，例如 bash new.sh video
#       bash new.sh <目录> --image   图片工程：海报、封面、卡片（见 references/image.md）
#       bash new.sh <目录> --image --style riso   从风格库的一种风格开始（见 references/styles.md）
#       bash new.sh <目录> --audio   音频工程：配乐、短音乐（见 references/audio.md）
#       bash new.sh <目录> --3d   3D 写实画面的工程（见 references/3d.md）
#       bash new.sh <目录> --action   人物动作、对打的工程（见 references/action.md）
set -euo pipefail
DIR="${1:?用法：bash new.sh <目录>}"
SKILL="$(cd "$(dirname "$0")/.." && pwd)"
case "${2:-}" in ""|--image|--audio|--3d|--action) ;; *) echo "不认识的选项：$2（可用 --image、--audio、--3d、--action）"; exit 1 ;; esac
mkdir -p "$DIR"
put() { if [ -e "$DIR/$2" ]; then echo "已存在，跳过：$DIR/$2"; else cp "$SKILL/assets/$1" "$DIR/$2"; echo "创建：$DIR/$2"; fi; }
case "${2:-}" in
  --image)
    SRC=image.html
    if [ "${3:-}" = "--style" ]; then
      SRC="styles/${4:-}.html"
      if [ -z "${4:-}" ] || [ ! -f "$SKILL/assets/$SRC" ]; then echo "没有这种风格：${4:-（没写）}。可选：$(cd "$SKILL/assets/styles" && ls | sed 's/\.html$//' | tr '\n' ' ')"; rmdir "$DIR" 2>/dev/null || true; exit 1; fi
    fi
    put "$SRC" image.html
    echo; echo "下一步：改 image.html 里的画板，然后检查、导出："
    echo "  node \"$SKILL/scripts/image.cjs\" \"$DIR/image.html\" --check"
    exit 0 ;;
  --audio)
    put cues.bgm.json bgm.json; put cues.jingle.json jingle.json; put sound.json sound.json
    echo; echo "下一步：改 cue 文件，然后生成："
    echo "  node \"$SKILL/scripts/music.cjs\" \"$DIR/bgm.json\" \"$DIR/bgm.wav\""
    echo "  node \"$SKILL/scripts/sfx.cjs\" mix \"$DIR/sound.json\" \"$DIR/sound.wav\""
    exit 0 ;;
esac
if [ "${2:-}" = "--3d" ]; then
  for f in rt.js materials.js lights.js world.js places.js scene3d.html landscape.html place.html materials.html lighting.html world.html places.html splash.html; do
    if [ -e "$DIR/$f" ]; then echo "已存在，跳过：$DIR/$f"; else cp "$SKILL/assets/3d/$f" "$DIR/$f"; echo "创建：$DIR/$f"; fi
  done
  echo
  echo "下一步：近景、产品改 scene3d.html，户外风景改 landscape.html，城市、街道、河流、瀑布、动物改 place.html，然后看草稿静帧："
  echo "  node \"$SKILL/scripts/render.cjs\" \"$DIR/scene3d.html\" --draft --stills 0.5,3,5.5"
  exit 0
fi
if [ "${2:-}" = "--action" ]; then
  for f in three.min.js rig.js motions.js actor.js stage.js action.js duel.html solo.html motions.html; do
    if [ -e "$DIR/$f" ]; then echo "已存在，跳过：$DIR/$f"; else cp "$SKILL/assets/action/$f" "$DIR/$f"; echo "创建：$DIR/$f"; fi
  done
  echo
  echo "下一步：对打改 duel.html，单人改 solo.html，然后看草稿静帧："
  echo "  node \"$SKILL/scripts/render.cjs\" \"$DIR/duel.html\" --draft --stills 0.4,2.4,6.4"
  exit 0
fi
for f in template.html motion.js cues.template.json cues.promo.json cues.calm.json; do
  dest="$DIR/$f"
  [ "$f" = template.html ] && dest="$DIR/video.html"
  [ "$f" = cues.template.json ] && dest="$DIR/cues.json"
  if [ -e "$dest" ]; then echo "已存在，跳过：$dest"; else cp "$SKILL/assets/$f" "$dest"; echo "创建：$dest"; fi
done
echo
echo "下一步："
echo "  1. 浏览器打开 \"$DIR/video.html\" 预览（空格暂停，←→ 跳转）"
echo "  2. 按分镜表改 video.html 里的场景 HTML 和 M.timeline"
echo "  3. node \"$SKILL/scripts/render.cjs\" \"$DIR/video.html\" --check   检查转场"
