#!/usr/bin/env python3
"""现金流门槛与排雷（SKILL.md 第 4 步）。

用法:
    python3 scripts/cashflow_quality.py --dir work/2026-12-07/300750.SZ [--extra extra.json] [--format json|md] [--chart cf.svg]
    python3 scripts/cashflow_quality.py financials.json [--format json|md]        # 手工整理的格式，见 templates/financials.example.json

--dir 直接读 fuyao 的三张报表原始 JSON（income/balance/cashflow × annual/quarterly），字段映射和单位换算在脚本里完成：
    营业收入 operating_income · 归母净利润 parent_holder_net_profit · 经营现金流 act_cash_flow_net
    资本开支 pay_fixed_assets_etc_cash · 货币资金 cash · 应收账款 accounts_receivable · 利息费用 interest_expenses
    筹资现金流 financing_cash_flow_net · 负债合计 total_debt（注意：这是全部负债，不是有息负债）

两层检查：
  排雷红线（任何一条触发 → 回避）   ST、净资产为负、触及退市财务指标、近 3 年经营现金流两年为负或合计为负、
                                   近 3 年两年亏损、最新 TTM 亏损且经营失血、审计意见非标（需手工提供）
  现金流充足门槛（全部满足才算通过）
      1 近 3 个年度经营现金流全部为正
      2 近 3 年 经营现金流合计 ÷ 归母净利润合计 ≥ 0.8（用合计相除，不用各年比值的平均——某年利润接近 0 时平均值会失真）
      3 近 3 年 自由现金流（经营现金流 − 资本开支）合计为正
      4 偿债不靠再融资：
          提供了有息负债（--extra）时：净现金，或 净有息负债 ÷ 经营现金流 ≤ 3
          否则用报表里有的数据代替：利息保障倍数 ≥ 3、经营现金流 ÷ 利息费用 ≥ 5、近 3 年筹资净流入不超过经营现金流
  另外用季报算最新 TTM：年报最长会滞后 16 个月，TTM 已经转差的要降级。

银行、保险、券商的现金流量表口径不同，上面的门槛不适用，改用“金融业底线”：近 3 年和最新 TTM 均盈利、非 ST；
资本充足率、不良率、偿付能力等监管指标 fuyao 不提供，需要从 F10 手工补到 --extra，否则标注“未核验”。
"""
from __future__ import annotations

import argparse
from pathlib import Path

from _chart import save_chart
from _common import board_of, dump_json, fmt_num, fmt_pct, items_of, load_data, ms_to_date, num, read_json, scale, warn

GATE_YEARS = 3
MIN_CFO_TO_NI = 0.8
MAX_NET_DEBT_TO_CFO = 3.0
MIN_INTEREST_COVER = 3.0
MIN_CFO_TO_INTEREST = 5.0
DELIST_REVENUE = {"main": 3e8, "gem": 1e8, "star": 1e8, "bse": 5e7}   # 亏损且营收低于此值 → 退市风险警示（2025 年起）
FINANCIAL_KEYS = ("银行", "保险", "证券", "券商", "多元金融", "信托", "期货")
CYCLICAL_HINTS = ("房地产", "建筑", "基建", "钢铁", "煤炭", "有色", "化工", "航运", "水泥", "养殖", "畜牧")
YI = 1e8


def _year_rows_from_fuyao(d: Path, period: str) -> list[dict]:
    """三张报表按（财年, 报告期）合并成一行，金额保持“元”。"""
    merged: dict[tuple, dict] = {}
    for stem in ("income", "balance", "cashflow"):
        f = d / f"{stem}_{period}.json"
        if not f.exists():
            continue
        for it in items_of(load_data(f)):
            key = (it.get("fiscal_year"), it.get("fiscal_period"))
            if key[0] is None:
                continue
            merged.setdefault(key, {}).update({k: v for k, v in it.items() if v is not None})
    rows = []
    for (fy, fp), it in merged.items():
        ni = num(it.get("parent_holder_net_profit"))
        rd, pe = num(it.get("report_date_ms")), num(it.get("period_end_ms"))
        rows.append({
            "fiscal_year": int(fy), "fiscal_period": fp, "period": f"{fy}" if period == "annual" else f"{fy}{fp}",
            # 披露日不晚于报告期末说明这个字段填的不是披露日，按未知处理
            "disclosed": ms_to_date(rd) if rd and (pe is None or rd > pe) else None, "period_end": ms_to_date(pe),
            "revenue": num(it.get("operating_income")), "net_profit": ni if ni is not None else num(it.get("net_profit")),
            "profit_total": num(it.get("profit_total")), "op_costs": num(it.get("operating_costs")), "cfo": num(it.get("act_cash_flow_net")),
            "capex": num(it.get("pay_fixed_assets_etc_cash")), "inv_cf": num(it.get("invest_cash_flow_net")),
            "fin_cf": num(it.get("financing_cash_flow_net")), "div_int_paid": num(it.get("pay_dividends_profits_interest_cash")),
            "cash": num(it.get("cash")), "receivables": num(it.get("accounts_receivable")), "total_liab": num(it.get("total_debt")),
            "assets": num(it.get("assets_total")), "equity": num(it.get("holder_equity_total")), "interest": num(it.get("interest_expenses")),
        })
    order = {"Q1": 1, "Q2": 2, "Q3": 3, "Q4": 4, "FY": 4}
    rows.sort(key=lambda r: (r["fiscal_year"], order.get(r["fiscal_period"], 4)))
    return rows


def _year_rows_from_manual(data: dict) -> list[dict]:
    """templates/financials.example.json 的手工格式（金额单位见 unit）。"""
    unit = {"亿元": 1e8, "万元": 1e4, "元": 1.0, "百万元": 1e6}.get(data.get("unit", "亿元"), 1e8)
    rows = []
    for r in sorted(data.get("years") or [], key=lambda r: str(r.get("period"))):
        def g(k):
            v = num(r.get(k))
            return None if v is None else v * unit
        recv = [x for x in (g("receivables"), g("contract_assets")) if x is not None]
        rows.append({"fiscal_year": int(str(r.get("period"))[:4]), "fiscal_period": "FY", "period": str(r.get("period")),
                     "disclosed": r.get("disclosed"), "revenue": g("revenue"), "net_profit": g("net_profit"),
                     "profit_total": g("profit_total") if r.get("profit_total") is not None else (
                         g("ebit") - (g("interest_expense") or 0) if g("ebit") is not None else None),
                     "cfo": g("cfo"), "capex": abs(g("capex")) if g("capex") is not None else None, "fin_cf": g("fin_cf"),
                     "cash": g("cash"), "receivables": sum(recv) if recv else None, "inventory": g("inventory"),
                     "total_liab": g("total_liab"), "assets": g("assets"), "equity": g("equity"),
                     "interest": g("interest_expense"), "interest_debt": g("interest_debt"), "short_debt": g("short_debt"),
                     "equity_raised": g("equity_raised"), "dividends": g("dividends")})
    return rows


def _growth(cur, prev):
    return None if cur is None or prev is None or prev <= 0 else cur / prev - 1


def enrich(rows: list[dict]) -> list[dict]:
    out = []
    for i, r in enumerate(rows):
        prev = rows[i - 1] if i else {}
        cfo, ni, capex = r.get("cfo"), r.get("net_profit"), r.get("capex")
        interest, tp = r.get("interest"), r.get("profit_total")
        y = dict(r)
        y["fcf"] = cfo - abs(capex) if cfo is not None and capex is not None else None
        y["cfo_to_ni"] = cfo / ni if cfo is not None and ni and ni > 0 else None
        y["fcf_margin"] = y["fcf"] / r["revenue"] if y["fcf"] is not None and r.get("revenue") else None
        y["revenue_growth"] = _growth(r.get("revenue"), prev.get("revenue"))
        y["receivables_growth"] = _growth(r.get("receivables"), prev.get("receivables"))
        y["inventory_growth"] = _growth(r.get("inventory"), prev.get("inventory"))
        y["liab_ratio"] = r["total_liab"] / r["assets"] if r.get("total_liab") is not None and r.get("assets") else None
        y["interest_cover"] = (tp + interest) / interest if tp is not None and interest and interest > 0 else None
        y["cfo_to_interest"] = cfo / interest if cfo is not None and interest and interest > 0 else None
        debt = r.get("interest_debt")
        y["net_debt"] = debt - r["cash"] if debt is not None and r.get("cash") is not None else None
        y["net_debt_to_cfo"] = y["net_debt"] / cfo if y["net_debt"] is not None and cfo and cfo > 0 else None
        out.append(y)
    return out


def ttm(annual: list[dict], quarterly: list[dict]) -> dict | None:
    """最新 TTM：上年年报 + 今年累计 − 去年同期累计。季报若是单季口径则直接加总最近 4 个季度。"""
    if not quarterly or not annual:
        return None
    q = quarterly[-1]
    fy, fp = q["fiscal_year"], q["fiscal_period"]
    by = {(r["fiscal_year"], r["fiscal_period"]): r for r in quarterly}
    # 判断累计还是单季：同一年 Q2 收入应 ≥ Q1
    same = sorted((r for r in quarterly if r["fiscal_year"] == fy or r["fiscal_year"] == fy - 1), key=lambda r: (r["fiscal_year"], r["fiscal_period"]))
    cumulative = True
    for a, b in zip(same, same[1:]):
        if a["fiscal_year"] == b["fiscal_year"] and a.get("revenue") and b.get("revenue") and b["revenue"] < a["revenue"] * 0.98:
            cumulative = False
    out = {"as_of": q["period"], "disclosed": q.get("disclosed"), "basis": "累计" if cumulative else "单季"}
    keys = ("revenue", "net_profit", "cfo", "capex")
    if fp in ("Q4", "FY"):
        src = by.get((fy, fp), q)
        out.update({k: src.get(k) for k in keys})
    elif cumulative:
        last_fy = next((r for r in reversed(annual) if r["fiscal_year"] == fy - 1), None) or by.get((fy - 1, "Q4"))
        same_q = by.get((fy - 1, fp))
        if not last_fy or not same_q:
            return {**out, "note": "缺少上年年报或去年同期季报，无法计算 TTM"}
        for k in keys:
            vals = (last_fy.get(k), q.get(k), same_q.get(k))
            out[k] = None if None in vals else vals[0] + vals[1] - vals[2]
        out["ytd_net_profit_yoy"] = _growth(q.get("net_profit"), same_q.get("net_profit")) if (same_q.get("net_profit") or 0) > 0 else None
        out["ytd_revenue_yoy"] = _growth(q.get("revenue"), same_q.get("revenue"))
    else:
        last4 = quarterly[-4:]
        if len(last4) < 4:
            return {**out, "note": "单季数据不足 4 期"}
        for k in keys:
            vals = [r.get(k) for r in last4]
            out[k] = None if None in vals else sum(vals)
    out["fcf"] = out["cfo"] - abs(out["capex"]) if out.get("cfo") is not None and out.get("capex") is not None else None
    out["cfo_to_ni"] = out["cfo"] / out["net_profit"] if out.get("cfo") is not None and (out.get("net_profit") or 0) > 0 else None
    return out


def gate(ys: list[dict], extra: dict) -> dict:
    recent = ys[-GATE_YEARS:]
    crit, failed = [], []

    def add(name, ok, value, threshold, note="", why=""):
        """why：没通过时写进结论的一句话（只说没达标的部分）；不给就用“条件名：数值（要求 …）”。"""
        crit.append({"name": name, "ok": ok, "value": value, "threshold": threshold, "note": note})
        if ok is not True:
            failed.append(why or (f"{name}：{value}" + (f"（要求 {threshold}）" if threshold else "")))

    if len(recent) < GATE_YEARS:
        add("年报数量", False, f"只有 {len(recent)} 个年度", f"至少 {GATE_YEARS} 个年度")
        return {"passed": False, "failed": failed, "criteria": crit, "basis": "数据不足"}
    span = f"{recent[0]['period']}–{recent[-1]['period']}"
    cfos, nis, fcfs = [y["cfo"] for y in recent], [y["net_profit"] for y in recent], [y["fcf"] for y in recent]
    # 1
    if None in cfos:
        add("经营现金流为正", False, "数据缺失", "近 3 年全部为正", why="近 3 年经营现金流数据不全")
    else:
        neg = [f"{y['period']} 年 {y['cfo'] / YI:,.1f} 亿" for y in recent if y["cfo"] <= 0]
        add("经营现金流为正", not neg, " / ".join(f"{c / YI:,.1f}" for c in cfos) + " 亿", "近 3 年全部为正",
            why="经营现金流有年份为负（" + "、".join(neg) + "）")
    # 2
    if None in cfos or None in nis:
        add("经营现金流 ÷ 净利润", False, "数据缺失", f"≥ {MIN_CFO_TO_NI}", why="经营现金流或净利润数据不全")
    elif sum(nis) <= 0:
        add("经营现金流 ÷ 净利润", False, f"近 3 年净利润合计 {sum(nis) / YI:,.1f} 亿", "净利润合计为正",
            why=f"近 3 年净利润合计为负（{sum(nis) / YI:,.1f} 亿）")
    else:
        ratio = sum(cfos) / sum(nis)
        add("经营现金流 ÷ 净利润", ratio >= MIN_CFO_TO_NI, f"{ratio:.2f}（{span} 合计）", f"≥ {MIN_CFO_TO_NI}",
            "高增长期营运资金占用也会压低这个比值" if 0.5 <= ratio < MIN_CFO_TO_NI else "",
            why=f"{span} 年经营现金流合计只有净利润的 {ratio:.2f} 倍（要求 ≥ {MIN_CFO_TO_NI}）")
    # 3
    if None in fcfs:
        add("自由现金流", False, "资本开支缺失，无法计算", "近 3 年合计为正", why="资本开支数据缺失，算不出自由现金流")
    else:
        add("自由现金流", sum(fcfs) > 0, f"近 3 年合计 {sum(fcfs) / YI:,.1f} 亿", "合计为正",
            "资本开支大于经营现金流，扩张靠外部资金" if sum(fcfs) <= 0 and all(c and c > 0 for c in cfos) else "",
            why=f"近 3 年自由现金流合计为负（{sum(fcfs) / YI:,.1f} 亿，资本开支超过经营现金流）" if all(c and c > 0 for c in cfos)
            else f"近 3 年自由现金流合计为负（{sum(fcfs) / YI:,.1f} 亿）")
    # 4
    last = recent[-1]
    debt = num(extra.get("interest_debt_yi"))          # 手工补充的有息负债，单位亿元
    debt = debt * YI if debt is not None else last.get("interest_debt")
    if debt is not None and last.get("cash") is not None:
        nd = debt - last["cash"]
        if nd <= 0:
            add("偿债不靠再融资", True, f"净现金 {-nd / YI:,.1f} 亿", "净现金，或净有息负债 ÷ 经营现金流 ≤ 3")
        elif last.get("cfo") and last["cfo"] > 0:
            x = nd / last["cfo"]
            add("偿债不靠再融资", x <= MAX_NET_DEBT_TO_CFO, f"净有息负债 ÷ 经营现金流 = {x:.1f} 倍", f"≤ {MAX_NET_DEBT_TO_CFO:g} 倍",
                why=f"净有息负债是经营现金流的 {x:.1f} 倍（要求 ≤ {MAX_NET_DEBT_TO_CFO:g} 倍）")
        else:
            add("偿债不靠再融资", False, "有净负债而经营现金流不为正", f"≤ {MAX_NET_DEBT_TO_CFO:g} 倍",
                why=f"有净有息负债 {nd / YI:,.1f} 亿，而经营现金流不为正")
        basis = "有息负债"
    else:
        basis = "代用指标（数据源不提供有息负债）"
        th = f"利息保障 ≥ {MIN_INTEREST_COVER:g}、经营现金流 ÷ 利息 ≥ {MIN_CFO_TO_INTEREST:g}、筹资净流入 ≤ 经营现金流"
        fins = [y.get("fin_cf") for y in recent]
        fin3 = sum(fins) if None not in fins else None
        cfo3 = sum(cfos) if None not in cfos else None
        fin_txt = None if fin3 is None else f"近 3 年筹资净{'流入' if fin3 > 0 else '流出'} {abs(fin3) / YI:,.1f} 亿"
        fin_bad = fin3 is not None and cfo3 is not None and fin3 > 0 and fin3 > cfo3
        interest, cover = last.get("interest"), last.get("interest_cover")
        if last.get("cash") is not None and last.get("total_liab") is not None and last["cash"] >= last["total_liab"]:
            add("偿债不靠再融资", True, f"货币资金 {last['cash'] / YI:,.1f} 亿 ≥ 负债合计 {last['total_liab'] / YI:,.1f} 亿", th)
        elif interest is None or interest <= 0:
            # 没有（或没披露）利息费用：只能看是不是靠外部融资过日子
            if fin3 is None or cfo3 is None:
                add("偿债不靠再融资", None, "利息费用和筹资现金流都缺失", th, "数据不全，无法确认", why="利息费用和筹资现金流都缺失，偿债能力无法确认")
            else:
                add("偿债不靠再融资", not fin_bad, ("基本没有利息支出" if interest is not None else "利息费用未披露") + "；" + fin_txt
                    + ("，外部融资超过经营现金流" if fin_bad else ""), th,
                    why=f"{fin_txt}，超过同期经营现金流（{cfo3 / YI:,.1f} 亿）：靠外部融资维持")
        else:
            avg_cfo = cfo3 / len(recent) if cfo3 is not None else None
            c2i = avg_cfo / interest if avg_cfo is not None else None
            parts = [f"利息保障 {cover:.1f} 倍" if cover is not None else "利息保障无法计算",
                     f"近 3 年平均经营现金流 ÷ 利息 {c2i:.1f} 倍" if c2i is not None else "经营现金流缺失"]
            ok = cover is not None and cover >= MIN_INTEREST_COVER and c2i is not None and c2i >= MIN_CFO_TO_INTEREST and not fin_bad
            if fin_txt:
                parts.append(fin_txt + ("，外部融资超过经营现金流" if fin_bad else ""))
            bad = []                                    # 只把没达标的部分写进结论
            if cover is None:
                bad.append("利息保障倍数无法计算")
            elif cover < MIN_INTEREST_COVER:
                bad.append(f"利息保障只有 {cover:.1f} 倍（要求 ≥ {MIN_INTEREST_COVER:g}）")
            if c2i is None:
                bad.append("经营现金流缺失")
            elif c2i < MIN_CFO_TO_INTEREST:
                bad.append(f"近 3 年平均经营现金流只有利息的 {c2i:.1f} 倍（要求 ≥ {MIN_CFO_TO_INTEREST:g}）")
            if fin_bad:
                bad.append(f"{fin_txt}，超过同期经营现金流（{cfo3 / YI:,.1f} 亿）：靠外部融资维持")
            add("偿债不靠再融资", ok, "；".join(parts), th, why="；".join(bad))
    return {"passed": not failed, "failed": failed, "criteria": crit, "basis": basis, "span": span}


def red_lines(ys: list[dict], t: dict | None, name: str, code: str, extra: dict) -> list[str]:
    flags = []
    board = board_of(code, name)
    if board["st"]:
        flags.append("风险警示股（ST/*ST）")
    if not ys:
        return flags
    last = ys[-1]
    if last.get("equity") is not None and last["equity"] < 0:
        flags.append("净资产为负")
    deduct = num(extra.get("deduct_net_profit_yi"))    # 扣非净利润（亿元），数据源不提供，可手工补
    profits = [x for x in (last.get("profit_total"), last.get("net_profit"), deduct * YI if deduct is not None else None) if x is not None]
    worst = min(profits) if profits else None
    limit = DELIST_REVENUE[board["board"]]
    if worst is not None and worst < 0 and last.get("revenue") is not None and last["revenue"] < limit:
        flags.append(f"{last['period']} 年亏损且营业收入 {last['revenue'] / YI:.2f} 亿 < {limit / YI:g} 亿：触及{board['label']}退市风险警示的财务指标")
    recent = ys[-GATE_YEARS:]
    cfos = [y["cfo"] for y in recent if y["cfo"] is not None]
    nis = [y["net_profit"] for y in recent if y["net_profit"] is not None]
    if len(cfos) == GATE_YEARS:
        neg = sum(c <= 0 for c in cfos)
        if neg >= 2:
            flags.append(f"近 3 年有 {neg} 年经营现金流为负")
        elif sum(cfos) <= 0:
            flags.append("近 3 年经营现金流合计为负")
    if len(nis) == GATE_YEARS and sum(n < 0 for n in nis) >= 2:
        flags.append(f"近 3 年有 {sum(n < 0 for n in nis)} 年亏损")
    if t and t.get("cfo") is not None and t.get("net_profit") is not None and t["cfo"] < 0 and t["net_profit"] < 0:
        flags.append(f"最新 TTM（截至 {t['as_of']}）亏损且经营现金流为负")
    op = str(extra.get("audit_opinion") or "")
    if op and "标准无保留" not in op and "标准的无保留" not in op:
        flags.append(f"审计意见：{op}")
    for x in extra.get("red_flags") or []:
        flags.append(str(x))
    return flags


def financial_floor(ys: list[dict], t: dict | None, name: str, code: str, extra: dict) -> dict:
    crit, failed = [], []

    def add(n, ok, value, threshold):
        crit.append({"name": n, "ok": ok, "value": value, "threshold": threshold, "note": ""})
        if ok is False:
            failed.append(f"{n}：{value}（要求 {threshold}）")
    recent = ys[-GATE_YEARS:]
    nis = [y["net_profit"] for y in recent]
    if len(recent) < GATE_YEARS or None in nis:
        add("近 3 年盈利", False, "数据不足", "近 3 年归母净利润均为正")
    else:
        add("近 3 年盈利", all(n > 0 for n in nis), " / ".join(f"{n / YI:,.0f}" for n in nis) + " 亿", "均为正")
    if t and t.get("net_profit") is not None:
        add("最新 TTM 盈利", t["net_profit"] > 0, f"{t['net_profit'] / YI:,.0f} 亿（截至 {t['as_of']}）", "为正")
    add("非风险警示", not board_of(code, name)["st"], "ST" if board_of(code, name)["st"] else "正常", "非 ST")
    reg = {"core_tier1_ratio": ("核心一级资本充足率", 0.075, ">="), "npl_ratio": ("不良贷款率", 0.02, "<="),
           "provision_coverage": ("拨备覆盖率", 1.5, ">="), "solvency_ratio": ("综合偿付能力充足率", 1.0, ">="),
           "risk_coverage": ("风险覆盖率", 1.0, ">=")}
    checked = 0
    for k, (label, th, op) in reg.items():
        v = num(extra.get(k))
        if v is None:
            continue
        checked += 1
        add(label, v >= th if op == ">=" else v <= th, f"{v:.2%}", f"{op} {th:.1%}")
    note = "" if checked else "监管指标（资本充足率、不良率、拨备覆盖率、偿付能力等）未提供，属于“未核验”，结论最高为观察等待"
    return {"passed": not failed, "failed": failed, "criteria": crit, "basis": "金融业底线", "regulatory_checked": checked > 0, "note": note}


def assess(annual: list[dict], quarterly: list[dict], meta: dict, extra: dict | None = None) -> dict:
    extra = extra or {}
    name, code, industry = meta.get("name") or "", meta.get("code") or "", meta.get("industry") or ""
    base = {"code": code, "name": name, "industry": industry, "unit": "亿元", "source": meta.get("source")}
    ys = enrich(annual)
    t = ttm(annual, quarterly) if quarterly else None
    is_fin = any(k in industry for k in FINANCIAL_KEYS) or any(k in name for k in ("银行", "证券", "保险"))
    if not is_fin and ys:
        y = ys[-1]  # 报表形态兜底：银行、保险的报表没有“营业成本”，负债率在 85% 以上
        is_fin = y.get("op_costs") is None and (y.get("liab_ratio") or 0) >= 0.85
    reds = red_lines(ys, t, name, code, extra) if not is_fin else [f for f in red_lines(ys, t, name, code, extra) if "经营现金流" not in f]
    years_out = [{**{k: (v / YI if isinstance(v, float) and k in ("revenue", "net_profit", "profit_total", "cfo", "capex", "fcf", "cash", "total_liab",
                                                                    "assets", "equity", "receivables", "interest", "fin_cf", "net_debt") else v)
                     for k, v in y.items()}} for y in ys]
    ttm_out = None
    if t:
        ttm_out = {k: (v / YI if isinstance(v, float) and k in ("revenue", "net_profit", "cfo", "capex", "fcf") else v) for k, v in t.items()}

    if is_fin:
        g = financial_floor(ys, t, name, code, extra)
        label = "不适用（金融）"
        return {**base, "applicable": False, "label": label, "score": None, "cash_gate": g, "red_flags": reds,
                "status": "red" if reds else "pass" if g["passed"] and g["regulatory_checked"] else "unverified" if g["passed"] else "fail",
                "positives": [], "flags": ([g["note"]] if g.get("note") else []) + g["failed"], "missing": [], "years": years_out, "ttm": ttm_out,
                "note": "金融企业的现金流量表反映的是存贷款和投资的资金往来，不能按一般企业的现金流门槛衡量，这里改用金融业底线。"}
    if not ys:
        return {**base, "applicable": True, "label": "数据不足", "score": None, "cash_gate": {"passed": False, "failed": ["没有年报数据"], "criteria": [], "basis": "数据不足"},
                "red_flags": reds, "status": "fail", "positives": [], "flags": [], "missing": ["年报三表"], "years": [], "ttm": ttm_out}

    g = gate(ys, extra)
    last = ys[-1]
    flags, positives, missing = [], [], []
    for key, label in (("cfo", "经营现金流"), ("net_profit", "净利润"), ("revenue", "营业收入"), ("capex", "资本开支")):
        if last.get(key) is None:
            missing.append(label)
    recent = ys[-GATE_YEARS:]
    cfos = [y["cfo"] for y in recent if y["cfo"] is not None]
    nis = [y["net_profit"] for y in recent if y["net_profit"] is not None]
    fcfs = [y["fcf"] for y in recent if y["fcf"] is not None]
    revs = [y["revenue"] for y in recent if y.get("revenue")]
    full = len(cfos) == len(nis) == len(recent)
    ratio = sum(cfos) / sum(nis) if full and sum(nis) > 0 else None
    fcf_margin = sum(fcfs) / sum(revs) if len(fcfs) == len(revs) == len(recent) and sum(revs) > 0 else None
    stability = min(cfos) / (sum(cfos) / len(cfos)) if full and sum(cfos) > 0 else None
    # 质量分（0~100，只用于候选之间排序）：利润含金量 35% + 自由现金流率 25% + 现金流稳定性 15% + 偿债 15% + 最新趋势 10%
    parts = [(scale(ratio, 0.4, 1.4), 0.35), (scale(fcf_margin, -0.03, 0.12), 0.25), (scale(stability, 0.0, 0.8), 0.15)]
    if last.get("cash") is not None and last.get("total_liab") is not None and last["cash"] >= last["total_liab"]:
        parts.append((100.0, 0.15))
    elif last.get("interest_cover") is not None:
        parts.append((scale(last["interest_cover"], 1.0, 12.0), 0.15))
    elif last.get("interest") is not None and last["interest"] <= 0:
        parts.append((90.0, 0.15))
    score = None
    have = [(v, w) for v, w in parts if v is not None]
    if have:
        score = sum(v * w for v, w in have) / sum(w for _, w in have)
    if full and all(c > 0 for c in cfos):
        positives.append(f"近 {len(cfos)} 年经营现金流全部为正")
    if ratio is not None and ratio >= 1.0:
        positives.append(f"经营现金流是净利润的 {ratio:.2f} 倍，利润基本都收到了现金")
    ratios = [y["cfo_to_ni"] for y in recent if y["cfo_to_ni"] is not None]
    if len(ratios) == 3 and ratios[-1] < ratios[0] * 0.6 and ratios[-1] < 0.8:
        flags.append(f"经营现金流 ÷ 净利润从 {ratios[0]:.2f} 降到 {ratios[-1]:.2f}，回款在变差")
    if fcfs and len(fcfs) == len(recent):
        if all(f > 0 for f in fcfs):
            positives.append(f"近 {len(fcfs)} 年自由现金流全部为正")
        elif sum(fcfs) > 0 and fcfs[-1] < 0:
            flags.append("最近一年自由现金流为负")
    rg, recg = last.get("revenue_growth"), last.get("receivables_growth")
    if rg is not None and recg is not None and recg - rg > 0.2:
        flags.append(f"应收账款增速 {fmt_pct(recg)} 明显快于收入增速 {fmt_pct(rg)}")
    if last.get("cash") is not None and last.get("total_liab") is not None and last["cash"] >= last["total_liab"]:
        positives.append("货币资金超过全部负债")
    if last.get("interest_cover") is not None and last["interest_cover"] < MIN_INTEREST_COVER:
        flags.append(f"利息保障倍数 {last['interest_cover']:.1f}，偏低")
    if last.get("liab_ratio") is not None and last["liab_ratio"] > 0.7:
        flags.append(f"资产负债率 {last['liab_ratio']:.0%}（含应付账款等经营性负债，仅作提示）")
    if any(n is not None and n < 0 for n in [y["net_profit"] for y in recent]):
        flags.append("近 3 年有亏损年度")
    if any(k in industry for k in CYCLICAL_HINTS):
        flags.append(f"{industry} 属周期/重资产行业：现金流随周期波动大，结合行业位置解读")
    # TTM
    deteriorating, trend_pts = False, None
    if t and t.get("note"):
        missing.append(t["note"])
    elif t:
        if t.get("cfo") is not None and t["cfo"] <= 0:
            flags.append(f"最新 TTM（截至 {t['as_of']}）经营现金流为负 {t['cfo'] / YI:,.1f} 亿：年报之后已经转差")
            deteriorating = True
        if t.get("net_profit") is not None and t["net_profit"] <= 0:
            flags.append(f"最新 TTM（截至 {t['as_of']}）归母净利润为负")
            deteriorating = True
        yoy = t.get("ytd_net_profit_yoy")
        if yoy is not None and yoy <= -0.5:
            flags.append(f"今年累计净利润同比 {fmt_pct(yoy)}")
            deteriorating = True
        elif yoy is not None and yoy >= 0.3:
            positives.append(f"今年累计净利润同比 {fmt_pct(yoy)}")
        trend_pts = 0.0 if deteriorating else scale(yoy, -0.3, 0.3)
    else:
        missing.append("季报（无法检查年报之后的变化）")
    if score is not None and trend_pts is not None:
        score = score * 0.9 + trend_pts * 0.1
    score = None if score is None else max(0.0, min(100.0, score))
    if reds:
        status = "red"
    elif not g["passed"]:
        status = "fail"
    elif deteriorating:
        status = "deteriorating"
    else:
        status = "pass"
    label = "数据不足" if score is None or (len(missing) >= 2 and not g["passed"]) else (
        "优" if score >= 75 else "良" if score >= 60 else "中" if score >= 45 else "差")
    if not g["passed"]:
        flags.insert(0, "未通过现金流充足门槛：" + "；".join(g["failed"]))
    return {**base, "applicable": True, "score": score, "label": label, "status": status, "cash_gate": g, "red_flags": reds,
            "deteriorating": deteriorating, "positives": positives, "flags": flags, "missing": missing, "years": years_out, "ttm": ttm_out}


STATUS_LABEL = {"pass": "✅ 通过", "deteriorating": "⚠️ 年报通过，但最新 TTM 转差", "fail": "❌ 未通过", "red": "⛔ 触发排雷红线",
                "unverified": "◷ 金融业：盈利底线通过，监管指标未核验"}


def to_markdown(r: dict) -> str:
    g = r.get("cash_gate") or {}
    head = f"### {r.get('name') or ''} {r.get('code') or ''} 现金流与排雷：{STATUS_LABEL.get(r.get('status'), '—')}"
    lines = [head, ""]
    if r.get("red_flags"):
        lines += ["**排雷红线**", ""] + [f"- ⛔ {x}" for x in r["red_flags"]] + [""]
    if g.get("criteria"):
        lines += [f"**{'金融业底线' if not r['applicable'] else '现金流充足门槛'}**" + (f"（{g['span']}）" if g.get("span") else ""), "",
                  "| 条件 | 结果 | 数值 | 要求 |", "| --- | --- | --- | --- |"]
        for c in g["criteria"]:
            mark = "✅" if c["ok"] is True else "❓" if c["ok"] is None else "❌"
            lines.append(f"| {c['name']} | {mark} | {c['value']}" + (f"（{c['note']}）" if c.get("note") else "") + f" | {c['threshold']} |")
        lines.append("")
    if r.get("note"):
        lines += [r["note"], ""]
    if r.get("years"):
        lines += ["| 年度 | 收入(亿) | 归母净利 | 经营现金流 | 自由现金流 | 现金流÷净利 | 收入增速 | 应收增速 | 披露日 |",
                  "| --- | --- | --- | --- | --- | --- | --- | --- | --- |"]
        for y in r["years"][-5:]:
            lines.append(f"| {y['period']} | {fmt_num(y.get('revenue'), 1)} | {fmt_num(y.get('net_profit'), 1)} | {fmt_num(y.get('cfo'), 1)} | "
                         f"{fmt_num(y.get('fcf'), 1)} | {fmt_num(y.get('cfo_to_ni'))} | {fmt_pct(y.get('revenue_growth'))} | "
                         f"{fmt_pct(y.get('receivables_growth'))} | {y.get('disclosed') or '—'} |")
        t = r.get("ttm")
        if t and t.get("cfo") is not None:
            lines.append(f"| TTM（至 {t['as_of']}） | {fmt_num(t.get('revenue'), 1)} | {fmt_num(t.get('net_profit'), 1)} | {fmt_num(t.get('cfo'), 1)} | "
                         f"{fmt_num(t.get('fcf'), 1)} | {fmt_num(t.get('cfo_to_ni'))} | {fmt_pct(t.get('ytd_revenue_yoy'))} | — | {t.get('disclosed') or '—'} |")
        lines.append("")
    if r.get("score") is not None:
        lines.append(f"- 质量分 {r['score']:.0f}/100（{r['label']}，只用于候选之间排序）")
    lines += [f"- ✅ {p}" for p in r.get("positives", [])]
    lines += [f"- ⚠️ {f}" for f in r.get("flags", [])]
    if r.get("missing"):
        lines.append(f"- ❓ 缺失：{'、'.join(r['missing'])}")
    if g.get("basis", "").startswith("代用"):
        lines.append("- 有息负债数据源不提供，“偿债不靠再融资”用利息保障、经营现金流对利息的覆盖和筹资现金流判断；要更严格可从 F10 补有息负债到 --extra")
    return "\n".join(lines)


def run_dir(stock_dir: str, extra_path: str | None = None, industry: str | None = None) -> dict:
    d = Path(stock_dir)
    meta = load_data(d / "meta.json") if (d / "meta.json").exists() else {}
    if industry is None and (d / "industry.json").exists():
        lst = [x for g in items_of(load_data(d / "industry.json")) for x in g.get("index_list") or [] if x.get("type", "industry") == "industry"]
        industry = "、".join(dict.fromkeys(x.get("name") or "" for x in lst)) if lst else ""
    extra = read_json(extra_path) if extra_path else (read_json(d / "extra.json") if (d / "extra.json").exists() else {})
    annual = _year_rows_from_fuyao(d, "annual")
    quarterly = _year_rows_from_fuyao(d, "quarterly")
    return assess(annual, quarterly, {"code": meta.get("thscode") or d.name, "name": meta.get("name") or "", "industry": industry or "",
                                      "source": "fuyao 财务报表（合并报表，元）"}, extra)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("financials", nargs="?", help="手工整理的财务 JSON；用 --dir 时不需要")
    ap.add_argument("--dir", help="fuyao.py stock 输出目录")
    ap.add_argument("--extra", help="手工补充：有息负债、审计意见、金融业监管指标等，见 templates/extra.example.json")
    ap.add_argument("--industry", help="行业名称（用于识别金融业、周期行业）")
    ap.add_argument("--chart")
    ap.add_argument("--format", choices=("json", "md"), default="json")
    a = ap.parse_args()
    if a.dir:
        results = [run_dir(a.dir, a.extra, a.industry)]
        single = True
    elif a.financials:
        data = read_json(a.financials)
        items = data if isinstance(data, list) else [data]
        extra = read_json(a.extra) if a.extra else {}
        results = [assess(_year_rows_from_manual(d), [], {"code": d.get("code"), "name": d.get("name"), "industry": a.industry or d.get("industry", ""),
                                                        "source": d.get("source")}, {**(d.get("extra") or {}), **extra}) for d in items]
        single = not isinstance(data, list)
    else:
        ap.error("需要财务 JSON 文件或 --dir")
    if a.format == "md":
        print("\n\n".join(to_markdown(r) for r in results))
    else:
        dump_json(results[0] if single else results)
    if a.chart:
        from viz import cashflow as cashflow_chart
        for k, res in enumerate(r for r in results if r.get("years")):
            p = Path(a.chart)
            save_chart(cashflow_chart(res), a.chart if k == 0 else str(p.with_name(f"{p.stem}_{res.get('code') or k}{p.suffix}")))
    for r in results:
        if r.get("missing"):
            warn(f"{r.get('name') or r.get('code')}：缺失 {'、'.join(r['missing'])}")


if __name__ == "__main__":
    main()
