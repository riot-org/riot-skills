#!/usr/bin/env python3
"""一条命令跑完整条分析链，避免手工串脚本时传错文件或漏步骤。

用法:
    # 1 大盘：市场状态 + 板块强弱 + 稳市资金 + 当日复盘
    python3 scripts/analyze.py market --dir work/2026-12-07/market [--charts]

    # 2 个股：趋势与位置 + 现金流排雷 + 主力行为 + 四层共振 → 结论
    python3 scripts/analyze.py stock --dir work/2026-12-07/300750.SZ --market work/2026-12-07/market [--charts]

    # 3 多只候选：逐只分析后排序
    python3 scripts/analyze.py stocks --market work/2026-12-07/market work/2026-12-07/300750.SZ work/2026-12-07/600519.SH [--charts]

    # 4 生成报告草稿（report.json），再用 render_report.py 出 report.md / report.html
    python3 scripts/analyze.py report --market work/2026-12-07/market work/2026-12-07/300750.SZ ... --out reports/2026-12-07

--dir 是 fuyao.py market / stock 落盘的目录（或按同样布局手工放好的文件）。
结果写到各目录的 analysis/ 下（JSON + summary.md，加 --charts 时还有 charts/*.svg），同时把 Markdown 摘要打印出来。
个股分析会复用 market 目录里已有的 analysis 结果；没有就现算。
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path
from types import SimpleNamespace

import cashflow_quality
import daily_moves
import indicators
import main_force
import market_regime
import national_team
import resonance
import score as score_mod
import sectors as sec_mod
from _chart import save_chart
from _common import items_of, load_bar_dir, load_data, read_json, warn, write_json


def _chart(svg_fn, path: Path, enabled: bool) -> str | None:
    if not enabled:
        return None
    try:
        save_chart(svg_fn(), str(path))
        return str(path.resolve())
    except Exception as e:  # 出图失败不影响分析
        warn(f"图表 {path.name} 生成失败：{e}")
        return None


def run_market(market_dir: str, charts: bool = False, date: str | None = None, quiet: bool = False) -> dict:
    d = Path(market_dir)
    out = d / "analysis"
    ns = SimpleNamespace(dir=market_dir, bench=None, bench_name=None, index=None, sectors=None, snapshot=None, limit_stats=None,
                         limit_up=None, limit_down=None, limit_break=None, input=None, date=date)
    regime = market_regime.run(ns)
    secs = sec_mod.run_dir(market_dir)
    nt = national_team.run_dir(market_dir)
    write_json(out / "national_team.json", nt)
    daily = daily_moves.analyze_dir(market_dir, 8, str(out / "national_team.json"), date)
    write_json(out / "regime.json", regime)
    write_json(out / "sectors.json", secs)
    write_json(out / "daily.json", daily)
    made = {}
    if charts:
        import viz
        made["regime"] = _chart(lambda: viz.regime(regime), out / "charts" / "regime.svg", True)
        if secs.get("sectors"):
            made["sectors"] = _chart(lambda: viz.sector_table(secs, 14), out / "charts" / "sectors.svg", True)
        picked = market_regime.pick_bench(load_bar_dir(d / "indices", 70))
        if picked and nt.get("window"):
            made["national_team"] = _chart(lambda: viz.national_team(picked[2], nt, 60), out / "charts" / "national_team.svg", True)
        if daily.get("sectors"):
            made["daily"] = _chart(lambda: viz.daily_moves(daily), out / "charts" / "daily.svg", True)
    md = "\n\n".join([market_regime.to_markdown(regime), sec_mod.to_markdown(secs), national_team.to_markdown(nt), daily_moves.to_markdown(daily)])
    if made:
        md += "\n\n图表：\n" + "\n".join(f"- {k}: {v}" for k, v in made.items() if v)
    (out / "summary.md").write_text(md + "\n", encoding="utf-8")
    if not quiet:
        print(md)
        print(f"\n结果已写入 {out}", file=sys.stderr)
    return {"regime": regime, "sectors": secs, "national_team": nt, "daily": daily, "charts": made, "dir": str(out)}


def load_market(market_dir: str | None) -> dict:
    """优先读已有的大盘分析结果；没有就现算（不出图）。"""
    if not market_dir:
        return {}
    out = Path(market_dir) / "analysis"
    if all((out / f).exists() for f in ("regime.json", "sectors.json", "national_team.json")):
        return {"regime": read_json(out / "regime.json"), "sectors": read_json(out / "sectors.json"),
                "national_team": read_json(out / "national_team.json")}
    return run_market(market_dir, quiet=True)


def one_line(res: dict, ind: dict, cf: dict | None) -> str:
    c = res["conclusion"]
    if c == "回避":
        return res["avoid_reasons"][0]
    if c == "观察等待":
        layers = "、".join(dict.fromkeys(w["layer"] for w in res["wait_reasons"]))
        return f"{ind['setup']['label']}，还差：{layers}"
    if c == "优先研究":
        return f"{ind['setup']['label']}、位置{ind['heat']['label']}，四层共振"
    return "数据不足"


def run_stock(stock_dir: str, market_dir: str | None, charts: bool = False, extra: str | None = None, events: str | None = None,
              float_shares: float | None = None, market: dict | None = None, quiet: bool = False) -> dict:
    d = Path(stock_dir)
    out = d / "analysis"
    market = market if market is not None else load_market(market_dir)
    regime, secs = market.get("regime"), market.get("sectors")
    ind, files = indicators.run_dir(stock_dir, market_dir)
    sector_row = resonance.find_sector(secs, ind)
    industry_name = (ind.get("industry") or {}).get("name")
    if any((d / f"{k}_annual.json").exists() for k in ("income", "cashflow")):
        cf = cashflow_quality.run_dir(stock_dir, extra, industry_name)
    elif (d / "financials.json").exists():   # 手工整理的财务数据（东方财富兜底）
        m = read_json(d / "financials.json")
        cf = cashflow_quality.assess(cashflow_quality._year_rows_from_manual(m), [],
                                     {"code": ind["code"], "name": ind["name"], "industry": industry_name or m.get("industry", ""),
                                      "source": m.get("source")}, {**(m.get("extra") or {}), **(read_json(extra) if extra else {})})
    else:
        cf = None
    mf, bars = main_force.run_dir(stock_dir, market_dir, float_shares, events, sector_row)
    res = resonance.analyze(regime, secs, ind, cf, mf, sector_row)
    val = None
    if (d / "valuation.json").exists():
        rows = items_of(load_data(d / "valuation.json"))
        val = rows[0] if rows else None
    ref = ind.get("vs_industry") or ind.get("vs_bench") or {}
    verdict = {
        "code": ind["code"], "name": ind["name"], "date": ind["date"], "industry": (ind.get("industry") or {}).get("name"),
        "conclusion": res["conclusion"], "level": res["level"], "yes_count": res["yes_count"],
        "one_line": one_line(res, ind, cf),
        "setup": ind["setup"], "heat": ind["heat"], "gate": ind["gate"],
        "sector": ({**res["sector"], "gate": sector_row["gate"], "rank_pct": sector_row["rank_pct"], "class": sector_row["class"]}
                   if sector_row else None),
        "market": {"regime": regime.get("regime"), "regime_label": regime.get("regime_label")} if regime else None,
        "cashflow": {"status": cf["status"], "score": cf.get("score"), "label": cf.get("label"), "applicable": cf.get("applicable", True)} if cf else None,
        "participation": {k: mf["participation"][k] for k in ("verdict", "label", "institution", "hot_money", "basis")},
        "distribution_risk": mf["distribution_risk"]["label"], "phase": mf["phase_short"],
        "valuation": val,
        "metrics": {"close": ind["close"], "ret_20d": ind["ret_20d"], "ret_60d": ind["ret_60d"], "dist_ma60": ind["dist_ma60"],
                    "excess_60d": ref.get("excess_60d"), "excess_120d": ref.get("excess_120d"), "ma60_slope": ind["ma60_slope"],
                    "max_drawdown_120d": ind["max_drawdown_120d"], "rel_volume": ind["rel_volume"], "avg_amount_20d": ind["avg_amount_20d"],
                    "atr14": ind["atr14"], "ma20": ind["ma20"], "ma60": ind["ma60"]},
        "avoid_reasons": res["avoid_reasons"], "wait_reasons": res["wait_reasons"], "upgrade_conditions": res["upgrade_conditions"],
        "notes": res["notes"], "invalidation": res.get("invalidation", []), "warnings": ind["warnings"],
    }
    verdict["score"] = score_mod.score_one(verdict, read_json(score_mod.DEFAULT_CONFIG))
    for name, obj in (("indicators", ind), ("cashflow", cf), ("main_force", mf), ("resonance", res), ("verdict", verdict)):
        if obj is not None:
            write_json(out / f"{name}.json", obj)
    title = f"{ind['name']} {ind['code']}".strip()
    made = {}
    if charts:
        import viz
        bench = files.get("bench")
        made["kline"] = _chart(lambda: viz.kline(bars, bench, 120, title), out / "charts" / "kline.svg", True)
        made["chips"] = _chart(lambda: viz.chips(bars, main_force.chip_distribution(bars, float_shares), mf, f"{title} 筹码分布"),
                               out / "charts" / "chips.svg", True)
        if cf and cf.get("years") and cf.get("applicable"):
            made["cashflow"] = _chart(lambda: viz.cashflow(cf), out / "charts" / "cashflow.svg", True)
        made["card"] = _chart(lambda: viz.stock_card(verdict, bars, ind, cf, res, mf), out / "charts" / "card.svg", True)
    parts = [resonance.to_markdown(res, title), indicators.to_markdown(ind, title)]
    if cf:
        parts.append(cashflow_quality.to_markdown(cf))
    else:
        parts.append(f"### {title} 现金流与排雷：未检查\n\n没有财务报表文件（income/balance/cashflow_annual.json），结论最高为观察等待。")
    parts.append(main_force.to_markdown(mf, title))
    if val:
        v = "，".join(f"{k.upper()} {val[k]:.1f}" for k in ("pe_ttm", "pb_mrq", "ps_ttm", "pcf_ttm") if isinstance(val.get(k), (int, float)))
        parts.append(f"### {title} 估值快照\n\n{v or '无'}\n\n> 估值只用来识别透支，低估值不是买入理由；数据源没有历史估值，不做分位判断。")
    md = "\n\n".join(parts)
    if made:
        md += "\n\n图表：\n" + "\n".join(f"- {k}: {v}" for k, v in made.items() if v)
    (out / "summary.md").write_text(md + "\n", encoding="utf-8")
    if not quiet:
        print(md)
        print(f"\n结果已写入 {out}", file=sys.stderr)
    return {"verdict": verdict, "indicators": ind, "cashflow": cf, "main_force": mf, "resonance": res, "charts": made, "dir": str(out)}


def run_stocks(stock_dirs: list[str], market_dir: str, charts: bool = False) -> dict:
    market = load_market(market_dir)
    verdicts, cards = [], {}
    for sd in stock_dirs:
        try:
            res = run_stock(sd, market_dir, charts, market=market, quiet=True)
            verdicts.append(res["verdict"])
            cards[res["verdict"]["code"]] = res["charts"].get("card")
        except SystemExit as e:
            warn(f"{sd} 分析失败（{e}），已跳过")
    ranked = score_mod.rank(verdicts, read_json(score_mod.DEFAULT_CONFIG))
    out = Path(market_dir) / "analysis"
    write_json(out / "scores.json", ranked)
    regime = market.get("regime") or {}
    head = f"市场状态：{regime.get('regime_label', '未知')}（个股结论上限：{regime.get('max_conclusion', '—')}）\n\n"
    print(head + score_mod.to_markdown(ranked))
    for v in verdicts:
        print(f"\n- {v['name']} {v['code']}：**{v['conclusion']}** — {v['one_line']}")
        for x in v["upgrade_conditions"][:3]:
            print(f"  - 等：{x}")
        if cards.get(v["code"]):
            print(f"  - 个股卡片：{cards[v['code']]}")
    print(f"\n各股明细见各自目录的 analysis/summary.md；排序结果已写入 {out / 'scores.json'}", file=sys.stderr)
    return {"scores": ranked, "verdicts": verdicts}


def build_report(stock_dirs: list[str], market_dir: str, out_dir: str, title: str | None) -> Path:
    """把分析结果拼成 render_report.py 的输入（report.json）。叙述性字段先按脚本结果填好，可以再手工补充。"""
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    market = run_market(market_dir, quiet=True)
    res = run_stocks(stock_dirs, market_dir) if stock_dirs else {"verdicts": []}
    regime = market["regime"]

    def rel(p) -> str:
        import os
        return os.path.relpath(Path(p).resolve(), out.resolve())
    cands = []
    for sd, v in zip(stock_dirs, res["verdicts"]):
        a = Path(sd) / "analysis"
        cf = read_json(a / "cashflow.json") if (a / "cashflow.json").exists() else None
        mf = read_json(a / "main_force.json")
        supports = []
        if v["gate"]["passed"]:
            supports.append(f"趋势门槛通过，{v['setup']['label']}")
        if cf:
            supports += cf.get("positives", [])[:2]
        if v["participation"]["verdict"] in ("joint", "institution"):
            supports.append(v["participation"]["label"])
        risks = list(v["avoid_reasons"]) + [w["why"] for w in v["wait_reasons"]][:3] + v["notes"][:2]
        if cf:
            risks += [f for f in cf.get("flags", []) if not f.startswith("未通过")][:2]
        cands.append({
            "code": v["code"], "name": v["name"], "industry": v.get("industry"),
            "kline_csv": rel(Path(sd) / "kline.json"), "indicators": rel(a / "indicators.json"),
            **({"cashflow": rel(a / "cashflow.json")} if cf else {}),
            "main_force": rel(a / "main_force.json"), "resonance": rel(a / "resonance.json"), "verdict": rel(a / "verdict.json"),
            "conclusion": v["conclusion"], "supports": supports[:4] or ["（暂无）"], "risks": risks[:5] or ["（暂无）"],
            "to_verify": ["近期公告：解禁、减持、定增、可转债转股", "最新一期财报与业绩预告"] + ([] if mf["participation"]["basis"] == "披露" else ["龙虎榜与机构持仓变化"]),
            "invalidation": v["invalidation"] or ["不适用（未进入可买入研究）"],
            "watch_zone": "；".join(v["upgrade_conditions"][:3]) if v["conclusion"] == "观察等待" else None,
        })
    picked = market_regime.pick_bench(load_bar_dir(Path(market_dir) / "indices", 70))
    report = {
        "_comment": "由 analyze.py report 生成的草稿：结论来自 resonance.py，不要手工改成更高档位；summary、supports/risks/to_verify 可以补充。",
        "title": title or f"A 股研究报告 {regime.get('date') or ''}".strip(),
        "analysis_date": regime.get("date"), "data_cutoff": f"{regime.get('date')} 收盘",
        "financials_as_of": "各公司最新已披露年报及季报（披露日见现金流表）",
        "sources": [{"item": "行情、板块、涨跌停、龙虎榜、财报", "source": "fuyao（同花顺金融数据）", "as_of": regime.get("date")}],
        "market": rel(Path(market["dir"]) / "regime.json"), "sectors": rel(Path(market["dir"]) / "sectors.json"),
        "daily": rel(Path(market["dir"]) / "daily.json"),
        "national_team": {"json": rel(Path(market["dir"]) / "national_team.json"),
                          **({"bench_csv": rel(Path(market_dir) / "indices" / f"{picked[0]}.json")} if picked else {})},
        "scores": rel(Path(market["dir"]) / "scores.json") if stock_dirs else None,
        "universe": {"scope": f"{len(cands)} 只指定股票" if cands else "仅大盘", "filters": [
            "排雷红线：ST、净资产为负、触及退市财务指标、经营现金流持续为负、连续亏损、审计意见非标",
            "现金流充足门槛：近 3 年经营现金流全正、合计 ÷ 净利润 ≥ 0.8、自由现金流合计为正、偿债不靠再融资",
            "趋势门槛：收盘在 MA60 上方、MA60 向上、近 60 日跑赢行业"], "excluded": []},
        "candidates": cands,
        "risk_plan": {"position_limits": ["单笔风险不超过权益的 0.5%，单股不超过 10%，单行业不超过 25%（position_size.py 测算）",
                                          "市场状态不是趋势扩散/结构性行情时不开新仓"],
                      "exit_triggers": ["个股失效条件触发", "市场状态转为风险收缩或指数与广度背离", "最新财报显示现金流或利润转差"]},
        "summary": "",
    }
    path = out / "report.json"
    write_json(path, report)
    print(f"报告草稿：{path}\n下一步：补充 summary 等叙述后运行  python3 {Path(__file__).parent / 'render_report.py'} {path} --out-dir {out}")
    return path


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("market"); p.add_argument("--dir", required=True); p.add_argument("--charts", action="store_true")
    p.add_argument("--date", help="只用该日期及之前的数据")
    p = sub.add_parser("stock"); p.add_argument("--dir", required=True); p.add_argument("--market"); p.add_argument("--charts", action="store_true")
    p.add_argument("--extra", help="手工补充的财务信息（有息负债、审计意见、金融业监管指标）")
    p.add_argument("--events", help="手工补充的披露信息（股东户数、机构持仓、大宗、减持）")
    p.add_argument("--float-shares", type=float)
    p = sub.add_parser("stocks"); p.add_argument("dirs", nargs="+"); p.add_argument("--market", required=True); p.add_argument("--charts", action="store_true")
    p = sub.add_parser("report"); p.add_argument("dirs", nargs="*"); p.add_argument("--market", required=True); p.add_argument("--out", required=True)
    p.add_argument("--title")
    a = ap.parse_args()
    if a.cmd == "market":
        run_market(a.dir, a.charts, a.date)
    elif a.cmd == "stock":
        if not a.market:
            warn("没有给 --market：缺大盘、板块和资金证据，结论最高为观察等待")
        run_stock(a.dir, a.market, a.charts, a.extra, a.events, a.float_shares)
    elif a.cmd == "stocks":
        run_stocks(a.dirs, a.market, a.charts)
    else:
        build_report(a.dirs, a.market, a.out, a.title)


if __name__ == "__main__":
    main()
