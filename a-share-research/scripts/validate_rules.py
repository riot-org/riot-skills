#!/usr/bin/env python3
"""用历史日线检验本 Skill 的个股规则：趋势门槛、过热度、按规则买卖的结果（SKILL.md「策略回测」）。

用法:
    python3 scripts/validate_rules.py --stocks 个股日线目录 --bench 基准指数日线 [--sectors 行业指数目录]
        [--start 2024-01-01] [--cost 0.0015] [--format md|json]

--stocks 目录里每个文件是一只股票的前复权日线（fuyao JSON 或 CSV，至少 200 根）；股票越多、时间越长越可靠。
给了 --sectors（行业指数日线目录）时，会按 market_regime.py 的规则给每天标上市场状态，再分状态统计。

做三件事，用的就是 indicators.py / market_regime.py 里的同一套规则和阈值：
    1 事件研究   每 5 个交易日取一次样：趋势门槛通过/未通过、位置正常/偏热/过热，各自后 20 日的收益和回撤
    2 交易模拟   趋势门槛由“未通过”变“通过”的次日开盘买入；收盘跌破 MA60 或较买入价跌 8% 的次日开盘卖出
    3 分组对比   按入场时的位置、市场状态分组看期望、胜率、盈亏比、大亏比例

注意它的局限：只用还在上市的股票会有幸存者偏差；没有模拟涨跌停买不进卖不出（只剔除了次日一字开盘）；
成本按固定比例扣。结果用来判断规则的方向对不对，不能当成可实现的收益。更完整的回测要求见 references/backtest.md。
"""
from __future__ import annotations

import argparse
import statistics
from collections import defaultdict

from _common import Bar, dump_json, load_bar_dir, load_bars, sma
from indicators import HEAT, gate_series
from market_regime import REGIMES, regime_series

FWD = 20
STEP = 5
STOP = 0.08
BIG_LOSS = -0.10
HEAT_KEYS = ("dist_ma60", "ret_20d", "ret_5d", "rel_volume", "rel_volume_5d")


def heat_at(closes: list[float], vols: list[float], ma60: list[float | None], v60: list[float | None], i: int) -> str:
    vals = {
        "dist_ma60": closes[i] / ma60[i] - 1 if ma60[i] else None,
        "ret_20d": closes[i] / closes[i - 20] - 1,
        "ret_5d": closes[i] / closes[i - 5] - 1,
        "rel_volume": vols[i] / v60[i - 1] if v60[i - 1] else None,
        "rel_volume_5d": (sum(vols[i - 4:i + 1]) / 5) / v60[i - 1] if v60[i - 1] else None,
    }
    level = "ok"
    for k in HEAT_KEYS:
        v = vals[k]
        if v is None:
            continue
        if v >= HEAT[k][1]:
            return "hot"
        if v >= HEAT[k][0]:
            level = "warm"
    return level


def summarize(rets: list[float], maes: list[float] | None = None) -> dict | None:
    if len(rets) < 30:
        return None
    out = {"n": len(rets), "mean": statistics.mean(rets), "median": statistics.median(rets), "win": sum(r > 0 for r in rets) / len(rets)}
    if maes:
        out["big_loss"] = sum(m <= BIG_LOSS for m in maes) / len(maes)
    return out


def trade_stats(trades: list[dict]) -> dict | None:
    if len(trades) < 30:
        return None
    r = [t["ret"] for t in trades]
    w, lo = [x for x in r if x > 0], [x for x in r if x <= 0]
    return {"n": len(r), "expectancy": statistics.mean(r), "median": statistics.median(r), "win": len(w) / len(r),
            "payoff": (statistics.mean(w) / -statistics.mean(lo)) if w and lo and statistics.mean(lo) < 0 else None,
            "avg_days": statistics.mean(t["days"] for t in trades), "big_loss": sum(x <= -0.12 for x in r) / len(r)}


def run(stocks: dict[str, tuple[str, list[Bar]]], bench: list[Bar], sectors: dict | None, start: str | None, cost: float) -> dict:
    state = {}
    if sectors:
        state = {r["date"]: r["state"] for r in regime_series(bench, sectors)}
    obs = defaultdict(lambda: ([], []))        # 组 → (后 20 日收益, 20 日内最大浮亏)
    trades: list[dict] = []
    for _, (_, bars) in stocks.items():
        if len(bars) < 200:
            continue
        closes, vols = [b.close for b in bars], [b.volume for b in bars]
        ma60, v60 = sma(closes, 60), sma(vols, 60)
        gate = gate_series(bars, bench)
        pos = None
        for i in range(130, len(bars) - 1):
            d = bars[i].date
            if start and d < start:
                continue
            if i % STEP == 0 and i + FWD < len(bars):
                f = closes[i + FWD] / closes[i] - 1
                mae = min(b.low for b in bars[i + 1:i + FWD + 1]) / closes[i] - 1
                h = heat_at(closes, vols, ma60, v60, i)
                keys = ["全部", "趋势门槛通过" if gate[i] else "趋势门槛未通过"]
                if gate[i]:
                    keys.append({"ok": "通过且位置正常", "warm": "通过且偏热", "hot": "通过且过热"}[h])
                    if state.get(d):
                        keys.append(f"通过 × {REGIMES[state[d]]}")
                elif not (closes[i] > ma60[i]) and ma60[i] < ma60[i - 10]:
                    keys.append("趋势破坏（MA60 下方且向下）")
                for k in keys:
                    obs[k][0].append(f)
                    obs[k][1].append(mae)
            # 交易模拟
            if pos is None:
                if gate[i] and not gate[i - 1] and abs(bars[i + 1].open / closes[i] - 1) < 0.095:
                    pos = {"entry": bars[i + 1].open, "i": i + 1, "heat": heat_at(closes, vols, ma60, v60, i), "state": state.get(d)}
            elif i > pos["i"] - 1:
                if closes[i] < ma60[i] or closes[i] < pos["entry"] * (1 - STOP) or i == len(bars) - 2:
                    pos["ret"] = bars[i + 1].open / pos["entry"] - 1 - cost
                    pos["days"] = i + 1 - pos["i"]
                    trades.append(pos)
                    pos = None
    events = {k: summarize(*v) for k, v in obs.items()}
    by_heat = {lab: trade_stats([t for t in trades if t["heat"] == h]) for h, lab in (("ok", "入场时位置正常"), ("warm", "入场时偏热"), ("hot", "入场时过热"))}
    by_state = {REGIMES[s]: trade_stats([t for t in trades if t["state"] == s]) for s in REGIMES if s != "unknown"} if state else {}
    return {"stocks": sum(len(b) >= 200 for _, (_, b) in stocks.items()), "start": start, "cost": cost,
            "events": {k: v for k, v in events.items() if v}, "trades": {"全部信号": trade_stats(trades), **by_heat, **by_state},
            "caveat": "幸存者偏差、未模拟涨跌停成交、固定成本；只用来判断规则方向，不代表可实现收益。"}


def to_markdown(r: dict) -> str:
    lines = [f"### 规则检验（{r['stocks']} 只股票" + (f"，{r['start']} 起" if r["start"] else "") + f"，往返成本 {r['cost']:.2%}）", "",
             f"**事件研究：后 {FWD} 日表现**（每 {STEP} 个交易日取样）", "",
             "| 分组 | 样本 | 平均 | 中位数 | 上涨比例 | 20 日内最大浮亏超 10% 的比例 |", "| --- | --- | --- | --- | --- | --- |"]
    order = ["全部", "趋势门槛通过", "趋势门槛未通过", "趋势破坏（MA60 下方且向下）", "通过且位置正常", "通过且偏热", "通过且过热"]
    for k in order + sorted(x for x in r["events"] if x not in order):
        v = r["events"].get(k)
        if v:
            lines.append(f"| {k} | {v['n']} | {v['mean']:+.2%} | {v['median']:+.2%} | {v['win']:.0%} | {v.get('big_loss', 0):.0%} |")
    lines += ["", f"**交易模拟**（门槛首次通过次日开盘买；收盘破 MA60 或亏 {STOP:.0%} 次日开盘卖）", "",
              "| 分组 | 笔数 | 每笔期望 | 中位数 | 胜率 | 盈亏比 | 平均持有 | 亏超 12% 的比例 |", "| --- | --- | --- | --- | --- | --- | --- | --- |"]
    for k, v in r["trades"].items():
        if v:
            lines.append(f"| {k} | {v['n']} | {v['expectancy']:+.2%} | {v['median']:+.2%} | {v['win']:.0%} | "
                         f"{'—' if v['payoff'] is None else format(v['payoff'], '.2f')} | {v['avg_days']:.0f} 日 | {v['big_loss']:.1%} |")
    lines += ["", f"> {r['caveat']}"]
    return "\n".join(lines)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--stocks", required=True, help="个股日线目录（每个文件一只股票）")
    ap.add_argument("--bench", required=True, help="基准指数日线")
    ap.add_argument("--sectors", help="行业指数日线目录（给了才分市场状态统计）")
    ap.add_argument("--start", help="只统计该日期之后的样本，如 2024-01-01")
    ap.add_argument("--cost", type=float, default=0.0015, help="每笔往返成本（含滑点），默认 0.15%%")
    ap.add_argument("--format", choices=("md", "json"), default="md")
    a = ap.parse_args()
    stocks = load_bar_dir(a.stocks, 200)
    if len(stocks) < 20:
        ap.error(f"{a.stocks} 里可用的股票只有 {len(stocks)} 只（每只至少 200 根日线），样本太少")
    r = run(stocks, load_bars(a.bench), load_bar_dir(a.sectors, 75) if a.sectors else None, a.start, a.cost)
    print(to_markdown(r)) if a.format == "md" else dump_json(r)


if __name__ == "__main__":
    main()
