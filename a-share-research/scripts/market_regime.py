#!/usr/bin/env python3
"""市场状态识别（SKILL.md 第 3 步「先看大盘」）。

用法:
    python3 scripts/market_regime.py --dir work/2026-12-07/market [--format json|md] [--chart regime.svg]
    python3 scripts/market_regime.py --bench 中证全指.json --sectors 行业指数目录 [--index 中证1000=x.json ...]
        [--snapshot snapshot.json] [--limit-stats limit_stats.json] [--limit-up limit_up.json] [--limit-down limit_down.json]
        [--input market.json]

状态由两个慢变量决定，再用 3 日确认避免来回切换：
    趋势   基准指数（优先中证全指，其次沪深300）收盘相对 MA60 的位置 + MA60 近 10 日方向
    广度   行业指数里站上 MA60 的比例（没有行业数据时退回宽基指数或手工填写的全市场比例，并降低置信度）

    指数在 MA60 上方、MA60 向上：
        广度 ≥ 60%   → 趋势扩散        指数和多数板块同步向上                      可以研究新的买入
        广度 35~60%  → 结构性行情      指数向上，但只有部分板块跟                  不开新仓（趋势信号在这里失败率最高）
        广度 < 35%   → 指数与广度背离  指数靠少数板块撑着，“指数红、个股绿”        不开新仓，持仓收紧
    指数在 MA60 上方、MA60 仍向下 → 修复    指数刚站回 MA60，中期趋势还没拐头          可以轻仓研究最先走强的股票
    指数在 MA60 下方、MA60 仍向上 → 回调    上升趋势里的回撤，方向待定                  等指数收回 MA60
    指数在 MA60 下方、MA60 向下：
        广度 ≥ 40%   → 下跌中的反弹    多数板块反弹，但指数趋势没扭转              不开新仓（反弹里的趋势信号容易失败）
        广度 < 40%   → 风险收缩        指数和多数板块同步向下                      不研究新的买入

当日情绪（涨跌家数、涨跌停、封板率、量能）单独给出，只影响提示，不参与状态切换——单日数据太吵。
阈值写在 THRESHOLDS 里；它们在 2021–2026 年真实指数上的表现见 references/method.md。
"""
from __future__ import annotations

import argparse
from pathlib import Path

from _chart import save_chart
from _common import (Bar, dump_json, fmt_num, fmt_pct, items_of, load_bar_dir, load_bars, load_data, median,
                     num, pair, pct_field, read_json, sma, warn)

THRESHOLDS = {
    "breadth_expansion": 0.60,    # 行业站上 MA60 比例 ≥ 60%：扩散
    "breadth_divergence": 0.35,   # 指数向上而比例 < 35%：背离
    "breadth_rebound": 0.40,       # 指数向下而比例 ≥ 40%：下跌中的反弹
    "confirm_days": 3,            # 新状态连续出现 3 个交易日才切换
    "slope_lookback": 10,
    "min_sectors": 15,            # 少于 15 个板块不当作可靠广度
    # 当日情绪（A 股约 5400 只股票）
    "up_ratio_strong": 0.65, "up_ratio_weak": 0.35,
    "limit_up_hot": 80, "limit_up_cold": 30, "limit_down_stress": 30, "limit_down_panic": 100,
    "seal_rate_good": 0.75, "seal_rate_bad": 0.55,
    "turnover_expand": 1.15, "turnover_shrink": 0.85,
}
SANITY = {"min_stock_count": 3000, "min_turnover": 3e11}

REGIMES = {
    "expansion": "趋势扩散", "structural": "结构性行情", "divergence": "指数与广度背离", "recovery": "修复",
    "pullback": "回调", "rebound": "下跌中的反弹", "contraction": "风险收缩", "unknown": "无法确认",
}
# 该状态下，个股结论最高能给到哪一档（resonance.py 使用）。依据见 references/method.md 第 2 节。
MAX_CONCLUSION = {"expansion": "优先研究", "recovery": "优先研究", "structural": "观察等待", "divergence": "观察等待",
                  "pullback": "观察等待", "rebound": "观察等待", "contraction": "观察等待", "unknown": "观察等待"}
PLAYBOOK = {
    "expansion": ["可以研究新的买入：在趋势成立、位置不过热的股票里挑，优先主线板块。",
                  "广度在 80% 以上时趋势信号最可靠；一旦跌破 60%，就进入“结构性行情”，停止开新仓。"],
    "recovery": ["指数刚站回 MA60、MA60 还没拐头：可以研究最先走强、位置不热的股票，但仓位要轻、失效条件要紧。",
                 "指数重新跌破 MA60 就回到风险收缩或下跌中的反弹，新仓按失效条件退出。"],
    "structural": ["不开新仓：指数还在涨，但跟涨的板块在减少；2024–2026 年样本里，这个状态下新出现的趋势信号三年都是亏的。",
                   "已有的主线持仓按失效条件继续持有，不加仓；广度回到 60% 以上再考虑新的买入。"],
    "divergence": ["不开新仓：指数靠少数板块撑着，这是样本里趋势股后续表现最差的状态。",
                   "已有持仓收紧失效条件，尤其是涨幅大、乖离高的品种。"],
    "pullback": ["指数跌破了仍在上行的 MA60：先观察，等指数收回 MA60 再研究新的买入。",
                 "若 MA60 随后拐头向下，就转为风险收缩。"],
    "rebound": ["反弹不等于趋势反转：此时新出现的“趋势成立”信号失败率高，先看指数能否站回 MA60。"],
    "contraction": ["不研究新的买入，已有持仓按失效条件退出，现金也是仓位。",
                    "稳市资金托底说明下方有人接，不说明趋势反转；先等指数站回 MA60（进入“修复”）。"],
    "unknown": ["先补齐基准指数和板块数据再判断。"],
}
BENCH_PREFERENCE = ("中证全指", "同花顺全A", "万得全A", "沪深300", "中证800", "上证指数")
SMALL_KEYS = ("中证1000", "中证2000", "国证2000", "微盘")
LARGE_KEYS = ("上证50", "沪深300")


def _state(direction: str, breadth: float | None) -> str:
    """direction: up / recovery / pullback / down（见 trend_series）。"""
    t = THRESHOLDS
    if direction in ("recovery", "pullback"):
        return direction
    if breadth is None:  # 没有广度：只能给保守结论
        return "structural" if direction == "up" else "contraction"
    if direction == "up":
        return "expansion" if breadth >= t["breadth_expansion"] else "divergence" if breadth < t["breadth_divergence"] else "structural"
    return "rebound" if breadth >= t["breadth_rebound"] else "contraction"


def trend_series(bars: list[Bar]) -> list[dict]:
    """逐日趋势方向（前 70 根数据不足，返回 None）：
    up 价格在 MA60 上方且 MA60 向上；down 价格在下方且 MA60 向下；
    recovery 价格站上仍向下的 MA60；pullback 价格跌破仍向上的 MA60。"""
    closes = [b.close for b in bars]
    ma20, ma60, ma120 = sma(closes, 20), sma(closes, 60), sma(closes, 120)
    k = THRESHOLDS["slope_lookback"]
    out = []
    for i, b in enumerate(bars):
        if i < 60 + k - 1 or ma60[i - k] is None:
            out.append({"date": b.date, "direction": None})
            continue
        above, rising = b.close > ma60[i], ma60[i] > ma60[i - k]
        direction = "up" if above and rising else "down" if (not above and not rising) else "recovery" if above else "pullback"
        out.append({"date": b.date, "direction": direction, "close": b.close, "ma20": ma20[i], "ma60": ma60[i], "ma120": ma120[i],
                    "above_ma60": above, "ma60_rising": rising, "ma60_slope": ma60[i] / ma60[i - k] - 1})
    return out


def breadth_series(sectors: dict[str, tuple[str, list[Bar]]], dates: list[str]) -> dict[str, dict]:
    """逐日板块广度：站上 MA60/MA20 的比例、MA60 向上的比例、20 日涨幅中位数与分化度。"""
    k = THRESHOLDS["slope_lookback"]
    per: list[dict[str, dict]] = []
    for _, (_, bars) in sectors.items():
        closes = [b.close for b in bars]
        m20, m60 = sma(closes, 20), sma(closes, 60)
        rows = {}
        for i, b in enumerate(bars):
            if i >= 60 + k - 1:
                rows[b.date] = {"a60": b.close > m60[i], "a20": b.close > m20[i], "up60": m60[i] > m60[i - k],
                                "r20": b.close / closes[i - 20] - 1}
        per.append(rows)
    out = {}
    for d in dates:
        rows = [p[d] for p in per if d in p]
        if len(rows) < THRESHOLDS["min_sectors"]:
            continue
        r20 = sorted(r["r20"] for r in rows)
        q = max(1, len(r20) // 5)
        out[d] = {"n": len(rows), "above_ma60": sum(r["a60"] for r in rows) / len(rows),
                  "above_ma20": sum(r["a20"] for r in rows) / len(rows),
                  "ma60_rising": sum(r["up60"] for r in rows) / len(rows),
                  "median_ret_20d": r20[len(r20) // 2],
                  "dispersion_20d": sum(r20[-q:]) / q - sum(r20[:q]) / q}
    return out


def regime_series(bench: list[Bar], sectors: dict[str, tuple[str, list[Bar]]] | None,
                  fallback_breadth: float | None = None) -> list[dict]:
    """逐日状态：raw（当日规则结果）与 state（3 日确认后）。"""
    trend = trend_series(bench)
    breadth = breadth_series(sectors, [b.date for b in bench]) if sectors else {}
    out, cur, cand, n = [], None, None, 0
    for i, t in enumerate(trend):
        if t["direction"] is None:
            continue
        b = breadth.get(t["date"])
        a60 = b["above_ma60"] if b else (fallback_breadth if i == len(trend) - 1 else None)
        raw = _state(t["direction"], a60)
        if cur is None:
            cur = raw
        if raw == cur:
            cand, n = None, 0
        else:
            cand, n = (cand, n + 1) if raw == cand else (raw, 1)
            if n >= THRESHOLDS["confirm_days"]:
                cur, cand, n = raw, None, 0
        out.append({**t, "breadth": b, "raw": raw, "state": cur})
    return out


# ---------- 当日情绪 ----------

def snapshot_stats(path: str | Path | None) -> dict | None:
    """全市场快照 → 涨跌家数、涨跌幅中位数、成交额。"""
    if not path or not Path(path).exists():
        return None
    rows = [r for r in items_of(load_data(path)) if isinstance(r, dict)]
    pcts, amount = [], 0.0
    for r in rows:
        vol = num(r.get("volume"))
        p = pct_field(r.get("price_change_ratio_pct"))
        if p is None or not vol:  # 停牌或无成交
            continue
        pcts.append(p)
        amount += num(r.get("turnover")) or 0.0
    if not pcts:
        return None
    adv, dec = sum(p > 0 for p in pcts), sum(p < 0 for p in pcts)
    return {"advancers": adv, "decliners": dec, "unchanged": len(pcts) - adv - dec, "traded": len(pcts),
            "up_ratio": adv / (adv + dec) if adv + dec else None, "median_pct": median(pcts),
            "up_5pct": sum(p >= 0.05 for p in pcts), "down_5pct": sum(p <= -0.05 for p in pcts), "turnover": amount or None}


def limit_stats(args_or_dir: dict) -> dict:
    """涨跌停、封板率、连板高度：优先涨停统计接口，其次各股票池。"""
    out: dict = {}

    def data(key):
        p = args_or_dir.get(key)
        return load_data(p) if p and Path(p).exists() else None

    st = data("limit_stats")
    if isinstance(st, dict):
        out.update({"limit_up": num(st.get("limit_up_stock_count")), "seal_rate": num(st.get("seal_rate")),
                    "broken": num(st.get("open_stock_count"))})
        boards = [num(x.get("board_num")) for x in st.get("exact_boards") or [] if num(x.get("stock_count"))]
        if boards:
            out["max_board"] = max(boards)
    up, down, brk = data("limit_up"), data("limit_down"), data("limit_break")
    if up is not None:
        rows = items_of(up)
        out.setdefault("limit_up", (up.get("pagination") or {}).get("total") if isinstance(up, dict) else None)
        if out.get("limit_up") is None:
            out["limit_up"] = len(rows)
        cnt = [num(r.get("continue_day_cnt")) for r in rows if num(r.get("continue_day_cnt"))]
        if cnt and "max_board" not in out:
            out["max_board"] = max(cnt)
    if down is not None:
        out["limit_down"] = (down.get("pagination") or {}).get("total") if isinstance(down, dict) and down.get("pagination") else len(items_of(down))
    if brk is not None and out.get("broken") is None:
        out["broken"] = (brk.get("pagination") or {}).get("total") if isinstance(brk, dict) and brk.get("pagination") else len(items_of(brk))
    if out.get("seal_rate") is None and out.get("limit_up") is not None and out.get("broken") is not None and out["limit_up"] + out["broken"] > 0:
        out["seal_rate"] = out["limit_up"] / (out["limit_up"] + out["broken"])
    return {k: v for k, v in out.items() if v is not None}


def sentiment(snap: dict | None, lim: dict, turnover_ratio: float | None) -> dict:
    t = THRESHOLDS
    pts, notes = [], []
    ur = (snap or {}).get("up_ratio")
    if ur is not None:
        pts.append(1 if ur >= t["up_ratio_strong"] else -1 if ur <= t["up_ratio_weak"] else 0)
        notes.append(f"上涨 {snap['advancers']} / 下跌 {snap['decliners']}（上涨占比 {ur:.0%}，涨跌幅中位数 {fmt_pct(snap['median_pct'], 2)}）")
    lu, ld = lim.get("limit_up"), lim.get("limit_down")
    if lu is not None:
        pts.append(1 if lu >= t["limit_up_hot"] else -1 if lu < t["limit_up_cold"] else 0)
    if ld is not None:
        pts.append(-2 if ld >= t["limit_down_panic"] else -1 if ld >= t["limit_down_stress"] or (lu is not None and ld > lu) else 0)
    if lu is not None or ld is not None:
        txt = f"涨停 {int(lu) if lu is not None else '—'} / 跌停 {int(ld) if ld is not None else '—'}"
        if lim.get("seal_rate") is not None:
            txt += f"，封板率 {lim['seal_rate']:.0%}"
            pts.append(0.5 if lim["seal_rate"] >= t["seal_rate_good"] else -0.5 if lim["seal_rate"] < t["seal_rate_bad"] else 0)
        if lim.get("max_board") is not None:
            txt += f"，最高 {int(lim['max_board'])} 连板"
        notes.append(txt)
    if turnover_ratio is not None:
        notes.append(f"成交额为 20 日均值的 {turnover_ratio:.2f} 倍")
    if not pts:
        return {"score": None, "label": "未知", "evidence": "缺少涨跌家数和涨跌停数据"}
    score = max(-1.0, min(1.0, sum(pts) / len(pts)))
    # 普跌日的零星涨停不代表风险偏好改善
    if ur is not None and ur <= t["up_ratio_weak"] and score > 0:
        score = 0.0
        notes.append("当日普跌，局部涨停不视为情绪改善")
    label = "亢奋" if score >= 0.7 else "偏暖" if score >= 0.25 else "恐慌" if score <= -0.8 else "偏冷" if score <= -0.25 else "中性"
    if ld is not None and ld >= t["limit_down_panic"]:
        label = "恐慌"
    return {"score": score, "label": label, "evidence": "；".join(notes)}


def sanity_check(snap: dict | None) -> list[str]:
    out = []
    if snap:
        if snap["traded"] < SANITY["min_stock_count"]:
            out.append(f"快照只有 {snap['traded']} 只股票有成交，A 股全市场约 5400 只：疑似没取全（分页未翻完）或用了指数/板块家数")
        if snap.get("turnover") and snap["turnover"] < SANITY["min_turnover"]:
            out.append(f"成交额合计 {snap['turnover'] / 1e8:,.0f} 亿明显偏低，疑似只取了部分市场")
    return out


# ---------- 汇总 ----------

def pick_bench(indices: dict[str, tuple[str, list[Bar]]]) -> tuple[str, str, list[Bar]] | None:
    for key in BENCH_PREFERENCE:
        for code, (name, bars) in indices.items():
            if key in name and len(bars) >= 130:
                return code, name, bars
    return None


def analyze(bench_name: str, bench: list[Bar], indices: dict[str, tuple[str, list[Bar]]],
            sectors: dict[str, tuple[str, list[Bar]]] | None, files: dict, manual: dict | None = None) -> dict:
    manual = manual or {}
    warnings: list[str] = []
    data_warnings: list[str] = []
    if len(bench) < 130:
        return {"date": bench[-1].date if bench else None, "regime": "unknown", "regime_label": REGIMES["unknown"], "confidence": "低",
                "data_warnings": [f"基准只有 {len(bench)} 根 K 线，至少需要 130 根"], "warnings": [], "counter_conditions": PLAYBOOK["unknown"],
                "playbook": PLAYBOOK["unknown"], "max_conclusion": MAX_CONCLUSION["unknown"], "allow_new_longs": False,
                "signals": {k: {"score": None, "evidence": "数据不足"} for k in ("trend", "breadth", "volume", "risk")}}

    # 广度来源：板块 > 宽基指数 > 手工
    breadth_source, fallback = "none", None
    if sectors and len(sectors) >= THRESHOLDS["min_sectors"]:
        breadth_source = "sectors"
    else:
        sectors = None
        mb = (manual.get("breadth") or {}).get("pct_above_ma60")
        broad = [bars for _, (_, bars) in indices.items() if len(bars) >= 70]
        if mb is not None:
            breadth_source, fallback = "manual", float(mb)
            data_warnings.append("广度用的是手工填写的全市场站上 MA60 比例，没有历史序列，状态无法做 3 日确认")
        elif len(broad) >= 4:
            above = [b[-1].close > sma([x.close for x in b], 60)[-1] for b in broad]
            breadth_source, fallback = "indices", sum(above) / len(above)
            data_warnings.append(f"没有行业指数，广度用 {len(broad)} 个宽基指数粗略代替，置信度下调")
        else:
            data_warnings.append("没有行业指数也没有广度数据：只能按指数趋势给保守结论")
    series = regime_series(bench, sectors, fallback)
    last = series[-1]
    state = last["state"]
    days_in, since = 1, last["date"]
    for r in reversed(series[:-1]):
        if r["state"] != state:
            break
        days_in, since = days_in + 1, r["date"]
    prev = next((r["state"] for r in reversed(series[:-days_in])), None) if days_in < len(series) else None
    recent = series[-21:]
    flips = sum(a["state"] != b["state"] for a, b in zip(recent, recent[1:]))
    if breadth_source != "sectors":
        # 广度没有历史序列（手工填写或宽基指数代替）：做不了 3 日确认，直接用当日的规则结果
        state, days_in, since, prev, flips = last["raw"], None, None, None, None

    closes = [b.close for b in bench]
    c = closes[-1]
    b_today = last["breadth"] or ({"above_ma60": fallback, "n": None} if fallback is not None else None)
    dd120 = c / max(closes[-120:]) - 1
    r20, r60 = c / closes[-21] - 1, c / closes[-61] - 1
    amounts = [b.amount for b in bench]
    tr = amounts[-1] / (sum(amounts[-21:-1]) / 20) if all(a for a in amounts[-21:]) else None

    snap = snapshot_stats(files.get("snapshot"))
    lim = limit_stats(files)
    mbreadth, mrisk = manual.get("breadth") or {}, manual.get("risk") or {}
    if snap is None and mbreadth.get("advancers") is not None and mbreadth.get("decliners"):
        adv, dec = mbreadth["advancers"], mbreadth["decliners"]
        snap = {"advancers": adv, "decliners": dec, "unchanged": mbreadth.get("unchanged") or 0, "traded": adv + dec + (mbreadth.get("unchanged") or 0),
                "up_ratio": adv / (adv + dec), "median_pct": mbreadth.get("median_pct"), "turnover": (manual.get("turnover") or {}).get("today")}
    for k_src, k_dst in (("limit_up", "limit_up"), ("limit_down", "limit_down"), ("max_board_height", "max_board"), ("seal_rate", "seal_rate")):
        if k_dst not in lim and mrisk.get(k_src) is not None:
            lim[k_dst] = mrisk[k_src]
    if tr is None and (manual.get("turnover") or {}).get("today") and (manual.get("turnover") or {}).get("avg20"):
        tr = manual["turnover"]["today"] / manual["turnover"]["avg20"]
    data_warnings += sanity_check(snap)
    senti = sentiment(snap, lim, tr)

    # 风格：大盘 vs 小盘 近 20 日
    def ret20(keys):
        vals = [bars[-1].close / bars[-21].close - 1 for _, (name, bars) in indices.items() if any(k in name for k in keys) and len(bars) > 21]
        return sum(vals) / len(vals) if vals else None
    large, small = ret20(LARGE_KEYS), ret20(SMALL_KEYS)
    style = None
    if large is not None and small is not None:
        gap = large - small
        style = {"large_ret_20d": large, "small_ret_20d": small, "gap": gap,
                 "note": "大盘股明显强于小盘股" if gap > 0.03 else "小盘股明显强于大盘股" if gap < -0.03 else "大小盘差别不大"}

    # 提示
    if state == "divergence":
        warnings.append("指数向上但多数板块已在 MA60 下方：指数失真，按板块和个股的真实状态做判断")
    if state == "expansion" and b_today and b_today.get("above_ma20") is not None and b_today["above_ma20"] < 0.4:
        warnings.append("中期广度仍高，但站上 MA20 的板块已不足四成：短线在降温")
    if state in ("contraction", "rebound") and dd120 <= -0.15:
        warnings.append(f"基准距 120 日高点 {fmt_pct(dd120)}：处于深度回撤区，留意稳市资金动作（national_team.py）")
    if senti["label"] == "亢奋" and state in ("expansion", "structural", "recovery"):
        warnings.append("当日情绪亢奋：追高的胜率低，优先等回踩")
    if senti["label"] == "恐慌":
        warnings.append("当日出现恐慌特征（大面积跌停）：不抄底，等情绪和趋势都修复")
    if last["raw"] != state and days_in is not None:
        warnings.append(f"今天的规则结果是“{REGIMES[last['raw']]}”，但还没连续 {THRESHOLDS['confirm_days']} 天，状态暂维持“{REGIMES[state]}”")
    if "上证" in bench_name:
        data_warnings.append("基准用的是上证指数：它被银行、石油等权重股主导，不能代表多数股票，建议改用中证全指或沪深300")

    # 置信度
    conf_pts = 0
    conf_pts += 2 if breadth_source == "sectors" else 1 if breadth_source in ("manual", "indices") else 0
    conf_pts += 1 if days_in is not None and days_in >= 5 else 0
    conf_pts += 1 if flips is not None and flips <= 2 else 0
    conf_pts -= 1 if data_warnings and breadth_source != "sectors" else 0
    conf = "高" if conf_pts >= 4 else "中" if conf_pts >= 2 else "低"

    # 反证条件：写成具体数字
    ma60_now, t = last["ma60"], THRESHOLDS
    a60 = b_today["above_ma60"] if b_today else None
    a60_txt = f"（现 {a60:.0%}）" if a60 is not None else ""
    counter = {
        "expansion": [f"行业站上 MA60 比例跌破 {t['breadth_expansion']:.0%}{a60_txt} → 转为结构性行情，停止开新仓",
                      f"基准收盘跌破 MA60（现 {fmt_num(ma60_now)}）→ 转为回调"],
        "structural": [f"行业站上 MA60 比例回到 {t['breadth_expansion']:.0%} 以上{a60_txt} → 趋势扩散，可以研究新的买入",
                       f"比例跌破 {t['breadth_divergence']:.0%} → 指数与广度背离",
                       f"基准收盘跌破 MA60（现 {fmt_num(ma60_now)}）→ 回调"],
        "divergence": [f"行业站上 MA60 比例回升到 {t['breadth_divergence']:.0%} 以上{a60_txt} → 结构性行情",
                       f"基准跌破 MA60（现 {fmt_num(ma60_now)}）→ 回调；MA60 再拐头向下 → 风险收缩"],
        "recovery": ["MA60 拐头向上" + (f"且行业站上 MA60 比例 ≥ {t['breadth_expansion']:.0%}{a60_txt}" if a60 is not None else "") + " → 趋势扩散",
                     f"基准收盘跌回 MA60（现 {fmt_num(ma60_now)}）下方 → 回到风险收缩或下跌中的反弹"],
        "pullback": [f"基准收回 MA60（现 {fmt_num(ma60_now)}）→ 回到上行状态",
                     "MA60 拐头向下 → 风险收缩"],
        "rebound": [f"基准收盘站上 MA60（现 {fmt_num(ma60_now)}）→ 修复，可以轻仓研究",
                    f"行业站上 MA60 比例跌回 {t['breadth_rebound']:.0%} 以下{a60_txt} → 回到风险收缩"],
        "contraction": [f"基准收盘站上 MA60（现 {fmt_num(ma60_now)}）→ 修复，可以轻仓研究最先走强的股票",
                        f"行业站上 MA60 比例回升到 {t['breadth_rebound']:.0%} 以上{a60_txt} → 下跌中的反弹（仍不开新仓）"],
    }[state]

    def sc(v, lo, hi):
        return None if v is None else max(-1.0, min(1.0, (v - (lo + hi) / 2) / ((hi - lo) / 2)))
    trend_score = {"up": 1.0, "down": -1.0, "recovery": 0.3, "pullback": -0.3}[last["direction"]]
    vol_score = None if tr is None else (0.0 if t["turnover_shrink"] < tr < t["turnover_expand"] else
                                         (1.0 if tr >= t["turnover_expand"] else -0.5) * (1 if bench[-1].close >= bench[-2].close else -1))
    signals = {
        "trend": {"score": trend_score,
                  "evidence": f"{bench_name} 收盘 {fmt_num(c)}，{'高于' if last['above_ma60'] else '低于'} MA60（{fmt_num(ma60_now)}），"
                              f"MA60 近 10 日 {fmt_pct(last['ma60_slope'], 2)}；近 20/60 日 {fmt_pct(r20)}/{fmt_pct(r60)}，距 120 日高点 {fmt_pct(dd120)}"},
        "breadth": {"score": sc(a60, 0.2, 0.8),
                    "evidence": ("缺少广度数据" if a60 is None else
                                 f"{'行业指数' if breadth_source == 'sectors' else '宽基指数' if breadth_source == 'indices' else '全市场个股（手工）'}"
                                 f"站上 MA60 比例 {a60:.0%}" + (f"（{b_today['n']} 个）" if b_today.get("n") else "")
                                 + (f"，站上 MA20 {b_today['above_ma20']:.0%}，MA60 向上 {b_today['ma60_rising']:.0%}，"
                                    f"20 日涨幅中位数 {fmt_pct(b_today['median_ret_20d'])}，强弱板块差 {fmt_pct(b_today['dispersion_20d'], signed=False)}"
                                    if b_today.get("above_ma20") is not None else ""))},
        "volume": {"score": vol_score,
                   "evidence": "缺少成交额数据" if tr is None else f"成交额为 20 日均值的 {tr:.2f} 倍"
                               + (f"（全市场 {snap['turnover'] / 1e8:,.0f} 亿）" if snap and snap.get("turnover") else "")},
        "risk": {"score": senti["score"], "evidence": senti["evidence"]},
    }
    return {
        "date": bench[-1].date, "benchmark": {"name": bench_name, "close": c, "ma20": last["ma20"], "ma60": ma60_now, "ma120": last["ma120"],
                                              "ma60_slope": last["ma60_slope"], "dist_ma60": c / ma60_now - 1, "ret_20d": r20, "ret_60d": r60,
                                              "drawdown_120d": dd120},
        "regime": state, "regime_label": REGIMES[state], "raw_regime": last["raw"], "raw_regime_label": REGIMES[last["raw"]],
        "days_in_state": days_in, "since": since, "prev_regime": prev, "prev_regime_label": REGIMES.get(prev) if prev else None,
        "flips_20d": flips, "confidence": conf,
        "trend": {"direction": last["direction"], "above_ma60": last["above_ma60"], "ma60_rising": last["ma60_rising"]},
        "breadth": {"source": breadth_source, **(b_today or {})},
        "style": style, "sentiment": {**senti, **(snap or {}), **lim, "turnover_ratio": tr},
        "signals": signals, "warnings": warnings, "data_warnings": data_warnings,
        "counter_conditions": counter, "playbook": PLAYBOOK[state],
        "max_conclusion": MAX_CONCLUSION[state], "allow_new_longs": MAX_CONCLUSION[state] == "优先研究",
        "history": [{"date": r["date"], "regime": r["state"], "close": r["close"],
                     "above_ma60": (r["breadth"] or {}).get("above_ma60")} for r in series[-120:]],
        "supply_and_flows": manual.get("supply"), "sources": manual.get("sources"),
        "note": "状态描述的是市场所处的环境和风险，不是对指数涨跌的预测；资金与供给数据只作背景。",
    }


def to_markdown(r: dict) -> str:
    names = {"trend": "指数趋势", "breadth": "板块广度", "volume": "量能", "risk": "当日情绪"}
    head = f"### 市场状态：{r['regime_label']}（置信度：{r['confidence']}）"
    lines = [head, ""]
    if r.get("days_in_state"):
        lines.append(f"数据时点：{r['date']} · 该状态自 {r['since']} 起已持续 {r['days_in_state']} 个交易日"
                     + (f"，此前为“{r['prev_regime_label']}”" if r.get("prev_regime_label") else "")
                     + f" · 近 20 日切换 {r['flips_20d']} 次")
    else:
        lines.append(f"数据时点：{r.get('date') or '未注明'}")
    lines += ["", "| 维度 | 信号 | 证据 |", "| --- | --- | --- |"]
    for k, label in names.items():
        s = r["signals"][k]["score"]
        mark = "缺失" if s is None else ("偏多" if s > 0.2 else "偏空" if s < -0.2 else "中性")
        if k == "risk" and r.get("sentiment", {}).get("label"):
            mark = r["sentiment"]["label"]
        lines.append(f"| {label} | {mark} | {r['signals'][k]['evidence']} |")
    if r.get("style"):
        st = r["style"]
        lines += ["", f"风格：{st['note']}（近 20 日 大盘 {fmt_pct(st['large_ret_20d'])}，小盘 {fmt_pct(st['small_ret_20d'])}）"]
    if r.get("warnings"):
        lines += ["", "需要注意："] + [f"- {w}" for w in r["warnings"]]
    if r.get("data_warnings"):
        lines += ["", "⚠️ 数据口径："] + [f"- {w}" for w in r["data_warnings"]]
    lines += ["", f"这个状态下怎么做（个股结论上限：{r['max_conclusion']}）："] + [f"- {x}" for x in r["playbook"]]
    lines += ["", "什么情况下状态会变："] + [f"- {c}" for c in r["counter_conditions"]]
    if r.get("supply_and_flows"):
        lines += ["", "资金与供给（背景，不计入状态）："] + [f"- {k}: {v}" for k, v in r["supply_and_flows"].items()]
    if r.get("note"):
        lines += ["", f"> {r['note']}"]
    return "\n".join(lines)


def discover(directory: str) -> dict:
    """fuyao.py market 的目录布局 → 各输入文件。"""
    d = Path(directory)
    f = {k: str(d / v) for k, v in (("snapshot", "snapshot.json"), ("limit_stats", "limit_stats.json"), ("limit_up", "limit_up.json"),
                                    ("limit_down", "limit_down.json"), ("limit_break", "limit_break.json"), ("ladder", "ladder.json"))}
    return {**f, "indices_dir": str(d / "indices"), "sectors_dir": str(d / "sectors"), "manual": str(d / "market.json")}


def run(a) -> dict:
    files = discover(a.dir) if a.dir else {}
    for k in ("snapshot", "limit_stats", "limit_up", "limit_down", "limit_break"):
        if getattr(a, k, None):
            files[k] = getattr(a, k)
    indices = load_bar_dir(files["indices_dir"], 70) if files.get("indices_dir") else {}
    for name, path in a.index or []:
        indices[name] = (name, load_bars(path))
    sectors = load_bar_dir(a.sectors or files.get("sectors_dir") or "", 75) if (a.sectors or files.get("sectors_dir")) else {}
    manual_path = a.input or (files.get("manual") if files.get("manual") and Path(files["manual"]).exists() else None)
    manual = read_json(manual_path) if manual_path else {}
    if a.bench:
        name = a.bench_name or Path(a.bench.split("#")[0]).stem
        bench, bench_name = load_bars(a.bench), name
    else:
        picked = pick_bench(indices)
        if not picked:
            return {"date": manual.get("date"), "regime": "unknown", "regime_label": REGIMES["unknown"], "confidence": "低",
                    "data_warnings": ["没有可用的基准指数日线（至少 130 根）"], "warnings": [], "counter_conditions": PLAYBOOK["unknown"],
                    "playbook": PLAYBOOK["unknown"], "max_conclusion": MAX_CONCLUSION["unknown"], "allow_new_longs": False,
                    "signals": {k: {"score": None, "evidence": "数据不足"} for k in ("trend", "breadth", "volume", "risk")}}
        _, bench_name, bench = picked
    if a.date:
        bench = [b for b in bench if b.date <= a.date]
        indices = {k: (n, [b for b in bars if b.date <= a.date]) for k, (n, bars) in indices.items()}
        sectors = {k: (n, [b for b in bars if b.date <= a.date]) for k, (n, bars) in sectors.items()}
    return analyze(bench_name, bench, indices, sectors, files, manual)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dir", help="fuyao.py market 输出目录（自动找指数、板块、快照、涨跌停文件）")
    ap.add_argument("--bench", help="基准指数日线（JSON/CSV）；不给则从 --dir/indices 里按 中证全指 > 沪深300 > 上证 选")
    ap.add_argument("--bench-name")
    ap.add_argument("--index", type=pair, action="append", help="其它指数 名称=文件，可多次（用于风格对比和粗口径广度）")
    ap.add_argument("--sectors", help="行业指数日线目录")
    ap.add_argument("--snapshot", help="全市场快照 JSON")
    ap.add_argument("--limit-stats", dest="limit_stats")
    ap.add_argument("--limit-up", dest="limit_up")
    ap.add_argument("--limit-down", dest="limit_down")
    ap.add_argument("--limit-break", dest="limit_break")
    ap.add_argument("--input", help="手工填写的 market.json（东方财富兜底时用，格式见 templates/market.example.json）")
    ap.add_argument("--date", help="只用该日期及之前的数据（复盘历史某一天）")
    ap.add_argument("--chart", help="同时出图：一般用 .svg；写 .png 会另外导出 PNG（只在要发到别处时用）")
    ap.add_argument("--format", choices=("json", "md"), default="json")
    a = ap.parse_args()
    if not a.dir and not a.bench:
        ap.error("需要 --dir 或 --bench")
    r = run(a)
    print(to_markdown(r)) if a.format == "md" else dump_json(r)
    if a.chart:
        from viz import regime as regime_chart
        save_chart(regime_chart(r), a.chart)
    for w in r.get("data_warnings") or []:
        warn(w)


if __name__ == "__main__":
    main()
