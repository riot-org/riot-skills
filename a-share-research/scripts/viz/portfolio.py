"""组合与排序图表：研究优先级堆叠条、行业/个股持仓分布。"""
from __future__ import annotations

from html import escape

from .base import VERDICT, header, svg_doc, text_width

GROUP_ORDER = [("trend", "趋势", "var(--s1)"), ("position", "位置", "var(--s3)"), ("quality", "现金流", "var(--s2)"),
               ("sector", "板块", "var(--s4)"), ("capital", "资金", "var(--s5)"), ("liquidity", "流动性", "var(--s7)")]


def scores(res: dict, top: int) -> str:
    """每只候选一行：结论徽章 + 分项得分 × 权重的堆叠条。先按结论档位排，再按总分。"""
    ranked = (res.get("all") or res.get("ranked") or [])[:top]
    w = res["weights"]
    W, L, R, row = 760, 196, 60, 30
    top_y = 78
    H = top_y + row * len(ranked) + 58
    pw = W - L - R
    body = [f'<text x="16" y="24" class="title">候选股研究优先级</text>',
            f'<text x="16" y="42" class="sub">先按结论档位排序，同档内按总分；每段 = 分项得分 × 权重（固定刻度，0~100），不是上涨概率</text>']
    lx = 16
    for g, label, c in GROUP_ORDER:
        if g not in w:
            continue
        text = f"{label} {w[g]:.0%}"
        body.append(f'<rect x="{lx}" y="54" width="10" height="10" rx="2" fill="{c}"/><text x="{lx + 14}" y="63">{escape(text)}</text>')
        lx += 22 + text_width(text)
    for t in (0, 25, 50, 75, 100):
        gx = L + pw * t / 100
        body.append(f'<line class="grid" x1="{gx:.1f}" x2="{gx:.1f}" y1="{top_y - 4}" y2="{H - 48}"/>'
                    f'<text x="{gx:.1f}" y="{H - 32}" text-anchor="middle">{t}</text>')
    for k, s in enumerate(ranked):
        y = top_y + k * row
        icon, vcol = VERDICT.get(s.get("conclusion", "无法判断"), VERDICT["无法判断"])
        body.append(f'<text x="16" y="{y + 17}" style="fill:{vcol};font-weight:700">{icon}</text>'
                    f'<text x="32" y="{y + 17}" class="val">{escape(str(s["name"])[:6])} {escape(str(s["code"]))}</text>')
        total_w = sum(w[g] for g, _, _ in GROUP_ORDER if g in w and s["groups"].get(g) is not None) or 1
        cx = L
        tip = [f'{s["name"]} {s["code"]}（{s.get("industry") or ""}）{s.get("conclusion", "")}，总分 '
               + ("—" if s.get("total") is None else f'{s["total"]:.1f}')]
        if s.get("reason"):
            tip.append(str(s["reason"]))
        dim = s.get("conclusion") not in ("优先研究", "观察等待")
        for g, label, c in GROUP_ORDER:
            if g not in w:
                continue
            v = s["groups"].get(g)
            if v is None:
                tip.append(f"{label}：不适用/缺失")
                continue
            seg = pw * v / 100 * w[g] / total_w
            if seg > 0.5:
                body.append(f'<rect x="{cx:.1f}" y="{y + 5}" width="{max(seg - 2, 0.5):.1f}" height="16" rx="2" fill="{c}" fill-opacity="{0.35 if dim else 1}"/>')
            cx += seg
            tip.append(f"{label}：{v:.0f} 分 × {w[g] / total_w:.0%}")
        body.append(f'<text x="{cx + 6:.1f}" y="{y + 17}" class="val">{"—" if s.get("total") is None else format(s["total"], ".0f")}</text>')
        body.append(f'<rect class="hit" x="0" y="{y}" width="{W}" height="{row}"><title>{escape(chr(10).join(tip))}</title></rect>')
    body.append(f'<text x="16" y="{H - 10}" class="sub">★ 优先研究　◷ 观察等待　✕ 回避（条形变淡）· 悬停查看分项</text>')
    return svg_doc(W, H, body, "候选股研究优先级")


def allocation(holdings: list[dict], max_weight: float, max_industry: float,
               title: str = "组合权重分布") -> str:
    """holdings: [{code, name, industry, weight}]，weight 为小数。超过上限的条目标红并写“超限”。"""
    by_ind: dict[str, float] = {}
    for h in holdings:
        by_ind[h.get("industry") or "未分类"] = by_ind.get(h.get("industry") or "未分类", 0) + h["weight"]
    sections = [("按行业", sorted(by_ind.items(), key=lambda kv: -kv[1]), max_industry),
                ("按个股", sorted(((f"{h['name']} {h['code']}", h["weight"]) for h in holdings), key=lambda kv: -kv[1]),
                 max_weight)]
    W, L, R, row = 760, 150, 90, 24
    H = 70 + sum(36 + row * len(items) for _, items, _ in sections) + 20
    pw = W - L - R
    vmax = max([v for _, items, _ in sections for _, v in items] + [max_industry, max_weight]) * 1.1
    total = sum(h["weight"] for h in holdings)
    body = header(title, f"合计 {total:.1%}，现金 {max(0.0, 1 - total):.1%} · 虚线 = 上限（行业 {max_industry:.0%}，"
                         f"单股 {max_weight:.0%}）")
    y = 70
    for label, items, cap in sections:
        body.append(f'<text x="16" y="{y + 14}" class="val" style="font-weight:600">{label}</text>')
        y += 30
        cap_x = L + pw * cap / vmax
        body.append(f'<line x1="{cap_x:.1f}" x2="{cap_x:.1f}" y1="{y}" y2="{y + row * len(items)}" '
                    f'stroke="var(--muted)" stroke-dasharray="4 3"/>'
                    f'<text x="{cap_x:.1f}" y="{y - 4}" text-anchor="middle" class="sub">上限 {cap:.0%}</text>')
        for name, v in items:
            over = v > cap + 1e-9
            c = "var(--bad)" if over else "var(--s1)"
            body.append(f'<text x="{L - 10}" y="{y + 15}" text-anchor="end" class="val">{escape(name)}</text>'
                        f'<rect x="{L}" y="{y + 4}" width="{max(pw * v / vmax, 1):.1f}" height="14" rx="3" fill="{c}"/>'
                        f'<text x="{L + pw * v / vmax + 6:.1f}" y="{y + 15}" class="val halo">{v:.1%}{" ⚠ 超限" if over else ""}</text>')
            y += row
        y += 6
    return svg_doc(W, H, body, title)
