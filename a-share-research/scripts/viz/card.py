"""个股一页卡片：结论、关键数字、走势缩略图、四层共振、分项得分、等什么/风险/失效条件。适合贴到报告或群聊。"""
from __future__ import annotations

from html import escape

from _common import Bar, sma

from .base import VERDICT, area, header, polyline, svg_doc, signed_color, text_width
from .portfolio import GROUP_ORDER

CASH_LABEL = {"pass": ("通过", "var(--good)"), "deteriorating": ("TTM 转差", "var(--warn)"), "fail": ("不达标", "var(--bad)"),
              "red": ("排雷红线", "var(--bad)"), "unverified": ("金融·未核验", "var(--warn)")}
HEAT_TONE = {"ok": "var(--good)", "warm": "var(--warn)", "hot": "var(--bad)"}
PART_TONE = {"joint": "var(--good)", "institution": "var(--good)", "unknown": "var(--neutral)", "hot_only": "var(--warn)",
             "absent": "var(--warn)", "mixed": "var(--warn)", "exit": "var(--bad)"}
PART_SHORT = {"joint": "合力", "institution": "机构主导", "unknown": "未知", "hot_only": "仅短线资金", "absent": "都不在",
              "mixed": "有分歧", "exit": "在撤离"}


def _clip(s: str, width: float, size: float = 12) -> str:
    out, w = "", 0.0
    for ch in s:
        w += text_width(ch, size)
        if w > width:
            return out + "…"
        out += ch
    return out


def stock_card(c: dict, bars: list[Bar] | None, ind: dict | None, cf: dict | None, res: dict | None = None,
               mf: dict | None = None) -> str:
    """c：verdict（analyze.py）或报告里的候选对象；res：resonance 结果；mf：main_force 结果。"""
    ind, cf, res, mf = ind or {}, cf or {}, res or c.get("resonance") or {}, mf or c.get("main_force") or {}
    if not isinstance(res, dict):
        res = {}
    if not isinstance(mf, dict):
        mf = {}
    verdict = res.get("conclusion") or c.get("conclusion", "无法判断")
    icon, vcol = VERDICT.get(verdict, VERDICT["无法判断"])
    left = (res.get("upgrade_conditions") if verdict == "观察等待" else res.get("avoid_reasons") if verdict == "回避" else None) \
        or c.get("upgrade_conditions") or c.get("supports") or []
    mid = [w["why"] for w in res.get("wait_reasons") or []] + (res.get("notes") or []) or c.get("risks") or []
    right = res.get("invalidation") or c.get("invalidation") or []
    n_items = max(1, *(min(len(x), 4) for x in (left, mid, right)))
    W, H = 760, 372 + 22 * n_items + 26
    setup, heat = ind.get("setup") or {}, ind.get("heat") or {}
    bits = [c.get("industry") or (ind.get("industry") or {}).get("name"), f"数据截至 {ind['date']}" if ind.get("date") else "",
            f"形态：{setup['label']}" if setup else "", f"共振 {res['yes_count']}/4" if res.get("yes_count") is not None else ""]
    body = header(f"{c.get('name', '')} {c.get('code', '')}", " · ".join(x for x in bits if x))
    bw = text_width(verdict, 13) + 40
    body.append(f'<rect x="{W - 16 - bw:.1f}" y="12" width="{bw:.1f}" height="30" rx="15" fill="{vcol}" fill-opacity=".16" stroke="{vcol}"/>'
                f'<text x="{W - 16 - bw / 2:.1f}" y="32" text-anchor="middle" class="val" style="font-size:13px;font-weight:600">'
                f'{icon} {escape(verdict)}</text>')

    rs = (ind.get("vs_industry") or ind.get("vs_bench") or {}).get("excess_60d")
    cash = CASH_LABEL.get(cf.get("status"), ("未检查", "var(--neutral)"))
    pv = (mf.get("participation") or c.get("participation") or {}).get("verdict", "unknown")
    tiles = [
        ("收盘", f"{ind['close']:.2f}" if ind.get("close") else "—",
         f"20 日 {ind['ret_20d']:+.1%}" if ind.get("ret_20d") is not None else "", signed_color(ind.get("ret_20d"))),
        ("60 日超额", f"{rs:+.1%}" if rs is not None else "—", "相对行业" if ind.get("vs_industry") else "相对基准", signed_color(rs)),
        ("位置", heat.get("label", "—"), f"距 MA60 {ind['dist_ma60']:+.1%}" if ind.get("dist_ma60") is not None else "",
         HEAT_TONE.get(heat.get("level"), "var(--ink-2)")),
        ("现金流", cash[0], f"质量分 {cf['score']:.0f}" if cf.get("score") is not None else (cf.get("label") or ""), cash[1]),
        ("资金", PART_SHORT.get(pv, "未知"), f"派发风险{(mf.get('distribution_risk') or {}).get('label', '—')}" if mf else "",
         PART_TONE.get(pv, "var(--neutral)")),
    ]
    tw = (W - 32 - 4 * 10) / 5
    for i, (lab, val, note, col) in enumerate(tiles):
        tx = 16 + i * (tw + 10)
        size = 22 if text_width(val, 22) <= tw - 20 else 16
        body.append(f'<rect x="{tx:.1f}" y="58" width="{tw:.1f}" height="74" rx="8" fill="var(--surface-2)"/>'
                    f'<rect x="{tx:.1f}" y="58" width="3" height="74" rx="1.5" fill="{col}"/>'
                    f'<text x="{tx + 12:.1f}" y="78" class="sub">{escape(lab)}</text>'
                    f'<text x="{tx + 12:.1f}" y="106" class="big" style="font-size:{size}px">{escape(val)}</text>'
                    f'<text x="{tx + 12:.1f}" y="124" class="sub">{escape(_clip(note, tw - 20, 11))}</text>')

    # 走势缩略图
    sx, sy, sw, sh = 16, 150, 400, 150
    body.append(f'<text x="{sx}" y="{sy}" class="sub">近 120 日收盘与 MA20 / MA60</text>')
    if bars and len(bars) > 2:
        closes = [b.close for b in bars]
        ma60, ma20 = sma(closes, 60), sma(closes, 20)
        view, mv, m2 = closes[-120:], ma60[-120:], ma20[-120:]
        allv = view + [v for v in mv + m2 if v is not None]
        lo, hi = min(allv), max(allv)
        x = lambda i: sx + sw * i / (len(view) - 1)  # noqa: E731
        y = lambda v: sy + 10 + (sh - 10) * (1 - (v - lo) / ((hi - lo) or 1))  # noqa: E731
        pts = [(x(i), y(v)) for i, v in enumerate(view)]
        body.append(area(pts, sy + sh, "var(--s1)", 0.10))
        body.append(polyline(pts, "var(--s1)", 2))
        body.append(polyline([None if v is None else (x(i), y(v)) for i, v in enumerate(m2)], "var(--s3)", 1.2, "2 3"))
        body.append(polyline([None if v is None else (x(i), y(v)) for i, v in enumerate(mv)], "var(--s2)", 1.5, "4 3"))
        body.append(f'<circle cx="{pts[-1][0]:.1f}" cy="{pts[-1][1]:.1f}" r="4" fill="var(--s1)" stroke="var(--surface)" stroke-width="2"/>')
        body.append(f'<text x="{sx + sw:.1f}" y="{sy + sh + 14}" text-anchor="end" class="sub">实线 收盘 · 点线 MA20 · 虚线 MA60</text>')
    else:
        body.append(f'<text x="{sx}" y="{sy + 40}" class="sub">无行情数据</text>')

    # 四层共振
    gx, gy = 440, 150
    body.append(f'<text x="{gx}" y="{gy}" class="sub">四层共振</text>')
    mark = {"是": ("✓", "var(--good)"), "否": ("✕", "var(--bad)"), "未知": ("?", "var(--neutral)")}
    for k, (key, lab) in enumerate((("market", "大盘"), ("sector", "板块"), ("stock", "个股"), ("capital", "资金"))):
        L = (res.get("layers") or {}).get(key)
        yy = gy + 18 + k * 20
        m, col = mark.get(L["state"] if L else "未知", mark["未知"])
        why = "；".join(L["why"]) if L else "未分析"
        body.append(f'<text x="{gx}" y="{yy}" style="fill:{col};font-weight:700">{m}</text>'
                    f'<text x="{gx + 16}" y="{yy}" class="val">{lab}</text>'
                    f'<text x="{gx + 50}" y="{yy}" class="sub">{escape(_clip(why, W - 16 - gx - 50, 11))}<title>{escape(why)}</title></text>')
    # 分项得分
    score = c.get("score") if isinstance(c.get("score"), dict) else None
    sy2 = gy + 104
    total = f' · 总分 {score["total"]:.0f}' if score and score.get("total") is not None else ""
    body.append(f'<text x="{gx}" y="{sy2}" class="sub">研究优先级分项（0~100）{total}</text>')
    if score:
        cols = 2
        for k, (g, lab, col) in enumerate(GROUP_ORDER):
            v = score["groups"].get(g)
            cx = gx + (k % cols) * 156
            yy = sy2 + 10 + (k // cols) * 18
            body.append(f'<text x="{cx}" y="{yy + 10}" style="font-size:10px">{escape(lab)}</text>'
                        f'<rect x="{cx + 44}" y="{yy + 2}" width="76" height="9" rx="3" fill="var(--surface-2)"/>')
            if v is None:
                body.append(f'<text x="{cx + 124}" y="{yy + 10}" class="sub" style="font-size:10px">—</text>')
            else:
                body.append(f'<rect x="{cx + 44}" y="{yy + 2}" width="{max(0.76 * v, 1):.1f}" height="9" rx="3" fill="{col}"/>'
                            f'<text x="{cx + 124}" y="{yy + 10}" class="val" style="font-size:10px">{v:.0f}</text>')
    else:
        body.append(f'<text x="{gx}" y="{sy2 + 22}" class="sub">未评分</text>')

    # 三栏要点
    left_title = "等什么" if verdict == "观察等待" else "回避的原因" if verdict == "回避" else "支持因素"
    cols3 = [(left_title, left, "var(--s1)" if verdict == "观察等待" else "var(--bad)" if verdict == "回避" else "var(--good)", "→" if verdict == "观察等待" else "✕" if verdict == "回避" else "+"),
             ("风险与提示", mid, "var(--warn)", "!"),
             ("失效条件", right, "var(--bad)", "×")]
    cw = (W - 32 - 2 * 12) / 3
    for i, (lab, items, col, m) in enumerate(cols3):
        cx = 16 + i * (cw + 12)
        body.append(f'<text x="{cx:.1f}" y="350" class="val" style="font-weight:600">{escape(lab)}</text>')
        for k, it in enumerate((items or [])[:4] or ["（无）"]):
            yy = 372 + k * 22
            body.append(f'<text x="{cx:.1f}" y="{yy}" style="fill:{col};font-weight:700">{m}</text>'
                        f'<text x="{cx + 14:.1f}" y="{yy}" style="font-size:12px"><title>{escape(str(it))}</title>'
                        f'{escape(_clip(str(it), cw - 18))}</text>')
    body.append(f'<text x="16" y="{H - 12}" class="sub">研究辅助，不构成投资建议 · 结论由规则计算（resonance.py），是研究优先级不是买卖指令</text>')
    return svg_doc(W, H, body, f"{c.get('name', '')} 个股卡片")
