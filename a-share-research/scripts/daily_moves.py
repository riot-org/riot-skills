#!/usr/bin/env python3
"""当日盘面复盘：拉了什么、砸了什么、谁在动（SKILL.md 第 3 步）。

用法:
    python3 scripts/daily_moves.py --dir work/2026-12-07/market [--top 8] [--format json|md] [--chart daily.svg]

直接读 fuyao.py market 的目录（指数、行业指数日线，全市场快照，涨跌停池，龙虎榜，宽基 ETF），
涨跌幅、日内位置、量能倍数全部由脚本从日线算，不需要手工填表。缺哪类文件就少哪一段，并在结果里写明。

输出分三层，证据强度不同，写报告时不要混在一起：
    事实      指数与板块涨跌、涨跌家数、涨跌停与连板、量能、风格差——直接来自行情
    披露证据  龙虎榜的机构/游资席位净买卖（交易所披露）、宽基 ETF 异常放量（稳市资金的痕迹）
    推断      由事实归纳出的盘面形态（普涨普跌、高低切换、主线分歧、指数红个股绿……），每条都带依据和其它可能

“是谁干的”只在有披露证据时才点名：
    机构      龙虎榜机构专用席位
    游资      龙虎榜游资营业部；涨停/连板梯队只能说明“短线资金活跃”
    国家队    宽基 ETF 异常放量（national_team.py），没有就不说
    散户      行情里看不到，只能用同花顺人气榜看关注度；不从涨跌形态反推“散户接盘”
"""
from __future__ import annotations

import argparse
from collections import Counter
from pathlib import Path

from _chart import save_chart
from _common import dump_json, fmt_pct, items_of, load_bar_dir, load_data, num, pct_field, read_json, warn

import market_regime as mr
import national_team as nt_mod
import sectors as sec_mod

PULL, DUMP = 0.02, -0.02       # 板块涨跌 ≥2% 记为“拉/砸”
VOL_UP, VOL_DOWN = 1.2, 0.85
FADE = 0.015                   # 冲高回落 / 探底回升：收盘离最高/最低 ≥1.5 个百分点
STYLE_GAP = 0.008              # 上证比中小盘强 0.8 个百分点以上算明显分化


def shape_tags(r: dict, pull: float = PULL, dump: float = DUMP) -> list[str]:
    """按当日开高低收与量能贴形态标签（只描述，不解释）。"""
    pct, o, h, lo, ar = (r.get(k) for k in ("pct", "open_pct", "high_pct", "low_pct", "amount_ratio"))
    if pct is None:
        return []
    tags = []
    vol_up = ar is not None and ar >= VOL_UP
    vol_dn = ar is not None and ar <= VOL_DOWN
    if pct >= pull:
        tags.append("放量上涨" if vol_up else "缩量上涨" if vol_dn else "上涨")
        if h is not None and h - pct < 0.004:
            tags.append("收在最高附近")
        if o is not None and o < -0.003:
            tags.append("低开高走")
    elif pct <= dump:
        tags.append("放量下跌" if vol_up else "缩量下跌" if vol_dn else "下跌")
        if lo is not None and pct - lo < 0.004:
            tags.append("收在最低附近")
        if o is not None and o > 0.003:
            tags.append("高开低走")
    if h is not None and h >= 0.01 and h - pct >= FADE:
        tags.append("冲高回落" + ("（放量）" if vol_up else ""))
    if lo is not None and lo <= -0.01 and pct - lo >= FADE:
        tags.append("探底回升" + ("（放量）" if vol_up else ""))
    return tags


def index_rows(indices: dict) -> list[dict]:
    rows = []
    for code, (name, bars) in indices.items():
        if len(bars) < 22:
            continue
        b, prev = bars[-1], bars[-2].close
        amts = [x.amount for x in bars[-21:-1] if x.amount]
        r = {"code": code, "name": name, "date": b.date, "pct": b.close / prev - 1, "open_pct": b.open / prev - 1,
             "high_pct": b.high / prev - 1, "low_pct": b.low / prev - 1,
             "amount_ratio": b.amount / (sum(amts) / len(amts)) if b.amount and len(amts) >= 10 else None}
        r["tags"] = shape_tags(r, 0.01, -0.01)
        rows.append(r)
    return rows


def limit_structure(files: dict, mapping: dict[str, str], sector_names: dict[str, str]) -> dict:
    """涨停结构：家数、封板率、连板分布、涨停原因、炸板与跌停。"""
    lim = mr.limit_stats(files)
    out: dict = dict(lim)
    up = items_of(load_data(files["limit_up"])) if files.get("limit_up") and Path(files["limit_up"]).exists() else []
    if up:
        boards = Counter(int(num(r.get("continue_day_cnt")) or 1) for r in up)
        out["boards"] = [{"board": b, "count": n} for b, n in sorted(boards.items(), reverse=True)]
        reasons = Counter()
        for r in up:
            for part in str(r.get("limit_up_reason") or "").replace("＋", "+").split("+"):
                if part.strip():
                    reasons[part.strip()] += 1
        out["top_reasons"] = [{"reason": k, "count": v} for k, v in reasons.most_common(8)]
        out["highest"] = [{"name": r.get("name"), "board": int(num(r.get("continue_day_cnt")) or 1), "reason": r.get("limit_up_reason")}
                          for r in sorted(up, key=lambda r: -(num(r.get("continue_day_cnt")) or 1))[:5]
                          if (num(r.get("continue_day_cnt")) or 1) >= 2]
        if mapping:
            by = Counter(sector_names.get(mapping.get(r.get("thscode")), None) for r in up)
            by.pop(None, None)
            out["by_sector"] = [{"sector": k, "count": v} for k, v in by.most_common(6)]
    return out


def lhb_summary(lhb_dir: str | None, asof: str | None) -> dict | None:
    """龙虎榜（披露数据）：机构与游资在买什么、卖什么。取不晚于 asof 的最新一天。"""
    if not lhb_dir or not Path(lhb_dir).is_dir():
        return None
    files = sorted(f for f in Path(lhb_dir).glob("*.json") if not asof or f.stem <= asof)
    if not files:
        return None
    f = files[-1]
    data = load_data(f) or {}
    rows, seen = [], set()
    for r in sorted(data.get("stock_items") or [], key=lambda r: num(r.get("range_days")) or 1):
        if r.get("thscode") in seen:  # 同一只股票同时上 1 日榜和 3 日榜：只算 1 日榜
            continue
        seen.add(r.get("thscode"))
        org, hot = num(r.get("org_net_value")), num(r.get("hot_money_net_value"))
        if org is not None and hot is not None and (org or hot):
            who = ("机构与游资同买" if org > 0 and hot > 0 else "机构买、游资卖" if org > 0 > hot else
                   "游资买、机构卖" if hot > 0 > org else "机构与游资同卖" if org < 0 and hot < 0 else
                   "机构买" if org > 0 else "机构卖" if org < 0 else "游资买" if hot > 0 else "游资卖")
        else:
            who = "机构买" if (org or 0) > 0 else "机构卖" if (org or 0) < 0 else "游资买" if (hot or 0) > 0 else "游资卖" if (hot or 0) < 0 else "席位未分类"
        rows.append({"code": r.get("thscode"), "name": r.get("name"), "pct": num(r.get("change")), "net": num(r.get("net_value")),
                     "org_net": org, "hot_net": hot, "reason": r.get("limit_reason"), "who": who})
    if not rows:
        return {"date": data.get("trade_date") or f.stem, "stocks": 0, "note": "当日龙虎榜为空或尚未披露"}

    def top(key, reverse, n=5):
        xs = [r for r in rows if r[key]]
        xs = sorted(xs, key=lambda r: r[key], reverse=reverse)[:n]
        return [r for r in xs if (r[key] > 0) == reverse]
    hm = [{"name": h.get("name"), "net": num(h.get("buying")), "stocks": [x.get("name") for x in (h.get("rows") or [])[:4]]}
          for h in sorted(data.get("hot_money_items") or [], key=lambda h: -(num(h.get("buying")) or 0))[:5]]
    return {
        "date": data.get("trade_date") or f.stem, "stocks": len(rows),
        "org_net_total": sum(r["org_net"] or 0 for r in rows), "hot_net_total": sum(r["hot_net"] or 0 for r in rows),
        "org_buy": top("org_net", True), "org_sell": top("org_net", False),
        "hot_buy": top("hot_net", True), "hot_sell": top("hot_net", False),
        "both_buy": [r["name"] for r in rows if r["who"] == "机构与游资同买"][:8],
        "split": [r["name"] for r in rows if r["who"] in ("机构买、游资卖", "游资买、机构卖")][:8],
        "hot_money_seats": hm, "rows": rows,
    }


def hot_list(path: str | None, snapshot: str | None) -> dict | None:
    """同花顺人气榜：散户关注度最高的股票，以及它们当天的涨跌。"""
    if not path or not Path(path).exists():
        return None
    rows = items_of(load_data(path))[:20]
    if not rows:
        return None
    pct = {}
    if snapshot and Path(snapshot).exists():
        pct = {r.get("thscode"): pct_field(r.get("price_change_ratio_pct")) for r in items_of(load_data(snapshot))}
    out = [{"rank": int(num(r.get("rank")) or i + 1), "code": r.get("thscode"), "name": r.get("name"), "pct": pct.get(r.get("thscode"))}
           for i, r in enumerate(rows)]
    vals = [r["pct"] for r in out[:10] if r["pct"] is not None]
    return {"top": out, "top10_avg_pct": sum(vals) / len(vals) if vals else None}


def patterns(sector_rows: list[dict], idx: list[dict], snap: dict | None, tr: float | None, nt_today: dict | None) -> list[dict]:
    out = []

    def add(name, conf, evidence, alternatives, involved=()):
        out.append({"pattern": name, "confidence": conf, "evidence": [e for e in evidence if e], "alternatives": alternatives,
                    "involved": [x["name"] for x in involved][:8]})

    def find(keys):
        return next((r for r in idx if any(k in r["name"] for k in keys)), None)
    sh = find(("上证指数",))
    smalls = [r for r in idx if any(k in r["name"] for k in mr.SMALL_KEYS + ("创业板", "科创"))]
    small_avg = sum(r["pct"] for r in smalls) / len(smalls) if smalls else None
    ur = (snap or {}).get("up_ratio")
    breadth_txt = f"全市场上涨 {snap['advancers']} / 下跌 {snap['decliners']}" if snap else None
    vol_txt = f"成交额为 20 日均值的 {tr:.2f} 倍" if tr else None

    # 1 风格分化
    if sh and small_avg is not None:
        gap = sh["pct"] - small_avg
        if gap >= STYLE_GAP and small_avg < 0:
            who = ("当日宽基 ETF 异常放量（" + "、".join(f"{h['name']} {h['ratio']:.1f}x" for h in nt_today["etfs"][:3]) + "），与托底相符"
                   if nt_today and nt_today["kind"].startswith("support") else "当日没有宽基 ETF 异常放量的证据，不能认定是国家队")
            add("权重抗跌、中小盘弱" + ("，指数红个股绿" if sh["pct"] > 0 and ur is not None and ur < 0.4 else ""), "中",
                [f"上证指数 {fmt_pct(sh['pct'], 2)}，中小盘/成长指数平均 {fmt_pct(small_avg, 2)}（差 {fmt_pct(gap, 2)}）", breadth_txt, who],
                ["避险资金切向高股息、低估值权重", "权重板块自身有消息催化", "稳市资金托底（需要 ETF 放量或份额数据佐证）"])
        elif gap <= -STYLE_GAP and small_avg > 0:
            add("中小盘和题材强、权重弱", "中",
                [f"上证指数 {fmt_pct(sh['pct'], 2)}，中小盘/成长指数平均 {fmt_pct(small_avg, 2)}", breadth_txt],
                ["风险偏好回升，活跃资金做题材", "权重资金调仓流出", "超跌反弹，持续性待验证"])
    # 2 普涨 / 普跌
    if ur is not None:
        if ur >= 0.7:
            add("普涨" + ("（放量）" if tr and tr >= 1.15 else "（缩量）" if tr and tr <= 0.85 else ""), "高" if ur >= 0.8 else "中",
                [breadth_txt, vol_txt], ["放量普涨多见于消息刺激或空头回补，是否有增量资金要看后几天能否持续放量",
                                         "下跌趋势里的普涨常是超跌反弹"])
        elif ur <= 0.3:
            add("普跌" + ("（放量）" if tr and tr >= 1.15 else "（缩量）" if tr and tr <= 0.85 else ""), "高" if ur <= 0.2 else "中",
                [breadth_txt, vol_txt], ["放量普跌是集中卖出，缩量普跌是买盘缺席", "外部利空的一次性冲击", "节前或周末前的避险减仓"])
    valid = [s for s in sector_rows if s.get("pct") is not None]
    # 3 高低切换
    ranked = sorted([s for s in valid if s.get("ret_20d") is not None], key=lambda s: -s["ret_20d"])
    if len(ranked) >= 12:
        q = max(3, len(ranked) // 4)
        hi_grp, lo_grp = ranked[:q], ranked[-q:]
        hi_avg = sum(s["pct"] for s in hi_grp) / q
        lo_avg = sum(s["pct"] for s in lo_grp) / q
        if hi_avg <= -0.012 and lo_avg >= 0.006:
            add("高低切换：近期涨得多的板块跌，涨得少的板块涨", "中",
                [f"近 20 日涨幅前 {q} 的板块今日平均 {fmt_pct(hi_avg, 2)}（{'、'.join(s['name'] for s in hi_grp[:4])}）",
                 f"近 20 日涨幅后 {q} 的板块今日平均 {fmt_pct(lo_avg, 2)}（{'、'.join(s['name'] for s in lo_grp[:4])}）"],
                ["单日轮动，强势板块 2~3 天内可能回流", "强势板块获利了结的开始"], hi_grp[:4] + lo_grp[:4])
        elif hi_avg >= 0.012 and lo_avg <= -0.006:
            add("强者恒强：近期强势板块继续涨，弱势板块继续跌", "中",
                [f"近 20 日涨幅前 {q} 的板块今日平均 {fmt_pct(hi_avg, 2)}", f"后 {q} 的板块今日平均 {fmt_pct(lo_avg, 2)}"],
                ["资金继续向主线集中；分化越大，后面主线一旦回落波及面越广"], hi_grp[:4])
    # 4 主线分歧
    lead = [s for s in valid if s.get("class") in ("leader", "strong")]
    faded = [s for s in lead if any(t.startswith("冲高回落") for t in s["tags"]) or (s["pct"] <= DUMP and (s.get("amount_ratio") or 0) >= VOL_UP)]
    if faded:
        add("强势板块出现分歧：冲高回落或放量下跌", "中" if any("放量" in t for s in faded for t in s["tags"]) else "低",
            [f"{s['name']}：最高 {fmt_pct(s.get('high_pct'), 2)}，收 {fmt_pct(s['pct'], 2)}，量能 {s.get('amount_ratio') or 0:.2f} 倍" for s in faded[:5]],
            ["正常换手，分歧之后也可能转强", "盘中利空或大盘拖累", "连续几天出现才说明主线在退潮"], faded)
    # 5 盘中拉高回落 / 探底回升
    fades = [s for s in valid if any(t.startswith("冲高回落（放量）") for t in s["tags"])]
    if len(fades) >= max(3, len(valid) // 10):
        add("多个板块放量冲高回落", "中", [f"{len(fades)} 个板块：" + "、".join(f"{s['name']}（高 {fmt_pct(s.get('high_pct'), 1)} 收 {fmt_pct(s['pct'], 1)}）" for s in fades[:5])],
            ["盘中有资金借拉高卖出", "大盘盘中跳水拖累，不一定是主动出货"], fades)
    dips = [s for s in valid if any(t.startswith("探底回升") for t in s["tags"])]
    if len(dips) >= max(3, len(valid) // 10):
        add("多个板块探底回升", "低", [f"{len(dips)} 个板块：" + "、".join(f"{s['name']}（低 {fmt_pct(s.get('low_pct'), 1)} 收 {fmt_pct(s['pct'], 1)}）" for s in dips[:5])],
            ["有承接买盘", "超跌后的技术性反抽，未必持续"], dips)
    return out


def who_section(lhb: dict | None, lim: dict, nt_res: dict | None, today: dict | None, hot: dict | None) -> list[dict]:
    out = []
    # 稳市资金
    if nt_res is None or nt_res.get("stance") == "unknown":
        out.append({"actor": "国家队（稳市资金）", "level": "未知", "finding": "没有宽基 ETF 数据，无法判断", "evidence": []})
    elif today:
        out.append({"actor": "国家队（稳市资金）", "level": today["level"], "finding": f"当日 {today['kind_label']}",
                    "evidence": [f"{h['name']} 成交为常态的 {h['ratio']:.1f} 倍" for h in today["etfs"][:4]]})
    else:
        out.append({"actor": "国家队（稳市资金）", "level": "事实", "finding": "当日宽基 ETF 没有异常放量，" + nt_res.get("stance_label", ""), "evidence": []})
    # 机构 / 游资
    if lhb is None:
        out.append({"actor": "机构", "level": "未知", "finding": "没有龙虎榜数据（当日榜单通常晚间才披露）", "evidence": []})
        out.append({"actor": "游资", "level": "未知", "finding": "没有龙虎榜数据", "evidence": []})
    elif not lhb.get("stocks"):
        out.append({"actor": "机构 / 游资", "level": "未知", "finding": lhb.get("note", "龙虎榜为空"), "evidence": []})
    else:
        def names(rows, field):
            return "、".join(f"{r['name']}（{r[field] / 1e8:+.2f} 亿）" for r in rows[:4])
        out.append({"actor": "机构", "level": "披露（龙虎榜机构席位）",
                    "finding": f"{lhb['date']} 上榜 {lhb['stocks']} 只，机构席位合计净{'买入' if lhb['org_net_total'] >= 0 else '卖出'} {abs(lhb['org_net_total']) / 1e8:.2f} 亿",
                    "evidence": [x for x in (f"净买入居前：{names(lhb['org_buy'], 'org_net')}" if lhb["org_buy"] else "",
                                             f"净卖出居前：{names(lhb['org_sell'], 'org_net')}" if lhb["org_sell"] else "") if x]})
        ev = [x for x in (f"净买入居前：{names(lhb['hot_buy'], 'hot_net')}" if lhb["hot_buy"] else "",
                          f"净卖出居前：{names(lhb['hot_sell'], 'hot_net')}" if lhb["hot_sell"] else "",
                          ("活跃席位：" + "；".join(f"{h['name']}（{'、'.join(h['stocks'])}）" for h in lhb["hot_money_seats"][:3])) if lhb.get("hot_money_seats") else "") if x]
        out.append({"actor": "游资", "level": "披露（龙虎榜游资席位）",
                    "finding": f"游资席位合计净{'买入' if lhb['hot_net_total'] >= 0 else '卖出'} {abs(lhb['hot_net_total']) / 1e8:.2f} 亿", "evidence": ev})
        if lhb["both_buy"]:
            out.append({"actor": "机构与游资同买", "level": "披露（龙虎榜）", "finding": "、".join(lhb["both_buy"]), "evidence": []})
    # 短线情绪
    if lim.get("limit_up") is not None:
        ev = []
        if lim.get("boards"):
            ev.append("连板分布：" + "，".join(f"{b['board']} 板 {b['count']} 家" for b in lim["boards"][:5]))
        if lim.get("top_reasons"):
            ev.append("涨停原因：" + "、".join(f"{x['reason']}×{x['count']}" for x in lim["top_reasons"][:6]))
        if lim.get("by_sector"):
            ev.append("涨停集中的行业：" + "、".join(f"{x['sector']}×{x['count']}" for x in lim["by_sector"][:5]))
        out.append({"actor": "短线资金（涨停与连板）", "level": "事实",
                    "finding": f"涨停 {int(lim['limit_up'])} 家" + (f"、跌停 {int(lim['limit_down'])} 家" if lim.get("limit_down") is not None else "")
                               + (f"、炸板 {int(lim['broken'])} 家" if lim.get("broken") is not None else "")
                               + (f"，封板率 {lim['seal_rate']:.0%}" if lim.get("seal_rate") is not None else "")
                               + (f"，最高 {int(lim['max_board'])} 连板" if lim.get("max_board") else ""),
                    "evidence": ev})
    # 散户
    if hot:
        top = hot["top"][:8]
        out.append({"actor": "散户关注度（同花顺人气榜）", "level": "事实",
                    "finding": "人气前列：" + "、".join(f"{r['name']}" + (f"（{fmt_pct(r['pct'], 1)}）" if r["pct"] is not None else "") for r in top),
                    "evidence": [f"人气前 10 当日平均 {fmt_pct(hot['top10_avg_pct'], 2)}" if hot.get("top10_avg_pct") is not None else "",
                                 "人气榜反映的是关注度，不是买卖方向；人气靠前又已大涨的股票，追高风险最大"]})
    else:
        out.append({"actor": "散户", "level": "未知", "finding": "行情数据里看不到散户的买卖；没有人气榜数据，不做推断", "evidence": []})
    return out


def analyze_dir(directory: str, top: int = 8, nt_json: str | None = None, date: str | None = None) -> dict:
    d = Path(directory)
    files = mr.discover(directory)
    indices = load_bar_dir(d / "indices", 22)
    if date:
        indices = {k: (n, [b for b in bars if b.date <= date]) for k, (n, bars) in indices.items()}
    idx = index_rows(indices)
    sec = sec_mod.run_dir(directory)
    sector_rows = sec.get("sectors") or []
    for s in sector_rows:
        s["tags"] = shape_tags(s)
    picked = mr.pick_bench(indices)
    # 复盘日期以基准指数的最新交易日为准；日期对不上的指数不参与比较
    asof = picked[2][-1].date if picked else (max(r["date"] for r in idx) if idx else sec.get("date"))
    stale = [r["name"] for r in idx if r["date"] != asof]
    idx = [r for r in idx if r["date"] == asof]
    snap = mr.snapshot_stats(files.get("snapshot"))
    tr = None
    if picked:
        amts = [b.amount for b in picked[2][-21:]]
        if all(amts):
            tr = amts[-1] / (sum(amts[:-1]) / 20)
    mapping = sec_mod.load_mapping(str(d / "stock_industry.json"))
    lim = limit_structure(files, mapping, {s["code"]: s["name"] for s in sector_rows})
    lhb = lhb_summary(str(d / "lhb"), asof)
    nt_res = read_json(nt_json) if nt_json else nt_mod.run_dir(directory)
    nt_today = nt_res.get("today") if nt_res and nt_res.get("date") == asof else None
    hot = hot_list(str(d / "hot_list.json"), files.get("snapshot"))
    pats = patterns(sector_rows, idx, snap, tr, nt_today)

    pulled = sorted([s for s in sector_rows if s["pct"] >= PULL], key=lambda s: -s["pct"])[:top]
    dumped = sorted([s for s in sector_rows if s["pct"] <= DUMP], key=lambda s: s["pct"])[:top]
    if not pulled:
        pulled = sorted([s for s in sector_rows if s["pct"] > 0], key=lambda s: -s["pct"])[:min(3, top)]
    if not dumped:
        dumped = sorted([s for s in sector_rows if s["pct"] < 0], key=lambda s: s["pct"])[:min(3, top)]
    missing = []
    if stale:
        missing.append(f"{'、'.join(stale[:4])} 的最新日期不是 {asof}，未纳入比较")
    if not sector_rows:
        missing.append("行业指数日线（看不到拉了什么、砸了什么）")
    if snap is None:
        missing.append("全市场快照（涨跌家数）")
    if lim.get("limit_up") is None:
        missing.append("涨跌停数据")
    if lhb is None:
        missing.append("龙虎榜（机构/游资席位）")
    elif lhb.get("date") and asof and lhb["date"] != asof:
        missing.append(f"当日龙虎榜（目前最新是 {lhb['date']}）")

    parts = []
    if snap:
        parts.append(f"上涨 {snap['advancers']} 家、下跌 {snap['decliners']} 家")
    if pulled:
        parts.append("涨幅居前：" + "、".join(f"{s['name']} {fmt_pct(s['pct'], 1)}" for s in pulled[:4]))
    if dumped:
        parts.append("跌幅居前：" + "、".join(f"{s['name']} {fmt_pct(s['pct'], 1)}" for s in dumped[:4]))
    if pats:
        parts.append("形态：" + "；".join(p["pattern"] for p in pats[:3]))
    return {
        "date": asof, "summary": "；".join(parts) or "数据不足，无法复盘",
        "facts": {"breadth": snap, "turnover_ratio": tr, "sector_breadth": sec.get("breadth"), "leaders": sec.get("leaders"),
                  "fading": sec.get("fading")},
        "indices": sorted(idx, key=lambda r: -r["pct"]),
        "pulled_sectors": pulled, "dumped_sectors": dumped, "sectors": sorted(sector_rows, key=lambda s: -s["pct"]),
        "limit": lim, "lhb": lhb, "national_team": {"today": nt_today, "stance": nt_res.get("stance"), "stance_label": nt_res.get("stance_label")} if nt_res else None,
        "hot_list": hot, "patterns": pats, "who": who_section(lhb, lim, nt_res, nt_today, hot), "missing": missing,
        "caveat": "形态和意图都是推断；点名到具体资金只依据龙虎榜和 ETF 放量这类披露/可核验的数据，没有证据的地方写“未知”。",
    }


def to_markdown(r: dict) -> str:
    def row(s):
        ar = s.get("amount_ratio")
        cls = f"{s['class_label']}" if s.get("class_label") else "—"
        extra = f" | {s.get('limit_up_today', '—')}" if "limit_up_today" in s else ""
        return (f"| {s['name']} | {fmt_pct(s['pct'], 2)} | {fmt_pct(s.get('high_pct'), 2)} / {fmt_pct(s.get('low_pct'), 2)} | "
                f"{'—' if ar is None else f'{ar:.2f}'} | {fmt_pct(s.get('ret_20d'))} | {cls} | {'、'.join(s.get('tags') or []) or '—'}{extra} |")

    lines = [f"### 盘面复盘（{r['date'] or '日期未知'}）", "", f"**一句话**：{r['summary']}", ""]
    b = r["facts"].get("breadth")
    if b:
        lines.append(f"- 全市场：上涨 {b['advancers']} / 下跌 {b['decliners']} / 平 {b['unchanged']}，涨跌幅中位数 {fmt_pct(b['median_pct'], 2)}"
                     + (f"，成交额 {b['turnover'] / 1e8:,.0f} 亿" if b.get("turnover") else "")
                     + (f"（20 日均值的 {r['facts']['turnover_ratio']:.2f} 倍）" if r["facts"].get("turnover_ratio") else ""))
    if r["indices"]:
        lines += ["", "**指数**", "", "| 指数 | 涨跌 | 最高 / 最低 | 量能(倍) | 形态 |", "| --- | --- | --- | --- | --- |"]
        for i in r["indices"]:
            ar = i.get("amount_ratio")
            lines.append(f"| {i['name']} | {fmt_pct(i['pct'], 2)} | {fmt_pct(i['high_pct'], 2)} / {fmt_pct(i['low_pct'], 2)} | "
                         f"{'—' if ar is None else f'{ar:.2f}'} | {'、'.join(i['tags']) or '—'} |")
    has_lu = any("limit_up_today" in s for s in r["sectors"])
    head = "| 板块 | 涨跌 | 最高 / 最低 | 量能(倍) | 近 20 日 | 强弱分类 | 形态 |" + (" 涨停 |" if has_lu else "")
    sep = "| --- " * (7 + has_lu) + "|"
    for key, label in (("pulled_sectors", "拉了什么"), ("dumped_sectors", "砸了什么")):
        lines += ["", f"**{label}**", ""] + ([head, sep] + [row(s) for s in r[key]] if r[key] else ["无数据"])
    lines += ["", "**谁在动（按证据级别）**", "", "| 资金 | 证据级别 | 结论 | 依据 |", "| --- | --- | --- | --- |"]
    for w in r["who"]:
        lines.append(f"| {w['actor']} | {w['level']} | {w['finding']} | {'；'.join(e for e in w['evidence'] if e) or '—'} |")
    lines += ["", "**盘面形态（推断）**", ""]
    if not r["patterns"]:
        lines.append("- 没有识别出明确形态，按普通轮动看待。")
    for p in r["patterns"]:
        lines.append(f"- **{p['pattern']}**（把握 {p['confidence']}）：{'；'.join(p['evidence'])}")
        lines.append(f"  - 其它可能：{'；'.join(p['alternatives'])}")
    if r.get("missing"):
        lines += ["", "缺少的数据：" + "；".join(r["missing"])]
    lines += ["", f"> {r['caveat']}"]
    return "\n".join(lines)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dir", required=True, help="fuyao.py market 输出目录")
    ap.add_argument("--national-team", help="national_team.py 的 JSON 输出（不给则现算）")
    ap.add_argument("--date", help="只用该日期及之前的数据")
    ap.add_argument("--top", type=int, default=8)
    ap.add_argument("--chart")
    ap.add_argument("--format", choices=("json", "md"), default="json")
    a = ap.parse_args()
    r = analyze_dir(a.dir, a.top, a.national_team, a.date)
    print(to_markdown(r)) if a.format == "md" else dump_json(r)
    if a.chart:
        from viz import daily_moves as daily_chart
        save_chart(daily_chart(r), a.chart)
    if r.get("missing"):
        warn("缺少：" + "；".join(r["missing"]))


if __name__ == "__main__":
    main()
