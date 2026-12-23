"""市场类图表：市场状态卡、板块强弱、行业涨跌热力图、广度与成交额走势。"""
from __future__ import annotations

from html import escape

from .base import date_ticks, fmt_axis, header, legend, polyline, svg_doc

REGIME_TONE = {"expansion": "var(--good)", "recovery": "var(--s3)", "structural": "var(--s4)", "divergence": "var(--s2)",
               "pullback": "var(--neutral)", "rebound": "var(--s1)", "contraction": "var(--bad)", "unknown": "var(--neutral)"}
REGIME_ICON = {"expansion": "▲", "recovery": "↗", "structural": "◆", "divergence": "⚠", "pullback": "↘", "rebound": "≈",
               "contraction": "▼", "unknown": "?"}
REGIME_SHORT = {"expansion": "趋势扩散", "recovery": "修复", "structural": "结构性", "divergence": "背离", "pullback": "回调",
                "rebound": "反弹", "contraction": "风险收缩"}
CLASS_TONE = {"leader": "var(--up)", "strong": "var(--s2)", "fading": "var(--s4)", "repair": "var(--s1)", "weak": "var(--down)",
              "neutral": "var(--neutral)"}


def regime(r: dict) -> str:
    """市场状态卡：状态 + 持续天数 + 近 120 日状态条 + 四个维度的证据。"""
    hist = r.get("history") or []
    W, H = 760, 300 if hist else 220
    key = r["regime"]
    tone = REGIME_TONE.get(key, "var(--neutral)")
    body = [f'<rect x="16" y="16" width="6" height="52" rx="3" fill="{tone}"/>',
            f'<text x="34" y="38" class="title" style="font-size:18px">{REGIME_ICON.get(key, "?")} {escape(r["regime_label"])}</text>']
    sub = f'置信度：{r["confidence"]} · 数据时点：{r.get("date") or "未注明"}'
    if r.get("days_in_state"):
        sub += f' · 已持续 {r["days_in_state"]} 个交易日'
    if r.get("max_conclusion"):
        sub += f' · 个股结论上限：{r["max_conclusion"]}'
    body.append(f'<text x="34" y="60" class="sub">{escape(sub)}</text>')
    notes = (r.get("warnings") or []) + (r.get("data_warnings") or [])
    if notes:
        body.append(f'<text x="{W - 16}" y="38" text-anchor="end" style="fill:var(--warn);font-weight:600">'
                    f'⚠ {len(notes)} 条提示<title>{escape(chr(10).join(notes))}</title></text>')
    top = 86
    if hist:
        # 状态条：每个交易日一格，颜色 = 当日状态；下方是基准收盘走势
        x0, x1, n = 16, W - 16, len(hist)
        cw = (x1 - x0) / n
        body.append(f'<text x="{x0}" y="{top - 4}" class="sub">近 {n} 个交易日的市场状态（上）与基准收盘（下）</text>')
        for i, h in enumerate(hist):
            body.append(f'<rect x="{x0 + i * cw:.1f}" y="{top + 2}" width="{cw + 0.3:.2f}" height="12" fill="{REGIME_TONE.get(h["regime"], "var(--neutral)")}">'
                        f'<title>{h["date"]} {REGIME_SHORT.get(h["regime"], h["regime"])}</title></rect>')
        closes = [h["close"] for h in hist]
        lo, hi = min(closes), max(closes)
        py = lambda v: top + 20 + 40 * (1 - (v - lo) / ((hi - lo) or 1))  # noqa: E731
        body.append(polyline([(x0 + cw * (i + 0.5), py(c)) for i, c in enumerate(closes)], "var(--ink-2)", 1.5))
        seen = []
        for h in hist:
            if h["regime"] not in seen:
                seen.append(h["regime"])
        body += legend([(REGIME_SHORT.get(k, k), REGIME_TONE[k]) for k in seen], x0, top + 78, kind="box")
        body += [f'<text x="{x0}" y="{top + 92}" class="sub" style="font-size:10px">{escape(hist[0]["date"])}</text>',
                 f'<text x="{x1}" y="{top + 92}" class="sub" text-anchor="end" style="font-size:10px">{escape(hist[-1]["date"])}</text>']
        top += 100
    names = (("trend", "指数趋势"), ("breadth", "板块广度"), ("volume", "量能"), ("risk", "当日情绪"))
    cw = (W - 32 - 3 * 12) / 4
    for k, (sk, label) in enumerate(names):
        s = r["signals"][sk]
        v = s["score"]
        cx = 16 + k * (cw + 12)
        mark, col = (("缺失", "var(--neutral)") if v is None else ("偏多 ▲", "var(--good)") if v > 0.2
                     else ("偏空 ▼", "var(--bad)") if v < -0.2 else ("中性 ■", "var(--neutral)"))
        if sk == "risk" and (r.get("sentiment") or {}).get("label") and v is not None:
            mark = r["sentiment"]["label"]
        body.append(f'<rect x="{cx:.1f}" y="{top}" width="{cw:.1f}" height="104" rx="8" fill="none" stroke="var(--grid)"/>'
                    f'<text x="{cx + 12:.1f}" y="{top + 24}">{label}</text>'
                    f'<text x="{cx + 12:.1f}" y="{top + 50}" class="val" style="font-size:16px;font-weight:600;fill:{col}">{escape(mark)}</text>')
        bx, bwid = cx + 12, cw - 24
        body.append(f'<line x1="{bx:.1f}" x2="{bx + bwid:.1f}" y1="{top + 72}" y2="{top + 72}" stroke="var(--grid)" stroke-width="4" stroke-linecap="round"/>'
                    f'<line x1="{bx + bwid / 2:.1f}" x2="{bx + bwid / 2:.1f}" y1="{top + 66}" y2="{top + 78}" stroke="var(--muted)"/>')
        if v is not None:
            body.append(f'<circle cx="{bx + bwid * (v + 1) / 2:.1f}" cy="{top + 72}" r="6" fill="{col}" stroke="var(--surface)" stroke-width="2"/>')
        body.append(f'<text x="{bx:.1f}" y="{top + 94}" class="sub">空</text><text x="{bx + bwid:.1f}" y="{top + 94}" class="sub" text-anchor="end">多</text>')
        body.append(f'<rect class="hit" x="{cx:.1f}" y="{top}" width="{cw:.1f}" height="104" rx="8">'
                    f'<title>{escape(label + "：" + s["evidence"])}</title></rect>')
    return svg_doc(W, H, body, f"市场状态：{r['regime_label']}")


def sector_table(res: dict, top: int = 14, title: str = "") -> str:
    """板块强弱：按 60 日超额排序的条形图 + 分类 + 今日/20 日涨跌 + 近 5 日涨停。前 top 个加最弱的 5 个。"""
    rows = res.get("sectors") or []
    if len(rows) > top + 5:
        rows = rows[:top] + rows[-5:]
        gap_at = top
    else:
        gap_at = None
    has_lu = any(r.get("limit_up_5d") is not None for r in rows)
    W, L, row = 760, 16, 22
    H = 92 + row * len(rows) + (10 if gap_at else 0) + 28
    name_w, cls_w = 104, 44
    bx0 = L + name_w + cls_w + 8
    bx1 = W - 16 - (210 if has_lu else 150)
    vmax = max((abs(r["excess_60d"] or 0) for r in rows), default=0.05) * 1.1 or 0.05
    pad = 46  # 条形两端给数值标签留的位置
    sx = lambda v: bx0 + pad + (bx1 - bx0 - 2 * pad) * (v + vmax) / (2 * vmax)  # noqa: E731
    b = res.get("breadth") or {}
    sub = f"{res.get('date') or ''} · 基准 {res.get('benchmark') or ''} · 站上 MA60 的板块 {b.get('above_ma60', 0):.0%} · 主线：{'、'.join(res.get('leaders') or []) or '无'}"
    body = header(title or "板块强弱（按 60 日相对基准的超额排序）", sub)
    cols = [(bx1 + 50, "今日"), (bx1 + 100, "20 日"), (bx1 + 146, "距MA60")] + ([(bx1 + 200, "5日涨停")] if has_lu else [])
    body.append(f'<text x="{(bx0 + bx1) / 2:.1f}" y="76" text-anchor="middle" class="sub">60 日超额</text>')
    for cx, lab in cols:
        body.append(f'<text x="{cx}" y="76" text-anchor="end" class="sub">{lab}</text>')
    y0 = 84
    n_rows_h = row * len(rows) + (10 if gap_at else 0)
    body.append(f'<line x1="{sx(0):.1f}" x2="{sx(0):.1f}" y1="{y0}" y2="{y0 + n_rows_h}" stroke="var(--muted)"/>')
    y = y0
    for k, r in enumerate(rows):
        if gap_at is not None and k == gap_at:
            body.append(f'<text x="{L}" y="{y + 8}" class="sub">⋯</text>')
            y += 10
        cy = y + row / 2
        tone = CLASS_TONE.get(r.get("class"), "var(--neutral)")
        e60 = r["excess_60d"] or 0
        body.append(f'<text x="{L}" y="{cy + 4:.1f}" class="val">{escape(str(r["name"])[:8])}</text>'
                    f'<rect x="{L + name_w}" y="{cy - 8:.1f}" width="{cls_w - 6}" height="16" rx="8" fill="{tone}" fill-opacity=".16" stroke="{tone}"/>'
                    f'<text x="{L + name_w + (cls_w - 6) / 2:.1f}" y="{cy + 4:.1f}" text-anchor="middle" style="font-size:10px;fill:var(--ink)">{escape(r.get("class_label") or "")}</text>')
        x_a, x_b = sorted((sx(0), sx(e60)))
        body.append(f'<rect x="{x_a:.1f}" y="{cy - 6:.1f}" width="{max(x_b - x_a, 1):.1f}" height="12" rx="2" fill="{"var(--up)" if e60 >= 0 else "var(--down)"}" fill-opacity=".8"/>'
                    f'<text x="{(x_b + 5) if e60 >= 0 else (x_a - 5):.1f}" y="{cy + 4:.1f}" text-anchor="{"start" if e60 >= 0 else "end"}" class="val" style="font-size:10px">{e60:+.1%}</text>')
        vals = [(cols[0][0], r.get("pct"), "{:+.1%}"), (cols[1][0], r.get("ret_20d"), "{:+.1%}"), (cols[2][0], r.get("dist_ma60"), "{:+.0%}")]
        for cx, v, f in vals:
            col = "var(--neutral)" if v is None else "var(--up)" if v > 0 else "var(--down)"
            body.append(f'<text x="{cx}" y="{cy + 4:.1f}" text-anchor="end" class="val" style="fill:{col}">{"—" if v is None else f.format(v)}</text>')
        if has_lu:
            lu = r.get("limit_up_5d")
            txt = "—" if lu is None else f"{lu}" + (f"·{r['max_board']}板" if r.get("max_board", 0) >= 2 else "")
            body.append(f'<text x="{cols[3][0]}" y="{cy + 4:.1f}" text-anchor="end" class="val">{txt}</text>')
        tip = (f"{r['name']}：{r.get('class_label')}，60 日超额排第 {r.get('rank_60d')}\n今日 {r['pct']:+.2%}，20 日 {r['ret_20d']:+.1%}，60 日 {r['ret_60d']:+.1%}\n"
               f"{'站上' if r['above_ma60'] else '低于'} MA60，MA60 斜率 {r['ma60_slope']:+.2%}"
               + (f"\n量能 {r['amount_ratio']:.2f} 倍" if r.get("amount_ratio") else ""))
        body.append(f'<rect class="hit" x="0" y="{y}" width="{W}" height="{row}"><title>{escape(tip)}</title></rect>')
        y += row
    body += legend([(lab, CLASS_TONE[k]) for k, lab in (("leader", "主线"), ("strong", "强势"), ("fading", "退潮"), ("repair", "修复"), ("weak", "弱势"))],
                   L, H - 10, kind="box")
    return svg_doc(W, H, body, title or "板块强弱")


def sector_heatmap(rows: list[dict], columns: list[tuple[str, str]], sort_by: str | None = None,
                   title: str = "行业涨跌热力图", subtitle: str = "") -> str:
    """rows: [{industry, <col>: 小数收益}]；columns: [(列名, 表头)]。红涨绿跌，格内写数值，不只靠颜色。"""
    sort_by = sort_by or columns[-1][0]
    rows = sorted(rows, key=lambda r: (r.get(sort_by) is None, -(r.get(sort_by) or 0)))
    W, L, top, rh = 760, 120, 84, 26
    H = top + rh * len(rows) + 40
    cw = (W - L - 16) / len(columns)
    vmax = max((abs(r[c]) for r in rows for c, _ in columns if r.get(c) is not None), default=0.01) or 0.01
    body = header(title, subtitle or f"按「{dict(columns)[sort_by]}」降序 · 颜色越深幅度越大（红涨绿跌）")
    for j, (c, lab) in enumerate(columns):
        body.append(f'<text x="{L + cw * (j + 0.5):.1f}" y="{top - 10}" text-anchor="middle" class="val">{escape(lab)}</text>')
    for i, r in enumerate(rows):
        y = top + i * rh
        body.append(f'<text x="{L - 10}" y="{y + 17}" text-anchor="end" class="val">{escape(str(r["industry"]))}</text>')
        for j, (c, lab) in enumerate(columns):
            v = r.get(c)
            cx = L + cw * j
            body.append(f'<rect x="{cx + 1:.1f}" y="{y + 1}" width="{cw - 2:.1f}" height="{rh - 2}" rx="3" fill="var(--surface-2)"/>')
            if v is None:
                body.append(f'<text x="{cx + cw / 2:.1f}" y="{y + 17}" text-anchor="middle" class="sub">—</text>')
                continue
            op = 0.12 + 0.6 * min(abs(v) / vmax, 1)
            col = "var(--up)" if v > 0 else "var(--down)"
            tip = f"{r['industry']} {lab} {v:+.2%}"
            body.append(f'<rect x="{cx + 1:.1f}" y="{y + 1}" width="{cw - 2:.1f}" height="{rh - 2}" rx="3" '
                        f'fill="{col}" fill-opacity="{op:.2f}"><title>{escape(tip)}</title></rect>'
                        f'<text x="{cx + cw / 2:.1f}" y="{y + 17}" text-anchor="middle" class="val">{v:+.1%}</text>')
    return svg_doc(W, H, body, title)


def breadth_history(hist: list[dict], title: str = "板块广度与基准走势") -> str:
    """hist: market_regime 的 history（date, close, above_ma60, regime）或手工的 [{date, pct_above_ma60, turnover}]。"""
    hist = sorted(hist, key=lambda h: h["date"])
    n = len(hist)
    if n < 2:
        raise SystemExit("错误: 广度历史少于 2 个点")
    key = "above_ma60" if any(h.get("above_ma60") is not None for h in hist) else "pct_above_ma60"
    W, L, R, top, ph, gap, vh = 760, 16, 64, 70, 180, 30, 90
    H = top + ph + gap + vh + 34
    pw = W - L - R
    x = lambda i: L + pw * i / (n - 1)  # noqa: E731
    py = lambda v: top + ph * (1 - v)  # noqa: E731
    body = header(title, f"{hist[0]['date']} → {hist[-1]['date']} · 60% 以上为扩散，35% 以下为背离/收缩")
    body += legend([("站上 MA60 的板块比例", "var(--s2)")] + ([("站上 MA20 比例", "var(--s1)")] if any(h.get("pct_above_ma20") is not None for h in hist) else []), 16, 62)
    for t in (0, 0.35, 0.6, 1):
        dash = ' stroke-dasharray="3 3"' if t in (0.35, 0.6) else ""
        body.append(f'<line class="grid" x1="{L}" x2="{W - R}" y1="{py(t):.1f}" y2="{py(t):.1f}"{dash}/>'
                    f'<text x="{W - R + 6}" y="{py(t) + 4:.1f}">{t:.0%}</text>')
    body.append(polyline([None if h.get(key) is None else (x(i), py(h[key])) for i, h in enumerate(hist)], "var(--s2)", 2))
    if any(h.get("pct_above_ma20") is not None for h in hist):
        body.append(polyline([None if h.get("pct_above_ma20") is None else (x(i), py(h["pct_above_ma20"])) for i, h in enumerate(hist)], "var(--s1)", 1.5))
    vt = top + ph + gap
    closes = [h.get("close") for h in hist]
    if any(closes):
        vals = [c for c in closes if c]
        lo, hi = min(vals), max(vals)
        cy = lambda v: vt + vh * (1 - (v - lo) / ((hi - lo) or 1))  # noqa: E731
        body.append(f'<text x="{L}" y="{vt - 8}" class="sub">基准指数收盘</text>')
        body.append(polyline([None if c is None else (x(i), cy(c)) for i, c in enumerate(closes)], "var(--ink-2)", 1.6))
        body.append(f'<text x="{W - R + 6}" y="{cy(vals[-1]) + 4:.1f}" class="val">{fmt_axis(vals[-1])}</text>')
    else:
        tv = [h.get("turnover") for h in hist]
        tmax = max((v for v in tv if v), default=0)
        body.append(f'<text x="{L}" y="{vt - 8}" class="sub">全市场成交额</text>')
        if tmax:
            body.append(f'<text x="{W - R + 6}" y="{vt + 8}">{fmt_axis(tmax)}</text>')
            bw = max(1.0, pw / n * 0.7)
            for i, v in enumerate(tv):
                if v:
                    hh = vh * v / tmax
                    body.append(f'<rect x="{x(i) - bw / 2:.1f}" y="{vt + vh - hh:.1f}" width="{bw:.1f}" height="{hh:.1f}" fill="var(--s1)" fill-opacity=".5"/>')
    body += date_ticks([h["date"] for h in hist], x, H - 12, L, W - R)
    step = pw / (n - 1)
    for i, h in enumerate(hist):
        parts = [h["date"]]
        if h.get(key) is not None:
            parts.append(f"站上 MA60 {h[key]:.0%}")
        if h.get("regime"):
            parts.append(REGIME_SHORT.get(h["regime"], h["regime"]))
        if h.get("close"):
            parts.append(f"基准 {h['close']:,.0f}")
        body.append(f'<rect class="hit" x="{x(i) - step / 2:.1f}" y="{top}" width="{step:.2f}" height="{ph + gap + vh}">'
                    f'<title>{escape(chr(10).join(parts))}</title></rect>')
    return svg_doc(W, H, body, title)
