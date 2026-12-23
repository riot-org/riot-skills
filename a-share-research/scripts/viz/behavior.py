"""资金行为图表：筹码分布（主力行为）、稳市资金痕迹、当日盘面复盘。"""
from __future__ import annotations

from html import escape

from _common import Bar

from .base import date_ticks, header, legend, nice_ticks, polyline, svg_doc, text_width

PHASE_TONE = {"accumulation": "var(--s1)", "shakeout": "var(--warn)", "markup": "var(--good)",
              "distribution": "var(--bad)", "markdown": "var(--bad)", "unclear": "var(--neutral)"}
KIND_TONE = {"support_strong": "var(--up)", "support_weak": "var(--up)", "trim": "var(--s7)", "redeem": "var(--s7)", "unclear": "var(--neutral)"}
CLASS_TONE = {"leader": "var(--up)", "strong": "var(--s2)", "fading": "var(--s4)", "repair": "var(--s1)", "weak": "var(--down)",
              "neutral": "var(--neutral)"}


def _clip(s: str, width: float, size: float = 11) -> str:
    out, w = "", 0.0
    for ch in s:
        w += text_width(ch, size)
        if w > width:
            return out + "…"
        out += ch
    return out


def chips(bars: list[Bar], dist: dict, result: dict | None = None, title: str = "", days: int = 120) -> str:
    """左：近 N 日收盘 + 平均成本 + 90% 筹码区间；右：筹码分布（红 = 获利盘，蓝 = 套牢盘）。"""
    view = bars[-days:]
    close = view[-1].close
    W, L, top, ph = 760, 16, 70, 300
    split = 470
    H = top + ph + 40
    prices, weights = dist["prices"], dist["weights"]
    lo = min(min(b.low for b in view), prices[0])
    hi = max(max(b.high for b in view), prices[-1])
    pad = (hi - lo) * 0.04
    lo, hi = lo - pad, hi + pad
    py = lambda v: top + ph * (1 - (v - lo) / (hi - lo))  # noqa: E731
    pw = split - L - 50
    x = lambda i: L + pw * i / (len(view) - 1)  # noqa: E731

    sub = f"截至 {view[-1].date} · 估算平均成本 {dist['avg_cost']:.2f} · 获利盘 {dist['profit_ratio']:.0%}"
    if dist.get("approx"):
        sub += " · 近似（未提供流通股本）"
    body = header(title or "筹码分布", sub)
    if result:
        risk = (result.get("distribution_risk") or {}).get("label")
        lab = f"{result.get('phase_short') or result['phase_label']}" + (f" · 派发风险{risk}" if risk else "")
        tone = PHASE_TONE.get(result["phase"], "var(--neutral)")
        bw = text_width(lab, 12) + 24
        body.append(f'<rect x="{W - 16 - bw:.1f}" y="12" width="{bw:.1f}" height="26" rx="13" fill="{tone}" '
                    f'fill-opacity=".16" stroke="{tone}"/><text x="{W - 16 - bw / 2:.1f}" y="30" text-anchor="middle" '
                    f'class="val" style="font-size:12px;font-weight:600">{escape(lab)}</text>')
    body += legend([("收盘", "var(--s1)"), ("估算平均成本", "var(--s2)")], L, 62)

    for t in nice_ticks(lo, hi, 5):
        body.append(f'<line class="grid" x1="{L}" x2="{W - 16}" y1="{py(t):.1f}" y2="{py(t):.1f}"/>'
                    f'<text x="{split - 44}" y="{py(t) + 4:.1f}">{t:.2f}</text>')
    body.append(f'<rect x="{L}" y="{py(dist["p95"]):.1f}" width="{pw}" height="{py(dist["p5"]) - py(dist["p95"]):.1f}" '
                f'fill="var(--s2)" fill-opacity=".07"/>')
    body.append(polyline([(x(i), py(b.close)) for i, b in enumerate(view)], "var(--s1)", 2))
    body.append(f'<line x1="{L}" x2="{W - 16}" y1="{py(dist["avg_cost"]):.1f}" y2="{py(dist["avg_cost"]):.1f}" '
                f'stroke="var(--s2)" stroke-width="1.5" stroke-dasharray="5 3"/>')
    body.append(f'<line x1="{L}" x2="{W - 16}" y1="{py(close):.1f}" y2="{py(close):.1f}" stroke="var(--muted)" stroke-width="1"/>')
    body += date_ticks([b.date for b in view], x, H - 12, L, L + pw, n=3)

    hx, hw = split + 10, W - 16 - split - 10
    wmax = max(weights) or 1
    bh = max(1.0, ph / len(prices) * 0.85)
    for p, w in zip(prices, weights):
        if w <= 0 or not (lo <= p <= hi):
            continue
        col = "var(--up)" if p <= close else "var(--s1)"
        body.append(f'<rect x="{hx}" y="{py(p) - bh / 2:.1f}" width="{max(hw * w / wmax, 0.5):.1f}" height="{bh:.1f}" '
                    f'fill="{col}" fill-opacity=".75"><title>{p:.2f}：{w:.2%}</title></rect>')
    body.append(f'<text x="{hx}" y="{top - 6}" class="sub">筹码分布（估算）· 红 获利盘 / 蓝 套牢盘</text>')
    body.append(f'<text x="{W - 16}" y="{py(dist["avg_cost"]) - 4:.1f}" text-anchor="end" class="val halo">成本 {dist["avg_cost"]:.2f}</text>')
    return svg_doc(W, H, body, title or "筹码分布")


def national_team(bench: list[Bar], result: dict, days: int = 60, title: str = "稳市资金（国家队）痕迹") -> str:
    """上：基准指数 + 托底/减持标记；下：每天宽基 ETF 的最大放量倍数。"""
    view = bench[-(days + 1):]
    dates = [b.date for b in view]
    ev = {e["date"]: e for e in result.get("events", [])}
    ratio = {x["date"]: x["ratio"] for x in result.get("max_ratio_by_day", [])}
    W, L, R, top, ph, gap, rh = 760, 16, 64, 96, 210, 40, 110
    H = top + ph + gap + rh + 34
    pw = W - L - R
    x = lambda i: L + pw * i / (len(view) - 1)  # noqa: E731
    c = result.get("counts") or {}
    sub = (f"{result.get('window')} · {result.get('stance_label')} · 托底 {c.get('support_strong', 0) + c.get('support_weak', 0)} 天"
           f"（强 {c.get('support_strong', 0)}）· 减持/降温 {c.get('trim', 0) + c.get('redeem', 0)} 天")
    body = header(title, sub)
    body.append(f'<text x="{L}" y="62" class="sub">▲ 托底（实心 = 强，≥2 只 ETF）　▼ 减持/降温　○ 放量但方向不明 · 悬停看明细 · '
                f'{"方向已用份额核对" if result.get("has_shares") else "方向按所处位置推断"}</text>')
    lo, hi = min(b.low for b in view), max(b.high for b in view)
    pad = (hi - lo) * 0.08
    lo, hi = lo - pad, hi + pad
    py = lambda v: top + ph * (1 - (v - lo) / (hi - lo))  # noqa: E731
    for t in nice_ticks(lo, hi, 4):
        body.append(f'<line class="grid" x1="{L}" x2="{W - R}" y1="{py(t):.1f}" y2="{py(t):.1f}"/>'
                    f'<text x="{W - R + 6}" y="{py(t) + 4:.1f}">{t:,.0f}</text>')
    for i, b in enumerate(view):
        body.append(f'<line x1="{x(i):.1f}" x2="{x(i):.1f}" y1="{py(b.high):.1f}" y2="{py(b.low):.1f}" stroke="var(--grid)" stroke-width="3"/>')
    body.append(polyline([(x(i), py(b.close)) for i, b in enumerate(view)], "var(--ink-2)", 1.8))
    for i, b in enumerate(view):
        e = ev.get(b.date)
        if not e:
            continue
        tone = KIND_TONE.get(e["kind"], "var(--neutral)")
        tip = (f"{b.date} {e['kind_label']}（{e['level']}）\n" + "\n".join(f"{h['name']} {h['ratio']:.1f}x" for h in e["etfs"])
               + f"\n基准 {e['bench_pct']:+.2%}，距前 20 日高点 {e['drawdown_20d']:+.1%}")
        if e["kind"].startswith("support"):
            yy = py(b.low) + 14
            fill = tone if e["kind"] == "support_strong" else "none"
            body.append(f'<path d="M{x(i):.1f},{yy - 7:.1f} l5,9 h-10 z" fill="{fill}" stroke="{tone}" stroke-width="1.5"><title>{escape(tip)}</title></path>')
        elif e["kind"] in ("trim", "redeem"):
            yy = py(b.high) - 14
            body.append(f'<path d="M{x(i):.1f},{yy + 7:.1f} l5,-9 h-10 z" fill="{tone}" stroke="{tone}" stroke-width="1.5"><title>{escape(tip)}</title></path>')
        else:
            body.append(f'<circle cx="{x(i):.1f}" cy="{py(b.high) - 10:.1f}" r="3.5" fill="none" stroke="{tone}" stroke-width="1.5"><title>{escape(tip)}</title></circle>')
    body.append(f'<text x="{L}" y="{top - 6}" class="sub">{escape(result.get("benchmark") or "基准指数")}（灰条 = 日内高低）</text>')

    rt = top + ph + gap
    th = result.get("threshold") or 2.5
    vals = [ratio.get(d) or 0 for d in dates]
    rmax = max(max(vals), th * 1.6)
    ry = lambda v: rt + rh * (1 - min(v, rmax) / rmax)  # noqa: E731
    body.append(f'<text x="{L}" y="{rt - 8}" class="sub">宽基 ETF 当日最大放量倍数（'
                f'{"成交额占全市场比重" if result.get("normalized") else "成交额"} ÷ 自身前 60 日中位数）</text>')
    body.append(f'<line x1="{L}" x2="{W - R}" y1="{ry(th):.1f}" y2="{ry(th):.1f}" stroke="var(--muted)" stroke-dasharray="4 3"/>'
                f'<text x="{W - R + 6}" y="{ry(th) + 4:.1f}">{th:g}x</text>'
                f'<text x="{W - R + 6}" y="{rt + 8}">{rmax:.0f}x</text>')
    bw = max(1.0, pw / len(dates) * 0.7)
    for i, d in enumerate(dates):
        v = ratio.get(d)
        if not v:
            continue
        e = ev.get(d)
        col = KIND_TONE.get(e["kind"], "var(--neutral)") if e else "var(--neutral)"
        body.append(f'<rect x="{x(i) - bw / 2:.1f}" y="{ry(v):.1f}" width="{bw:.1f}" height="{rt + rh - ry(v):.1f}" fill="{col}" '
                    f'fill-opacity="{0.9 if e else 0.4}"><title>{d} 最大 {v:.1f}x</title></rect>')
    body += date_ticks(dates, x, H - 12, L, W - R)
    return svg_doc(W, H, body, title)


def daily_moves(r: dict, max_rows: int = 16, title: str = "") -> str:
    """盘面复盘：左侧板块日内区间（最低—最高，| 开盘，● 收盘）+ 强弱分类；右侧“谁在动”；顶部是形态推断。"""
    sectors = sorted(r.get("sectors", []), key=lambda s: -s["pct"])
    if len(sectors) > max_rows:
        half = max_rows // 2
        sectors = sectors[:half] + sectors[-half:]
    pats = (r.get("patterns") or [])[:3]
    who = r.get("who") or []
    W, L = 760, 16
    top = 74 + 24 * len(pats)
    row = 22
    H = top + 30 + row * max(len(sectors), 9) + (52 if r.get("missing") else 34)
    left_w = 468
    name_w, val_w = 92, 150
    bx0, bx1 = L + name_w, L + left_w - val_w
    vals = [v for s in sectors for v in (s.get("high_pct"), s.get("low_pct"), s["pct"]) if v is not None] + [0]
    vmax = max(abs(min(vals)), abs(max(vals))) * 1.08 or 0.01
    sx = lambda v: bx0 + (bx1 - bx0) * (v + vmax) / (2 * vmax)  # noqa: E731

    b = (r.get("facts") or {}).get("breadth")
    sub = "事实 → 披露证据 → 推断"
    if b:
        sub = f"上涨 {b['advancers']} / 下跌 {b['decliners']}，中位数 {b['median_pct']:+.2%} · " + sub
    body = header(title or f"盘面复盘 {r.get('date') or ''}".strip(), sub)
    for k, it in enumerate(pats):
        y = 62 + k * 24
        tone = "var(--warn)" if it["confidence"] != "低" else "var(--neutral)"
        txt = _clip(f"形态 {k + 1}：{it['pattern']}（把握 {it['confidence']}）", W - 60, 12)
        tip = "；".join(it["evidence"]) + "\n其它可能：" + "；".join(it["alternatives"])
        body.append(f'<rect x="{L}" y="{y}" width="{text_width(txt, 12) + 20:.1f}" height="20" rx="10" fill="{tone}" fill-opacity=".14" stroke="{tone}"/>'
                    f'<text x="{L + 10}" y="{y + 14}" class="val" style="font-size:12px">{escape(txt)}<title>{escape(tip)}</title></text>')

    body.append(f'<text x="{L}" y="{top + 14}" class="sub">板块日内区间：灰线 最低→最高 · 竖线 开盘 · 圆点 收盘 · 右侧为强弱分类与形态</text>')
    y0 = top + 30
    if sectors:
        body.append(f'<line x1="{sx(0):.1f}" x2="{sx(0):.1f}" y1="{y0 - 4}" y2="{y0 + row * len(sectors)}" stroke="var(--muted)"/>')
    else:
        body.append(f'<text x="{L}" y="{y0 + 20}" class="sub">没有板块数据</text>')
    for k, s in enumerate(sectors):
        y = y0 + k * row + row / 2
        col = "var(--up)" if s["pct"] > 0 else "var(--down)" if s["pct"] < 0 else "var(--neutral)"
        body.append(f'<text x="{bx0 - 8}" y="{y + 4:.1f}" text-anchor="end" class="val">{escape(str(s["name"])[:7])}</text>')
        if s.get("high_pct") is not None and s.get("low_pct") is not None:
            body.append(f'<line x1="{sx(s["low_pct"]):.1f}" x2="{sx(s["high_pct"]):.1f}" y1="{y:.1f}" y2="{y:.1f}" '
                        f'stroke="var(--neutral)" stroke-width="4" stroke-linecap="round" stroke-opacity=".6"/>')
        if s.get("open_pct") is not None:
            body.append(f'<line x1="{sx(s["open_pct"]):.1f}" x2="{sx(s["open_pct"]):.1f}" y1="{y - 6:.1f}" y2="{y + 6:.1f}" stroke="var(--ink-2)" stroke-width="1.5"/>')
        body.append(f'<circle cx="{sx(s["pct"]):.1f}" cy="{y:.1f}" r="5" fill="{col}" stroke="var(--surface)" stroke-width="2"/>')
        prio = ("冲高回落", "探底回升", "放量上涨", "放量下跌", "缩量下跌", "缩量上涨")
        short = sorted((t.replace("（放量）", "") for t in s.get("tags", []) if t.startswith(prio)),
                       key=lambda t: next(i for i, p in enumerate(prio) if t.startswith(p)))
        ar = s.get("amount_ratio")
        note = " · ".join(x for x in (s.get("class_label") or "", short[0] if short else (f"量 {ar:.1f}x" if ar else "")) if x)
        tone = CLASS_TONE.get(s.get("class"), "var(--muted)")
        body.append(f'<text x="{bx1 + 8}" y="{y + 4:.1f}" class="val">{s["pct"]:+.1%}</text>'
                    f'<circle cx="{bx1 + 52}" cy="{y:.1f}" r="3" fill="{tone}"/>'
                    f'<text x="{bx1 + 60}" y="{y + 4:.1f}" class="sub">{escape(note)}</text>')
        tip = (f"{s['name']} 收 {s['pct']:+.2%}" + (f"，高 {s['high_pct']:+.2%} 低 {s['low_pct']:+.2%}" if s.get("high_pct") is not None else "")
               + (f"，量能 {ar:.2f} 倍" if ar else "") + (f"\n近 20 日 {s['ret_20d']:+.1%}，{s.get('class_label')}" if s.get("ret_20d") is not None else "")
               + (f"\n{'、'.join(s['tags'])}" if s.get("tags") else ""))
        body.append(f'<rect class="hit" x="{L}" y="{y - row / 2:.1f}" width="{left_w}" height="{row}"><title>{escape(tip)}</title></rect>')
    if sectors:
        for t in (-vmax / 1.08, 0, vmax / 1.08):
            body.append(f'<text x="{sx(t):.1f}" y="{y0 + row * len(sectors) + 16}" text-anchor="middle" class="sub">{t:+.0%}</text>')

    # 右：谁在动（按证据级别）
    rx0 = L + left_w + 20
    rw = W - 16 - rx0
    body.append(f'<text x="{rx0}" y="{top + 14}" class="sub">谁在动（只按披露/可核验的证据点名）</text>')
    yy = y0 + 4
    for w in who[:6]:
        level = w["level"].split("（")[0]
        tone = "var(--good)" if level.startswith("披露") else "var(--s1)" if level == "事实" else "var(--warn)" if level == "推断" else "var(--neutral)"
        lw = text_width(level, 10) + 12
        body.append(f'<text x="{rx0}" y="{yy + 10}" class="val" style="font-weight:600">{escape(_clip(w["actor"], rw - lw - 8))}</text>'
                    f'<rect x="{rx0 + rw - lw:.1f}" y="{yy}" width="{lw:.1f}" height="14" rx="7" fill="{tone}" fill-opacity=".16" stroke="{tone}"/>'
                    f'<text x="{rx0 + rw - lw / 2:.1f}" y="{yy + 10.5}" text-anchor="middle" style="font-size:10px;fill:var(--ink)">{escape(level)}</text>')
        tip = w["finding"] + ("\n" + "\n".join(e for e in w["evidence"] if e) if w.get("evidence") else "")
        body.append(f'<text x="{rx0}" y="{yy + 26}" class="sub">{escape(_clip(w["finding"], rw))}<title>{escape(tip)}</title></text>')
        yy += 40
    if r.get("missing"):
        body.append(f'<text x="{L}" y="{H - 10}" class="sub">缺：{escape(_clip("；".join(r["missing"]), W - 60))}</text>')
    return svg_doc(W, H, body, title or "盘面复盘")
