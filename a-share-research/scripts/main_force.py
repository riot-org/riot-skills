#!/usr/bin/env python3
"""主力行为：量价结构阶段、派发风险、筹码成本、资金参与证据（SKILL.md 第 6 步）。

用法:
    python3 scripts/main_force.py --dir work/2026-12-07/300750.SZ --market work/2026-12-07/market [--format json|md] [--chart chips.svg]
    python3 scripts/main_force.py 个股.json|csv [--float-shares 流通股本] [--events events.json] [--name 名称 --code 代码]

输出四块，证据强度不同：
    阶段（描述）       按均线和位置把走势归到 底部整理 / 上升趋势推进 / 趋势中回调 / 高位滞涨 / 下降趋势。
                      它们对应常说的 吸筹 / 拉升 / 洗盘 / 出货 / 下跌，但只是对走势的描述——
                      在 2024–2026 年的样本里，阶段标签本身对后续涨跌没有预测力（见 references/method.md），不要当买卖信号。
    派发风险（提示）   高位放量长上影、高位下跌放量、量价背离、高位爆量大阴线，以及减持、大宗折价、股东户数增加等披露信息。
                      样本里唯一有区分度的是这一项：风险高的股票后面跌超 10% 的比例明显更高。
    筹码（估算）       按换手衰减模型估算平均成本和获利盘。没有流通股本时按相对量能近似，只看大致位置。
    资金参与（证据）   机构：龙虎榜机构席位（披露）、机构持仓变化（披露，季度滞后）、所属板块中军是否走强（板块级代理）
                      游资：龙虎榜游资席位（披露）、个股近期涨停（事实）、所属板块涨停梯队（板块级）
                      散户关注度：同花顺人气排名（事实）
“主力”的身份和意图无法从公开数据确认；能确认的只有披露出来的席位和持仓。
"""
from __future__ import annotations

import argparse
from pathlib import Path

from _chart import save_chart
from _common import Bar, board_of, dump_json, fmt_num, fmt_pct, items_of, load_bars, load_data, num, pct_change, read_json, sma, warn

BINS = 120
CHIP_WINDOW = 250
PHASES = {"accumulation": "底部整理（疑似吸筹）", "shakeout": "上升趋势中的回调（疑似洗盘）", "markup": "上升趋势推进（拉升）",
          "distribution": "高位滞涨（疑似出货）", "markdown": "下降趋势", "unclear": "不明确"}
SHORT = {"accumulation": "底部整理", "shakeout": "趋势中回调", "markup": "上升推进", "distribution": "高位滞涨", "markdown": "下降趋势", "unclear": "不明确"}
LHB_WINDOW = 20
SECTOR_HOT_LIMIT_UP_5D, SECTOR_HOT_BOARD = 5, 3


# ---------- 筹码分布 ----------

def chip_distribution(bars: list[Bar], float_shares: float | None, upto: int | None = None) -> dict:
    """返回 {prices, weights, avg_cost, profit_ratio, p5, p95, concentration90, peak, approx}。"""
    upto = len(bars) if upto is None else upto
    window = bars[max(0, upto - CHIP_WINDOW):upto]
    lo, hi = min(b.low for b in window), max(b.high for b in window)
    if hi <= lo:
        hi = lo * 1.01
    step = (hi - lo) / BINS
    prices = [lo + step * (i + 0.5) for i in range(BINS)]
    chips = [0.0] * BINS
    avg_vol = sum(b.volume for b in window) / len(window) or 1.0
    for b in window:
        if float_shares:
            t = min(b.volume / float_shares, 1.0)
        else:  # 近似：平均日换手按 2% 计，按相对量能缩放
            t = min(0.02 * b.volume / avg_vol, 0.5)
        chips = [c * (1 - t) for c in chips]
        mid = (b.high + b.low + b.close) / 3
        lo_i = max(0, int((b.low - lo) / step))
        hi_i = min(BINS - 1, int((b.high - lo) / step))
        half = max(mid - b.low, b.high - mid, step)
        span = [max(0.0, 1 - abs(prices[i] - mid) / half) + 1e-6 for i in range(lo_i, hi_i + 1)]  # 三角分布
        total = sum(span)
        for k, i in enumerate(range(lo_i, hi_i + 1)):
            chips[i] += t * span[k] / total
    s = sum(chips) or 1.0
    w = [c / s for c in chips]
    close = window[-1].close
    cum, p5, p95, p50 = 0.0, prices[0], prices[-1], prices[0]
    for p, x in zip(prices, w):
        prev = cum
        cum += x
        if prev < 0.05 <= cum:
            p5 = p
        if prev < 0.5 <= cum:
            p50 = p
        if prev < 0.95 <= cum:
            p95 = p
    return {"prices": prices, "weights": w, "avg_cost": sum(p * x for p, x in zip(prices, w)), "median_cost": p50,
            "profit_ratio": sum(x for p, x in zip(prices, w) if p <= close), "p5": p5, "p95": p95,
            "concentration90": (p95 - p5) / (p95 + p5), "peak": prices[max(range(BINS), key=lambda i: w[i])],
            "approx": not float_shares}


# ---------- 量价特征 ----------

def obv(bars: list[Bar]) -> list[float]:
    out, v = [], 0.0
    for i, b in enumerate(bars):
        if i:
            v += b.volume if b.close > bars[i - 1].close else -b.volume if b.close < bars[i - 1].close else 0
        out.append(v)
    return out


def slope_norm(vals: list[float], n: int) -> float | None:
    """最近 n 日线性回归斜率 × n ÷ 区间振幅：约等于“这段时间净走了多少个振幅”。"""
    if len(vals) < n:
        return None
    ys = vals[-n:]
    xm, ym = (n - 1) / 2, sum(ys) / n
    den = sum((i - xm) ** 2 for i in range(n))
    return sum((i - xm) * (y - ym) for i, y in enumerate(ys)) / den * n / ((max(ys) - min(ys)) or 1.0)


def features(bars: list[Bar]) -> dict:
    closes = [b.close for b in bars]
    vols = [b.volume for b in bars]
    c = closes[-1]
    ma20, ma60 = sma(closes, 20), sma(closes, 60)
    win = bars[-250:]
    lo, hi = min(b.low for b in win), max(b.high for b in win)
    w60 = bars[-60:]
    f = {
        "position_250d": (c - lo) / (hi - lo) if hi > lo else None,
        "ret_20d": pct_change(closes[-21], c) if len(closes) > 20 else None,
        "ret_60d": pct_change(closes[-61], c) if len(closes) > 60 else None,
        "ret_120d": pct_change(closes[-121], c) if len(closes) > 120 else None,
        "ma60_slope": pct_change(ma60[-11], ma60[-1]) if len(closes) > 70 else None,
        "above_ma20": ma20[-1] is not None and c > ma20[-1],
        "above_ma60": ma60[-1] is not None and c > ma60[-1],
        "ma20_above_ma60": ma20[-1] is not None and ma60[-1] is not None and ma20[-1] > ma60[-1],
        "pullback_20d": c / max(b.high for b in bars[-20:]) - 1,
        "range_60d": max(b.high for b in w60) / min(b.low for b in w60) - 1,
        "vol_ratio_5_20": (sum(vols[-5:]) / 5) / (sum(vols[-20:]) / 20) if len(vols) >= 20 and sum(vols[-20:]) else None,
        "price_slope_40": slope_norm(closes, 40),
        "obv_slope_40": slope_norm(obv(bars), 40),
    }
    up, dn = [], []
    for i in range(max(1, len(bars) - 20), len(bars)):
        (up if closes[i] >= closes[i - 1] else dn).append(vols[i])
    f["up_down_vol_20"] = (sum(up) / len(up)) / (sum(dn) / len(dn)) if up and dn and sum(dn) else None
    avg = sum(vols[-60:-20]) / 40 if len(vols) >= 60 else (sum(vols) / len(vols))
    shadow, big_down = 0, 0
    for i in range(max(1, len(bars) - 20), len(bars)):
        b, pc = bars[i], closes[i - 1]
        body = abs(b.close - b.open)
        if (b.high - max(b.open, b.close)) > max(2 * body, 0.03 * b.close) and b.volume > 1.5 * avg:
            shadow += 1
        if i >= len(bars) - 10 and b.close / pc - 1 <= -0.05 and b.volume > 2 * avg:
            big_down += 1
    f["long_upper_shadow_20d"], f["big_down_volume_10d"] = shadow, big_down
    return f


# ---------- 阶段（描述）与派发风险（提示） ----------

def classify(f: dict) -> dict:
    pos, slope = f["position_250d"], f["ma60_slope"]
    why: list[str] = []
    if slope is None or pos is None:
        return {"phase": "unclear", "confidence": "低", "evidence": ["K 线不足，无法判断阶段"]}
    r20 = f["ret_20d"] or 0.0
    if not f["above_ma60"] and slope < 0:
        phase = "markdown"
        why = [f"收盘在 MA60 下方，MA60 近 10 日 {fmt_pct(slope, 2)}", f"年内位置 {pos:.0%}"]
        conf = "高" if slope < -0.01 and not f["above_ma20"] else "中"
        if pos < 0.35 and f["above_ma20"] and f["range_60d"] < 0.35:
            why.append("价格已回到 MA20 上方且近 60 日振幅收窄：可能在筑底，但趋势还没转")
            conf = "低"
    elif f["above_ma60"] and slope > 0:
        high_zone = pos >= 0.7 and (f["ret_120d"] or 0) >= 0.3
        stalling = r20 <= 0.03 and (f["price_slope_40"] or 0) < 0.35
        if high_zone and stalling and (f["long_upper_shadow_20d"] >= 2 or (f["up_down_vol_20"] or 1) < 0.9 or f["big_down_volume_10d"]):
            phase, conf = "distribution", "中"
            why = [f"处于高位（年内位置 {pos:.0%}，120 日涨幅 {fmt_pct(f['ret_120d'])}）", f"近 20 日 {fmt_pct(r20)}，上攻停滞"]
        elif f["above_ma20"] and f["ma20_above_ma60"] and f["pullback_20d"] > -0.08:
            phase = "markup"
            why = ["收盘 > MA20 > MA60，MA60 向上", f"近 20 日 {fmt_pct(r20)}，距 20 日高点 {fmt_pct(f['pullback_20d'])}"]
            conf = "高" if r20 > 0.05 and (f["up_down_vol_20"] or 0) > 1.1 else "中"
        else:
            phase = "shakeout"
            why = [f"MA60 向上、收盘仍在 MA60 上方，但已从 20 日高点回落 {fmt_pct(f['pullback_20d'])}"
                   + ("并跌破 MA20" if not f["above_ma20"] else "")]
            vr = f["vol_ratio_5_20"]
            if vr is not None:
                why.append(f"回调{'缩量' if vr < 0.85 else '放量' if vr > 1.2 else '量能持平'}（5/20 日量比 {vr:.2f}）")
            conf = "中" if vr is not None and vr < 0.85 else "低"
    elif pos < 0.4 and f["range_60d"] < 0.35 and abs(slope) < 0.015:
        phase, conf = "accumulation", "低"
        why = [f"年内位置 {pos:.0%}，近 60 日振幅 {f['range_60d']:.0%}，MA60 基本走平"]
        if (f["obv_slope_40"] or 0) > 0.3 and (f["price_slope_40"] or 0) < 0.3:
            why.append("成交量净流入而价格没涨（OBV 走强）")
            conf = "中"
    else:
        phase, conf = "unclear", "低"
        why = ["价格与 MA60 方向不一致（" + ("站上 MA60 但 MA60 仍向下" if f["above_ma60"] else "跌破 MA60 但 MA60 仍向上") + "）"]
    return {"phase": phase, "confidence": conf, "evidence": why}


def distribution_risk(f: dict, chips: dict, ev: dict, lhb: dict | None) -> dict:
    """派发风险：披露类信号 2 分，量价类 1 分；≥3 高，≥1.5 中。只在价格处于年内偏高位置时计量价类信号。"""
    pos = f["position_250d"] or 0
    sig, pts = [], 0.0

    def add(w, text):
        nonlocal pts
        pts += w
        sig.append(text)
    high = pos >= 0.6
    if high and f["long_upper_shadow_20d"] >= 2:
        add(1, f"近 20 日 {f['long_upper_shadow_20d']} 次放量长上影")
    if high and f["up_down_vol_20"] is not None and f["up_down_vol_20"] < 0.9:
        add(1, f"近 20 日下跌日均量大于上涨日（{f['up_down_vol_20']:.2f}）")
    if high and f["price_slope_40"] is not None and f["obv_slope_40"] is not None and f["price_slope_40"] > 0.2 and f["obv_slope_40"] < -0.2:
        add(1, "价格走高而成交量净流出（量价背离）")
    if pos >= 0.5 and f["big_down_volume_10d"]:
        add(1.5, f"近 10 日出现 {f['big_down_volume_10d']} 次放量大阴线（跌 5% 以上、量超常态 2 倍）")
    if high and chips["profit_ratio"] > 0.9 and (f["ret_60d"] or 0) > 0.4:
        add(0.5, f"估算获利盘 {chips['profit_ratio']:.0%} 且 60 日涨幅 {fmt_pct(f['ret_60d'])}，兑现压力大")
    hc = num(ev.get("holder_count_change"))
    if hc is not None and hc > 0.08 and pos >= 0.5:
        add(2, f"股东户数环比 {hc:+.1%}，筹码在分散（披露）")
    if num(ev.get("block_trade_discount")) is not None and num(ev["block_trade_discount"]) > 0.05:
        add(1, f"大宗交易平均折价 {num(ev['block_trade_discount']):.1%}（披露）")
    if ev.get("insider_reduction"):
        add(2, f"重要股东减持：{ev['insider_reduction']}（披露）")
    if lhb and lhb.get("org_net") is not None and lhb["org_net"] < 0 and abs(lhb["org_net"]) >= 3e7:
        add(2, f"近 {lhb['covered_days']} 个交易日龙虎榜机构席位净卖出 {abs(lhb['org_net']) / 1e8:.2f} 亿（披露）")
    level = "high" if pts >= 3 else "medium" if pts >= 1.5 else "low"
    return {"level": level, "label": {"high": "高", "medium": "中", "low": "低"}[level], "points": pts, "signals": sig}


# ---------- 资金参与证据 ----------

def stock_lhb(lhb_dir: str | None, code: str, asof: str | None = None, window: int = LHB_WINDOW) -> dict | None:
    """从按日存放的龙虎榜文件里取这只股票近 N 个交易日的机构/游资席位净买入（披露数据）。"""
    if not lhb_dir or not Path(lhb_dir).is_dir() or not code:
        return None
    files = sorted(f for f in Path(lhb_dir).glob("*.json") if not asof or f.stem <= asof)[-window:]
    if not files:
        return None
    org = hot = 0.0
    days, has_org, has_hot = [], False, False
    for f in files:
        rows = [r for r in (load_data(f) or {}).get("stock_items") or [] if r.get("thscode") == code]
        if not rows:
            continue
        r = min(rows, key=lambda r: num(r.get("range_days")) or 1)  # 同日 1 日榜与 3 日榜并存时取 1 日榜
        days.append(f.stem)
        if num(r.get("org_net_value")) is not None:
            org += num(r["org_net_value"]); has_org = True
        if num(r.get("hot_money_net_value")) is not None:
            hot += num(r["hot_money_net_value"]); has_hot = True
    return {"covered_days": len(files), "first": files[0].stem, "last": files[-1].stem, "on_list_days": days,
            "org_net": org if has_org else None, "hot_net": hot if has_hot else None}


def hot_rank(path: str | None) -> dict | None:
    if not path or not Path(path).exists():
        return None
    rows = sorted((r for r in items_of(load_data(path)) if num(r.get("rank")) is not None), key=lambda r: r.get("date") or "")
    if not rows:
        return None
    last = int(num(rows[-1]["rank"]))
    prev = [num(r["rank"]) for r in rows[-21:-1]]
    return {"date": rows[-1].get("date"), "rank": last, "avg_rank_20d": sum(prev) / len(prev) if prev else None,
            "best_rank_20d": int(min(prev + [last])) if prev else last}


def participation(ev: dict, lhb: dict | None, sector: dict | None, stock_limit_ups: int | None, rank: dict | None) -> dict:
    evidence: list[dict] = []

    def note(level, text):
        evidence.append({"level": level, "text": text})

    # 机构
    inst, inst_basis = "未知", None
    org = lhb.get("org_net") if lhb else None
    if org is None and num(ev.get("lhb_institution_net")) is not None:
        org = num(ev["lhb_institution_net"])
    ihc = num(ev.get("inst_holding_change"))
    signs = []
    if org is not None and abs(org) >= 1e6:
        signs.append(1 if org > 0 else -1)
        note("披露", f"近 {lhb['covered_days'] if lhb else LHB_WINDOW} 个交易日龙虎榜机构席位净{'买入' if org > 0 else '卖出'} {abs(org) / 1e8:.2f} 亿")
    if ihc is not None and ihc != 0:
        signs.append(1 if ihc > 0 else -1)
        note("披露（季度滞后）", f"机构持股比例变化 {ihc:+.2%}")
    if signs:
        inst = "参与" if all(s > 0 for s in signs) else "撤离" if all(s < 0 for s in signs) else "分歧"
        inst_basis = "披露"
    elif sector is not None:
        if sector.get("core_trend"):
            inst, inst_basis = "参与", "板块级"
            note("板块级代理", f"所属板块 {sector['name']} 趋势成立且近 20 日成交较前期放大（中军走强），个股没有直接的机构席位数据")
        elif sector.get("class") in ("weak", "fading"):
            inst, inst_basis = "缺席", "板块级"
            note("板块级代理", f"所属板块 {sector['name']} 为“{sector.get('class_label')}”，没有机构资金推动的迹象")
        else:
            inst, inst_basis = "未知", "板块级"
            note("板块级代理", f"所属板块 {sector['name']} 为“{sector.get('class_label')}”，机构是否参与不明确")

    # 游资 / 短线资金
    hot, hot_basis = "未知", None
    hm = lhb.get("hot_net") if lhb else None
    if hm is None and num(ev.get("lhb_hotmoney_net")) is not None:
        hm = num(ev["lhb_hotmoney_net"])
    if hm is not None and abs(hm) >= 1e6:
        hot, hot_basis = ("参与" if hm > 0 else "撤离"), "披露"
        note("披露", f"近 {lhb['covered_days'] if lhb else LHB_WINDOW} 个交易日龙虎榜游资席位净{'买入' if hm > 0 else '卖出'} {abs(hm) / 1e8:.2f} 亿")
    elif stock_limit_ups:
        hot, hot_basis = "参与", "事实"
        note("事实", f"个股近 20 日涨停 {stock_limit_ups} 次（短线资金在做）")
    elif sector is not None and sector.get("hot_money_active") is not None:
        lu, board = sector.get("limit_up_5d", 0), sector.get("max_board", 0)
        hot_basis = "板块级"
        if sector["hot_money_active"]:
            hot = "参与"
            note("板块级", f"所属板块 {sector['name']} 近 5 日涨停 {lu} 家次、最高 {board} 连板（短线资金活跃）")
        else:
            hot = "缺席"
            note("板块级", f"所属板块 {sector['name']} 近 5 日涨停 {lu} 家次、最高 {board or 1} 连板（短线资金不活跃）")
    elif num(ev.get("sector_limit_up_5d")) is not None or num(ev.get("sector_max_board")) is not None:
        lu, board = num(ev.get("sector_limit_up_5d")) or 0, num(ev.get("sector_max_board")) or 0
        hot_basis = "板块级"
        hot = "参与" if lu >= SECTOR_HOT_LIMIT_UP_5D or board >= SECTOR_HOT_BOARD else "缺席"
        note("板块级", f"{ev.get('sector_name') or '所属板块'}近 5 日涨停 {int(lu)} 家次、最高 {int(board)} 连板")
    if lhb and lhb.get("on_list_days"):
        note("披露", f"近 {lhb['covered_days']} 个交易日上龙虎榜 {len(lhb['on_list_days'])} 次（最近 {lhb['on_list_days'][-1]}）")
    elif lhb:
        note("事实", f"近 {lhb['covered_days']} 个交易日（{lhb['first']} ~ {lhb['last']}）没有上过龙虎榜")

    # 散户关注度
    retail = None
    if rank:
        crowded = rank["rank"] <= 50
        retail = {**rank, "crowded": crowded}
        note("事实", f"同花顺人气排名第 {rank['rank']} 位" + (f"（近 20 日平均 {rank['avg_rank_20d']:.0f} 位）" if rank.get("avg_rank_20d") else "")
             + ("：散户关注度很高，追高风险大" if crowded else ""))

    if inst == "撤离" or (hot == "撤离" and inst != "参与"):
        verdict, label = "exit", "有资金在撤离"
    elif inst == "分歧":
        verdict, label = "mixed", "机构内部有分歧"
    elif inst == "参与" and hot == "参与":
        verdict, label = "joint", "机构与短线资金都在参与"
    elif inst == "参与":
        verdict, label = "institution", "机构主导" + ("，短线资金不活跃" if hot == "缺席" else "")
    elif hot == "参与":
        verdict, label = "hot_only", "只有短线资金在做" + ("，机构缺席" if inst == "缺席" else "，机构是否参与未知")
    elif inst == "缺席" and hot == "缺席":
        verdict, label = "absent", "机构和短线资金都不在"
    else:
        verdict, label = "unknown", "资金参与情况未知"
    strongest = "披露" if "披露" in (inst_basis, hot_basis) else "板块级" if "板块级" in (inst_basis, hot_basis) else "事实" if hot_basis else "无"
    return {"institution": inst, "institution_basis": inst_basis, "hot_money": hot, "hot_money_basis": hot_basis,
            "both": verdict == "joint", "verdict": verdict, "label": label, "basis": strongest, "evidence": evidence,
            "retail_attention": retail, "note": ev.get("lhb_note") or ev.get("participation_note")}


ACTION = {
    "accumulation": "趋势还没成立：不提前埋伏，等它放量站稳 MA60、趋势门槛通过后再研究。",
    "shakeout": "趋势门槛仍通过时属于正常回调，看能否缩量企稳；收盘跌破 MA60 则这个判断作废。",
    "markup": "和趋势门槛一致。买点看位置：不过热才研究，过热就等回踩。",
    "distribution": "即使趋势门槛暂时通过也不新开仓；持仓收紧失效条件。",
    "markdown": "趋势向下，回避。",
    "unclear": "形态不清，只按趋势门槛和位置判断。",
}


def analyze(bars: list[Bar], float_shares: float | None = None, ev: dict | None = None, code: str = "", name: str = "",
            lhb: dict | None = None, sector: dict | None = None, rank: dict | None = None) -> dict:
    ev = ev or {}
    chips = chip_distribution(bars, float_shares)
    prev = chip_distribution(bars, float_shares, len(bars) - 20) if len(bars) > 80 else None
    f = features(bars)
    cls = classify(f)
    risk = distribution_risk(f, chips, ev, lhb)
    if risk["level"] == "high" and cls["phase"] in ("markup", "shakeout") and (f["position_250d"] or 0) >= 0.6:
        cls = {"phase": "distribution", "confidence": "中",
               "evidence": [f"走势仍在上升趋势里，但派发风险信号较多（年内位置 {f['position_250d']:.0%}）"] + risk["signals"][:3]}
    close = bars[-1].close
    limit = board_of(code, name)["limit"]
    lu20 = sum(bars[i].close / bars[i - 1].close - 1 >= limit - 0.003 for i in range(max(1, len(bars) - 20), len(bars)))
    return {
        "code": code, "name": name, "date": bars[-1].date, "close": close,
        "phase": cls["phase"], "phase_label": PHASES[cls["phase"]], "phase_short": SHORT[cls["phase"]],
        "confidence": cls["confidence"], "evidence": cls["evidence"],
        "distribution_risk": risk, "action_hint": ACTION[cls["phase"]],
        "participation": participation(ev, lhb, sector, lu20, rank),
        "chips": {k: v for k, v in chips.items() if k not in ("prices", "weights")}
        | {"close_vs_avg_cost": close / chips["avg_cost"] - 1, "concentration90_20d_ago": prev["concentration90"] if prev else None},
        "features": f, "events": ev or None, "lhb": lhb,
        "caveat": "阶段是对走势的描述，不能确认主力身份和意图，也不预测涨跌；"
                  + ("筹码按相对量能近似估算。" if chips["approx"] else "筹码按真实换手率估算。"),
    }


def to_markdown(r: dict, title: str) -> str:
    ch, risk, pa = r["chips"], r["distribution_risk"], r["participation"]
    lines = [f"### {title} 主力行为（截至 {r['date']}）", "",
             f"**阶段（描述）**：{r['phase_label']}（把握 {r['confidence']}）"]
    lines += [f"- {e}" for e in r["evidence"]]
    lines += ["", f"**派发风险**：{risk['label']}"]
    lines += [f"- {s}" for s in risk["signals"]] or ["- 没有发现派发类信号"]
    lines += ["", f"**资金参与**：{pa['label']}（机构 {pa['institution']} · 游资 {pa['hot_money']}，最强证据级别：{pa['basis']}）"]
    lines += [f"- 〔{e['level']}〕{e['text']}" for e in pa["evidence"]] or ["- 没有龙虎榜、板块涨停或持仓数据，无法判断"]
    if pa.get("note"):
        lines.append(f"- {pa['note']}")
    lines += ["", "| 筹码（估算） | 数值 |", "| --- | --- |",
              f"| 平均成本 / 中位成本 | {fmt_num(ch['avg_cost'])} / {fmt_num(ch['median_cost'])} |",
              f"| 收盘相对平均成本 | {fmt_pct(ch['close_vs_avg_cost'])} |",
              f"| 获利盘比例 | {fmt_pct(ch['profit_ratio'], signed=False)} |",
              f"| 90% 筹码区间 | {fmt_num(ch['p5'])} ~ {fmt_num(ch['p95'])}（集中度 {ch['concentration90']:.1%}，"
              f"20 日前 {'—' if ch['concentration90_20d_ago'] is None else format(ch['concentration90_20d_ago'], '.1%')}；越小越集中） |",
              f"| 筹码密集峰 | {fmt_num(ch['peak'])} |",
              "", f"**对策**：{r['action_hint']}", "", f"> {r['caveat']}"]
    return "\n".join(lines)


def run_dir(stock_dir: str, market_dir: str | None, float_shares: float | None = None, events_path: str | None = None,
            sector_row: dict | None = None) -> tuple[dict, list[Bar]]:
    d = Path(stock_dir)
    meta = load_data(d / "meta.json") if (d / "meta.json").exists() else {}
    code, name = meta.get("thscode") or d.name, meta.get("name") or ""
    bars = load_bars(d / "kline.json")
    ev = read_json(events_path) if events_path else (read_json(d / "events.json") if (d / "events.json").exists() else {})
    lhb = stock_lhb(str(Path(market_dir) / "lhb"), code, bars[-1].date) if market_dir else None
    rank = hot_rank(str(d / "hot_rank.json"))
    if sector_row is None and market_dir and (d / "industry.json").exists():
        import sectors as sec_mod
        res = sec_mod.run_dir(market_dir)
        for g in items_of(load_data(d / "industry.json")):
            for x in g.get("index_list") or []:
                sector_row = sector_row or sec_mod.find(res, x["thscode"])
    return analyze(bars, float_shares, ev, code, name, lhb, sector_row, rank), bars


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("stock", nargs="?", help="个股日线文件；用 --dir 时不需要")
    ap.add_argument("--dir", help="fuyao.py stock 输出目录")
    ap.add_argument("--market", help="fuyao.py market 输出目录（龙虎榜、板块涨停）")
    ap.add_argument("--float-shares", type=float, help="流通股本（股），与成交量单位一致；给了才按真实换手估算筹码")
    ap.add_argument("--events", help="手工补充的披露信息：股东户数、机构持仓、大宗、减持，见 templates/events.example.json")
    ap.add_argument("--code", default="")
    ap.add_argument("--name", default="")
    ap.add_argument("--chart")
    ap.add_argument("--format", choices=("json", "md"), default="json")
    a = ap.parse_args()
    if a.dir:
        r, bars = run_dir(a.dir, a.market, a.float_shares, a.events)
    elif a.stock:
        bars = load_bars(a.stock)
        r = analyze(bars, a.float_shares, read_json(a.events) if a.events else {}, a.code, a.name)
    else:
        ap.error("需要个股日线文件或 --dir")
    if len(bars) < 130:
        warn(f"只有 {len(bars)} 根 K 线，阶段和筹码估算不可靠（建议 250 根以上）")
    title = f"{r['name']} {r['code']}".strip() or (a.stock or a.dir)
    print(to_markdown(r, title)) if a.format == "md" else dump_json(r)
    if a.chart:
        from viz import chips as chips_chart
        save_chart(chips_chart(bars, chip_distribution(bars, a.float_shares), r, f"{title} 筹码分布"), a.chart)


if __name__ == "__main__":
    main()
