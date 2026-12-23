#!/usr/bin/env bash
# 用合成数据跑通整条流水线：造数 → 大盘分析 → 个股分析与排序 → 仓位测算 → 报告
# 用来自检脚本是否正常；合成数据不代表任何真实证券。
set -euo pipefail
cd "$(dirname "$0")"
S=../scripts
PY=${PYTHON:-python3}

$PY make_sample_data.py
$PY $S/analyze.py market --dir data/market > /dev/null
$PY $S/analyze.py stocks --market data/market data/DEMO01 data/DEMO02 data/DEMO03 data/DEMO04 data/DEMO05
echo
$PY $S/position_size.py --equity 1000000 --entry 30 --atr 1.1 --atr-mult 2.5 --code 300001.SZ --avg-amount 9e8 --industry-weight 0.10 > data/sizing.md
$PY $S/analyze.py report --market data/market data/DEMO01 data/DEMO02 data/DEMO03 data/DEMO04 data/DEMO05 \
  --out out/report --title "A 股研究报告（演示，合成数据）" > /dev/null
$PY $S/render_report.py out/report/report.json --out-dir out/report

# 可选：导出 PNG，转发到别处时才用（需要 Chrome/Chromium、rsvg-convert 或 cairosvg）
if [[ "${1:-}" == "--png" ]]; then
  $PY $S/export_image.py out/report/charts --out-dir out/report/png
fi
