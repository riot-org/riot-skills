#!/usr/bin/env python3
"""四层共振与结论（SKILL.md 第 7 步）：大盘 · 板块 · 个股 · 资金 是否同向，以及这只股票现在能给到哪一档结论。

用法:
    python3 scripts/resonance.py --regime regime.json --sectors sectors.json --stock indicators.json \\
        [--cashflow cashflow.json] [--main-force main_force.json] [--format json|md]

输入都是其它脚本的 JSON 输出；通常由 analyze.py stock 自动串起来，不需要手工调用。

结论是按固定规则算出来的，不是打分加权：
  回避        触发排雷红线 / 现金流不达标 / ST / 趋势破坏（MA60 下方且 MA60 向下）/ 高位派发风险高
  观察等待    没有回避项，但下面任何一条不满足：
                大盘   市场状态为“趋势扩散”或“修复”
                板块   所属板块趋势成立（MA60 上方、MA60 向上、跑赢基准）；大盘处于“修复”时放宽为站回 MA60 且近 20 日不落后
                个股   通过趋势门槛
                位置   不过热（过热就等回踩，不追）
                资金   有机构参与的证据且没有撤离迹象；只有短线资金、或没有任何证据都不够
                其它   现金流门槛通过且最新 TTM 没有转差；流动性够
  优先研究    以上全部满足
  无法判断    连个股日线都没有

每一条都给出依据；“观察等待”会列出离“优先研究”还差什么、具体到价位或比例。
结论是研究优先级，不是买卖指令；买点、仓位和失效条件见 position_size.py 和报告的风险计划。
"""
from __future__ import annotations

import argparse

from _common import dump_json, fmt_num, fmt_pct, read_json

LAYERS = (("market", "大盘"), ("sector", "板块"), ("stock", "个股"), ("capital", "资金"))
MIN_AMOUNT = 5e7


def find_sector(sectors: dict | None, ind: dict | None) -> dict | None:
    if not sectors or not ind or not ind.get("industry"):
        return None
    key = ind["industry"]
    for r in sectors.get("sectors") or []:
        if r["code"] == key.get("code") or r["name"] == key.get("name"):
            return r
    return None


def market_layer(regime: dict | None, sector: dict | None) -> dict:
    if not regime or regime.get("regime") in (None, "unknown"):
        return {"state": "未知", "why": ["没有市场状态（先跑 market_regime.py）"], "need": "先确认市场状态"}
    key, label = regime["regime"], regime["regime_label"]
    why = [f"市场状态：{label}" + (f"，已持续 {regime['days_in_state']} 个交易日" if regime.get("days_in_state") else "")
           + f"（置信度 {regime.get('confidence', '—')}）"]
    need = None
    if regime.get("max_conclusion") == "优先研究" or key in ("expansion", "recovery"):
        state = "是"
        if key == "recovery":
            why.append("指数刚站回 MA60、MA60 还没拐头：可以研究，但仓位要轻")
    else:
        state = "否"
        why.append({"structural": "指数向上但跟涨的板块在减少：趋势信号在这个状态下失败率最高，不开新仓",
                    "divergence": "指数靠少数板块撑着，多数板块已走弱，不开新仓",
                    "pullback": "指数跌破了仍在上行的 MA60，方向待定",
                    "rebound": "下跌趋势里的反弹，新出现的趋势信号容易失败",
                    "contraction": "指数和多数板块同步向下，不研究新的买入"}.get(key, ""))
        cc = regime.get("counter_conditions") or []
        need = "市场状态转为趋势扩散或修复" + (f"（{cc[0]}）" if cc else "")
    return {"state": state, "why": [w for w in why if w], "need": need}


def sector_layer(sector: dict | None, ind: dict | None, regime_key: str | None = None) -> dict:
    if not sector:
        name = ((ind or {}).get("industry") or {}).get("name")
        return {"state": "未知", "why": [f"没有所属板块{('（' + name + '）') if name else ''}的指数日线"], "need": "补所属行业指数的日线"}
    why = [f"{sector['name']}：{sector['class_label']}，60 日超额排第 {sector['rank_60d']}",
           f"{'站上' if sector['above_ma60'] else '低于'} MA60，MA60 {'向上' if sector['ma60_slope'] > 0 else '向下'}，60 日超额 {fmt_pct(sector['excess_60d'])}"]
    if sector["gate"]:
        return {"state": "是", "why": why, "need": None}
    if regime_key == "recovery":
        # 大盘刚站回 MA60 时，多数板块的 MA60 也还没拐头：按同样的标准看板块——站回 MA60 且近 20 日不落后
        if sector["above_ma60"] and (sector.get("excess_20d") or 0) >= 0:
            return {"state": "是", "why": why + [f"大盘处于修复期：板块已站回 MA60 且近 20 日超额 {fmt_pct(sector.get('excess_20d'))}"], "need": None}
        return {"state": "否", "why": why, "need": f"{sector['name']} 板块指数站回 MA60 且近 20 日不跑输基准"}
    return {"state": "否", "why": why, "need": f"{sector['name']} 板块指数站上 MA60、MA60 向上且跑赢基准"}


def stock_layer(ind: dict | None) -> dict:
    if not ind:
        return {"state": "未知", "why": ["没有个股指标"], "need": "补个股日线"}
    g = ind["gate"]
    if g["passed"]:
        return {"state": "是", "why": [f"通过趋势门槛（相对{g['basis']} 60 日超额 {fmt_pct(g['excess_60d'])}），已连续 {ind.get('trend_age_days', 0)} 个交易日"],
                "need": None}
    ck, parts = ind.get("checks") or {}, []
    if ind.get("ma60") is None:
        parts.append("补足 60 根以上的日线")
    else:
        if not ck.get("close_above_ma60"):
            parts.append(f"收盘站上 MA60（现 {fmt_num(ind.get('ma60'))}）")
        if not ck.get("ma60_rising"):
            parts.append("MA60 拐头向上")
    if g.get("excess_60d") is None:
        parts.append("补行业指数或基准的日线，确认相对强度")
    elif g["excess_60d"] <= 0:
        parts.append(f"近 60 日跑赢{g['basis']}（现在落后 {fmt_pct(abs(g['excess_60d']), 2 if abs(g['excess_60d']) < 0.001 else 1, signed=False)}）")
    return {"state": "否", "why": g["failed"], "need": "、".join(parts) or "趋势门槛三项同时满足"}


def capital_layer(mf: dict | None) -> dict:
    if not mf:
        return {"state": "未知", "why": ["没有主力行为分析"], "need": "补龙虎榜、板块涨停数据后跑 main_force.py"}
    pa = mf.get("participation") or {}
    v = pa.get("verdict", "unknown")
    why = [f"{pa.get('label', '未知')}（机构 {pa.get('institution', '未知')} · 游资 {pa.get('hot_money', '未知')}，证据级别：{pa.get('basis', '无')}）"]
    if v in ("joint", "institution"):
        return {"state": "是", "why": why, "need": None, "grade": "合力" if v == "joint" else "机构主导"}
    if v == "unknown":
        return {"state": "未知", "why": why, "need": "补龙虎榜（机构/游资席位）或所属板块的涨停数据"}
    need = {"exit": "资金停止撤离、机构席位重新净买入", "hot_only": "出现机构参与的证据（机构席位净买入，或板块中军走强）",
            "absent": "所属板块出现机构或短线资金参与的迹象", "mixed": "机构席位由分歧转为一致净买入"}.get(v, "补资金证据")
    return {"state": "否", "why": why, "need": need}


def analyze(regime: dict | None, sectors: dict | None, ind: dict | None, cf: dict | None, mf: dict | None,
            sector_row: dict | None = None) -> dict:
    sector = sector_row or find_sector(sectors, ind)
    layers = {"market": market_layer(regime, sector), "sector": sector_layer(sector, ind, (regime or {}).get("regime")),
              "stock": stock_layer(ind),
              "capital": capital_layer(mf)}
    states = [layers[k]["state"] for k, _ in LAYERS]
    n_yes = states.count("是")
    level = "完整共振" if n_yes == 4 else "共振不足" if "否" in states else "共振待确认"

    avoid: list[str] = []      # 回避理由
    wait: list[dict] = []      # 观察等待理由：{"why", "need"}
    notes: list[str] = []

    if not ind:
        return {"level": level, "yes_count": n_yes, "layers": layers, "conclusion": "无法判断", "max_conclusion": "无法判断",
                "avoid_reasons": [], "wait_reasons": [], "upgrade_conditions": ["先取得个股日线并计算指标"], "notes": [],
                "missing": [label for k, label in LAYERS if layers[k]["state"] != "是"],
                "principle": "先市场、再板块、最后个股；四层同向才值得重点研究。"}

    # ---- 回避 ----
    if cf:
        if cf.get("status") == "red":
            avoid.append("触发排雷红线：" + "；".join(cf.get("red_flags") or []))
        elif cf.get("status") == "fail":
            avoid.append(("金融业底线未通过：" if not cf.get("applicable", True) else "现金流不达标：")
                         + "；".join((cf.get("cash_gate") or {}).get("failed", [])))
    if (ind.get("board") or {}).get("st"):
        avoid.append("风险警示股（ST）")
    if ind["setup"]["key"] == "broken":
        avoid.append(f"趋势破坏：收盘在 MA60（{fmt_num(ind.get('ma60'))}）下方且 MA60 向下")
    risk = (mf or {}).get("distribution_risk") or {}
    if risk.get("level") == "high":
        avoid.append("高位派发风险高：" + "；".join(risk.get("signals", [])[:3]))

    # ---- 观察等待 ----
    for k, label in LAYERS:
        L = layers[k]
        if L["state"] != "是":
            wait.append({"layer": label, "why": f"{label}{'未共振' if L['state'] == '否' else '未知'}：{'；'.join(L['why'])}", "need": L.get("need")})
    heat = ind.get("heat") or {}
    if heat.get("level") == "hot":        # 趋势门槛没过的股票如果已经过热，也要写出来：门槛过了之后仍然不能追
        wait.append({"layer": "位置", "why": "位置过热，不追：" + "、".join(heat.get("reasons", [])[:3]),
                     "need": f"回踩到 MA20（现 {fmt_num(ind.get('ma20'))}）附近，或横盘到偏离 MA60 小于 20%（MA60 现 {fmt_num(ind.get('ma60'))}）"})
    elif heat.get("level") == "warm" and ind["gate"]["passed"]:
        notes.append("位置偏热（" + "、".join(heat.get("reasons", [])[:2]) + "）：买点优先等回踩，不在大阳线当天追")
    if cf is None:
        wait.append({"layer": "现金流", "why": "没有做现金流与排雷检查", "need": "取三张报表后跑 cashflow_quality.py"})
    elif cf.get("status") == "deteriorating":
        wait.append({"layer": "现金流", "why": "年报口径通过，但最新 TTM 已转差：" + "；".join(f for f in cf.get("flags", []) if "TTM" in f or "同比" in f),
                     "need": "下一期季报显示经营现金流和利润回稳"})
    elif cf.get("status") == "unverified":
        wait.append({"layer": "现金流", "why": "金融业：盈利底线通过，但资本充足率/不良率/偿付能力等监管指标没有核验",
                     "need": "从 F10 补监管指标到 extra.json 后重算"})
    amt = ind.get("avg_amount_20d")
    if amt is not None and amt < MIN_AMOUNT:
        wait.append({"layer": "流动性", "why": f"20 日均成交额 {amt / 1e8:.2f} 亿，偏低", "need": "日均成交额回到 0.5 亿以上"})
    if risk.get("level") == "medium":
        notes.append("派发风险中等：" + "；".join(risk.get("signals", [])[:2]))
    ra = ((mf or {}).get("participation") or {}).get("retail_attention")
    if ra and ra.get("crowded"):
        notes.append(f"同花顺人气排名第 {ra['rank']} 位，散户关注度很高：这种位置追高的赔率差")
    if layers["capital"].get("grade") == "机构主导":
        notes.append("资金层面是机构主导、短线资金不活跃：持续性较好，但弹性有限")

    if avoid:
        conclusion = "回避"
    elif wait:
        conclusion = "观察等待"
    else:
        conclusion = "优先研究"
    upgrade = [w["need"] for w in wait if w.get("need")] if conclusion == "观察等待" else []
    inv = ind.get("invalidation") or {}
    invalidation = []
    if (ind.get("checks") or {}).get("close_above_ma60"):      # 还在 MA60 上方：给持有人（和将来的买入）一个明确的离场位置
        invalidation.append(f"收盘跌破 MA60（现 {fmt_num(inv.get('ma60'))}）")
        if inv.get("atr_stop"):
            invalidation.append(f"从买入价回撤超过 2.5 倍 ATR（按现价约 {fmt_num(inv['atr_stop'])}）或 8%，取较近者")
        if regime and regime.get("allow_new_longs"):
            invalidation.append("市场状态转为风险收缩或指数与广度背离（转为结构性行情或回调时不再加仓）")
    elif ind.get("ma60") is not None:
        invalidation.append(f"收盘已经在 MA60（{fmt_num(inv.get('ma60'))}）下方：对持仓来说，右侧交易的失效条件已经触发")
    return {
        "level": level, "yes_count": n_yes, "layers": layers,
        "conclusion": conclusion, "max_conclusion": conclusion,
        "avoid_reasons": avoid, "wait_reasons": wait, "upgrade_conditions": upgrade, "notes": notes,
        "invalidation": invalidation, "setup": ind["setup"], "heat": heat,
        "sector": {"name": sector["name"], "class_label": sector["class_label"], "rank_60d": sector["rank_60d"]} if sector else None,
        "missing": [label for k, label in LAYERS if layers[k]["state"] != "是"],
        "principle": "先市场、再板块、最后个股；趋势是资格，位置决定能不能研究买点。",
    }


def to_markdown(r: dict, title: str) -> str:
    mark = {"是": "✅", "否": "❌", "未知": "❓"}
    icon = {"优先研究": "★", "观察等待": "◷", "回避": "✕", "无法判断": "?"}[r["conclusion"]]
    lines = [f"### {title} 结论：{icon} {r['conclusion']}（共振 {r['yes_count']}/4，{r['level']}）", "",
             "| 层级 | 共振 | 依据 |", "| --- | --- | --- |"]
    for k, label in LAYERS:
        L = r["layers"][k]
        lines.append(f"| {label} | {mark[L['state']]} {L['state']} | {'；'.join(L['why'])} |")
    if r.get("setup"):
        lines += ["", f"形态：{r['setup']['label']}；位置：{(r.get('heat') or {}).get('label', '—')}"]
    if r["avoid_reasons"]:
        lines += ["", "**回避的原因**", ""] + [f"- {x}" for x in r["avoid_reasons"]]
    if r["conclusion"] == "观察等待":
        lines += ["", "**为什么还不是“优先研究”**", ""] + [f"- {w['why']}" for w in r["wait_reasons"]]
        if r["upgrade_conditions"]:
            lines += ["", "**等什么**", ""] + [f"- {x}" for x in r["upgrade_conditions"]]
    if r.get("notes"):
        lines += ["", "**提示**", ""] + [f"- {x}" for x in r["notes"]]
    if r.get("invalidation"):
        lines += ["", "**失效条件（已持有或将来买入后）**", ""] + [f"- {x}" for x in r["invalidation"]]
    lines += ["", f"> {r['principle']}"]
    return "\n".join(lines)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--regime", help="market_regime.py 的 JSON")
    ap.add_argument("--sectors", help="sectors.py 的 JSON")
    ap.add_argument("--stock", help="indicators.py 的 JSON")
    ap.add_argument("--cashflow", help="cashflow_quality.py 的 JSON")
    ap.add_argument("--main-force", help="main_force.py 的 JSON")
    ap.add_argument("--title", default="")
    ap.add_argument("--format", choices=("json", "md"), default="json")
    a = ap.parse_args()
    load = lambda p: read_json(p) if p else None  # noqa: E731
    stock = load(a.stock)
    r = analyze(load(a.regime), load(a.sectors), stock, load(a.cashflow), load(a.main_force))
    title = a.title or (f"{stock.get('name', '')} {stock.get('code', '')}".strip() if stock else "")
    print(to_markdown(r, title)) if a.format == "md" else dump_json(r)


if __name__ == "__main__":
    main()
