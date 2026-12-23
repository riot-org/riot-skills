#!/usr/bin/env bash
# 新建一个视频工程：把模板、动画库、配乐示例复制到指定目录。
# 用法：bash new.sh <目录>        例如 bash new.sh video
#       bash new.sh <目录> --3d   3D 写实画面的工程（见 references/3d.md）
set -euo pipefail
DIR="${1:?用法：bash new.sh <目录>}"
SKILL="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$DIR"
if [ "${2:-}" = "--3d" ]; then
  for f in rt.js materials.js lights.js world.js scene3d.html landscape.html materials.html lighting.html world.html splash.html; do
    if [ -e "$DIR/$f" ]; then echo "已存在，跳过：$DIR/$f"; else cp "$SKILL/assets/3d/$f" "$DIR/$f"; echo "创建：$DIR/$f"; fi
  done
  echo
  echo "下一步：近景、产品改 scene3d.html，户外风景改 landscape.html，然后看草稿静帧："
  echo "  node \"$SKILL/scripts/render.cjs\" \"$DIR/scene3d.html\" --draft --stills 0.5,3,5.5"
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
