# 图表选型与渲染

常用的图不需要单独画：`analyze.py market|stock|stocks` 加 `--charts` 会把图出到各目录的 `analysis/charts/`（SVG，在回答里用 `![说明](绝对路径)` 直接显示），`render_report.py` 会把图嵌进报告。要单独重画或换主题时用 `scripts/render_svg.py`，底层是 `scripts/viz/` 零依赖 SVG 库。

## 先问“这张图回答什么问题”

| 想说明的问题 | 用这张图 | `--charts` 输出 | `render_svg.py` 子命令 |
| --- | --- | --- | --- |
| 现在是什么市场、持续多久了、能不能开新仓？ | 市场状态卡（含近 120 日状态条） | `market/analysis/charts/regime.svg` | `regime regime.json` |
| 广度在扩散还是收缩？ | 板块广度与基准走势 | 报告里自动生成 | `breadth regime.json` |
| 资金在哪些板块、主线是谁、谁在退潮？ | 板块强弱 | `sectors.svg` | `sectors sectors.json` |
| 今天拉了什么、砸了什么、谁在动？ | 盘面复盘 | `daily.svg` | `daily daily.json` |
| 稳市资金有没有动作？ | 稳市资金痕迹 | `national_team.svg` | `nteam national_team.json --bench 基准日线` |
| 这只股票一眼看懂 | 个股卡片 | `<股票>/analysis/charts/card.svg` | `card verdict.json --kline … --indicators … --resonance …` |
| 趋势、量能、相对强度的细节 | K 线三面板 | `kline.svg` | `kline 日线 --bench 基准` |
| 利润是不是真金白银？ | 利润与现金流 | `cashflow.svg`（金融股不出） | `cashflow cashflow.json` |
| 回款有没有恶化？ | 收入与应收增速 | — | `growth cashflow.json` |
| 成本区在哪、获利盘多少、处在什么阶段？ | 筹码分布 | `chips.svg` | `chips 日线 --main-force main_force.json` |
| 候选股谁更值得先研究？ | 研究优先级排序 | 报告里自动生成 | `scores scores.json` |
| 候选股谁更强、谁回撤更深？ | 区间表现对比 | 报告里自动生成（≥2 只） | `perf --stock 名称=日线 …` |
| 组合是否过度集中？ | 持仓分布 | — | `allocation 持仓.csv` |
| 手工整理的行业收益表 | 行业涨跌热力图 | — | `heatmap 行业.csv --columns …` |
| 估值在历史上的位置（需自备历史估值） | 估值分位带 | — | `valuation 估值.csv --column pe_ttm` |

只有一个关键数字时，直接写在正文里，不要为它画图。

## 报告里的配图顺序（`render_report.py` 自动执行）

1. 开头速览：市场状态、各档结论数量、当日盘面一句话。
2. 市场状态：状态卡 → 板块广度与基准走势 → 板块强弱 → 盘面复盘 → 稳市资金痕迹。
3. 候选股：研究优先级排序 → 区间表现对比 → 汇总表。
4. 每只候选：个股卡片 → 结论与四层共振 → K 线 → 利润与现金流 → 筹码分布与主力行为。
5. 风险计划：仓位测算、组合权重分布（给了持仓表时）。

缺哪项数据就跳过对应的图，不用占位图或编造数据补齐。

## 读图时容易误会的地方

- **板块强弱**里的“主线”是按趋势和相对强度排出来的，说明资金目前在哪，不说明还会继续涨。
- **稳市资金痕迹**上的三角是推断（成交异常放量 + 所处位置），不是披露；有份额数据核对时图例会注明。
- **筹码分布**是估算，没有流通股本时更粗；只看成本区的大致位置，不要读到小数点。
- **个股卡片**右上角的结论由规则计算，“共振 4/4”不等于“优先研究”——位置过热或现金流未核验时仍然是观察等待。
- **研究优先级**的总分是固定刻度的加权分，不是上涨概率；排序先看结论档位。

## 设计约定（改图时保持一致）

- **红涨绿跌**（A 股习惯）；涨跌颜色只用于价格和收益方向，不用作普通系列色。
- 分类系列色固定顺序：蓝、橙、青绿、黄、品红、紫；同一实体在不同图里颜色一致。超过 6 个系列请拆图。
- 不做双纵轴：价格、成交量、相对强度、回撤分面板绘制。
- 颜色之外总有第二种编码：数值标签、图标（★ ◷ ✕ ▲ ▼）、文字。
- 每张图都有标题和副标题说明口径（区间、基准、单位）。
- 报告网页里的图悬停有原生提示（回答里以图片方式显示，没有悬停）；浅色/深色跟随系统，导出图片默认浅色。

## 导出（只在用户要把图发到别处时）

在 Riot 里看图不需要这一步，直接引用 SVG。要贴到微信、飞书、PPT，或要 PDF 时再导出：

```bash
python3 scripts/export_image.py reports/2026-12-07/charts --out-dir reports/2026-12-07/png   # 全部 SVG → 2x PNG
python3 scripts/export_image.py reports/2026-12-07/charts/card_300750_SZ.svg --theme dark     # 单张深色
python3 scripts/export_image.py reports/2026-12-07/report.html --pdf                          # 报告 → PDF
```

后端顺序：Chrome/Chromium/Edge/Brave 无头模式 → `rsvg-convert` → `cairosvg`。都没有时脚本会报错并提示安装方式，不会自动下载；不影响在 Riot 里看 SVG。
