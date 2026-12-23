# 数据来源与取数

数据源按这个顺序用：**fuyao REST（`scripts/fuyao.py`）→ fuyao MCP 工具 → 东方财富网页兜底**。前两种是同一套后端、同一把 API key、字段完全相同，区别只在数据怎么到脚本手里：REST 由脚本直接落盘，MCP 要经过对话。行情、板块、财报动辄几千个数字，经对话转抄又慢又容易抄错，所以能用 REST 就用 REST。

fuyao 即“同花顺金融数据”（文档 https://fuyao.aicubes.cn/docs/ ）。

## 1. fuyao REST：`scripts/fuyao.py`

```bash
python3 scripts/fuyao.py doctor                                  # 检查 key、连通性、行情权限
python3 scripts/fuyao.py search 宁德时代                           # 名称 → thscode（300750.SZ）
python3 scripts/fuyao.py market --out work/2026-12-07/market      # 大盘包
python3 scripts/fuyao.py stock 宁德时代 600519.SH --root work/2026-12-07   # 个股包，写到 work/2026-12-07/<代码>/
python3 scripts/fuyao.py get /api/a-share-index/constituents/ths-stock-list thscode=881121.TI -o cons.json  # 任意接口
```

- API key 从环境变量 `FUYAO_API_KEY` 读取（其次 `HITHINK_FINANCE_API_KEY`、`API_KEY`）。不要把 key 写进命令行、文件或对话。
- Bash 里没有这个变量时：调 `RequestEnv`，变量名 `FUYAO_API_KEY`，reason 写「连接扶摇 A 股数据需要 API key」。不要让用户把 key 贴进对话，也不要让用户自己 `export`。已配好时不会再弹表单。
- `market` 默认取：约 285 个交易日的指数、同花顺二级行业指数（代码以 881 开头）和 13 只宽基 ETF 日线，全市场快照，当日涨停/跌停/炸板池、涨停统计、连板天梯、人气榜，近 10 个交易日的龙虎榜，近 5 日涨停池和这些股票的行业映射。一个交易日取一次。`--no-sectors` 可以跳过行业指数（快，但没有板块强弱和广度）；`--date` 可以取历史某一天。
- `stock` 后面写名称或带后缀的代码，可以一次写多只；`--root` 是上级目录，每只股票写到 `<root>/<代码>/`，`<root>/market` 存在时自动当作大盘包（行业指数已在其中就不重复取）。只取一只并想自己指定目录时用 `--out <目录>`。名称有歧义时报错并列出候选。
- `stock` 取：约 520 个交易日的前复权日线、所属同花顺行业（行业指数不在大盘包里时一并取日线）、三张报表（年报 6 期、季报 9 期）、估值快照、人气排名走势、当日异动原因、异动监控名单。
- 单步失败不会中断整包，失败项记在 `manifest.json` 的 `failed` 里。常见错误码：`2001` key 无效；`2003` 这把 key 没有该接口权限；`3001` 标的不存在（用 `search` 确认代码）；`3002` 数据还没准备好（盘中或刚收盘，稍后重试或取上一交易日）；`4001`/HTTP 429 限流（降低频率，不要并发）。
- 龙虎榜通常在收盘后晚间才披露；当天取不到时 `manifest.json` 会记录，复盘里写“当日龙虎榜尚未披露”，不要用前一天的数据冒充。
- 这个脚本按官方文档的接口契约实现并用本地模拟服务测过；第一次在真实环境使用先跑 `doctor`，某个接口的返回和文档不一致时以实际返回为准，把情况告诉用户。

## 2. fuyao MCP（REST 不可用时）

REST 用不了（没有 key、网络限制）而 MCP 已连接时，用 MCP 工具取同样的数据，**把工具返回的 JSON 原样写进文件**（不改字段名、不换单位、不转成 CSV），放到和 `fuyao.py` 相同的目录布局里，分析脚本照常读取。布局见 `references/data-formats.md`。

| 需要的文件 | MCP 工具 | 说明 |
| --- | --- | --- |
| `market/indices/<代码>.json` | `get_a_share_index_prices_historical_batch` | 每次 ≤10 个代码；写文件时一个代码一个文件，也可以整份保存后用 `文件#代码` 引用 |
| `market/sectors/_catalog.json` + `<代码>.json` | `get_a_share_index_catalog_ths_index_list`（tag=industry）+ 上面的批量 K 线 | 行业很多，经对话取全量很慢；取不动时至少取用户关心的板块和主要行业 |
| `market/etf/<代码>.json` | `get_fund_market_historical_batch` | 宽基 ETF 清单见 `fuyao.py` 里的 `ETFS` |
| `market/snapshot.json` | `get_a_share_prices_snapshot`（不传 thscodes，翻页） | 全市场约 5500 只，要翻完所有页并合并 `item` |
| `market/limit_stats.json` `limit_up.json` `limit_down.json` `limit_break.json` `ladder.json` | `get_a_share_special_data_limit_up_statistics` / `limit_up_pool` / `limit_down_pool` / `limit_break_pool` / `limit_up_ladder` | 股票池要翻页（size ≤ 200） |
| `market/lhb/<日期>.json` | `get_a_share_special_data_dragon_tiger_list` | board_type=all；游资席位另取 board_type=hot_money，把它的 `hot_money_items` 并进同一个文件 |
| `market/hot_list.json` | `get_a_share_special_data_hot_stock_list` | |
| `market/stock_industry.json` | `get_a_share_index_constituents_ths_index_list_by_stock`（type=industry） | 涨停池和龙虎榜里的股票，每次 ≤100 只 |
| `<股票>/kline.json` | `get_a_share_prices_historical`（adjust=forward） | |
| `<股票>/industry.json` | `get_a_share_index_constituents_ths_index_list_by_stock` | |
| `<股票>/{income,balance,cashflow}_{annual,quarterly}.json` | `get_a_share_financials_income_statements` / `balance_sheets` / `cash_flow_statements` | annual 取 6 期，quarterly 取 9 期 |
| `<股票>/valuation.json` `hot_rank.json` | `get_a_share_valuations_snapshot` / `get_a_share_special_data_hot_stock_rank_trend` | |
| `<股票>/meta.json` | `get_meta_tickers_search` | 取 `item` 里的那一条：`{thscode, name, ...}` |

MCP 没连接时的安装步骤：

1. **收集 API key。** 调 `RequestEnv`，变量名 `FUYAO_API_KEY`。
2. **写入 MCP 配置。** 设置 → 环境变量里的值**不会**自动传给 MCP 服务器，key 必须写进每个服务器自己的 `env`。用 Bash 跑一个脚本，从 `$FUYAO_API_KEY` 读出值，只修改 `<配置目录>/config.json` 里的 `mcpServers` 数组（配置目录的位置和数组的形状见 `add-mcp` 技能），不要整份重写文件，也不要把 key 的明文输出到对话里。缺哪几个就补哪几个，已有的同 id 条目原样保留。每个条目的形状：

   ```json
   {
     "id": "fuyao-a-share",
     "command": "npx",
     "args": ["-y", "mcp-remote", "https://fuyao.aicubes.cn/mcp/a-share",
              "--header", "X-api-key:${FUYAO_API_KEY}"],
     "env": { "FUYAO_API_KEY": "<从 $FUYAO_API_KEY 读出的值>" },
     "enabled": true
   }
   ```

   四个服务器：`fuyao-a-share`（`/mcp/a-share`，个股行情、财务、涨跌停、龙虎榜）、`fuyao-a-share-index`（`/mcp/a-share-index`，指数与同花顺板块）、`fuyao-fund`（`/mcp/fund`，ETF 行情与持有人）、`fuyao-meta`（`/mcp/meta`，代码检索）。`--header` 和 `X-api-key:${FUYAO_API_KEY}` 是 `args` 里的两个元素，冒号两边不加空格；`${FUYAO_API_KEY}` 由 `mcp-remote` 从 `env` 替换。
3. **生效与验证。** 调 `ReloadConfig`，按返回结果核对 4 个服务器的状态。「还在连接」通常是 `npx` 第一次下载包较慢，等一会儿再调一次。401/403 说明 key 有误，请用户到设置 → 环境变量里更正后重跑第 2、3 步。`ReloadConfig` 报配置文件不合法时当场修好再调。
4. 安装失败或用户不同意安装时，说明原因并转用东方财富兜底，不要停下不做。

工具名和参数以连接后的工具清单为准，不凭记忆假设。

## 3. fuyao 没有的数据

下面这些 fuyao 的公开接口不提供（或只在同花顺 AI 客户端内提供），需要时从东方财富读，填进手工补充文件：

| 数据 | 用在哪 | 填到哪 | 东方财富页面 |
| --- | --- | --- | --- |
| 有息负债（短期借款、长期借款、应付债券、一年内到期非流动负债） | 现金流门槛第 4 条用精确口径 | `<股票>/extra.json` 的 `interest_debt_yi` | F10 财务报表 `https://emweb.securities.eastmoney.com/pc_hsf10/pages/index.html?type=web&code=SH600519` |
| 审计意见、扣非净利润 | 排雷红线 | `extra.json` 的 `audit_opinion`、`deduct_net_profit_yi` | 同上 |
| 银行/保险/券商的监管指标 | 金融业底线 | `extra.json` 的 `core_tier1_ratio` 等 | F10 主要指标或年报 |
| 股东户数变化 | 派发风险、筹码集中 | `<股票>/events.json` 的 `holder_count_change` | `https://data.eastmoney.com/gdhs/` |
| 机构持仓变化（基金、北向季度持股） | 机构参与证据 | `events.json` 的 `inst_holding_change` | F10「主力持仓」「股东研究」 |
| 大宗交易折价、重要股东减持 | 派发风险 | `events.json` 的 `block_trade_discount`、`insider_reduction` | `https://data.eastmoney.com/dzjy/`、`https://data.eastmoney.com/executive/gdzjc.html` |
| 限售解禁、定增、可转债 | 供给风险（写进报告的风险项） | 不进脚本，写在回答里 | `https://data.eastmoney.com/dxf/`、`https://data.eastmoney.com/notices/` |
| 融资融券余额 | 市场杠杆（背景） | `market/market.json` 的 `supply` | `https://data.eastmoney.com/rzrq/` |
| 宽基 ETF 份额（每日） | 确认稳市资金是买是卖 | `market/etf_shares/<代码>.csv`（`date,shares`） | 上交所/深交所基金规模页面、基金公司公告 |
| 流通股本 | 筹码按真实换手估算 | `analyze.py stock --float-shares` | 个股行情页 |
| 历史估值分位 | 本 Skill 不做估值分位判断 | — | — |
| 大单/小单资金流、分时数据 | 本 Skill 不使用（供应商算法口径，分不出买卖方） | — | — |

北向资金：2024-08-19 起交易所不再披露每日买卖金额，只有成交总额和季度持股；第三方页面上的“北向每日净流入”不是官方口径，不要用。

## 4. 东方财富兜底（fuyao 完全不可用时）

用内置浏览器（`BrowserNavigate` 打开页面，`BrowserSnapshot` / `BrowserReadTab` 读文本，需要看图才 `BrowserScreenshot`）读下面的页面，把数字填进手工文件（`market.json`、`financials.json`，格式见 `templates/`），再用脚本的手工输入方式运行：

| 数据 | 页面 |
| --- | --- |
| 个股行情与日线 | `https://quote.eastmoney.com/sh600519.html`（深市 `sz`，北交所 `bj`） |
| 指数行情 | `https://quote.eastmoney.com/center/hszs.html` |
| 全市场涨跌家数、成交额 | `https://quote.eastmoney.com/center/gridlist.html#hs_a_board` |
| 行业/概念板块涨跌 | `https://quote.eastmoney.com/center/boardlist.html#industry_board` |
| 涨停板池 | `https://quote.eastmoney.com/ztb/` |
| 龙虎榜 | `https://data.eastmoney.com/stock/lhb.html` |
| 财务报表 | F10（见上表） |

兜底时：

- 只读页面，不登录、不填表、不点广告；遇到登录墙或验证码就停下，标为“数据缺失”。
- 按需打开单页，不批量翻页爬全市场。日线历史在网页上很难完整读到——读不到足够长的日线（至少 130 根）时，趋势和状态都算不了，直接告诉用户当前只能给出有限的信息，不要用几个数字拼凑结论。
- 记录页面 URL 和读取时间作为来源；和 fuyao 数据冲突时以交易所或公司原始披露为准。

## 5. 通用要求

- 回答里写明每类数据的来源（fuyao REST / MCP / 东方财富）和时点；行情写到交易日，财报写到报告期和披露日。
- 复权口径：个股用前复权（`fuyao.py` 默认），指数不复权；个股和行业、基准比较时日期要对齐，脚本发现日期对不上会提示。
- 新闻和公告先看日期，不用过期消息解释当前行情。
- 取不到的数据明确写缺失，不用旧数据冒充。
