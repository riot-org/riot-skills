#!/usr/bin/env python3
"""fuyao（同花顺金融数据）REST 取数：把原始返回直接存成文件，交给分析脚本读取。

为什么要用它：行情、板块、财报动辄几千个数字，经对话转抄既慢又容易抄错、换错单位。
REST 与 MCP 是同一套后端、同一把 API key，字段完全相同；本脚本只做 GET 和落盘，不改数据。

用法:
    python3 scripts/fuyao.py doctor                              # 检查 key 和连通性
    python3 scripts/fuyao.py search 宁德时代 [--type a-share]      # 名称 → thscode
    python3 scripts/fuyao.py market --out work/2026-12-07/market  # 大盘/板块/ETF/涨跌停/龙虎榜一次取齐
    python3 scripts/fuyao.py stock 宁德时代 600519.SH --root work/2026-12-07   # 个股包，写到 work/2026-12-07/<代码>/
    python3 scripts/fuyao.py get /api/a-share/prices/historical thscode=600519.SH interval=1d days=400 -o k.json

API key 从环境变量读取：FUYAO_API_KEY（其次 HITHINK_FINANCE_API_KEY、API_KEY）。不要把 key 写进命令行或文件。
没有 key、无权限或网络不通时本脚本会明确报错；此时改用 MCP 工具，把返回的 JSON 原样存成同名文件即可
（文件布局见 references/data-sources.md），分析脚本读的是同一种格式。

get 子命令的便捷参数：days=N 自动换算成 start/end 毫秒戳；--pages 自动翻页并合并 item。
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

BASE = os.environ.get("FUYAO_BASE_URL", "https://fuyao.aicubes.cn").rstrip("/")
TZ = dt.timezone(dt.timedelta(hours=8))
MIN_INTERVAL = 0.12  # 两次请求的最小间隔（秒），服务端按负载限流，不要并发

# 指数：名称 → 候选代码（按顺序取第一个有数据的）。中证系列在不同数据源后缀不同，所以给了多个候选。
INDEXES = [
    ("上证指数", ["000001.SH"]), ("深证成指", ["399001.SZ"]), ("深证综指", ["399106.SZ"]),
    ("沪深300", ["000300.SH", "399300.SZ"]), ("上证50", ["000016.SH"]),
    ("中证500", ["000905.SH", "399905.SZ"]), ("中证1000", ["000852.SH", "399852.SZ"]),
    ("中证2000", ["932000.CSI", "932000.SH"]), ("中证全指", ["000985.CSI", "000985.SH"]),
    ("创业板指", ["399006.SZ"]), ("科创50", ["000688.SH"]), ("北证50", ["899050.BJ"]), ("国证2000", ["399303.SZ"]),
]
# 宽基 ETF 篮子：稳市资金（汇金等）公开披露持有的主要品种，按风格分组。代码不存在时接口会自动忽略。
ETFS = [
    ("510300.SH", "沪深300ETF华泰柏瑞", "大盘"), ("510310.SH", "沪深300ETF易方达", "大盘"),
    ("510330.SH", "沪深300ETF华夏", "大盘"), ("159919.SZ", "沪深300ETF嘉实", "大盘"),
    ("510050.SH", "上证50ETF", "大盘"), ("510500.SH", "中证500ETF", "中盘"),
    ("512100.SH", "中证1000ETF南方", "小盘"), ("159845.SZ", "中证1000ETF华夏", "小盘"),
    ("560010.SH", "中证1000ETF广发", "小盘"), ("563300.SH", "中证2000ETF", "小盘"),
    ("159915.SZ", "创业板ETF", "成长"), ("588000.SH", "科创50ETF", "成长"), ("588080.SH", "科创板50ETF", "成长"),
]


class FuyaoError(Exception):
    def __init__(self, code, message, path=""):
        super().__init__(f"{path} → code={code} {message}")
        self.code, self.message = code, message


HINTS = {
    2001: "API key 缺失或无效：检查环境变量 FUYAO_API_KEY（Riot 里用 RequestEnv 配置）。",
    2003: "这把 key 没有该接口的权限：改用 MCP 工具或东方财富兜底，并在报告里注明缺失。",
    3001: "标的不存在：先用 `fuyao.py search 名称` 确认 thscode（要带 .SH/.SZ/.BJ 后缀）。",
    3002: "数据还没准备好（例如盘中/刚收盘）：稍后重试，或改取上一个交易日。",
    4001: "触发限流：降低频率，稍后再试，不要并发。",
}


def api_key() -> str:
    for name in ("FUYAO_API_KEY", "HITHINK_FINANCE_API_KEY", "API_KEY"):
        if os.environ.get(name):
            return os.environ[name].strip()
    raise FuyaoError("no-key", "环境变量 FUYAO_API_KEY 未设置。" + HINTS[2001])


_last = [0.0]


def request(path: str, params: dict | None = None, retries: int = 3):
    """GET 一次，返回 data 部分；业务错误抛 FuyaoError。"""
    params = {k: v for k, v in (params or {}).items() if v is not None}
    url = BASE + path + ("?" + urllib.parse.urlencode(params) if params else "")
    req = urllib.request.Request(url, headers={"X-api-key": api_key(), "Accept": "application/json",
                                               "User-Agent": "a-share-research-skill/2"})
    delay = 2.0
    for attempt in range(retries + 1):
        wait = MIN_INTERVAL - (time.time() - _last[0])
        if wait > 0:
            time.sleep(wait)
        _last[0] = time.time()
        try:
            with urllib.request.urlopen(req, timeout=40) as r:
                body = json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code == 429 and attempt < retries:
                time.sleep(delay); delay *= 2.5
                continue
            raise FuyaoError(f"http-{e.code}", "HTTP 错误" + ("（限流）" if e.code == 429 else ""), path)
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            if attempt < retries:
                time.sleep(delay); delay *= 2
                continue
            raise FuyaoError("network", f"网络不通：{getattr(e, 'reason', e)}", path)
        except json.JSONDecodeError:
            raise FuyaoError("bad-json", "返回的不是 JSON", path)
        code = body.get("code")
        if code in (0, "0"):
            return body.get("data")
        if code in (4001, 5002, 5003) and attempt < retries:
            time.sleep(delay); delay *= 2.5
            continue
        raise FuyaoError(code, f"{body.get('message')}" + (f"（{HINTS[code]}）" if code in HINTS else ""), path)


def now_ms() -> int:
    return int(time.time() * 1000)


def day_ms(d: str) -> int:
    y, m, dd = (int(x) for x in d.split("-"))
    return int(dt.datetime(y, m, dd, tzinfo=TZ).timestamp() * 1000)


def today() -> str:
    return dt.datetime.now(TZ).date().isoformat()


def window(days: int, end_date: str | None = None) -> tuple[int, int]:
    end = day_ms(end_date) + 86399000 if end_date else now_ms()
    return end - int(days) * 86400000, end


def save(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)


def chunks(seq: list, n: int):
    for i in range(0, len(seq), n):
        yield seq[i:i + n]


# ---------- 各类取数 ----------

def trading_days() -> list[str]:
    data = request("/api/a-share/calendar/trading-days") or {}
    out = []
    for it in data.get("item") or []:
        d = str(it.get("date") or "")
        if len(d) == 8:
            out.append(f"{d[:4]}-{d[4:6]}-{d[6:]}")
    return sorted(out)


def batch_klines(path: str, codes: list[str], days: int, end_date: str | None, extra: dict | None = None) -> dict[str, dict]:
    """批量历史 K 线（每次 ≤10 个代码），返回 {代码: {"item": [...]}}；不存在的代码被接口忽略。"""
    start, end = window(days, end_date)
    out: dict[str, dict] = {}
    for part in chunks(codes, 10):
        try:
            data = request(path, {"thscodes": ",".join(part), "interval": "1d", "start": start, "end": end, **(extra or {})}) or {}
        except FuyaoError as e:
            if e.code in (3001, 3004):  # 这一批全部无效
                continue
            raise
        for g in data.get("item") or []:
            if g.get("item"):
                out[g["thscode"]] = {"timestamp": g.get("timestamp"), "thscode": g["thscode"], "adjust": data.get("adjust"), "item": g["item"]}
    return out


def snapshot_all() -> dict:
    """全市场快照：翻页合并。先试大页，服务端不接受再退回默认页大小。"""
    items, offset, limit, total, ts = [], 0, 1000, None, None
    while True:
        try:
            data = request("/api/a-share/prices/snapshot", {"limit": limit, "offset": offset}) or {}
        except FuyaoError as e:
            if e.code == 1003 and limit != 100 and not items:
                limit = 100
                continue
            raise
        page = data.get("item") or []
        items += page
        total = data.get("total") or total
        ts = data.get("timestamp") or ts
        offset += len(page)
        if not page or len(page) < limit or (total and offset >= total):
            break
    return {"timestamp": ts, "total": total or len(items), "item": items}


def paged(path: str, params: dict, size: int = 200) -> dict:
    """page/size 分页接口（涨跌停池等）：合并全部页。"""
    items, page, meta = [], 1, {}
    while True:
        data = request(path, {**params, "page": page, "size": size}) or {}
        got = data.get("item") or []
        items += got
        meta = {k: v for k, v in data.items() if k not in ("item", "pagination")}
        pg = data.get("pagination") or {}
        pages = pg.get("pages")
        if not got or (pages and page >= pages) or pg.get("has_next") is False or (not pages and len(got) < size):
            break
        page += 1
        if page > 60:
            break
    return {**meta, "pagination": {"total": len(items), "pages": page, "size": size, "page": 1}, "item": items}


def industry_of(codes: list[str], kind: str = "industry") -> dict:
    """个股 → 所属同花顺行业/概念（每次 ≤100 只）。"""
    out = []
    for part in chunks(sorted(set(codes)), 100):
        data = request("/api/a-share-index/constituents/ths-index-list-by-stock", {"thscode": ",".join(part), "type": kind}) or {}
        out += data.get("item") or []
    return {"item": out}


class Collector:
    """按步骤取数：单步失败只记到 manifest 里，不中断整包。"""

    def __init__(self, out: str):
        self.out = Path(out)
        self.out.mkdir(parents=True, exist_ok=True)
        self.ok: list[str] = []
        self.failed: list[dict] = []
        self.fatal = False
        self._net_fail = 0

    def step(self, name: str, fn):
        if self.fatal:
            return None
        try:
            r = fn()
            self.ok.append(name)
            self._net_fail = 0
            return r
        except FuyaoError as e:
            self.failed.append({"step": name, "code": e.code, "message": e.message})
            print(f"  ✗ {name}: code={e.code} {e.message}", file=sys.stderr)
            if e.code in ("no-key", 2001):
                self.fatal = True  # key 有问题，后面的请求也不会成功
            elif e.code == "network":
                self._net_fail += 1
                if self._net_fail >= 2 or not self.ok:  # 连续两步、或第一步就连不上：不再继续
                    self.fatal = True
            return None

    def finish(self, extra: dict) -> None:
        save(self.out / "manifest.json", {"fetched_at": dt.datetime.now(TZ).isoformat(timespec="seconds"), "source": BASE,
                                          "ok": self.ok, "failed": self.failed, **extra})
        print(f"已写入 {self.out}（成功 {len(self.ok)} 步，失败 {len(self.failed)} 步）")
        for f in self.failed:
            print(f"  缺失：{f['step']}（code={f['code']}）")
        if self.fatal:
            print("取数中断：" + (self.failed[-1]["message"] if self.failed else ""), file=sys.stderr)
            sys.exit(3)


def cmd_market(a) -> None:
    c = Collector(a.out)
    days_list = c.step("交易日历", trading_days) or []
    asof = a.date or next((d for d in reversed(days_list) if d <= today()), today())
    recent = [d for d in days_list if d <= asof][-max(a.lhb_days, 5):] or [asof]   # 没取到日历时只有当天
    if days_list:
        save(c.out / "trading_days.json", {"item": [{"date": d} for d in days_list]})

    # 1 指数
    def indices():
        cand = [code for _, codes in INDEXES for code in codes]
        got = batch_klines("/api/a-share-index/prices/historical-batch", cand, a.days, asof)
        names = {}
        for name, codes in INDEXES:
            code = next((x for x in codes if x in got), None)
            if code:
                save(c.out / "indices" / f"{code}.json", got[code])
                names[code] = name
        if not names:
            raise FuyaoError(3001, "一个指数都没取到")
        save(c.out / "indices" / "_names.json", names)
        return names
    idx = c.step("指数日线", indices) or {}

    # 2 行业板块
    sectors = {}
    if not a.no_sectors:
        def sector_bars():
            cat = (request("/api/a-share-index/catalog/ths-index-list", {"tag": "industry"}) or {}).get("item") or []
            pick = [x for x in cat if str(x.get("thscode", "")).startswith(a.sector_prefix)] if a.sector_prefix else cat
            if len(pick) < 20:
                pick = cat
            got = batch_klines("/api/a-share-index/prices/historical-batch", [x["thscode"] for x in pick], min(a.days, 400), asof)
            kept = [x for x in pick if x["thscode"] in got]
            for x in kept:
                save(c.out / "sectors" / f"{x['thscode']}.json", got[x["thscode"]])
            save(c.out / "sectors" / "_catalog.json", {"item": kept})
            if not kept:
                raise FuyaoError(3002, "行业指数日线为空")
            return {x["thscode"]: x["name"] for x in kept}
        sectors = c.step("行业指数日线", sector_bars) or {}

    # 3 宽基 ETF
    def etfs():
        got = batch_klines("/api/fund/market/historical-batch", [x[0] for x in ETFS], min(a.days, 400), asof)
        names = {}
        for code, name, style in ETFS:
            if code in got:
                save(c.out / "etf" / f"{code}.json", got[code])
                names[code] = {"name": name, "style": style}
        if not names:
            raise FuyaoError(3002, "ETF 日线为空")
        save(c.out / "etf" / "_names.json", names)
        return names
    etf = c.step("宽基ETF日线", etfs) or {}

    # 4 全市场快照（涨跌家数、成交额）
    def snapshot():
        data = snapshot_all()
        save(c.out / "snapshot.json", data)
        return data
    snap = c.step("全市场快照", snapshot) or {}

    # 5 涨跌停与情绪
    dms = day_ms(asof)
    c.step("涨停统计", lambda: save(c.out / "limit_stats.json", request("/api/a-share/special-data/limit-up-statistics", {"date": asof})))
    def limit_up():
        data = paged("/api/a-share/special-data/limit-up-pool", {"date_ms": dms, "sort_field": "continue_day_cnt", "sort_dir": "desc"})
        save(c.out / "limit_up.json", data)
        return data
    up = c.step("涨停池", limit_up) or {}
    c.step("跌停池", lambda: save(c.out / "limit_down.json", paged("/api/a-share/special-data/limit-down-pool", {"date_ms": dms})))
    c.step("炸板池", lambda: save(c.out / "limit_break.json", paged("/api/a-share/special-data/limit-break-pool", {"date_ms": dms})))
    c.step("连板天梯", lambda: save(c.out / "ladder.json", request("/api/a-share/special-data/limit-up-ladder")))
    c.step("人气榜", lambda: save(c.out / "hot_list.json", request("/api/a-share/special-data/hot-stock-list", {"period": "day", "limit": 30})))

    # 6 龙虎榜（当日可能要到晚间才有；取不到当日就只有前几日）
    lhb_codes: set[str] = set()
    for d in recent[-a.lhb_days:]:
        def lhb(d=d):
            data = request("/api/a-share/special-data/dragon-tiger-list", {"board_type": "all", "date": d}) or {}
            try:
                hm = request("/api/a-share/special-data/dragon-tiger-list", {"board_type": "hot_money", "date": d}) or {}
                data["hot_money_items"] = hm.get("hot_money_items") or []
            except FuyaoError:
                pass
            save(c.out / "lhb" / f"{d}.json", data)
            return data
        got = c.step(f"龙虎榜 {d}", lhb) or {}
        lhb_codes.update(x["thscode"] for x in got.get("stock_items") or [] if x.get("thscode"))

    # 7 近 5 日涨停池（板块级短线资金证据）与个股→行业映射
    hist_codes: set[str] = {x["thscode"] for x in up.get("item") or [] if x.get("thscode")}
    for d in recent[-5:-1]:
        def pool(d=d):
            data = paged("/api/a-share/special-data/limit-up-pool", {"date_ms": day_ms(d)})
            save(c.out / "limit_up_hist" / f"{d}.json", data)
            return data
        got = c.step(f"涨停池 {d}", pool) or {}
        hist_codes.update(x["thscode"] for x in got.get("item") or [] if x.get("thscode"))
    codes = sorted(hist_codes | lhb_codes)
    if codes:
        c.step("个股行业映射", lambda: save(c.out / "stock_industry.json", industry_of(codes)))

    c.finish({"kind": "market", "asof": asof, "indices": idx, "sectors": len(sectors), "etf": list(etf),
              "snapshot_total": snap.get("total"), "lhb_dates": recent[-a.lhb_days:]})


def resolve(q: str, asset_type: str = "a-share") -> dict:
    """名称/代码 → 标的信息；有歧义时列出候选并报错。"""
    q = q.strip()
    data = request("/api/meta/tickers/search", {"q": q, "asset_type": asset_type, "limit": 10}) or {}
    items = data.get("item") or []
    exact = [x for x in items if q.upper() in (str(x.get("thscode", "")).upper(), str(x.get("ticker", "")), str(x.get("name", "")))]
    if len(exact) == 1:
        return exact[0]
    if len(items) == 1:
        return items[0]
    if not items:
        raise FuyaoError(3001, f"没有找到“{q}”")
    cand = "，".join(f"{x.get('name')}({x.get('thscode')})" for x in items[:8])
    raise FuyaoError("ambiguous", f"“{q}”有多个匹配：{cand}。请用带后缀的代码重试。")


def fetch_stock(q: str, out: Path, a, by_code: bool = False) -> str:
    """取一只股票的个股包。by_code=True 时 out 是上级目录，实际写到 out/<thscode>/。返回 thscode。"""
    import re
    well_formed = re.fullmatch(r"\d{6}\.(SH|SZ|BJ)", q.strip().upper()) is not None
    try:
        info = resolve(q)
    except FuyaoError as e:
        if not well_formed or e.code in ("no-key", 2001):
            raise  # 名称有歧义或找不到：不猜代码，直接报错
        info = {}
    code = info.get("thscode") or q.strip().upper()
    c = Collector(str(out / code) if by_code else str(out))
    if info:
        save(c.out / "meta.json", info)
    start, end = window(a.days, a.date)
    c.step("个股日线", lambda: save(c.out / "kline.json", request(
        "/api/a-share/prices/historical", {"thscode": code, "interval": "1d", "start": start, "end": end, "adjust": "forward"})))
    market = Path(a.market) if a.market else (out / "market" if by_code and (out / "market").is_dir() else None)

    def industry():
        data = industry_of([code], "industry")
        save(c.out / "industry.json", data)
        lst = (data.get("item") or [{}])[0].get("index_list") or []
        have = [x for x in lst if market and (market / "sectors" / f"{x['thscode']}.json").exists()]
        need = [x["thscode"] for x in lst if x not in have]
        if need:  # 行业指数不在大盘包里，单独取
            got = batch_klines("/api/a-share-index/prices/historical-batch", need[:10], min(a.days, 400), a.date)
            for k, v in got.items():
                save(c.out / "sectors" / f"{k}.json", v)
            save(c.out / "sectors" / "_catalog.json", {"item": [x for x in lst if x["thscode"] in got]})
        return lst
    c.step("所属行业", industry)

    for name, path in (("income", "income-statements"), ("balance", "balance-sheets"), ("cashflow", "cash-flow-statements")):
        c.step(f"年报 {name}", lambda p=path, n=name: save(c.out / f"{n}_annual.json", request(
            f"/api/a-share/financials/{p}", {"thscode": code, "period": "annual", "limit": 6})))
        c.step(f"季报 {name}", lambda p=path, n=name: save(c.out / f"{n}_quarterly.json", request(
            f"/api/a-share/financials/{p}", {"thscode": code, "period": "quarterly", "limit": 9})))
    c.step("估值快照", lambda: save(c.out / "valuation.json", request("/api/a-share/valuations/snapshot", {"thscodes": code})))
    end_d = a.date or today()
    start_d = (dt.date.fromisoformat(end_d) - dt.timedelta(days=90)).isoformat()
    c.step("人气排名走势", lambda: save(c.out / "hot_rank.json", request(
        "/api/a-share/special-data/hot-stock-rank-trend", {"thscode": code, "start_date": start_d, "end_date": end_d})))
    c.step("异动原因", lambda: save(c.out / "anomaly.json", request("/api/a-share/special-data/anomaly-analysis-stock", {"thscodes": code})))
    c.step("异动监控名单", lambda: save(c.out / "abnormal_monitor.json", paged(
        "/api/a-share/special-data/abnormal-monitor-list", {"state": "current"}, size=30)))
    c.finish({"kind": "stock", "thscode": code, "name": info.get("name"), "asof": a.date or today()})
    return code


def cmd_stock(a) -> None:
    if bool(a.out) == bool(a.root):
        sys.exit("--root（上级目录，自动建 <代码>/ 子目录）和 --out（这只股票自己的目录）二选一")
    if a.out and len(a.code) > 1:
        sys.exit("--out 只能配一只股票；多只股票用 --root")
    problems = []
    for q in a.code:
        try:
            fetch_stock(q, Path(a.root or a.out), a, by_code=bool(a.root))
        except FuyaoError as e:
            if len(a.code) == 1 or e.code in ("no-key", 2001, "network"):
                raise
            problems.append(f"{q}: {e.message}")       # 这一只取不了（多为名称有歧义），其它的照常取
            print(f"  ✗ {q}: code={e.code} {e.message}", file=sys.stderr)
    if problems:
        print(f"{len(problems)} 只股票没有取到：" + "；".join(problems), file=sys.stderr)
        sys.exit(3)


def cmd_get(a) -> None:
    params = {}
    for kv in a.params:
        if "=" not in kv:
            sys.exit(f"参数要写成 key=value：{kv}")
        k, v = kv.split("=", 1)
        params[k] = v
    if "days" in params:
        s, e = window(int(params.pop("days")), params.pop("end_date", None))
        params.setdefault("start", s)
        params.setdefault("end", e)
    if "date" in params and params["date"] == "today":
        params["date"] = today()
    data = paged(a.path, params, int(params.pop("size", 200))) if a.pages else request(a.path, params)
    if a.output:
        save(Path(a.output), data)
        n = len(data.get("item") or []) if isinstance(data, dict) else 0
        print(f"已写入 {a.output}" + (f"（{n} 条）" if n else ""))
    else:
        json.dump(data, sys.stdout, ensure_ascii=False, indent=1)
        print()


def cmd_search(a) -> None:
    data = request("/api/meta/tickers/search", {"q": a.q, "asset_type": a.type, "limit": 20}) or {}
    items = data.get("item") or []
    if not items:
        print("没有匹配的标的")
    for x in items:
        print(f"{x.get('thscode'):12s} {x.get('name')}  [{x.get('asset_type')}] 上市 {x.get('list_date') or '—'}")


def cmd_doctor(a) -> None:
    try:
        key = api_key()
        print(f"API key：已设置（长度 {len(key)}）")
        days = trading_days()
        print(f"连通性：正常，最近交易日 {days[-1] if days else '未知'}，接口 {BASE}")
        snap = request("/api/a-share/prices/snapshot", {"thscodes": "600519.SH"}) or {}
        print(f"行情权限：正常（600519.SH 最新价 {(snap.get('item') or [{}])[0].get('last_price')}）")
    except FuyaoError as e:
        print(f"不可用：code={e.code} {e.message}")
        print("→ 改用 MCP 工具取数并把返回的 JSON 原样存成文件，或按 references/data-sources.md 的兜底方案处理。")
        sys.exit(3)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("doctor")
    p = sub.add_parser("search"); p.add_argument("q"); p.add_argument("--type", default="a-share")
    p = sub.add_parser("get"); p.add_argument("path"); p.add_argument("params", nargs="*")
    p.add_argument("-o", "--output"); p.add_argument("--pages", action="store_true", help="page/size 分页接口：取全部页")
    p = sub.add_parser("market"); p.add_argument("--out", required=True)
    p.add_argument("--date", help="截止日期 YYYY-MM-DD，默认最近交易日")
    p.add_argument("--days", type=int, default=420, help="K 线自然日窗口，默认 420（约 285 个交易日）")
    p.add_argument("--no-sectors", action="store_true", help="不取行业指数日线（更快，但没有板块强弱和广度）")
    p.add_argument("--sector-prefix", default="881", help="只取代码以此开头的同花顺行业指数（881=二级行业）；空串=全部")
    p.add_argument("--lhb-days", type=int, default=10, help="取最近几个交易日的龙虎榜，默认 10")
    p = sub.add_parser("stock"); p.add_argument("code", nargs="+", help="代码（600519.SH）或名称，可以写多只")
    p.add_argument("--root", help="上级目录：每只股票写到 <root>/<代码>/（推荐；<root>/market 存在时自动当作大盘包）")
    p.add_argument("--out", help="这只股票自己的目录（只能配一只股票）")
    p.add_argument("--date"); p.add_argument("--days", type=int, default=760, help="个股日线自然日窗口，默认 760（约 520 个交易日）")
    p.add_argument("--market", help="大盘包目录：行业指数已在其中时不重复取")
    a = ap.parse_args()
    try:
        {"doctor": cmd_doctor, "search": cmd_search, "get": cmd_get, "market": cmd_market, "stock": cmd_stock}[a.cmd](a)
    except FuyaoError as e:
        print(f"错误: code={e.code} {e.message}", file=sys.stderr)
        sys.exit(3)


if __name__ == "__main__":
    main()
