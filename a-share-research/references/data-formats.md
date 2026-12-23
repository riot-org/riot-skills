# 目录布局与文件格式

分析脚本直接读原始数据文件，不需要先改写成别的格式。原则：**取到什么存什么**——fuyao 返回的 JSON 原样存，脚本负责字段映射和单位换算；手工补充的信息单独放在几个小文件里。

## 1. 目录布局

`fuyao.py` 落盘的布局如下；用 MCP 工具或手工取数时照这个布局放文件即可。

```
work/2026-12-07/
├── market/                         # 大盘包（一个交易日一份，多只股票共用）
│   ├── manifest.json               # 数据日期 asof、成功和失败的步骤
│   ├── indices/<代码>.json          # 指数日线；_names.json 是 {代码: 名称}
│   ├── sectors/<代码>.json          # 行业指数日线；_catalog.json 是行业目录
│   ├── etf/<代码>.json              # 宽基 ETF 日线；_names.json 是 {代码: {name, style}}
│   ├── etf_shares/<代码>.csv        # 可选：ETF 每日份额（date,shares），手工补
│   ├── snapshot.json               # 全市场快照
│   ├── limit_stats.json  limit_up.json  limit_down.json  limit_break.json  ladder.json
│   ├── limit_up_hist/<日期>.json    # 前 4 个交易日的涨停池
│   ├── lhb/<日期>.json              # 龙虎榜，按交易日
│   ├── hot_list.json               # 同花顺人气榜
│   ├── stock_industry.json         # 涨停池、龙虎榜个股 → 所属行业
│   ├── market.json                 # 可选：手工市场数据（见第 3 节）
│   └── analysis/                   # analyze.py market 的输出：regime / sectors / national_team / daily .json、summary.md、charts/
└── 300750.SZ/                      # 个股包
    ├── manifest.json  meta.json
    ├── kline.json                  # 前复权日线
    ├── industry.json               # 所属同花顺行业；行业指数不在大盘包里时另有 sectors/<代码>.json
    ├── income_annual.json  balance_annual.json  cashflow_annual.json
    ├── income_quarterly.json  balance_quarterly.json  cashflow_quarterly.json
    ├── valuation.json  hot_rank.json  anomaly.json  abnormal_monitor.json
    ├── extra.json  events.json     # 可选：手工补充（见第 3 节）
    ├── financials.json             # 可选：手工财务数据，只在没有上面六个报表文件时使用
    └── analysis/                   # analyze.py stock 的输出：indicators / cashflow / main_force / resonance / verdict .json、summary.md、charts/
```

## 2. fuyao 原始文件

可以是完整信封 `{"code":0,"data":{...}}`，也可以只有 `data` 部分。字段含义以 fuyao 文档为准，脚本用到的是：

| 文件 | 用到的字段 |
| --- | --- |
| 日线（指数、行业、ETF、个股） | `item[]`：`date_ms`、`open_price`、`high_price`、`low_price`、`close_price`、`volume`、`turnover` |
| 批量日线（一个文件多个标的） | `item[]`：`thscode` + `item[]`（同上）。放进目录会自动拆开；单独引用写 `文件#代码` |
| `snapshot.json` | `item[]`：`thscode`、`price_change_ratio_pct`、`volume`、`turnover` |
| `limit_stats.json` | `limit_up_stock_count`、`seal_rate`、`open_stock_count`、`exact_boards[]` |
| `limit_up.json` 等 | `item[]`：`thscode`、`name`、`continue_day_cnt`、`limit_up_reason`；`pagination.total` |
| `lhb/<日期>.json` | `trade_date`、`stock_items[]`（`thscode`、`name`、`change`、`net_value`、`org_net_value`、`hot_money_net_value`、`limit_reason`、`range_days`）、`hot_money_items[]` |
| `stock_industry.json` / `industry.json` | `item[]`：`thscode`、`index_list[]`（`thscode`、`name`、`type`） |
| `hot_list.json` / `hot_rank.json` | `item[]`：`thscode`、`name`、`rank`（`hot_rank.json` 还有 `date`） |
| 三张报表 | 见下表；每条都有 `fiscal_year`、`fiscal_period`（FY/Q1~Q4）、`report_date_ms`（披露日）、`period_end_ms` |
| `valuation.json` | `item[0]`：`pe_ttm`、`pb_mrq`、`ps_ttm`、`pcf_ttm` |
| `meta.json` | `thscode`、`name` |

报表字段与含义（金额单位：元）：

| fuyao 字段 | 含义 | 用途 |
| --- | --- | --- |
| `operating_income` | 营业收入 | 增速、退市红线 |
| `parent_holder_net_profit`（缺则 `net_profit`） | 归母净利润 | 现金流 ÷ 净利润 |
| `profit_total`、`interest_expenses` | 利润总额、利息费用 | 利息保障倍数 |
| `operating_costs` | 营业成本 | 为空且负债率 ≥ 85% 时按金融类报表处理 |
| `act_cash_flow_net` | 经营活动现金流净额 | 门槛 1、2 |
| `pay_fixed_assets_etc_cash` | 购建固定资产等支付的现金（资本开支） | 自由现金流 |
| `financing_cash_flow_net` | 筹资活动现金流净额 | 是否靠外部融资 |
| `cash`、`accounts_receivable` | 货币资金、应收账款 | 净现金判断、回款 |
| `total_debt` | **负债合计**（全部负债，不是有息负债） | 资产负债率提示 |
| `assets_total`、`holder_equity_total` | 资产总计、净资产 | 净资产为负的红线 |

三个容易错的地方（脚本已处理，手工看数据时注意）：

- `turnover` 是**成交额**（元），不是换手率；换手率是 `turnover_ratio_pct`。
- 带 `_pct` 的字段是百分数（`1.74` 表示 1.74%）；龙虎榜的 `change`、`net_rate` 和涨停统计的 `seal_rate` 是小数。
- 季报是年初至今的累计数。脚本用“上年年报 + 今年累计 − 去年同期累计”算 TTM；如果发现同一年二季度累计收入小于一季度，会按单季口径处理。

## 3. 手工补充文件

都是可选的。没查到的字段不要写（或写 `null`），**不要填 0 或估计值**——脚本把缺失和 0 当成两回事。示例在 `templates/`。

| 文件 | 放哪 | 内容 | 示例 |
| --- | --- | --- | --- |
| `extra.json` | 个股目录 | 有息负债 `interest_debt_yi`（亿元）、扣非净利润 `deduct_net_profit_yi`、审计意见 `audit_opinion`、其它红线 `red_flags[]`；金融股的 `core_tier1_ratio`、`npl_ratio`、`provision_coverage`、`solvency_ratio`、`risk_coverage`（小数） | `templates/extra.example.json` |
| `events.json` | 个股目录 | 股东户数环比 `holder_count_change`、机构持股比例变化 `inst_holding_change`、大宗折价 `block_trade_discount`（小数）、减持说明 `insider_reduction`；没有 fuyao 龙虎榜时还可以填 `lhb_institution_net`、`lhb_hotmoney_net`（元）、`sector_limit_up_5d`、`sector_max_board` | `templates/events.example.json` |
| `market.json` | 大盘目录 | 没有全市场快照/涨跌停文件时的手工数字：涨跌家数、站上 MA60 比例、成交额、涨跌停、连板高度，以及融资余额、解禁等背景信息 | `templates/market.example.json` |
| `financials.json` | 个股目录 | 没有 fuyao 报表时的手工年报数据（至少 3 年） | `templates/financials.example.json` |
| `etf_shares/<代码>.csv` | 大盘目录 | 宽基 ETF 每日份额 `date,shares`，用来确认稳市资金是申购还是赎回 | — |
| 持仓表 | 任意 | `code,name,industry,weight`（weight 为小数） | `templates/holdings.example.csv` |

日线也可以用 CSV：`date,open,high,low,close,volume[,amount]`（中文列名也认），日期升降序均可，停牌日不要写。个股和基准要同一复权口径。至少 130 根才能算全部指标，筹码估算建议 250 根以上。

## 4. 分析输出

`analyze.py` 把各脚本的 JSON 写在 `analysis/` 下，后续脚本和报告直接引用。最常用的是：

| 文件 | 关键字段 |
| --- | --- |
| `market/analysis/regime.json` | `regime`、`regime_label`、`days_in_state`、`confidence`、`max_conclusion`、`allow_new_longs`、`signals`、`sentiment`、`warnings`、`data_warnings`、`counter_conditions`、`playbook`、`history` |
| `market/analysis/sectors.json` | `leaders`、`fading`、`breadth`、`sectors[]`（`class`、`gate`、`excess_60d`、`rank_60d`、`limit_up_5d`、`hot_money_active`、`core_trend`…） |
| `market/analysis/national_team.json` | `stance`、`stance_label`、`events[]`、`episodes[]`、`implications` |
| `market/analysis/daily.json` | `summary`、`facts`、`pulled_sectors`、`dumped_sectors`、`limit`、`lhb`、`who[]`、`patterns[]`、`missing` |
| `<股票>/analysis/verdict.json` | `conclusion`、`one_line`、`setup`、`heat`、`gate`、`sector`、`cashflow`、`participation`、`wait_reasons`、`upgrade_conditions`、`avoid_reasons`、`invalidation`、`score` |
| `<股票>/analysis/resonance.json` | `layers`（四层的 `state`、`why`、`need`）、`conclusion`、`notes` |

`report.json`（`analyze.py report` 生成，`render_report.py` 读取）里 `market`、`sectors`、`daily`、`scores` 和每只候选的 `indicators`、`cashflow`、`main_force`、`resonance`、`verdict` 都是相对 `report.json` 的路径；`conclusion` 只能取：优先研究 / 观察等待 / 回避 / 无法判断，且不能比 `resonance.json` 里的更乐观。可以手工补充 `summary`、`supports`、`risks`、`to_verify`、`watch_zone`、`risk_plan`（其中 `sizing_md` 可以是 `position_size.py` 的输出文件，`holdings_csv` 是持仓表）。
