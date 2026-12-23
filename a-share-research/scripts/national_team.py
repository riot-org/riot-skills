#!/usr/bin/env python3
"""稳市资金（“国家队”）行为识别（SKILL.md 第 3 步）。

用法:
    python3 scripts/national_team.py --dir work/2026-12-07/market [--days 60] [--format json|md] [--chart nt.svg]
    python3 scripts/national_team.py --bench 中证全指.json [--small 中证1000.json] \\
        --etf 沪深300ETF=510300.json --etf 中证1000ETF=512100.json ... [--shares 沪深300ETF=份额.csv]

依据：中央汇金等稳市资金主要通过宽基 ETF 进出，它们动手时这些 ETF 的成交会异常放大。
    2024-02 起汇金增持范围已覆盖中证500/1000/2000、创业板、科创板 ETF，2025-04 明确“类平准基金”定位，
    2026 年初市场过热时减持降温——所以它是双向的逆周期调节，不是“只护上证、只买不卖”。

做法（逐日）：
    1 每只宽基 ETF 的成交额占全市场成交额的比重，与它自己前 60 日的中位数相比；≥ 2.5 倍记为“异常放量”
      （没有全市场成交额时退回 ETF 成交额自身的倍数，阈值 3 倍，并在结果里注明）
    2 用当天所处的位置推断方向：
        托底      市场在回撤（距前 20 日收盘高点 ≤ -5%）或当天大跌，同时 ≥2 只 ETF 异常放量（1 只为弱信号）
        减持/降温  市场在高位（距 60 日高点 3% 以内、近 20 日上涨 ≥3%）且当天不涨，同时 ≥2 只 ETF 异常放量
        方向不明  其它情况的放量（例如全市场一起放量上涨）
    3 提供了 ETF 份额时用份额变化确认方向：份额增加 = 净申购，减少 = 净赎回（交易所每日披露，属于披露数据）

成交放量本身分不出买卖，没有份额数据时方向只是推断；汇金的实际持仓以 ETF 半年报/年报的持有人披露和公告为准。
这套规则在 2021–2026 年真实数据上的命中情况见 references/method.md。
"""
from __future__ import annotations

import argparse
import csv
import statistics
from pathlib import Path

from _chart import save_chart
from _common import Bar, dump_json, fmt_pct, load_bar_dir, load_bars, load_data, norm_date, num, pair, try_load_bars, warn

from market_regime import SMALL_KEYS, pick_bench

RATIO_NORM, RATIO_RAW = 2.5, 3.0       # 异常放量阈值：占比口径 / 原始成交额口径
MEDIAN_WINDOW, MIN_HISTORY = 60, 30
STRESS_DRAWDOWN = -0.05                # 距前 20 日收盘高点
STRESS_DAY, STRESS_DAY_SMALL = -0.02, -0.03
NEAR_HIGH, NEAR_HIGH_RET20 = -0.03, 0.03
SHARE_CONFIRM = 0.01                   # 份额单日变化 ≥1% 视为明确的申购/赎回
KINDS = {"support_strong": "托底（强）", "support_weak": "托底（弱）", "trim": "减持/降温", "unclear": "放量、方向不明",
         "redeem": "放量赎回"}
STYLE_KEYS = (("大盘", ("300", "50ETF", "上证50", "A50", "180")), ("中盘", ("500",)), ("小盘", ("1000", "2000")),
              ("成长", ("创业", "科创", "双创")))


def style_of(name: str, given: str | None = None) -> str:
    if given:
        return given
    for style, keys in STYLE_KEYS:
        if any(k in name for k in keys):
            return style
    return "其它"


def load_shares(path: str) -> dict[str, float]:
    with open(path, newline="", encoding="utf-8-sig") as f:
        out = {}
        for r in csv.DictReader(f):
            d = norm_date(r.get("date") or r.get("日期"))
            v = num(r.get("shares") or r.get("份额"))
            if d and v:
                out[d] = v
    return dict(sorted(out.items()))


def analyze(bench_name: str, bench: list[Bar], etfs: dict[str, dict], small: list[Bar] | None = None,
            sh: list[Bar] | None = None, days: int = 60) -> dict:
    """etfs: {名称: {"bars": [...], "style": "大盘", "shares": {date: 份额}}}"""
    dates = [b.date for b in bench]
    closes = [b.close for b in bench]
    market = {b.date: b.amount for b in bench if b.amount}
    normalized = len(market) >= len(bench) * 0.8
    threshold = RATIO_NORM if normalized else RATIO_RAW
    smap = {b.date: b.close for b in small} if small else {}

    series = {}  # 名称 → {date: 口径值}
    for name, e in etfs.items():
        vals = {}
        for b in e["bars"]:
            amt = b.amount if b.amount else (b.volume * b.close if b.volume else None)
            if not amt:
                continue
            if normalized:
                if market.get(b.date):
                    vals[b.date] = amt / market[b.date]
            else:
                vals[b.date] = amt
        series[name] = vals

    start = max(61, len(bench) - days)
    events = []
    max_ratio_by_day = {}
    for i in range(start, len(bench)):
        d = dates[i]
        hot = []
        best = 0.0
        for name, vals in series.items():
            if d not in vals:
                continue
            hist = [vals[x] for x in dates[max(0, i - MEDIAN_WINDOW):i] if x in vals]
            if len(hist) < MIN_HISTORY:
                continue
            ratio = vals[d] / statistics.median(hist)
            best = max(best, ratio)
            if ratio >= threshold:
                item = {"name": name, "ratio": ratio, "style": style_of(name, etfs[name].get("style"))}
                sh_map = etfs[name].get("shares") or {}
                prev_d = dates[i - 1]
                if sh_map.get(d) and sh_map.get(prev_d):
                    item["shares_change"] = sh_map[d] / sh_map[prev_d] - 1
                hot.append(item)
        max_ratio_by_day[d] = best
        if not hot:
            continue
        ret = closes[i] / closes[i - 1] - 1
        sret = smap[d] / smap[dates[i - 1]] - 1 if d in smap and dates[i - 1] in smap else None
        dd = closes[i] / max(closes[i - 20:i]) - 1
        hi60 = closes[i] / max(closes[i - 59:i + 1]) - 1
        r20 = closes[i] / closes[i - 20] - 1
        stress = dd <= STRESS_DRAWDOWN or ret <= STRESS_DAY or (sret is not None and sret <= STRESS_DAY_SMALL)
        near_high = hi60 >= NEAR_HIGH and r20 >= NEAR_HIGH_RET20 and ret <= 0.005
        if stress:
            kind = "support_strong" if len(hot) >= 2 else "support_weak"
        elif near_high and len(hot) >= 2:
            kind = "trim"
        else:
            kind = "unclear"
        # 份额确认
        chg = [h["shares_change"] for h in hot if h.get("shares_change") is not None]
        level = "推断"
        if chg:
            avg = sum(chg) / len(chg)
            if avg >= SHARE_CONFIRM:
                level = "披露确认（份额净申购）"
                if kind in ("unclear", "trim"):
                    kind = "support_weak" if len(hot) < 2 else "support_strong"
            elif avg <= -SHARE_CONFIRM:
                level = "披露确认（份额净赎回）"
                kind = "trim" if not stress else "redeem"
        events.append({"date": d, "kind": kind, "kind_label": KINDS[kind], "level": level,
                       "etfs": sorted(hot, key=lambda h: -h["ratio"]), "styles": sorted({h["style"] for h in hot}),
                       "bench_pct": ret, "small_pct": sret, "drawdown_20d": dd, "from_high_60d": hi60, "ret_20d": r20})

    window = bench[start - 1:]
    recent_dates = set(dates[-10:])
    recent = [e for e in events if e["date"] in recent_dates]
    sup = [e for e in recent if e["kind"].startswith("support")]
    strong = [e for e in recent if e["kind"] == "support_strong"]
    trims = [e for e in recent if e["kind"] in ("trim", "redeem")]
    if len(strong) >= 2 or len(sup) >= 3:
        stance = "supporting"
    elif len(trims) >= 2:
        stance = "trimming"
    elif sup or trims:
        stance = "sporadic"
    else:
        stance = "quiet"
    stance_label = {"supporting": "近 10 个交易日有托底迹象", "trimming": "近 10 个交易日有减持/降温迹象",
                    "sporadic": "近 10 个交易日有零星异动", "quiet": "近 10 个交易日未见明显动作"}[stance]

    # 波次：相邻事件间隔 ≤5 个交易日算同一波
    idx = {d: i for i, d in enumerate(dates)}
    episodes, cur = [], None
    for e in events:
        fam = "support" if e["kind"].startswith("support") else "trim" if e["kind"] in ("trim", "redeem") else None
        if fam is None:
            continue
        if cur and cur["family"] == fam and idx[e["date"]] - idx[cur["end"]] <= 5:
            cur["end"], cur["days"] = e["date"], cur["days"] + 1
            cur["strong"] += e["kind"] == "support_strong"
            cur["styles"] |= set(e["styles"])
        else:
            cur = {"family": fam, "start": e["date"], "end": e["date"], "days": 1, "strong": int(e["kind"] == "support_strong"),
                   "styles": set(e["styles"])}
            episodes.append(cur)
    for ep in episodes:
        ep["styles"] = sorted(ep["styles"])
        ep["label"] = "托底" if ep["family"] == "support" else "减持/降温"
        ep["bench_change"] = closes[idx[ep["end"]]] / closes[idx[ep["start"]] - 1] - 1

    gap = None
    if sh and small:
        m1, m2 = {b.date: b.close for b in sh}, smap
        ds = [b.date for b in window if b.date in m1 and b.date in m2]
        if len(ds) >= 2:
            gap = {"sh_return": m1[ds[-1]] / m1[ds[0]] - 1, "small_return": m2[ds[-1]] / m2[ds[0]] - 1}
            gap["gap"] = gap["sh_return"] - gap["small_return"]

    counts = {k: sum(e["kind"] == k for e in events) for k in KINDS}
    return {
        "window": f"{window[0].date} → {window[-1].date}", "days": len(window) - 1, "date": dates[-1], "benchmark": bench_name,
        "normalized": normalized, "threshold": threshold, "etf_count": len(series), "etf_names": list(series),
        "stance": stance, "stance_label": stance_label, "counts": counts,
        "events": events, "episodes": episodes, "last_event": events[-1] if events else None,
        "today": next((e for e in events if e["date"] == dates[-1]), None),
        "max_ratio_by_day": [{"date": d, "ratio": r} for d, r in max_ratio_by_day.items()],
        "index_gap": gap,
        "implications": implications(stance, episodes, gap, events),
        "has_shares": any(e.get("shares") for e in etfs.values()),
        "caveat": ("成交放量分不出买卖方向，" + ("方向已用份额变化核对。" if any(e.get("shares") for e in etfs.values())
                                           else "没有 ETF 份额数据，方向是按当时所处位置推断的。")
                   + "稳市资金的实际持仓以 ETF 定期报告的持有人披露和公告为准。"),
    }


def implications(stance: str, episodes: list[dict], gap: dict | None, events: list[dict]) -> list[str]:
    out = []
    if stance == "supporting":
        styles = sorted({s for e in events[-10:] if e["kind"].startswith("support") for s in e["styles"]})
        out += [f"近期有托底迹象（涉及 {'、'.join(styles) or '宽基'} ETF）：说明下方有稳市资金在接，系统性踩踏的风险下降。",
                "托底不等于趋势反转：2021–2026 年的 14 波托底里，首日之后 20 个交易日指数涨跌各半，中途通常还要再跌 5% 左右，最深一次又跌了 14%。",
                "本 Skill 只做趋势：继续等市场状态转为“下跌中的反弹”再到“趋势扩散/结构性行情”，不因为有人托底就提前买。"]
    elif stance == "trimming":
        out += ["高位出现宽基 ETF 集中放量而指数不涨：更像稳市资金在减持降温（2026 年 1 月出现过同样的形态）。",
                "这是节奏管理，不是行情结束的确认；但追高的赔率在变差，新开仓要更挑位置，已有持仓收紧失效条件。"]
    elif stance == "sporadic":
        out.append("只有零星异动，暂不构成明确信号；连续多日、多只 ETF 同时放量才有意义。")
    else:
        out.append("未见稳市资金明显动作：指数走势主要由市场自身的资金决定。")
    last_sup = next((ep for ep in reversed(episodes) if ep["family"] == "support"), None)
    if last_sup and stance != "supporting":
        out.append(f"窗口内最近一波托底在 {last_sup['start']} ~ {last_sup['end']}（{last_sup['days']} 天，其间基准 {fmt_pct(last_sup['bench_change'])}）。")
    if gap and gap["gap"] > 0.05:
        out.append(f"窗口内上证指数比中小盘指数多涨（少跌）{gap['gap']:.1%}：上证由银行、石油等权重主导，不能代表多数股票，"
                   "判断市场以中证全指和板块广度为准。")
    return out


def to_markdown(r: dict) -> str:
    c = r["counts"]
    lines = [f"### 稳市资金（国家队）：{r['stance_label']}（{r['window']}，{r['days']} 个交易日）", "",
             f"- 监测 {r['etf_count']} 只宽基 ETF，口径：" + ("成交额占全市场比重 ÷ 自身前 60 日中位数" if r["normalized"] else "成交额 ÷ 自身前 60 日中位数（缺全市场成交额）")
             + f"，≥ {r['threshold']:g} 倍记为异常放量",
             f"- 托底迹象 {c['support_strong'] + c['support_weak']} 天（强 {c['support_strong']} 天），减持/降温迹象 {c['trim'] + c['redeem']} 天，"
             f"方向不明的放量 {c['unclear']} 天；最近一次 {r['last_event']['date'] + ' ' + r['last_event']['kind_label'] if r['last_event'] else '—'}"]
    if r.get("index_gap"):
        g = r["index_gap"]
        lines.append(f"- 窗口内上证指数 {fmt_pct(g['sh_return'])}，中小盘指数 {fmt_pct(g['small_return'])}（差 {fmt_pct(g['gap'])}）")
    if r["episodes"]:
        lines += ["", "| 波次 | 类型 | 天数 | 涉及风格 | 其间基准 |", "| --- | --- | --- | --- | --- |"]
        for ep in r["episodes"][-6:]:
            lines.append(f"| {ep['start']} ~ {ep['end']} | {ep['label']}" + (f"（强 {ep['strong']} 天）" if ep["family"] == "support" else "")
                         + f" | {ep['days']} | {'、'.join(ep['styles'])} | {fmt_pct(ep['bench_change'])} |")
    if r["events"]:
        lines += ["", "| 日期 | 判断 | 证据级别 | 异常放量的 ETF（倍数） | 基准 | 距前 20 日高点 |", "| --- | --- | --- | --- | --- | --- |"]
        for e in r["events"][-10:]:
            etf = "、".join(f"{h['name']} {h['ratio']:.1f}x" + (f"（份额 {h['shares_change']:+.1%}）" if h.get("shares_change") is not None else "")
                           for h in e["etfs"][:4])
            lines.append(f"| {e['date']} | {e['kind_label']} | {e['level']} | {etf} | {fmt_pct(e['bench_pct'], 2)} | {fmt_pct(e['drawdown_20d'])} |")
    lines += ["", "**怎么用**", ""] + [f"- {x}" for x in r["implications"]] + ["", f"> {r['caveat']}"]
    return "\n".join(lines)


def empty(reason: str) -> dict:
    return {"window": None, "days": 0, "stance": "unknown", "stance_label": "无法判断", "counts": {k: 0 for k in KINDS}, "events": [],
            "episodes": [], "last_event": None, "today": None, "implications": [reason], "caveat": reason, "etf_count": 0,
            "normalized": False, "threshold": RATIO_RAW, "max_ratio_by_day": [], "index_gap": None}


def run_dir(directory: str, days: int = 60) -> dict:
    d = Path(directory)
    indices = load_bar_dir(d / "indices", 70)
    picked = pick_bench(indices)
    if not picked:
        return empty("没有基准指数日线")
    _, bench_name, bench = picked
    names = load_data(d / "etf" / "_names.json") if (d / "etf" / "_names.json").exists() else {}
    etfs = {}
    for code, (name, bars) in load_bar_dir(d / "etf", 40).items():
        meta = names.get(code)
        label = (meta.get("name") if isinstance(meta, dict) else meta) or name
        etfs[label] = {"bars": bars, "style": meta.get("style") if isinstance(meta, dict) else None}
        share_file = d / "etf_shares" / f"{code}.csv"
        if share_file.exists():
            etfs[label]["shares"] = load_shares(str(share_file))
    if not etfs:
        return empty("没有宽基 ETF 日线，无法识别稳市资金动作")
    small = next((bars for _, (n, bars) in indices.items() if any(k in n for k in SMALL_KEYS)), None)
    sh = next((bars for _, (n, bars) in indices.items() if "上证指数" in n), None)
    return analyze(bench_name, bench, etfs, small, sh, days)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dir", help="fuyao.py market 输出目录")
    ap.add_argument("--bench", help="基准指数日线（含成交额时按占比口径）")
    ap.add_argument("--small", help="中小盘指数日线（中证1000/2000），用于识别“小盘大跌”的压力日")
    ap.add_argument("--sh", help="上证指数日线（只用于展示上证与中小盘的差）")
    ap.add_argument("--etf", type=pair, action="append", default=[], help="宽基 ETF 名称=日线文件，可多次")
    ap.add_argument("--shares", type=pair, action="append", default=[], help="ETF 份额 名称=CSV（date,shares），用来确认方向")
    ap.add_argument("--days", type=int, default=60)
    ap.add_argument("--chart")
    ap.add_argument("--format", choices=("json", "md"), default="json")
    a = ap.parse_args()
    if a.dir:
        r = run_dir(a.dir, a.days)
    elif a.bench and a.etf:
        shares = dict(a.shares)
        etfs = {n: {"bars": load_bars(p), "shares": load_shares(shares[n]) if n in shares else None} for n, p in a.etf}
        r = analyze(Path(a.bench).stem, load_bars(a.bench), etfs, try_load_bars(a.small), try_load_bars(a.sh), a.days)
    else:
        ap.error("需要 --dir，或 --bench 加至少一个 --etf")
    print(to_markdown(r)) if a.format == "md" else dump_json(r)
    if a.chart and r.get("window"):
        from viz import national_team as nteam_chart
        bench = load_bars(a.bench) if a.bench else pick_bench(load_bar_dir(Path(a.dir) / "indices", 70))[2]
        save_chart(nteam_chart(bench, r, a.days), a.chart)
    if not r.get("normalized") and r.get("window"):
        warn("基准指数没有成交额，ETF 放量按原始成交额判断，全市场一起放量时容易误报")


if __name__ == "__main__":
    main()
