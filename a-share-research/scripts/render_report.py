#!/usr/bin/env python3
"""把研究结果汇总成报告：report.md + 自包含的 report.html（内嵌 SVG 图表）。

用法:
    python3 scripts/analyze.py report --market work/2026-12-07/market work/2026-12-07/300750.SZ ... --out reports/2026-12-07
    python3 scripts/render_report.py reports/2026-12-07/report.json --out-dir reports/2026-12-07

report.json 通常由 analyze.py report 生成（字段说明见 references/data-formats.md；跑一遍 examples/run_demo.sh 可以在
examples/out/report/report.json 看到完整的例子）：market / sectors / daily / scores 以及
每只候选的 indicators / cashflow / main_force / resonance 写成相对 report.json 的 JSON 路径，也可以直接内嵌对象。
候选的结论以 resonance.py 的计算结果为准；report.json 里手工写的结论如果比它更乐观，报告会按计算结果改回并标出。
"""
from __future__ import annotations

import argparse
import csv
import re
import sys
from html import escape
from pathlib import Path

import viz
from _common import fmt_pct, load_bars, load_series, read_json
from cashflow_quality import STATUS_LABEL, to_markdown as cashflow_md
from daily_moves import to_markdown as daily_md
from main_force import chip_distribution, to_markdown as main_force_md
from market_regime import to_markdown as regime_md
from national_team import to_markdown as nteam_md
from resonance import to_markdown as resonance_md
from sectors import to_markdown as sectors_md

CONCLUSIONS = ("优先研究", "观察等待", "回避", "无法判断")
TIER = {c: i for i, c in enumerate(CONCLUSIONS)}


def _load(value, base: Path):
    if isinstance(value, str):
        return read_json(base / value)
    return value


def _bullets(items, empty="（未提供）") -> list[str]:
    items = items or []
    return [f"- {i}" for i in items] if items else [f"- {empty}"]


def _body(md: str) -> list[str]:
    """去掉脚本 Markdown 自带的标题行（报告里另有标题）。"""
    lines = md.split("\n")
    return lines[2:] if lines and lines[0].startswith("###") else lines


def conclusion_conflicts(cands: list[dict], base: Path) -> list[str]:
    """手工写的结论不能比 resonance.py 算出来的更乐观。"""
    out = []
    for c in cands:
        res = _load(c.get("resonance"), base)
        name = f"{c.get('name', '')} {c['code']}"
        stated = c.get("conclusion", "无法判断")
        if res is None:
            if stated == "优先研究":
                out.append(f"{name}：没有共振与结论计算结果（resonance），不能给“优先研究”")
            continue
        calc = res.get("conclusion") or res.get("max_conclusion")
        if calc in TIER and TIER.get(stated, 9) < TIER[calc]:
            why = "；".join(res.get("avoid_reasons") or [w["why"] for w in res.get("wait_reasons") or []][:2])
            out.append(f"{name}：报告写的是“{stated}”，按规则只能是“{calc}”（{why}）")
    return out


def _slug(code: str) -> str:
    return re.sub(r"[^0-9A-Za-z_]", "_", code)


def build(report: dict, base: Path, out: Path) -> str:
    charts = out / "charts"
    charts.mkdir(parents=True, exist_ok=True)

    def chart(name: str, make, alt: str) -> list[str]:
        try:
            (charts / name).write_text(make(), encoding="utf-8")
        except Exception as e:  # 单张图失败不影响整份报告
            print(f"警告: 图表 {name} 生成失败：{e}", file=sys.stderr)
            return []
        return [f"![{alt}](charts/{name})", ""]

    cands = report.get("candidates") or []
    for c in cands:  # 结论以规则计算为准
        res = _load(c.get("resonance"), base)
        c["_res"] = res
        c["_stated"] = c.get("conclusion")
        if res and res.get("conclusion") in TIER and TIER.get(c.get("conclusion", "无法判断"), 9) < TIER[res["conclusion"]]:
            c["conclusion"] = res["conclusion"]
        elif not c.get("conclusion") and res:
            c["conclusion"] = res.get("conclusion", "无法判断")
    md: list[str] = [f"# {report.get('title', 'A 股研究报告')}", ""]
    glance = []
    market = _load(report.get("market"), base)
    if market:
        glance.append(f"市场：**{market['regime_label']}**（置信度 {market['confidence']}"
                      + (f"，已持续 {market['days_in_state']} 个交易日" if market.get("days_in_state") else "") + "）")
    for verdict in CONCLUSIONS:
        n = sum(c.get("conclusion", "无法判断") == verdict for c in cands)
        if n:
            glance.append(f"{viz.base.VERDICT[verdict][0]} {verdict} {n} 只")
    if glance:
        md += ["> " + " · ".join(glance), ""]
    daily = _load(report.get("daily"), base)
    if daily:
        md += [f"> **盘面**（{daily.get('date')}）：{daily['summary']}", ""]

    # 1
    md += ["## 1. 分析日期与数据时点", "",
           f"- 分析日期：{report.get('analysis_date', '未注明')}",
           f"- 行情数据截止：{report.get('data_cutoff', '未注明')}",
           f"- 财报口径：{report.get('financials_as_of', '未注明')}"]
    sources = report.get("sources") or []
    if sources:
        md += ["", "| 数据项 | 来源 | 时点 |", "| --- | --- | --- |"]
        md += [f"| {s.get('item', '')} | {s.get('source', '')} | {s.get('as_of', '')} |" for s in sources]
    md.append("")

    # 2
    md += ["## 2. 市场状态", ""]
    if market:
        md += chart("regime.svg", lambda: viz.regime(market), "市场状态")
        md += _body(regime_md(market)) + [""]
        hist = [h for h in market.get("history") or [] if h.get("above_ma60") is not None]
        if len(hist) >= 20:
            md += chart("breadth.svg", lambda: viz.breadth_history(hist), "板块广度与基准走势")
    else:
        md += ["无法判断：没有市场状态数据。", ""]
    sectors = _load(report.get("sectors"), base)
    if isinstance(sectors, dict) and sectors.get("sectors"):
        md += ["### 板块强弱与主线", ""]
        md += chart("sectors.svg", lambda: viz.sector_table(sectors, 14), "板块强弱")
        md += _body(sectors_md(sectors, 12)) + [""]
    elif isinstance(sectors, dict) and sectors.get("csv"):  # 旧格式：行业收益表
        cols = list(sectors["columns"].items())
        with open(base / sectors["csv"], newline="", encoding="utf-8-sig") as f:
            rows = [{"industry": r["industry"], **{c: (float(r[c]) if (r.get(c) or "").strip() else None) for c, _ in cols}}
                    for r in csv.DictReader(f)]
        md += chart("sectors.svg", lambda: viz.sector_heatmap(rows, cols, sectors.get("sort"), subtitle=sectors.get("subtitle", "")), "行业涨跌热力图")
    if daily:
        md += ["### 当日盘面：拉了什么、砸了什么、谁在动", ""]
        if daily.get("sectors"):
            md += chart("daily_moves.svg", lambda: viz.daily_moves(daily), "盘面复盘")
        md += _body(daily_md(daily)) + [""]
    nt_cfg = report.get("national_team")
    if nt_cfg:
        nt = _load(nt_cfg["json"] if isinstance(nt_cfg, dict) and "json" in nt_cfg else nt_cfg, base)
        md += ["### 稳市资金（国家队）", ""]
        bench_file = nt_cfg.get("bench_csv") if isinstance(nt_cfg, dict) else None
        if bench_file and nt.get("window"):
            md += chart("national_team.svg", lambda: viz.national_team(load_bars(base / bench_file), nt, nt["days"]), "稳市资金痕迹")
        md += _body(nteam_md(nt)) + [""]

    # 3
    uni = report.get("universe") or {}
    scores = _load(report.get("scores"), base)
    md += ["## 3. 股票池与排除规则", "", f"- 范围：{uni.get('scope', '未注明')}"]
    md += [f"- 过滤：{f}" for f in uni.get("filters", [])]
    excluded = (uni.get("excluded") or []) + ((scores or {}).get("excluded") or [])
    if excluded:
        md += ["", "| 代码 | 名称 | 回避 / 排除原因 |", "| --- | --- | --- |"]
        md += [f"| {e.get('code', '')} | {e.get('name', '')} | {e.get('reason', '')} |" for e in excluded]
    md.append("")

    # 4
    md += ["## 4. 候选股表格", ""]
    if scores and (scores.get("all") or scores.get("ranked")):
        md += chart("scores.svg", lambda: viz.scores(scores, 15), "研究优先级")
    with_bars = [c for c in cands if c.get("kline_csv")]
    if len(with_bars) >= 2:
        bench_file = (report.get("national_team") or {}).get("bench_csv") if isinstance(report.get("national_team"), dict) else None
        bench_file = bench_file or next((c.get("bench_csv") for c in with_bars if c.get("bench_csv")), None)
        bench = ("基准", load_bars(base / bench_file)) if bench_file else None
        md += chart("performance.svg", lambda: viz.performance(
            [(c.get("name") or c["code"], load_bars(base / c["kline_csv"])) for c in with_bars[:6]], bench, 120,
            "候选股区间表现对比"), "区间表现对比")
    rank = {s["code"]: s for s in (scores or {}).get("all", []) or (scores or {}).get("ranked", [])}
    conflicts = conclusion_conflicts([{**c, "conclusion": c.get("_stated")} for c in cands], base)
    md += ["| 代码 | 名称 | 板块 | 形态 / 位置 | 60 日超额 | 现金流 | 资金 | 总分 | 结论 |",
           "| --- | --- | --- | --- | --- | --- | --- | --- | --- |"]
    for c in cands:
        ind = _load(c.get("indicators"), base) or {}
        cf = _load(c.get("cashflow"), base) or {}
        mf = _load(c.get("main_force"), base) or {}
        rs = (ind.get("vs_industry") or ind.get("vs_bench") or {}).get("excess_60d")
        setup = f"{(ind.get('setup') or {}).get('label', '—')} / {(ind.get('heat') or {}).get('label', '—')}" if ind else "—"
        cash = STATUS_LABEL.get(cf.get("status"), "未检查").split(" ", 1)[-1] if cf else "未检查"
        total = rank.get(c["code"], {}).get("total")
        md.append(f"| {c['code']} | {c.get('name', '')} | {c.get('industry') or '—'} | {setup} | {fmt_pct(rs)} | {cash} | "
                  f"{(mf.get('participation') or {}).get('label', '—')} | {'—' if total is None else f'{total:.0f}'} | "
                  f"**{c.get('conclusion', '无法判断')}** |")
    if scores and scores.get("notes"):
        md += [""] + [f"> {n}" for n in scores["notes"]]
    if conflicts:
        md += ["", "**⚠️ 手工结论比规则结果更乐观，已按规则结果改回：**", ""] + [f"- {c}" for c in conflicts]
        for c in conflicts:
            print(f"警告: {c}", file=sys.stderr)
    md.append("")

    # 5
    md += ["## 5. 候选逻辑", ""]
    for c in cands:
        md += [f"### {c.get('name', '')} {c['code']} — {c.get('conclusion', '无法判断')}", ""]
        slug, name = _slug(c["code"]), c.get("name", "")
        bars = load_bars(base / c["kline_csv"]) if c.get("kline_csv") else None
        ind, cf = _load(c.get("indicators"), base), _load(c.get("cashflow"), base)
        mf, res = _load(c.get("main_force"), base), c.get("_res")
        v = _load(c.get("verdict"), base) or c
        md += chart(f"card_{slug}.svg", lambda: viz.stock_card({**v, "conclusion": c.get("conclusion")}, bars, ind, cf, res, mf), f"{name} 个股卡片")
        if res:
            md += _body(resonance_md(res, "")) + [""]
        if bars:
            bench = load_bars(base / c["bench_csv"]) if c.get("bench_csv") else None
            md += chart(f"kline_{slug}.svg", lambda: viz.kline(bars, bench, c.get("chart_days", 120), f"{name} {c['code']}"), f"{name} K 线")
        if c.get("valuation_csv"):
            col = c.get("valuation_column", "pe_ttm")
            md += chart(f"valuation_{slug}.svg", lambda: viz.valuation_band(load_series(base / c["valuation_csv"], col), col,
                                                                            f"{name} {col} 历史分位"), f"{name} 估值分位")
        if cf:
            if cf.get("applicable") and cf.get("years"):
                md += chart(f"cashflow_{slug}.svg", lambda: viz.cashflow(cf), f"{name} 利润与现金流")
            md += [f"**现金流与排雷：{STATUS_LABEL.get(cf.get('status'), '—')}**", ""] + _body(cashflow_md(cf)) + [""]
        if mf:
            if bars:
                md += chart(f"chips_{slug}.svg", lambda: viz.chips(bars, chip_distribution(bars, c.get("float_shares")), mf, f"{name} 筹码分布"),
                            f"{name} 筹码分布")
            md += _body(main_force_md(mf, "")) + [""]
        for key, label in (("supports", "支持因素"), ("risks", "主要风险"), ("to_verify", "待核实"), ("invalidation", "逻辑失效条件")):
            md += [f"**{label}**", ""] + _bullets(c.get(key)) + [""]
    md += ["## 6. 观察 / 买入研究区间", "",
           "> 只给触发条件和参考价位，不是确定性预测，也不代表实时价格。", ""]
    md += [f"- {c.get('name', '')} {c['code']}：{c.get('watch_zone') or ('不适用（回避）' if c.get('conclusion') == '回避' else '见上文“等什么”与失效条件')}" for c in cands]
    md.append("")

    # 7
    md += ["## 7. 风险计划", ""]
    plan = report.get("risk_plan") or {}
    labels = {"position_limits": "仓位限制", "correlation": "组合相关性", "liquidity": "流动性风险", "exit_triggers": "退出触发条件"}
    for k, label in labels.items():
        if plan.get(k):
            md += [f"**{label}**", ""] + _bullets(plan[k] if isinstance(plan[k], list) else [plan[k]]) + [""]
    if plan.get("sizing_md"):
        sizing = plan["sizing_md"]
        if sizing.endswith(".md") and (base / sizing).is_file():
            sizing = (base / sizing).read_text(encoding="utf-8")
        md += [sizing.replace("### ", "**", 1).replace("\n", "**\n", 1) if sizing.startswith("### ") else sizing, ""]
    if plan.get("holdings_csv"):
        with open(base / plan["holdings_csv"], newline="", encoding="utf-8-sig") as f:
            hold = [{**r, "weight": float(r["weight"])} for r in csv.DictReader(f)]
        md += chart("allocation.svg", lambda: viz.allocation(hold, plan.get("max_weight", 0.10), plan.get("max_industry", 0.25)), "组合权重分布")

    # 8
    md += ["## 8. 结论", ""]
    for verdict in CONCLUSIONS:
        names = [f"{c.get('name', '')} {c['code']}" for c in cands if c.get("conclusion", "无法判断") == verdict]
        if names:
            md.append(f"- **{verdict}**：{'、'.join(names)}")
    if report.get("summary"):
        md += ["", report["summary"]]
    md += ["", "---", "",
           "*本报告仅用于研究与决策辅助，不构成投资建议，不保证收益；结论是研究优先级，不是买卖指令。*"]
    return "\n".join(md) + "\n"


# ---------- 极简 Markdown → HTML（只覆盖本报告用到的语法） ----------

def _inline(text: str) -> str:
    text = escape(text)
    text = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", text)
    text = re.sub(r"(?<!\*)\*(?!\s)(.+?)(?<!\s)\*(?!\*)", r"<em>\1</em>", text)
    text = re.sub(r"`(.+?)`", r"<code>\1</code>", text)
    return text


def md_to_html(md: str, out: Path) -> str:
    html, lines, i = [], md.split("\n"), 0
    while i < len(lines):
        ln = lines[i]
        if m := re.match(r"^(#{1,4}) (.*)", ln):
            n = len(m.group(1))
            html.append(f"<h{n}>{_inline(m.group(2))}</h{n}>")
        elif m := re.match(r"^!\[(.*?)\]\((.+?\.svg)\)$", ln):
            svg = (out / m.group(2)).read_text(encoding="utf-8")
            html.append(f'<figure aria-label="{escape(m.group(1))}">{svg}</figure>')
        elif ln.startswith("|"):
            rows = []
            while i < len(lines) and lines[i].startswith("|"):
                rows.append([c.strip() for c in lines[i].strip().strip("|").split("|")])
                i += 1
            head, body = rows[0], [r for r in rows[2:]]
            html.append('<div class="tbl"><table><thead><tr>' + "".join(f"<th>{_inline(c)}</th>" for c in head)
                        + "</tr></thead><tbody>" + "".join(
                            "<tr>" + "".join(f"<td>{_inline(c)}</td>" for c in r) + "</tr>" for r in body)
                        + "</tbody></table></div>")
            continue
        elif ln.lstrip().startswith("- "):
            items = []
            while i < len(lines) and lines[i].lstrip().startswith("- "):
                nested = ' class="sub"' if lines[i].startswith(" ") else ""
                items.append(f"<li{nested}>{_inline(lines[i].lstrip()[2:])}</li>")
                i += 1
            html.append("<ul>" + "".join(items) + "</ul>")
            continue
        elif ln.startswith("> "):
            quote = []
            while i < len(lines) and lines[i].startswith("> "):
                quote.append(_inline(lines[i][2:]))
                i += 1
            html.append("<blockquote>" + "<br>".join(quote) + "</blockquote>")
            continue
        elif ln.strip() == "---":
            html.append("<hr>")
        elif ln.strip():
            html.append(f"<p>{_inline(ln)}</p>")
        i += 1
    title = re.search(r"^# (.*)", md, re.M)
    return HTML_SHELL.format(title=escape(title.group(1) if title else "研究报告"), body="\n".join(html))


HTML_SHELL = """<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<style>
:root {{ --bg:#f6f5f2; --card:#fcfcfb; --ink:#0b0b0b; --ink-2:#52514e; --line:#e7e6e2; --accent:#2a78d6; }}
@media (prefers-color-scheme: dark) {{
  :root:not([data-theme="light"]) {{ --bg:#111110; --card:#1a1a19; --ink:#ffffff; --ink-2:#c3c2b7; --line:#2e2e2b; --accent:#3987e5; }}
}}
:root[data-theme="dark"] {{ --bg:#111110; --card:#1a1a19; --ink:#ffffff; --ink-2:#c3c2b7; --line:#2e2e2b; --accent:#3987e5; }}
* {{ box-sizing:border-box; }}
body {{ margin:0; background:var(--bg); color:var(--ink); line-height:1.65;
  font-family:-apple-system,"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif; }}
main {{ max-width:880px; margin:0 auto; padding:32px 16px 64px; }}
h1 {{ font-size:26px; margin:0 0 20px; }}
h2 {{ font-size:19px; margin:40px 0 12px; padding-bottom:6px; border-bottom:1px solid var(--line); }}
h3 {{ font-size:16px; margin:28px 0 8px; }}
p, li {{ color:var(--ink-2); }} strong {{ color:var(--ink); }}
li.sub {{ margin-left:22px; font-size:13px; list-style:circle; }}
figure {{ margin:12px 0; overflow-x:auto; }} figure svg {{ max-width:100%; height:auto; display:block; }}
.tbl {{ overflow-x:auto; margin:12px 0; }}
table {{ border-collapse:collapse; width:100%; font-size:13px; font-variant-numeric:tabular-nums; }}
th, td {{ border-bottom:1px solid var(--line); padding:7px 10px; text-align:left; vertical-align:top; }}
th, td:first-child {{ white-space:nowrap; }}
td {{ min-width:3.5em; }}
th {{ color:var(--ink-2); font-weight:600; background:var(--card); }}
blockquote {{ margin:12px 0; padding:8px 14px; border-left:3px solid var(--accent); background:var(--card);
  color:var(--ink-2); font-size:13px; }}
hr {{ border:0; border-top:1px solid var(--line); margin:32px 0 12px; }}
em {{ color:var(--ink-2); font-size:13px; }}
</style></head>
<body><main>
{body}
</main></body></html>
"""


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("report")
    ap.add_argument("--out-dir", required=True)
    a = ap.parse_args()
    src = Path(a.report).resolve()
    out = Path(a.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    md = build(read_json(src), src.parent, out)
    (out / "report.md").write_text(md, encoding="utf-8")
    (out / "report.html").write_text(md_to_html(md, out), encoding="utf-8")
    html = (out / "report.html").resolve()
    print(f"已生成 {out / 'report.md'} 和 {out / 'report.html'}（图表在 {out / 'charts'}）")
    print(f"浏览器预览：{html.as_uri()}")


if __name__ == "__main__":
    main()
