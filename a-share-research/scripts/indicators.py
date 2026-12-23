#!/usr/bin/env python3
"""个股趋势、相对强度与位置（SKILL.md 第 5 步）。

用法:
    python3 scripts/indicators.py --dir work/2026-12-07/300750.SZ --market work/2026-12-07/market [--format json|md] [--chart k.svg]
    python3 scripts/indicators.py 个股.json|csv [--bench 基准.json] [--industry 行业指数.json] [--name 名称 --code 代码]

回答三个问题（都只是计算，不含买卖判断）：
    1 趋势成立吗（趋势门槛）   收盘在 MA60 上方、MA60 近 10 日向上、近 60 日跑赢行业（没有行业数据时跑赢基准）
    2 位置热不热（过热度）     偏离 MA60、近 5/20 日涨幅、当日与近 5 日量能相对 60 日均量、连续涨停
    3 属于哪种形态             趋势破坏 / 趋势待确认 / 趋势成立但跑输行业 / 刚确认 / 回踩 / 趋势中段 / 加速（过热）

为什么要看位置：2024–2026 年 509 只股票的样本里，趋势门槛本身没有超额；真正有区分度的是位置——
同样是趋势成立，过热的股票后面 20 日里跌超 10% 的占 56%，位置正常的占 33%；按规则买卖时亏超 12% 的比例是 10.9% 对 1.2%
（见 references/method.md）。所以“趋势成立”只是资格，“不过热”才谈得上研究买点。
"""
from __future__ import annotations

import argparse
from pathlib import Path

from _chart import save_chart
from _common import (Bar, ann_volatility, atr, board_of, dump_json, fmt_num, fmt_pct, items_of, load_bar_dir, load_bars, load_data,
                     max_drawdown, pct_change, ret_n, sma, try_load_bars, warn)

PERIODS = (20, 60, 120)
SLOPE_LOOKBACK = 10
# 过热阈值：hot 任一触发即“过热”，warm 任一触发即“偏热”
HEAT = {
    "dist_ma60": (0.10, 0.20),      # 偏离 MA60
    "ret_20d": (0.15, 0.30),        # 近 20 日涨幅
    "ret_5d": (0.12, 0.20),         # 近 5 日涨幅
    "rel_volume": (2.0, 4.0),       # 当日成交量 / 60 日均量
    "rel_volume_5d": (1.8, 3.0),    # 近 5 日均量 / 60 日均量
    "limit_up_streak": (1, 2),      # 连续涨停天数
}
HEAT_LABEL = {"dist_ma60": "偏离 MA60", "ret_20d": "近 20 日涨幅", "ret_5d": "近 5 日涨幅", "rel_volume": "当日量能（相对 60 日均量）",
              "rel_volume_5d": "近 5 日量能（相对 60 日均量）", "limit_up_streak": "连续涨停"}
SETUPS = {"broken": "趋势破坏", "unconfirmed": "趋势待确认", "lagging": "趋势成立但跑输行业", "fresh": "刚确认", "pullback": "回踩",
          "mid": "趋势中段", "extended": "加速（过热）"}
FRESH_DAYS = 10
PULLBACK_DEPTH = -0.08
MIN_AMOUNT = 5e7  # 20 日均成交额低于 5000 万：流动性差


def relative_strength(stock: list[Bar], bench: list[Bar]) -> dict:
    bm = {b.date: b.close for b in bench}
    pairs = [(b.close, bm[b.date]) for b in stock if b.date in bm]
    s, b = [p[0] for p in pairs], [p[1] for p in pairs]
    out = {"aligned_days": len(s)}
    for n in PERIODS:
        rs, rb = ret_n(s, n), ret_n(b, n)
        out[f"excess_{n}d"] = None if rs is None or rb is None else rs - rb
    if len(s) > 60 + SLOPE_LOOKBACK:
        line = [x / y for x, y in zip(s, b)]
        ma = sma(line, 60)
        out["rs_line_ma60_slope"] = pct_change(ma[-1 - SLOPE_LOOKBACK], ma[-1])
        out["rs_line_new_high_120d"] = line[-1] >= max(line[-120:])
    return out


def volume_profile(bars: list[Bar], n: int = 60) -> dict:
    window = bars[-n - 1:]
    up_vol, down_vol = [], []
    for i in range(1, len(window)):
        (up_vol if window[i].close >= window[i - 1].close else down_vol).append(window[i].volume)
    vols = [b.volume for b in bars]
    amounts = [b.amount for b in bars[-20:] if b.amount is not None]
    v5 = sum(vols[-5:]) / 5 if len(vols) >= 5 else None
    v20 = sum(vols[-20:]) / 20 if len(vols) >= 20 else None
    v60 = sum(vols[-61:-1]) / 60 if len(vols) >= 61 else None
    return {
        "volume_ratio_5_20": None if not v5 or not v20 else v5 / v20,
        "rel_volume": None if not v60 else vols[-1] / v60,
        "rel_volume_5d": None if not v60 or not v5 else v5 / v60,
        "up_down_volume_ratio_60d": (sum(up_vol) / len(up_vol)) / (sum(down_vol) / len(down_vol))
        if up_vol and down_vol and sum(down_vol) > 0 else None,
        "avg_amount_20d": sum(amounts) / len(amounts) if amounts else None,
    }


def limit_up_info(bars: list[Bar], limit: float) -> dict:
    """按涨跌幅限制识别涨停：近 20 日涨停次数、当前连续涨停天数。"""
    def is_up(i):
        return bars[i].close / bars[i - 1].close - 1 >= limit - 0.003 and bars[i].close >= bars[i].high - 1e-9
    n = len(bars)
    cnt = sum(is_up(i) for i in range(max(1, n - 20), n))
    streak = 0
    for i in range(n - 1, 0, -1):
        if is_up(i):
            streak += 1
        else:
            break
    return {"limit_up_20d": cnt, "limit_up_streak": streak}


def heat_level(res: dict) -> dict:
    hot, warm = [], []
    for key, (w, h) in HEAT.items():
        v = res.get(key)
        if v is None:
            continue
        txt = f"{HEAT_LABEL[key]} {fmt_pct(v) if key in ('dist_ma60', 'ret_20d', 'ret_5d') else (str(int(v)) + ' 天' if key == 'limit_up_streak' else f'{v:.1f} 倍')}"
        if v >= h:
            hot.append(txt)
        elif v >= w:
            warm.append(txt)
    level = "hot" if hot else "warm" if warm else "ok"
    return {"level": level, "label": {"hot": "过热", "warm": "偏热", "ok": "正常"}[level], "reasons": hot + warm}


def gate_series(bars: list[Bar], ref: list[Bar] | None) -> list[bool]:
    """逐日趋势门槛是否通过（用于计算趋势已确认多少天）。"""
    closes = [b.close for b in bars]
    ma60 = sma(closes, 60)
    refm = {b.date: b.close for b in ref} if ref else None
    out, rs_ok = [], False
    for i, b in enumerate(bars):
        if i < 70:
            out.append(False)
            continue
        ok = b.close > ma60[i] and ma60[i] > ma60[i - SLOPE_LOOKBACK]
        if refm is not None:
            d0 = bars[i - 60].date
            if b.date in refm and d0 in refm:
                rs_ok = (b.close / closes[i - 60] - 1) - (refm[b.date] / refm[d0] - 1) > 0
            # 参照序列缺这一天（停牌、数据晚一天）时沿用上一个交易日的相对强度结论
            ok = ok and bool(rs_ok)
        out.append(bool(ok))
    return out


def compute(bars: list[Bar], bench: list[Bar] | None = None, industry: list[Bar] | None = None,
            code: str = "", name: str = "") -> dict:
    closes = [b.close for b in bars]
    last = bars[-1]
    res: dict = {"code": code, "name": name, "date": last.date, "close": last.close, "bars": len(bars)}
    for n in PERIODS:
        ma = sma(closes, n)
        res[f"ma{n}"] = ma[-1]
        res[f"ma{n}_slope"] = pct_change(ma[-1 - SLOPE_LOOKBACK], ma[-1]) if len(ma) > SLOPE_LOOKBACK else None
        res[f"ret_{n}d"] = ret_n(closes, n)
    res["ret_5d"] = ret_n(closes, 5)
    res["dist_ma20"] = pct_change(res["ma20"], last.close)
    res["dist_ma60"] = pct_change(res["ma60"], last.close)
    res["dist_250d_high"] = pct_change(max(closes[-250:]), last.close)
    res["pullback_from_20d_high"] = pct_change(max(b.high for b in bars[-20:]), last.close)
    res["max_drawdown_120d"] = max_drawdown(closes[-120:])
    res["volatility_60d_ann"] = ann_volatility(closes, 60)
    res["atr14"] = atr(bars, 14)
    res["atr14_pct"] = res["atr14"] / last.close if res["atr14"] else None
    res.update(volume_profile(bars))
    board = board_of(code, name)
    res["board"] = board
    res.update(limit_up_info(bars, board["limit"]))
    if bench:
        res["vs_bench"] = relative_strength(bars, bench)
    if industry:
        res["vs_industry"] = relative_strength(bars, industry)

    ref_key = "vs_industry" if industry else "vs_bench" if bench else None
    ref = res.get(ref_key) if ref_key else {}
    ex60 = (ref or {}).get("excess_60d")
    above = res["ma60"] is not None and last.close > res["ma60"]
    rising = res["ma60_slope"] is not None and res["ma60_slope"] > 0
    failed = []
    if res["ma60"] is None:
        failed.append("K 线不足 60 根，无法判断趋势")
    else:
        if not above:
            failed.append("收盘在 MA60 下方")
        if not rising:
            failed.append("MA60 走平或向下")
    if ex60 is None:
        failed.append("没有行业或基准数据，无法确认相对强度")
    elif ex60 <= 0:
        failed.append(f"近 60 日跑输{'行业' if industry else '基准'}（{fmt_pct(ex60)}）")
    res["gate"] = {"passed": not failed, "failed": failed, "basis": "行业" if industry else "基准" if bench else "无",
                   "excess_60d": ex60}
    res["checks"] = {
        "close_above_ma60": bool(above), "ma60_rising": bool(rising),
        "excess_60d_positive": None if ex60 is None else ex60 > 0,
        "up_volume_dominant": (res["up_down_volume_ratio_60d"] or 0) > 1,
        "overextended": res["dist_ma60"] is not None and res["dist_ma60"] >= HEAT["dist_ma60"][1],
    }
    res["heat"] = heat_level(res)

    # 趋势已连续确认多少个交易日
    gs = gate_series(bars, industry or bench)
    age = 0
    for ok in reversed(gs):
        if not ok:
            break
        age += 1
    res["trend_age_days"] = age if res["gate"]["passed"] else 0

    basis = res["gate"]["basis"]
    if not res["gate"]["passed"]:
        if res["ma60"] is not None and not above and not rising:
            setup = "broken"
        elif above and rising and ex60 is not None:
            setup = "lagging"        # 价格趋势成立，只差相对强度
        else:
            setup = "unconfirmed"
    elif res["heat"]["level"] == "hot":
        setup = "extended"
    elif age <= FRESH_DAYS:
        setup = "fresh"
    elif (res["pullback_from_20d_high"] or 0) <= PULLBACK_DEPTH:
        setup = "pullback"
    else:
        setup = "mid"
    res["setup"] = {"key": setup, "label": SETUPS[setup].replace("行业", basis) if setup == "lagging" else SETUPS[setup],
                    "note": {"broken": "价格在向下的 MA60 下方：右侧交易不参与。",
                             "unconfirmed": "趋势条件没有全部满足：等它们同时成立。",
                             "lagging": (f"价格在向上的 MA60 上方，但近 60 日比所属行业指数少涨 {fmt_pct(abs(ex60 or 0), signed=False)}："
                                         "它不是板块里走得强的那一批，等它转强，或者去看板块里更强的股票。" if basis == "行业" else
                                         f"价格在向上的 MA60 上方，但近 60 日比基准指数少涨 {fmt_pct(abs(ex60 or 0), signed=False)}：相对强度不够，等它转强。"),
                             "fresh": (f"趋势条件刚满足 {age} 个交易日，但位置已经偏热：值得跟踪，买点等回踩；新信号失败率高，失效条件要设紧。"
                                       if res["heat"]["level"] == "warm" else
                                       f"趋势条件刚满足 {age} 个交易日，位置不高：最值得跟踪的阶段，但新信号失败率也高，失效条件要设紧。"),
                             "pullback": f"趋势成立中回调 {fmt_pct(res['pullback_from_20d_high'])}，仍在 MA60 上方：看回调是否缩量、能否在 MA20/MA60 附近企稳。",
                             "mid": ("趋势成立，位置偏热：可以研究，但买点要等回踩，不在大阳线当天追。" if res["heat"]["level"] == "warm"
                                     else "趋势成立且位置正常：可以研究，买点优先等回踩。"),
                             "extended": "趋势成立但位置过热：不追，等回踩到 MA20 附近或横盘消化后再看。"}[setup]}

    res["invalidation"] = {"ma60": res["ma60"], "stop_8pct": last.close * 0.92,
                           "atr_stop": last.close - 2.5 * res["atr14"] if res["atr14"] else None}
    warnings = []
    if len(bars) < 130:
        warnings.append(f"只有 {len(bars)} 根 K 线，120 日指标可能缺失或不稳定")
    if res["heat"]["level"] == "hot":
        warnings.append("位置过热：" + "、".join(res["heat"]["reasons"][:3]))
    if res["avg_amount_20d"] is not None and res["avg_amount_20d"] < MIN_AMOUNT:
        warnings.append(f"20 日均成交额仅 {res['avg_amount_20d'] / 1e8:.2f} 亿，流动性差，进出都会有冲击成本")
    if board["st"]:
        warnings.append("风险警示股（ST）：退市风险高，不在本 Skill 的研究范围内")
    if bench and res["vs_bench"]["aligned_days"] < 61:
        warnings.append("个股与基准的重合交易日不足 61 天，相对强度不可靠（检查日期和复权口径）")
    for label, ref_bars in (("行业指数", industry), ("基准", bench)):
        if ref_bars and ref_bars[-1].date < last.date:
            warnings.append(f"{label}最新日期（{ref_bars[-1].date}）早于个股（{last.date}），相对强度按较早日期计算")
    res["warnings"] = warnings
    return res


def to_markdown(r: dict, title: str) -> str:
    g, h, s = r["gate"], r["heat"], r["setup"]
    lines = [f"### {title} 趋势与位置（截至 {r['date']}）", "",
             f"- 趋势门槛：{'✅ 通过' if g['passed'] else '❌ 未通过（' + '；'.join(g['failed']) + '）'}"
             + (f"，已连续 {r['trend_age_days']} 个交易日" if g["passed"] else ""),
             f"- 位置：{h['label']}" + (f"（{'、'.join(h['reasons'])}）" if h["reasons"] else ""),
             f"- 形态：**{s['label']}** — {s['note']}", "",
             "| 指标 | 20 日 | 60 日 | 120 日 |", "| --- | --- | --- | --- |",
             "| 均线 | " + " | ".join(fmt_num(r[f"ma{n}"]) for n in PERIODS) + " |",
             "| 均线斜率(10日) | " + " | ".join(fmt_pct(r[f"ma{n}_slope"], 2) for n in PERIODS) + " |",
             "| 收益率 | " + " | ".join(fmt_pct(r[f"ret_{n}d"]) for n in PERIODS) + " |"]
    for key, label in (("vs_bench", "相对基准超额"), ("vs_industry", "相对行业超额")):
        if key in r:
            lines.append(f"| {label} | " + " | ".join(fmt_pct(r[key][f"excess_{n}d"]) for n in PERIODS) + " |")
    inv = r["invalidation"]
    lines += ["", f"- 收盘 {fmt_num(r['close'])}，偏离 MA20 {fmt_pct(r['dist_ma20'])}、MA60 {fmt_pct(r['dist_ma60'])}，"
                  f"距 20 日高点 {fmt_pct(r['pullback_from_20d_high'])}、250 日高点 {fmt_pct(r['dist_250d_high'])}",
              f"- 近 5 日 {fmt_pct(r['ret_5d'])}；当日量能为 60 日均量的 {fmt_num(r['rel_volume'], 1)} 倍，近 5 日 {fmt_num(r['rel_volume_5d'], 1)} 倍；"
              f"近 20 日涨停 {r['limit_up_20d']} 次" + (f"，当前 {r['limit_up_streak']} 连板" if r["limit_up_streak"] else ""),
              f"- 120 日最大回撤 {fmt_pct(r['max_drawdown_120d'])}，60 日年化波动 {fmt_pct(r['volatility_60d_ann'], signed=False)}，"
              f"ATR14 {fmt_num(r['atr14'])}（{fmt_pct(r['atr14_pct'], signed=False)}）；20 日均成交额 "
              f"{'—' if r['avg_amount_20d'] is None else format(r['avg_amount_20d'] / 1e8, ',.2f') + ' 亿'}",
              f"- 失效参考位：MA60 {fmt_num(inv['ma60'])}；-8% 止损 {fmt_num(inv['stop_8pct'])}"
              + (f"；2.5 倍 ATR {fmt_num(inv['atr_stop'])}" if inv.get("atr_stop") else "")]
    for w in r["warnings"]:
        lines.append(f"- ⚠️ {w}")
    return "\n".join(lines)


def discover(stock_dir: str, market_dir: str | None) -> dict:
    """个股目录（fuyao.py stock）+ 大盘目录 → K 线、所属行业指数、基准。"""
    d = Path(stock_dir)
    out: dict = {"kline": str(d / "kline.json")}
    meta = load_data(d / "meta.json") if (d / "meta.json").exists() else {}
    out["code"], out["name"] = meta.get("thscode") or d.name, meta.get("name") or ""
    ind = None
    if (d / "industry.json").exists():
        lst = [x for g in items_of(load_data(d / "industry.json")) for x in g.get("index_list") or [] if x.get("type", "industry") == "industry"]
        # 同一只股票可能挂多级行业：优先取在大盘包里有日线的那个
        for x in lst:
            for base in ([Path(market_dir) / "sectors"] if market_dir else []) + [d / "sectors"]:
                if (base / f"{x['thscode']}.json").exists():
                    ind = {"code": x["thscode"], "name": x.get("name"), "path": str(base / f"{x['thscode']}.json")}
                    break
            if ind:
                break
        if not ind and lst:
            ind = {"code": lst[0]["thscode"], "name": lst[0].get("name"), "path": None}
    out["industry"] = ind
    if market_dir:
        from market_regime import pick_bench
        picked = pick_bench(load_bar_dir(Path(market_dir) / "indices", 70))
        if picked:
            out["bench_name"], out["bench"] = picked[1], picked[2]
    return out


def run_dir(stock_dir: str, market_dir: str | None) -> tuple[dict, dict]:
    f = discover(stock_dir, market_dir)
    bars = load_bars(f["kline"])
    industry = try_load_bars(f["industry"]["path"]) if f.get("industry") and f["industry"].get("path") else None
    r = compute(bars, f.get("bench"), industry, f["code"], f["name"])
    r["industry"] = {k: v for k, v in (f.get("industry") or {}).items() if k != "path"} or None
    r["benchmark"] = f.get("bench_name")
    return r, f


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("stock", nargs="?", help="个股日线文件（JSON/CSV）；用 --dir 时不需要")
    ap.add_argument("--dir", help="fuyao.py stock 输出目录")
    ap.add_argument("--market", help="fuyao.py market 输出目录（取基准和行业指数）")
    ap.add_argument("--bench", help="基准指数日线")
    ap.add_argument("--industry", help="行业指数日线")
    ap.add_argument("--code", default="")
    ap.add_argument("--name", default="")
    ap.add_argument("--chart")
    ap.add_argument("--format", choices=("json", "md"), default="json")
    a = ap.parse_args()
    if a.dir:
        r, f = run_dir(a.dir, a.market)
        bars, bench = load_bars(f["kline"]), f.get("bench")
    elif a.stock:
        bars, bench = load_bars(a.stock), try_load_bars(a.bench)
        r = compute(bars, bench, try_load_bars(a.industry), a.code, a.name)
    else:
        ap.error("需要个股日线文件或 --dir")
    title = f"{r.get('name') or ''} {r.get('code') or ''}".strip() or (a.stock or a.dir)
    print(to_markdown(r, title)) if a.format == "md" else dump_json(r)
    if a.chart:
        from viz import kline as kline_chart
        save_chart(kline_chart(bars, bench, 120, title), a.chart)
    for w in r["warnings"]:
        warn(w)


if __name__ == "__main__":
    main()
