#!/usr/bin/env python3
"""板块强弱与主线识别（SKILL.md 第 3 步「再看板块」）。

用法:
    python3 scripts/sectors.py --dir work/2026-12-07/market [--top 12] [--format json|md] [--chart sectors.svg]
    python3 scripts/sectors.py --sectors 行业指数目录 --bench 中证全指.json [--limit-up limit_up.json] [--stock-industry stock_industry.json]

每个板块从它自己的指数日线算出：当日涨跌与日内位置、量能（当日成交额 / 前 20 日均值）、5/20/60 日涨幅、
相对基准的超额、是否站上 MA20/MA60、MA60 方向。再按下面的规则分类：
    主线  趋势成立（MA60 上方 + MA60 向上 + 60 日超额为正）且 60 日超额排在趋势成立板块的前 5、近 20 日超额不为负
    强势  趋势成立但不在前 5
    退潮  60 日超额仍为正，但已跌回 MA20 下方或近 20 日明显跑输（前期主线在降温）
    修复  趋势没成立，但近 20 日明显跑赢且站上 MA20（反弹，未确认）
    弱势  MA60 下方且 MA60 向下
给了涨停池和“个股→行业”映射时，再统计每个板块近 5 日涨停家次和最高连板（短线资金是否在做这个方向）；
给了龙虎榜时，汇总板块内上榜个股的机构/游资净买入（披露数据）。

为什么先看板块：2021–2026 年的样本里，趋势延续在板块层面比个股层面明显（见 references/method.md）。
"""
from __future__ import annotations

import argparse
from collections import defaultdict
from pathlib import Path

from _chart import save_chart
from _common import Bar, dump_json, fmt_pct, items_of, load_bar_dir, load_bars, load_data, num, sma, warn

from market_regime import pick_bench

LEADERS = 5
HOT_LIMIT_UP_5D, HOT_BOARD = 5, 3      # 板块近 5 日涨停 ≥5 家次，或最高连板 ≥3：短线资金活跃
LABELS = {"leader": "主线", "strong": "强势", "fading": "退潮", "repair": "修复", "weak": "弱势", "neutral": "中性"}


def sector_metrics(name: str, code: str, bars: list[Bar], bench: dict[str, float]) -> dict | None:
    """单个板块指数的强弱指标；数据不足 70 根返回 None。"""
    if len(bars) < 70:
        return None
    closes = [b.close for b in bars]
    c, prev = closes[-1], closes[-2]
    last = bars[-1]
    ma20, ma60 = sma(closes, 20), sma(closes, 60)
    amounts = [b.amount for b in bars]

    def ret(n):
        return c / closes[-n - 1] - 1 if len(closes) > n else None

    def excess(n):
        if len(bars) <= n or last.date not in bench or bars[-n - 1].date not in bench:
            return None
        return ret(n) - (bench[last.date] / bench[bars[-n - 1].date] - 1)
    a20 = [a for a in amounts[-21:-1] if a]
    a60 = [a for a in amounts[-61:-1] if a]
    m = {
        "code": code, "name": name, "date": last.date,
        "pct": c / prev - 1, "open_pct": last.open / prev - 1, "high_pct": last.high / prev - 1, "low_pct": last.low / prev - 1,
        "amount": last.amount,
        "amount_ratio": last.amount / (sum(a20) / len(a20)) if last.amount and len(a20) >= 10 else None,
        "amount_20_60": (sum(a20) / len(a20)) / (sum(a60) / len(a60)) if len(a20) >= 10 and len(a60) >= 30 else None,
        "ret_5d": ret(5), "ret_20d": ret(20), "ret_60d": ret(60),
        "excess_20d": excess(20), "excess_60d": excess(60),
        "above_ma20": c > ma20[-1], "above_ma60": c > ma60[-1],
        "ma60_slope": ma60[-1] / ma60[-11] - 1, "dist_ma60": c / ma60[-1] - 1,
        "new_high_60d": c >= max(closes[-60:]),
    }
    m["gate"] = bool(m["above_ma60"] and m["ma60_slope"] > 0 and (m["excess_60d"] or 0) > 0)
    return m


def limit_up_by_sector(pools: list[tuple[str, list[dict]]], mapping: dict[str, str]) -> dict[str, dict]:
    """涨停池（按日）+ 个股→行业 → 每个行业近 N 日涨停家次、最高连板、当日涨停。"""
    out: dict[str, dict] = defaultdict(lambda: {"limit_up_5d": 0, "limit_up_today": 0, "max_board": 0, "stocks": []})
    if not pools:
        return out
    latest = max(d for d, _ in pools)
    for d, rows in pools:
        for r in rows:
            sec = mapping.get(r.get("thscode"))
            if not sec:
                continue
            o = out[sec]
            o["limit_up_5d"] += 1
            board = int(num(r.get("continue_day_cnt")) or 1)
            o["max_board"] = max(o["max_board"], board)
            if d == latest:
                o["limit_up_today"] += 1
                o["stocks"].append({"name": r.get("name"), "board": board, "reason": r.get("limit_up_reason")})
    return out


def load_mapping(path: str | None, kind: str = "industry") -> dict[str, str]:
    """ths-index-list-by-stock 的返回 → {个股代码: 行业指数代码}（取第一个行业）。"""
    if not path or not Path(path).exists():
        return {}
    out = {}
    for g in items_of(load_data(path)):
        lst = [x for x in g.get("index_list") or [] if x.get("type", kind) == kind]
        if lst:
            out[g["thscode"]] = lst[0]["thscode"]
    return out


def load_pools(today_file: str | None, hist_dir: str | None) -> list[tuple[str, list[dict]]]:
    pools = []
    if hist_dir and Path(hist_dir).is_dir():
        for f in sorted(Path(hist_dir).glob("*.json")):
            pools.append((f.stem, items_of(load_data(f))))
    if today_file and Path(today_file).exists():
        pools.append(("9999-today", items_of(load_data(today_file))))
    return pools[-5:]


def lhb_by_sector(lhb_dir: str | None, mapping: dict[str, str]) -> dict[str, dict]:
    """龙虎榜（近几日）按行业汇总机构/游资净买入（元）。同一股票同日的 1 日榜和 3 日榜只算 1 日榜。"""
    out: dict[str, dict] = defaultdict(lambda: {"lhb_org_net": 0.0, "lhb_hot_net": 0.0, "lhb_stocks": 0})
    if not lhb_dir or not Path(lhb_dir).is_dir():
        return out
    for f in sorted(Path(lhb_dir).glob("*.json")):
        data = load_data(f)
        seen = set()
        rows = sorted((data or {}).get("stock_items") or [], key=lambda r: num(r.get("range_days")) or 1)
        for r in rows:
            code = r.get("thscode")
            sec = mapping.get(code)
            if not sec or code in seen:
                continue
            seen.add(code)
            o = out[sec]
            o["lhb_org_net"] += num(r.get("org_net_value")) or 0.0
            o["lhb_hot_net"] += num(r.get("hot_money_net_value")) or 0.0
            o["lhb_stocks"] += 1
    return out


def classify(rows: list[dict]) -> None:
    passed = sorted([r for r in rows if r["gate"]], key=lambda r: -(r["excess_60d"] or 0))
    leaders = [r["code"] for r in passed if (r["excess_20d"] or 0) >= 0][:LEADERS]
    for r in rows:
        e20, e60 = r["excess_20d"] or 0, r["excess_60d"] or 0
        if r["code"] in leaders:
            r["class"] = "leader"
        elif r["gate"]:
            r["class"] = "strong" if (r["above_ma20"] and e20 > -0.03) else "fading"
        elif e60 > 0 and (not r["above_ma20"] or e20 < -0.03):
            r["class"] = "fading"
        elif not r["above_ma60"] and r["ma60_slope"] < 0:
            r["class"] = "repair" if (e20 > 0.03 and r["above_ma20"]) else "weak"
        elif e20 > 0.03 and r["above_ma20"]:
            r["class"] = "repair"
        else:
            r["class"] = "neutral"
        r["class_label"] = LABELS[r["class"]]


def analyze(sectors: dict[str, tuple[str, list[Bar]]], bench_name: str, bench_bars: list[Bar],
            pools: list[tuple[str, list[dict]]] | None = None, mapping: dict[str, str] | None = None,
            lhb_dir: str | None = None) -> dict:
    bench = {b.date: b.close for b in bench_bars}
    rows = [m for code, (name, bars) in sectors.items() if (m := sector_metrics(name, code, bars, bench))]
    if not rows:
        return {"date": None, "sectors": [], "leaders": [], "notes": ["没有可用的板块指数日线（每个至少 70 根）"]}
    asof = max(r["date"] for r in rows)
    stale = [r["name"] for r in rows if r["date"] != asof]
    rows = [r for r in rows if r["date"] == asof]
    classify(rows)
    lu = limit_up_by_sector(pools or [], mapping or {})
    lhb = lhb_by_sector(lhb_dir, mapping or {})
    have_lu, have_lhb = bool(pools and mapping), bool(lhb)
    for r in rows:
        if have_lu:
            x = lu.get(r["code"], {"limit_up_5d": 0, "limit_up_today": 0, "max_board": 0, "stocks": []})
            r.update({"limit_up_5d": x["limit_up_5d"], "limit_up_today": x["limit_up_today"], "max_board": x["max_board"],
                      "limit_up_stocks": sorted(x["stocks"], key=lambda s: -s["board"])[:5]})
            r["hot_money_active"] = x["limit_up_5d"] >= HOT_LIMIT_UP_5D or x["max_board"] >= HOT_BOARD
        else:
            r["hot_money_active"] = None
        if have_lhb and r["code"] in lhb:
            r.update(lhb[r["code"]])
        # “中军”代理：板块指数（市值加权，由大市值成分主导）趋势成立且近 20 日成交较前 60 日放大
        r["core_trend"] = bool(r["gate"] and (r["amount_20_60"] is None or r["amount_20_60"] >= 1.0))
    rows.sort(key=lambda r: -(r["excess_60d"] if r["excess_60d"] is not None else -9))
    for i, r in enumerate(rows):
        r["rank_60d"] = i + 1
        r["rank_pct"] = 1 - i / max(1, len(rows) - 1)
    n = len(rows)
    notes = []
    if stale:
        notes.append(f"{len(stale)} 个板块的最新日期早于 {asof}，已忽略：{'、'.join(stale[:5])}")
    if not have_lu:
        notes.append("没有涨停池或个股→行业映射：板块内短线资金（涨停梯队）是否活跃未知")
    leaders = [r for r in rows if r["class"] == "leader"]
    return {
        "date": asof, "benchmark": bench_name, "count": n,
        "breadth": {"above_ma60": sum(r["above_ma60"] for r in rows) / n, "above_ma20": sum(r["above_ma20"] for r in rows) / n,
                    "gate_pass": sum(r["gate"] for r in rows) / n, "up_today": sum(r["pct"] > 0 for r in rows) / n},
        "leaders": [r["name"] for r in leaders],
        "fading": [r["name"] for r in rows if r["class"] == "fading"],
        "repair": [r["name"] for r in rows if r["class"] == "repair"],
        "sectors": rows, "notes": notes,
        "caveat": "“主线”是按趋势和相对强度排出来的，说明资金目前在这些方向上，不说明还会继续涨；主线只在市场处于趋势扩散时有明显的延续性。",
    }


def find(result: dict, key: str) -> dict | None:
    """按代码或名称找板块行。"""
    for r in result.get("sectors") or []:
        if key in (r["code"], r["name"]):
            return r
    return None


def to_markdown(r: dict, top: int = 12) -> str:
    if not r.get("sectors"):
        return "### 板块强弱\n\n" + "\n".join(f"- {n}" for n in r.get("notes", []))
    b = r["breadth"]
    lines = [f"### 板块强弱（{r['date']}，{r['count']} 个板块，基准 {r['benchmark']}）", "",
             f"- 站上 MA60 的板块 {b['above_ma60']:.0%}，站上 MA20 {b['above_ma20']:.0%}，趋势成立 {b['gate_pass']:.0%}，今日上涨 {b['up_today']:.0%}",
             f"- 主线：{'、'.join(r['leaders']) or '没有（没有板块同时满足趋势成立和持续跑赢）'}",
             f"- 退潮：{'、'.join(r['fading'][:8]) or '无'}"]
    if r["repair"]:
        lines.append(f"- 修复中（未确认）：{'、'.join(r['repair'][:8])}")
    has_lu = any(x.get("limit_up_5d") is not None for x in r["sectors"])
    head = "| 排名 | 板块 | 分类 | 今日 | 20 日 | 60 日 | 60 日超额 | 距 MA60 | 量能(倍) |" + (" 近5日涨停 | 最高连板 |" if has_lu else "")
    lines += ["", head, "| --- " * (9 + (2 if has_lu else 0)) + "|"]
    rows = r["sectors"]
    show = rows[:top] + ([None] + rows[-min(5, max(0, len(rows) - top)):] if len(rows) > top else [])
    for x in show:
        if x is None:
            lines.append("| … | … | | | | | | | |" + (" | |" if has_lu else ""))
            continue
        ar = x.get("amount_ratio")
        row = (f"| {x['rank_60d']} | {x['name']} | {x['class_label']} | {fmt_pct(x['pct'], 2)} | {fmt_pct(x['ret_20d'])} | {fmt_pct(x['ret_60d'])} | "
               f"{fmt_pct(x['excess_60d'])} | {fmt_pct(x['dist_ma60'])} | {'—' if ar is None else f'{ar:.2f}'} |")
        if has_lu:
            row += f" {x.get('limit_up_5d', '—')} | {x.get('max_board') or '—'} |"
        lines.append(row)
    for n in r.get("notes", []):
        lines.append(f"\n> {n}")
    lines.append(f"\n> {r['caveat']}")
    return "\n".join(lines)


def run_dir(directory: str, bench_path: str | None = None) -> dict:
    d = Path(directory)
    sectors = load_bar_dir(d / "sectors", 70)
    if bench_path:
        bench_name, bench = Path(bench_path).stem, load_bars(bench_path)
    else:
        picked = pick_bench(load_bar_dir(d / "indices", 70))
        if not picked:
            return {"date": None, "sectors": [], "leaders": [], "notes": ["没有基准指数日线，无法计算板块超额"]}
        _, bench_name, bench = picked
    mapping = load_mapping(str(d / "stock_industry.json"))
    pools = load_pools(str(d / "limit_up.json"), str(d / "limit_up_hist"))
    return analyze(sectors, bench_name, bench, pools, mapping, str(d / "lhb"))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dir", help="fuyao.py market 输出目录")
    ap.add_argument("--sectors", help="行业指数日线目录（不用 --dir 时）")
    ap.add_argument("--bench", help="基准指数日线")
    ap.add_argument("--limit-up", dest="limit_up", help="当日涨停池 JSON")
    ap.add_argument("--limit-up-hist", dest="limit_up_hist", help="前几日涨停池目录（按日期命名）")
    ap.add_argument("--stock-industry", dest="stock_industry", help="个股→行业映射 JSON")
    ap.add_argument("--lhb", help="龙虎榜目录（按日期命名）")
    ap.add_argument("--top", type=int, default=12)
    ap.add_argument("--chart")
    ap.add_argument("--format", choices=("json", "md"), default="json")
    a = ap.parse_args()
    if a.dir:
        r = run_dir(a.dir, a.bench)
    elif a.sectors and a.bench:
        r = analyze(load_bar_dir(a.sectors, 70), Path(a.bench).stem, load_bars(a.bench),
                    load_pools(a.limit_up, a.limit_up_hist), load_mapping(a.stock_industry), a.lhb)
    else:
        ap.error("需要 --dir，或同时给 --sectors 和 --bench")
    print(to_markdown(r, a.top)) if a.format == "md" else dump_json(r)
    if a.chart and r.get("sectors"):
        from viz import sector_table
        save_chart(sector_table(r, a.top), a.chart)
    for n in r.get("notes") or []:
        warn(n)


if __name__ == "__main__":
    main()
