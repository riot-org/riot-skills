#!/usr/bin/env python3
"""候选股研究优先级排序（SKILL.md 第 8 步）。

用法:
    python3 scripts/score.py work/2026-12-07/*/analysis/verdict.json [--format md|json|csv] [--chart scores.svg]
    python3 scripts/score.py --dir work/2026-12-07            # 自动找各股票目录下的 analysis/verdict.json

输入是 analyze.py stock 为每只股票生成的 verdict.json，不需要手工填候选表。
排序规则：先按结论档位（优先研究 > 观察等待 > 回避），同一档内按总分。
总分是六个分项的加权平均，每个分项按固定刻度折算成 0~100（配置在 templates/score_config.json）：
    趋势 30%      相对行业/基准的 60、120 日超额，MA60 斜率，120 日最大回撤
    位置 20%      越热分越低：偏离 MA60、近 20 日涨幅、当日量能
    现金流 20%    cashflow_quality.py 的质量分（金融业不适用，不计入）
    板块 15%      所属板块 60 日超额在全部板块里的排名；板块趋势不成立时打折
    资金 10%      机构与短线资金合力 > 机构主导 > 未知 > 只有短线资金 > 都不在 > 撤离
    流动性 5%     20 日均成交额
刻度是固定的，所以只分析一只股票分数也有意义；它表示“值不值得优先花时间研究”，不是上涨概率。
"""
from __future__ import annotations

import argparse
import csv
import math
import sys
from pathlib import Path

from _chart import save_chart
from _common import dump_json, read_json, scale

DEFAULT_CONFIG = Path(__file__).resolve().parent.parent / "templates" / "score_config.json"
GROUP_LABELS = {"trend": "趋势", "position": "位置", "quality": "现金流", "sector": "板块", "capital": "资金", "liquidity": "流动性"}


def _avg(vals: list[float | None]) -> float | None:
    vals = [v for v in vals if v is not None]
    return sum(vals) / len(vals) if vals else None


def score_one(v: dict, cfg: dict) -> dict:
    """v 是 verdict（见 analyze.py）。返回 {total, groups, missing}。"""
    m = v.get("metrics") or {}
    groups: dict[str, float | None] = {}
    missing = []

    def anchored(group: str) -> float | None:
        vals = []
        for key, rng in cfg[group].items():
            if key.startswith("_") or not isinstance(rng, list):
                continue
            x = m.get(key)
            if x is None:
                missing.append(key)
            vals.append(scale(x, rng[0], rng[1]))
        return _avg(vals)

    groups["trend"] = anchored("trend")
    groups["position"] = anchored("position")
    cs = (v.get("cashflow") or {}).get("score")
    groups["quality"] = scale(cs, *cfg["quality"]["cashflow_score"]) if cs is not None else None
    sec = v.get("sector") or {}
    if sec.get("rank_pct") is not None:
        s = scale(sec["rank_pct"], *cfg["sector"]["rank_pct"])
        groups["sector"] = s if sec.get("gate") else s * cfg["sector"]["not_trending_factor"]
    else:
        groups["sector"] = None
        missing.append("所属板块")
    groups["capital"] = float(cfg["capital"].get((v.get("participation") or {}).get("verdict", "unknown"), 50))
    amt = m.get("avg_amount_20d")
    groups["liquidity"] = scale(math.log10(amt), *cfg["liquidity"]["avg_amount_20d_log10"]) if amt and amt > 0 else None
    w = cfg["weights"]
    used = {g: w[g] for g in w if groups.get(g) is not None}
    total = sum(groups[g] * used[g] for g in used) / sum(used.values()) if used else None
    return {"total": total, "groups": groups, "missing": sorted(set(missing)),
            "not_applicable": ["quality"] if cs is None and not (v.get("cashflow") or {}).get("applicable", True) else []}


def rank(verdicts: list[dict], cfg: dict) -> dict:
    order = {t: i for i, t in enumerate(cfg.get("tier_order") or ["优先研究", "观察等待", "回避", "无法判断"])}
    rows = []
    for v in verdicts:
        s = v.get("score") or score_one(v, cfg)
        rows.append({"code": v.get("code"), "name": v.get("name"), "industry": (v.get("sector") or {}).get("name") or v.get("industry"),
                     "conclusion": v.get("conclusion", "无法判断"), "total": s["total"], "groups": s["groups"], "missing": s["missing"],
                     "not_applicable": s.get("not_applicable", []), "setup": (v.get("setup") or {}).get("label"),
                     "heat": (v.get("heat") or {}).get("label"), "reason": v.get("one_line")})
    rows.sort(key=lambda r: (order.get(r["conclusion"], 9), -(r["total"] if r["total"] is not None else -1)))
    for i, r in enumerate(rows, 1):
        r["rank"] = i
    ranked = [r for r in rows if r["conclusion"] in ("优先研究", "观察等待")]
    excluded = [{"code": r["code"], "name": r["name"], "reason": r["reason"] or r["conclusion"], "total": r["total"]}
                for r in rows if r["conclusion"] not in ("优先研究", "观察等待")]
    notes = [f"{sum(r['conclusion'] == '优先研究' for r in rows)} 只优先研究，{sum(r['conclusion'] == '观察等待' for r in rows)} 只观察等待，"
             f"{len(excluded)} 只回避或无法判断",
             "排序先看结论档位，同档内看总分；总分是研究优先级，不是上涨概率"]
    return {"weights": cfg["weights"], "ranked": ranked, "excluded": excluded, "all": rows, "notes": notes}


def to_markdown(res: dict) -> str:
    gs = list(res["weights"])
    lines = ["| 排名 | 代码 | 名称 | 板块 | 结论 | 形态 / 位置 | " + " | ".join(f"{GROUP_LABELS[g]}({res['weights'][g]:.0%})" for g in gs) + " | 总分 |",
             "| --- " * (7 + len(gs)) + "|"]
    for x in res["ranked"]:
        cells = [("不适用" if g in x["not_applicable"] else "—") if x["groups"].get(g) is None else f"{x['groups'][g]:.0f}" for g in gs]
        lines.append(f"| {x['rank']} | {x['code']} | {x['name']} | {x['industry'] or '—'} | **{x['conclusion']}** | {x['setup'] or '—'} / {x['heat'] or '—'} | "
                     + " | ".join(cells) + f" | **{'—' if x['total'] is None else format(x['total'], '.0f')}** |")
    if res["excluded"]:
        lines += ["", "回避 / 无法判断："] + [f"- {e['code']} {e['name']}：{e['reason']}" for e in res["excluded"]]
    gaps = [x for x in res["ranked"] if x["missing"]]
    if gaps:
        lines += ["", "有缺失数据（缺失项不计入该分项）："] + [f"- {x['code']} {x['name']}：{'、'.join(x['missing'])}" for x in gaps]
    lines += [""] + [f"> {n}" for n in res["notes"]]
    return "\n".join(lines)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("verdicts", nargs="*", help="verdict.json 文件")
    ap.add_argument("--dir", help="工作目录：自动找 */analysis/verdict.json")
    ap.add_argument("--config", default=str(DEFAULT_CONFIG))
    ap.add_argument("--chart")
    ap.add_argument("--format", choices=("md", "json", "csv"), default="md")
    a = ap.parse_args()
    files = list(a.verdicts)
    if a.dir:
        files += [str(p) for p in sorted(Path(a.dir).glob("*/analysis/verdict.json"))]
    if not files:
        ap.error("没有找到 verdict.json：先对每只股票运行 analyze.py stock")
    res = rank([read_json(f) for f in files], read_json(a.config))
    if a.format == "md":
        print(to_markdown(res))
    elif a.format == "json":
        dump_json(res)
    else:
        gs = list(res["weights"])
        w = csv.writer(sys.stdout)
        w.writerow(["rank", "code", "name", "industry", "conclusion", *gs, "total"])
        for x in res["all"]:
            w.writerow([x["rank"], x["code"], x["name"], x["industry"], x["conclusion"],
                        *[None if x["groups"].get(g) is None else round(x["groups"][g], 1) for g in gs],
                        None if x["total"] is None else round(x["total"], 1)])
    if a.chart:
        from viz import scores as scores_chart
        save_chart(scores_chart(res, 15), a.chart)


if __name__ == "__main__":
    main()
