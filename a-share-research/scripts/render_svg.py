#!/usr/bin/env python3
"""把分析结果渲染成独立 SVG 图表（零依赖；跟随系统深浅色，悬停有原生提示）。

通常不需要单独调用：analyze.py 加 --charts 会把常用图一次出齐，render_report.py 会把图嵌进报告。
需要单独重画某张图、或换主题时用这里的子命令（都需要 -o 输出路径；--theme light|dark 可强制主题）:

    regime     regime.json                                   市场状态卡（含近 120 日状态条）
    breadth    regime.json                                   板块广度与基准走势
    sectors    sectors.json [--top 14]                       板块强弱与主线
    daily      daily.json                                    盘面复盘
    nteam      national_team.json --bench 基准日线 [--days 60]  稳市资金（国家队）痕迹
    kline      个股日线 [--bench 基准日线] [--days 120] [--title 名称]  K 线 + 均线 + 成交量 + 相对强度
    perf       --stock 名称=日线 ...（≤6）[--bench 名称=日线] [--days 120]   归一化走势 + 回撤对比
    cashflow   cashflow.json                                 净利润 / 经营现金流 / 自由现金流
    growth     cashflow.json                                 收入 vs 应收增速
    chips      个股日线 [--main-force main_force.json] [--float-shares N]  筹码分布 + 阶段
    card       verdict.json --kline 个股日线 [--indicators x.json --cashflow x.json --resonance x.json --main-force x.json]
    scores     scores.json [--top 15]                        候选股研究优先级
    allocation 持仓.csv（code,name,industry,weight）[--max-weight 0.1 --max-industry 0.25]
    heatmap    行业.csv --columns ret_5d=近5日,ret_20d=近20日 [--sort ret_20d]   手工整理的行业收益表
    valuation  估值.csv --column pe_ttm                      估值走势 + 历史分位带（需要自备历史估值）

*.json 是对应分析脚本 --format json 的输出（analyze.py 已写在各目录的 analysis/ 下）；日线可以是 fuyao JSON 或 CSV。
图表选型见 references/charts.md。
"""
from __future__ import annotations

import argparse
import csv
from pathlib import Path

import viz
from _common import load_bars, load_series, num, pair, read_json
from main_force import analyze as main_force_analyze, chip_distribution


def theme(svg: str, mode: str) -> str:
    return svg if mode == "auto" else svg.replace("<svg ", f'<svg data-theme="{mode}" ', 1)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    names = ("regime", "breadth", "sectors", "daily", "nteam", "kline", "perf", "cashflow", "growth", "chips", "card", "scores",
             "allocation", "heatmap", "valuation")
    p = {name: sub.add_parser(name) for name in names}
    for k in ("regime", "breadth", "sectors", "daily", "nteam", "cashflow", "growth", "card", "scores"):
        p[k].add_argument("json")
    p["sectors"].add_argument("--top", type=int, default=14)
    p["nteam"].add_argument("--bench", required=True)
    p["nteam"].add_argument("--days", type=int, default=60)
    p["kline"].add_argument("csv")
    p["kline"].add_argument("--bench")
    p["kline"].add_argument("--days", type=int, default=120)
    p["kline"].add_argument("--title", default="")
    p["perf"].add_argument("--stock", type=pair, action="append", required=True)
    p["perf"].add_argument("--bench", type=pair)
    p["perf"].add_argument("--days", type=int, default=120)
    p["perf"].add_argument("--title", default="区间表现对比")
    p["chips"].add_argument("csv")
    p["chips"].add_argument("--main-force")
    p["chips"].add_argument("--float-shares", type=float)
    p["chips"].add_argument("--title", default="")
    for k in ("kline", "indicators", "cashflow", "resonance", "main-force"):
        p["card"].add_argument(f"--{k}")
    p["scores"].add_argument("--top", type=int, default=15)
    p["allocation"].add_argument("csv")
    p["allocation"].add_argument("--max-weight", type=float, default=0.10)
    p["allocation"].add_argument("--max-industry", type=float, default=0.25)
    p["heatmap"].add_argument("csv")
    p["heatmap"].add_argument("--columns", required=True, help="列名=表头，逗号分隔")
    p["heatmap"].add_argument("--sort")
    p["heatmap"].add_argument("--title", default="行业涨跌热力图")
    p["valuation"].add_argument("csv")
    p["valuation"].add_argument("--column", default="pe_ttm")
    p["valuation"].add_argument("--title", default="")
    for sp in p.values():
        sp.add_argument("-o", "--output", required=True)
        sp.add_argument("--theme", choices=("auto", "light", "dark"), default="auto")
    a = ap.parse_args()

    if a.cmd == "regime":
        svg = viz.regime(read_json(a.json))
    elif a.cmd == "breadth":
        data = read_json(a.json)
        svg = viz.breadth_history([h for h in data.get("history") or [] if h.get("above_ma60") is not None or h.get("pct_above_ma60") is not None])
    elif a.cmd == "sectors":
        svg = viz.sector_table(read_json(a.json), a.top)
    elif a.cmd == "daily":
        svg = viz.daily_moves(read_json(a.json))
    elif a.cmd == "nteam":
        svg = viz.national_team(load_bars(a.bench), read_json(a.json), a.days)
    elif a.cmd == "kline":
        svg = viz.kline(load_bars(a.csv), load_bars(a.bench) if a.bench else None, a.days, a.title or Path(a.csv).stem)
    elif a.cmd == "perf":
        svg = viz.performance([(n, load_bars(f)) for n, f in a.stock],
                              (a.bench[0], load_bars(a.bench[1])) if a.bench else None, a.days, a.title)
    elif a.cmd == "cashflow":
        svg = viz.cashflow(read_json(a.json))
    elif a.cmd == "growth":
        svg = viz.growth_gap(read_json(a.json))
    elif a.cmd == "chips":
        bars = load_bars(a.csv)
        res = read_json(a.main_force) if a.main_force else main_force_analyze(bars, a.float_shares)
        svg = viz.chips(bars, chip_distribution(bars, a.float_shares), res, a.title or f"{Path(a.csv).stem} 筹码分布")
    elif a.cmd == "card":
        load = lambda x: read_json(x) if x else None  # noqa: E731
        svg = viz.stock_card(read_json(a.json), load_bars(a.kline) if a.kline else None, load(a.indicators), load(a.cashflow),
                             load(a.resonance), load(a.main_force))
    elif a.cmd == "scores":
        svg = viz.scores(read_json(a.json), a.top)
    elif a.cmd == "allocation":
        with open(a.csv, newline="", encoding="utf-8-sig") as f:
            hold = [{**r, "weight": num(r["weight"])} for r in csv.DictReader(f)]
        svg = viz.allocation(hold, a.max_weight, a.max_industry)
    elif a.cmd == "heatmap":
        cols = [pair(c) for c in a.columns.split(",")]
        with open(a.csv, newline="", encoding="utf-8-sig") as f:
            rows = [{"industry": r["industry"], **{c: num(r.get(c)) for c, _ in cols}} for r in csv.DictReader(f)]
        svg = viz.sector_heatmap(rows, cols, a.sort, a.title)
    else:
        svg = viz.valuation_band(load_series(a.csv, a.column), a.column, a.title or f"{Path(a.csv).stem} 估值分位")

    Path(a.output).parent.mkdir(parents=True, exist_ok=True)
    Path(a.output).write_text(theme(svg, a.theme), encoding="utf-8")
    print(f"已写入 {a.output}")


if __name__ == "__main__":
    main()
