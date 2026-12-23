#!/usr/bin/env python3
"""生成**合成**示例数据，仅用于自检脚本是否正常，不代表任何真实证券，也不得出现在真实研究结论里。

    python3 examples/make_sample_data.py   # 输出到 examples/data/

数据按 fuyao REST 返回的形状、scripts/fuyao.py 的目录布局落盘：
    data/market/      指数、行业指数、宽基 ETF 日线，全市场快照，涨跌停池，龙虎榜，人气榜，个股→行业映射
    data/DEMO0x/      个股日线、所属行业、三张报表（年报+季报）、估值快照、人气排名
市场被设定为“趋势扩散”，5 只示例股票分别对应：优先研究 / 趋势破坏 / 过热 / 金融股 / 现金流不达标。
"""
from __future__ import annotations

import datetime as dt
import json
import math
import random
from pathlib import Path

OUT = Path(__file__).parent / "data"
TZ = dt.timezone(dt.timedelta(hours=8))
END = dt.date(2026, 9, 30)


def ms(d: str) -> int:
    y, m, dd = (int(x) for x in d.split("-"))
    return int(dt.datetime(y, m, dd, tzinfo=TZ).timestamp() * 1000)


def trading_days(n: int, end: dt.date = END) -> list[str]:
    days, d = [], end
    while len(days) < n:
        if d.weekday() < 5:
            days.append(d.isoformat())
        d -= dt.timedelta(days=1)
    return days[::-1]


def save(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False), "utf-8")


def bars_from_returns(days: list[str], rets: list[float], start: float, base_amount: float, rnd: random.Random,
                      amount_mult: dict | None = None) -> list[dict]:
    out, price = [], start
    for d, r in zip(days, rets):
        o = price * (1 + rnd.gauss(0, 0.003))
        c = price * math.exp(r)
        h = max(o, c) * (1 + abs(rnd.gauss(0, 0.004)))
        lo = min(o, c) * (1 - abs(rnd.gauss(0, 0.004)))
        amt = base_amount * (1 + 6 * abs(r)) * rnd.uniform(0.8, 1.2) * (amount_mult or {}).get(d, 1.0)
        out.append({"date_ms": ms(d), "open_price": round(o, 3), "high_price": round(h, 3), "low_price": round(lo, 3),
                    "close_price": round(c, 3), "volume": round(amt / c), "turnover": round(amt, 2)})
        price = c
    return out


def main() -> None:
    rnd = random.Random(7)
    days = trading_days(330)
    n = len(days)
    # ---- 基准：温和上行，中间有一次急跌（那几天宽基 ETF 放量 = 托底演示） ----
    mkt = [rnd.gauss(0.0009, 0.009) for _ in range(n)]
    mkt[-1] = 0.009  # 最后一天与全市场快照（多数上涨）保持一致
    dip = list(range(n - 95, n - 90))
    for i in dip:
        mkt[i] = -0.021
    M = OUT / "market"
    idx_names = {}
    for code, name, beta, base_amt, start in (("000985.CSI", "中证全指", 1.0, 1.6e12, 5000), ("000001.SH", "上证指数", 0.75, 7e11, 3300),
                                               ("000300.SH", "沪深300", 0.85, 4e11, 3900), ("000852.SH", "中证1000", 1.25, 3.5e11, 6200),
                                               ("399006.SZ", "创业板指", 1.35, 3e11, 2100)):
        r = [beta * x + rnd.gauss(0, 0.003) for x in mkt]
        save(M / "indices" / f"{code}.json", {"timestamp": ms(days[-1]), "adjust": None, "item": bars_from_returns(days, r, start, base_amt, rnd)})
        idx_names[code] = name
    save(M / "indices" / "_names.json", idx_names)
    bench_r = mkt
    # ---- 行业：3 个领涨、4 个偏弱，其余随大盘 ----
    sectors = ["半导体", "通信设备", "电力设备", "白酒", "银行", "证券", "化学制药", "汽车整车", "白色家电", "煤炭开采", "工业金属", "化学制品",
               "钢铁", "房地产开发", "建筑装饰", "传媒", "软件开发", "军工电子", "食品加工", "养殖业", "电力", "油气开采", "保险", "通用设备"]
    alpha = {"半导体": 0.0022, "通信设备": 0.0018, "电力设备": 0.0013, "房地产开发": -0.0022, "钢铁": -0.0016, "煤炭开采": -0.0014, "白酒": -0.0012}
    cat, sec_ret = [], {}
    for k, name in enumerate(sectors):
        code = f"8811{k:02d}.TI"
        r = [x * rnd.uniform(0.9, 1.2) + alpha.get(name, rnd.uniform(-0.0002, 0.0004)) + rnd.gauss(0, 0.006) for x in bench_r]
        sec_ret[name] = r
        save(M / "sectors" / f"{code}.json", {"timestamp": ms(days[-1]), "adjust": None,
                                               "item": bars_from_returns(days, r, 1000 + 40 * k, rnd.uniform(1.5e10, 6e10), rnd)})
        cat.append({"thscode": code, "name": name})
    save(M / "sectors" / "_catalog.json", {"item": cat})
    sec_code = {x["name"]: x["thscode"] for x in cat}
    # ---- 宽基 ETF：急跌那几天成交放大 4~6 倍 ----
    etf_names = {}
    for code, name, style, beta, base in (("510300.SH", "沪深300ETF", "大盘", 0.85, 3.5e9), ("510050.SH", "上证50ETF", "大盘", 0.7, 2e9),
                                           ("510500.SH", "中证500ETF", "中盘", 1.1, 1.5e9), ("512100.SH", "中证1000ETF", "小盘", 1.25, 1.2e9),
                                           ("159915.SZ", "创业板ETF", "成长", 1.35, 2.2e9)):
        r = [beta * x + rnd.gauss(0, 0.002) for x in mkt]
        mult = {days[i]: rnd.uniform(4, 6) for i in dip[1:4]} if style in ("大盘", "小盘") else {}
        save(M / "etf" / f"{code}.json", {"timestamp": ms(days[-1]), "thscode": code, "interval": "1d", "adjust": None,
                                           "item": bars_from_returns(days, r, 4.0, base, rnd, mult)})
        etf_names[code] = {"name": name, "style": style}
    save(M / "etf" / "_names.json", etf_names)
    # ---- 全市场快照：5200 只，上涨占多数 ----
    snap = []
    for k in range(5200):
        pct = max(-10.0, min(10.0, rnd.gauss(0.9, 2.4)))
        price = rnd.uniform(4, 120)
        amt = math.exp(rnd.gauss(18.6, 1.0))
        code = f"{600000 + k}.SH" if k % 2 else f"{1 + k:06d}.SZ"
        snap.append({"thscode": code, "ticker": code[:6], "last_price": round(price, 2), "price_change": round(price * pct / 100, 2),
                     "price_change_ratio_pct": round(pct, 3), "open_price": price, "high_price": price, "low_price": price,
                     "prev_price": round(price / (1 + pct / 100), 2), "volume": round(amt / price), "turnover": round(amt, 2)})
    save(M / "snapshot.json", {"timestamp": ms(days[-1]) + 15 * 3600 * 1000, "total": len(snap), "item": snap})
    # ---- 涨跌停、连板、龙虎榜、人气榜 ----
    hot_secs = ["半导体", "通信设备", "电力设备"]
    pool_codes = [s["thscode"] for s in snap[:400]]
    mapping, pools = {}, {}
    for j, d in enumerate(days[-5:]):
        rows = []
        for k in range(rnd.randint(62, 84)):
            code = rnd.choice(pool_codes)
            sec = rnd.choice(hot_secs) if rnd.random() < 0.6 else rnd.choice(sectors)
            mapping.setdefault(code, sec)
            board = rnd.choice([1] * 8 + [2, 2, 3, 4])
            rows.append({"thscode": code, "ticker": code[:6], "name": f"示例{code[:6]}", "is_st": False, "is_new": False, "last_price": 20.0,
                         "price_change_ratio_pct": 10.0, "limit_up_time": "09:45", "open_times": rnd.randint(0, 3),
                         "limit_up_reason": "+".join(rnd.sample(["芯片", "算力", "光模块", "储能", "机器人", "业绩预增"], 2)),
                         "continue_day_text": f"{board}连板" if board > 1 else "首板", "continue_day_cnt": board,
                         "seal_money": rnd.uniform(2e7, 8e8), "max_seal_money": rnd.uniform(8e8, 2e9)})
        pools[d] = {"timestamp": ms(d), "pagination": {"total": len(rows), "pages": 1, "size": 200, "page": 1}, "item": rows}
    for d in days[-5:-1]:
        save(M / "limit_up_hist" / f"{d}.json", pools[d])
    up = pools[days[-1]]
    save(M / "limit_up.json", up)
    save(M / "limit_down.json", {"timestamp": ms(days[-1]), "pagination": {"total": 4, "pages": 1, "size": 200, "page": 1},
                                 "item": [{"thscode": c, "ticker": c[:6], "name": f"示例{c[:6]}", "last_price": 9.0, "price_change_ratio_pct": -10.0,
                                           "first_limit_time": "10:02", "last_limit_time": "14:40", "turnover_ratio_pct": 6.0} for c in pool_codes[-4:]]})
    save(M / "limit_break.json", {"timestamp": ms(days[-1]), "pagination": {"total": 18, "pages": 1, "size": 200, "page": 1},
                                  "item": [{"thscode": c, "ticker": c[:6], "name": f"示例{c[:6]}", "last_price": 15.0, "price_change_ratio_pct": 6.5,
                                            "open_times": 2, "first_seal_time": "09:50", "last_seal_time": "13:20", "turnover_ratio_pct": 12.0,
                                            "turnover": 6e8} for c in pool_codes[100:118]]})
    nup = len(up["item"])
    save(M / "limit_stats.json", {"timestamp": ms(days[-1]), "trade_date": days[-1], "seal_rate": nup / (nup + 18), "open_stock_count": 18,
                                  "limit_up_stock_count": nup, "touched_limit_up_stock_count": nup + 18,
                                  "page_boards": [], "exact_boards": [{"board_num": 4, "stock_count": 2}, {"board_num": 3, "stock_count": 3},
                                                                      {"board_num": 2, "stock_count": 9}]})
    stocks = {"DEMO01": ("示例电气", "电力设备"), "DEMO02": ("示例地产", "房地产开发"), "DEMO03": ("示例芯片", "半导体"),
              "DEMO04": ("示例银行", "银行"), "DEMO05": ("示例通信", "通信设备")}
    for d in days[-5:]:
        rows = []
        for k in range(36):
            code = rnd.choice(pool_codes)
            mapping.setdefault(code, rnd.choice(hot_secs if rnd.random() < 0.5 else sectors))
            org = rnd.choice([None, rnd.uniform(-1.2e8, 1.8e8)])
            hot = rnd.uniform(-1e8, 1.4e8)
            rows.append({"thscode": code, "ticker": code[:6], "name": f"示例{code[:6]}", "change": rnd.uniform(-0.1, 0.1), "net_value": (org or 0) + hot,
                         "net_rate": 0.04, "hot_rank": rnd.randint(1, 500), "buy_value": 3e8, "sell_value": 2e8, "limit_reason": "算力+芯片",
                         "range_days": 1, "org_net_value": org, "org_buy_num": 2, "org_sell_num": 1, "amount": 2e9, "hot_money_net_value": hot})
        if d in days[-3:]:  # 示例电气：机构和游资席位都净买入
            rows.append({"thscode": "DEMO01", "ticker": "DEMO01", "name": "示例电气", "change": 0.06, "net_value": 1.6e8, "net_rate": 0.06, "hot_rank": 40,
                         "buy_value": 4e8, "sell_value": 2.4e8, "limit_reason": "储能+业绩预增", "range_days": 1, "org_net_value": 0.9e8,
                         "org_buy_num": 3, "org_sell_num": 1, "amount": 2.6e9, "hot_money_net_value": 0.7e8})
        save(M / "lhb" / f"{d}.json", {"timestamp": ms(d), "board_type": "all", "trade_date": d, "count": len(rows), "stock_count": len(rows),
                                         "stock_items": rows, "hot_money_items": [{"name": "示例游资甲", "buying": 2.1e8, "rows": rows[:3]},
                                                                                   {"name": "示例游资乙", "buying": 1.2e8, "rows": rows[3:5]}]})
    for code, (_, sec) in stocks.items():
        mapping[code] = sec
    save(M / "stock_industry.json", {"item": [{"thscode": c, "index_list": [{"thscode": sec_code[s], "name": s, "type": "industry"}]}
                                              for c, s in mapping.items()]})
    save(M / "hot_list.json", {"timestamp": ms(days[-1]), "item": [{"thscode": "DEMO03", "ticker": "DEMO03", "name": "示例芯片", "rank": 1, "heat": "9"}]
                               + [{"thscode": c, "ticker": c[:6], "name": f"示例{c[:6]}", "rank": i + 2, "heat": "1"} for i, c in enumerate(pool_codes[:19])]})
    save(M / "ladder.json", {"timestamp": ms(days[-1]), "window": {"length": 30, "date_list": [], "board_caps": {}}, "item": []})
    save(M / "trading_days.json", {"item": [{"date": d} for d in days]})

    # ---- 个股 ----
    def stock_rets(sec: str, extra: list[float]) -> list[float]:
        return [0.7 * s + e + rnd.gauss(0, 0.012) for s, e in zip(sec_ret[sec], extra)]
    paths = {
        "DEMO01": stock_rets("电力设备", [0.0003] * (n - 80) + [0.0020] * 62 + [-0.0030] * 10 + [0.0015] * 8),   # 上升后回踩
        "DEMO02": stock_rets("房地产开发", [-0.0010] * n),                                                         # 下降趋势
        "DEMO03": stock_rets("半导体", [0.0002] * (n - 25) + [0.022] * 25),                                       # 近 25 日暴涨
        "DEMO04": [0.5 * s + 0.0006 + rnd.gauss(0, 0.007) for s in sec_ret["银行"]],
        "DEMO05": stock_rets("通信设备", [0.0006] * n),
    }
    fin = {  # 年报（亿元）：收入, 归母净利, 经营现金流, 资本开支, 货币资金, 应收, 负债合计, 资产, 净资产, 利息费用, 筹资现金流
        "DEMO01": [(52, 6.1, 7.4, 3.2, 12, 11, 30, 80, 50, 0.30, -1.5), (64, 7.6, 8.1, 5.6, 13, 14, 34, 90, 56, 0.35, -1.0),
                   (72, 8.9, 10.6, 6.1, 15, 15, 36, 100, 64, 0.38, 2.0), (80, 10.1, 11.8, 5.4, 25, 17, 38, 112, 74, 0.33, -3.0),
                   (89, 11.2, 12.9, 4.8, 27, 19, 40, 124, 84, 0.30, -3.5)],
        "DEMO02": [(300, 20, -15, 2, 60, 30, 520, 640, 120, 9.0, 40), (260, 8, -30, 2, 45, 34, 540, 650, 110, 10, 35),
                   (210, -12, -22, 1, 30, 36, 560, 640, 80, 11, 30), (170, -25, -18, 1, 22, 35, 575, 630, 55, 12, 20),
                   (140, -31, -9, 1, 15, 33, 590, 620, 30, 12.5, 10)],
        "DEMO03": [(20, 2.0, 2.6, 1.5, 8, 4, 10, 30, 20, 0.05, 0.0), (26, 3.1, 3.4, 2.0, 9, 5, 12, 36, 24, 0.06, -0.5),
                   (33, 4.4, 4.9, 2.6, 11, 6, 14, 44, 30, 0.07, -0.8), (45, 6.8, 6.5, 3.4, 13, 9, 17, 55, 38, 0.08, -1.0),
                   (62, 10.2, 9.8, 4.5, 16, 12, 21, 70, 49, 0.09, -1.5)],
        "DEMO04": [(900, 280, 600, 30, 1500, None, 28000, 30500, 2500, None, 100), (930, 300, 900, 32, 1600, None, 30000, 32700, 2700, None, 80),
                   (950, 318, 400, 33, 1650, None, 32000, 34900, 2900, None, 60), (960, 330, 1200, 35, 1700, None, 34000, 37100, 3100, None, 50),
                   (975, 342, 800, 36, 1750, None, 36000, 39300, 3300, None, 40)],
        "DEMO05": [(40, 3.0, 2.1, 3.0, 6, 14, 30, 55, 25, 0.5, 3.0), (52, 4.2, 2.0, 4.2, 6, 20, 38, 68, 30, 0.7, 5.0),
                   (66, 5.6, 2.4, 5.5, 7, 27, 48, 84, 36, 0.9, 6.5), (85, 7.5, 3.1, 7.0, 8, 37, 62, 106, 44, 1.2, 8.0),
                   (110, 10.0, 4.6, 9.0, 9, 50, 80, 134, 54, 1.6, 10.0)],
    }
    Y = 1e8
    for code, (name, sec) in stocks.items():
        D = OUT / code
        start = {"DEMO01": 24, "DEMO02": 18, "DEMO03": 30, "DEMO04": 6, "DEMO05": 15}[code]
        save(D / "kline.json", {"timestamp": ms(days[-1]), "item": bars_from_returns(days, paths[code], start, 9e8, rnd)})
        save(D / "meta.json", {"thscode": code, "ticker": code, "name": name, "exchange": "SZ", "asset_type": "a-share", "list_date": "2015-06-01"})
        save(D / "industry.json", {"item": [{"thscode": code, "index_list": [{"thscode": sec_code[sec], "name": sec, "type": "industry"}]}]})
        save(D / "valuation.json", {"timestamp": ms(days[-1]), "total": 1, "item": [{"thscode": code, "ticker": code, "name": name,
             "pe_ttm": 28.5, "pe_mrq": 27.0, "pb_mrq": 3.4, "ps_ttm": 3.1, "pcf_ttm": 22.0}]})
        rank0 = {"DEMO03": 60, "DEMO01": 400}.get(code, 1500)
        save(D / "hot_rank.json", {"timestamp": 0, "item": [{"thscode": code, "ticker": code, "date": d, "date_ms": ms(d),
                                                              "rank": max(1, int(rank0 * (1 - 0.045 * i))) if code == "DEMO03" else rank0 + rnd.randint(-50, 50)}
                                                             for i, d in enumerate(days[-22:])]})
        ann = {"income": [], "balance": [], "cashflow": []}
        qtr = {"income": [], "balance": [], "cashflow": []}
        for k, (rev, ni, cfo, capex, cash, recv, liab, assets, eq, interest, fincf) in enumerate(fin[code]):
            fy = 2021 + k
            meta = {"thscode": code, "ticker": code, "fiscal_year": fy, "report_date_ms": ms(f"{fy + 1}-04-20"), "period_end_ms": ms(f"{fy}-12-31"),
                    "currency": "CNY"}
            inc = {"operating_income": rev * Y, "operating_costs": None if code == "DEMO04" else rev * 0.7 * Y, "profit_total": ni * 1.18 * Y,
                   "net_profit": ni * 1.03 * Y, "parent_holder_net_profit": ni * Y, "interest_expenses": None if interest is None else interest * Y}
            bal = {"assets_total": assets * Y, "cash": cash * Y, "accounts_receivable": None if recv is None else recv * Y, "total_debt": liab * Y,
                   "holder_equity_total": eq * Y}
            cfs = {"act_cash_flow_net": cfo * Y, "invest_cash_flow_net": -capex * 1.2 * Y, "financing_cash_flow_net": fincf * Y,
                   "pay_fixed_assets_etc_cash": capex * Y}
            for store, row in (("income", inc), ("balance", bal), ("cashflow", cfs)):
                ann[store].append({**meta, "period": "annual", "fiscal_period": "FY", **row})
            # 季报（累计口径）：上一年 Q1~Q4 和今年 Q1~Q2
            for q, frac in (("Q1", 0.22), ("Q2", 0.47), ("Q3", 0.72), ("Q4", 1.0)):
                if fy < 2025:
                    continue
                qm = {**meta, "period": "quarterly", "fiscal_period": q, "period_end_ms": ms(f"{fy}-{'03-31 06-30 09-30 12-31'.split()[int(q[1]) - 1]}")}
                qtr["income"].append({**qm, **{a: (None if b is None else b * frac) for a, b in inc.items()}})
                qtr["balance"].append({**qm, **bal})
                qtr["cashflow"].append({**qm, **{a: b * frac for a, b in cfs.items()}})
        g = {"DEMO01": 1.12, "DEMO02": 0.8, "DEMO03": 1.5, "DEMO04": 1.03, "DEMO05": 1.25}[code]   # 今年上半年同比
        last = fin[code][-1]
        for q, frac in (("Q1", 0.22), ("Q2", 0.47)):
            qm = {"thscode": code, "ticker": code, "fiscal_year": 2026, "period": "quarterly", "fiscal_period": q, "currency": "CNY",
                  "report_date_ms": ms("2026-04-28" if q == "Q1" else "2026-08-26"), "period_end_ms": ms("2026-03-31" if q == "Q1" else "2026-06-30")}
            qtr["income"].append({**qm, "operating_income": last[0] * frac * g * Y, "operating_costs": None if code == "DEMO04" else last[0] * frac * g * 0.7 * Y,
                                  "profit_total": last[1] * 1.18 * frac * g * Y, "net_profit": last[1] * 1.03 * frac * g * Y,
                                  "parent_holder_net_profit": last[1] * frac * g * Y, "interest_expenses": None if last[9] is None else last[9] * frac * Y})
            qtr["balance"].append({**qm, "assets_total": last[7] * Y, "cash": last[4] * Y, "total_debt": last[6] * Y, "holder_equity_total": last[8] * Y})
            qtr["cashflow"].append({**qm, "act_cash_flow_net": last[2] * frac * g * Y, "invest_cash_flow_net": -last[3] * 1.2 * frac * Y,
                                    "financing_cash_flow_net": last[10] * frac * Y, "pay_fixed_assets_etc_cash": last[3] * frac * Y})
        for store in ann:
            save(D / f"{store}_annual.json", {"timestamp": ms("2025-12-31"), "item": ann[store][::-1]})
            save(D / f"{store}_quarterly.json", {"timestamp": ms("2026-06-30"), "item": qtr[store][::-1]})
    # 金融股的监管指标要手工补（fuyao 不提供），这里给一份示例
    save(OUT / "DEMO04" / "extra.json", {"_comment": "示例银行的监管指标（虚构）。真实研究时从 F10 或年报摘录。",
                                          "core_tier1_ratio": 0.112, "npl_ratio": 0.0118, "provision_coverage": 2.6})
    print(f"已生成合成示例数据 → {OUT}（market + {len(stocks)} 只示例股票）")


if __name__ == "__main__":
    main()
