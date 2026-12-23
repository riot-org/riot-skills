"""共享工具：读取数据文件、基础统计。仅依赖 Python 标准库（3.9+）。

所有脚本都直接读“原始文件”，不需要人工改写：
  1. fuyao（同花顺金融数据）REST / MCP 返回的 JSON，可以是完整信封 {code, data}，也可以只有 data 部分，
     scripts/fuyao.py 落盘的就是这种文件；
  2. 自己整理的 CSV（date,open,high,low,close,volume[,amount]，中文列名也可）。

fuyao 字段的两个坑，统一在这里处理，脚本和回答里都不要再手工换算：
  - turnover 是【成交额】（元），不是换手率；换手率是 turnover_ratio_pct；
  - 带 _pct 后缀的字段是百分数（1.74 表示 1.74%），本库内部一律换成小数（0.0174）。
"""
from __future__ import annotations

import csv
import datetime as _dt
import json
import math
import statistics
import sys
from dataclasses import dataclass
from pathlib import Path

COLUMN_ALIASES = {
    "date": {"date", "日期", "trade_date", "time", "day"},
    "open": {"open", "开盘", "开盘价", "open_price"},
    "high": {"high", "最高", "最高价", "high_price"},
    "low": {"low", "最低", "最低价", "low_price"},
    "close": {"close", "收盘", "收盘价", "close_price"},
    "volume": {"volume", "vol", "成交量"},
    "amount": {"amount", "成交额", "turnover"},
}
_TZ = _dt.timezone(_dt.timedelta(hours=8))  # Asia/Shanghai


@dataclass
class Bar:
    date: str
    open: float
    high: float
    low: float
    close: float
    volume: float
    amount: float | None = None


# ---------- 基础 ----------

def die(msg: str, code: int = 2) -> None:
    print(f"错误: {msg}", file=sys.stderr)
    sys.exit(code)


def warn(msg: str) -> None:
    print(f"提示: {msg}", file=sys.stderr)


def ms_to_date(ms) -> str | None:
    """毫秒时间戳 → 'YYYY-MM-DD'（Asia/Shanghai）。"""
    if ms in (None, ""):
        return None
    return _dt.datetime.fromtimestamp(float(ms) / 1000, _TZ).date().isoformat()


def date_to_ms(d: str) -> int:
    y, m, dd = (int(x) for x in d.replace("/", "-").split("-")[:3])
    return int(_dt.datetime(y, m, dd, tzinfo=_TZ).timestamp() * 1000)


def norm_date(v) -> str | None:
    """'20261207' / '2026-12-07' / '2026/12/7' / 毫秒戳 → 'YYYY-MM-DD'。"""
    if v in (None, ""):
        return None
    if isinstance(v, (int, float)) and v > 1e11:
        return ms_to_date(v)
    s = str(v).strip().split(" ")[0].replace("/", "-")
    if len(s) == 8 and s.isdigit():
        return f"{s[:4]}-{s[4:6]}-{s[6:]}"
    if s.isdigit() and len(s) >= 12:
        return ms_to_date(int(s))
    parts = s.split("-")
    if len(parts) == 3:
        return f"{int(parts[0]):04d}-{int(parts[1]):02d}-{int(parts[2]):02d}"
    return s


def num(value) -> float | None:
    """宽松转数字：None / 空 / '-' / 'nan' → None；'12%' → 0.12；'1,234' → 1234。"""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return None if isinstance(value, float) and math.isnan(value) else float(value)
    s = str(value).strip().replace(",", "")
    if s in ("", "-", "--", "—", "nan", "None", "null", "NaN"):
        return None
    try:
        return float(s[:-1]) / 100 if s.endswith("%") else float(s)
    except ValueError:
        return None


def pct_field(v) -> float | None:
    """fuyao 的 *_pct 字段（百分数）→ 小数。"""
    v = num(v)
    return None if v is None else v / 100


# ---------- JSON ----------

def read_json(path: str | Path):
    with open(path, encoding="utf-8-sig") as f:
        return json.load(f)


def unwrap(obj):
    """剥掉 REST 信封，返回 data 部分；业务错误直接报错（不把错误响应当数据用）。"""
    if isinstance(obj, dict) and "code" in obj and ("data" in obj or "message" in obj):
        if obj.get("code") not in (0, "0", None):
            die(f"数据文件是一条错误响应：code={obj.get('code')} {obj.get('message')}")
        obj = obj.get("data")
    return obj


def load_data(path: str | Path):
    return unwrap(read_json(path))


def items_of(obj) -> list:
    """取业务记录列表：{item: [...]} / [...] / 其它 → []。"""
    obj = unwrap(obj)
    if isinstance(obj, list):
        return obj
    if isinstance(obj, dict):
        it = obj.get("item")
        if isinstance(it, list):
            return it
        for k in ("items", "list", "rows", "stock_items"):
            if isinstance(obj.get(k), list):
                return obj[k]
    return []


def dump_json(obj) -> None:
    json.dump(round_floats(obj), sys.stdout, ensure_ascii=False, indent=2)
    sys.stdout.write("\n")


def write_json(path: str | Path, obj) -> None:
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    with open(p, "w", encoding="utf-8") as f:
        json.dump(round_floats(obj), f, ensure_ascii=False, indent=1)


def round_floats(obj, digits: int = 4):
    if isinstance(obj, float):
        if math.isnan(obj) or math.isinf(obj):
            return None
        return round(obj, digits) if abs(obj) < 1e6 else round(obj, 2)
    if isinstance(obj, dict):
        return {k: round_floats(v, digits) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [round_floats(v, digits) for v in obj]
    return obj


# ---------- 行情 ----------

def _normalize_header(name: str) -> str | None:
    key = name.strip().lower()
    for canonical, aliases in COLUMN_ALIASES.items():
        if key in aliases:
            return canonical
    return None


def _bars_from_rows(rows: list[dict], where: str) -> list[Bar]:
    bars = []
    for r in rows:
        close = num(r.get("close_price", r.get("close", r.get("last_price"))))
        if close is None or close <= 0:
            continue  # 停牌/缺价
        d = norm_date(r.get("date_ms") if r.get("date_ms") is not None else r.get("date", r.get("day")))
        if not d:
            continue
        bars.append(Bar(
            date=d,
            open=num(r.get("open_price", r.get("open"))) or close,
            high=num(r.get("high_price", r.get("high"))) or close,
            low=num(r.get("low_price", r.get("low"))) or close,
            close=close,
            volume=num(r.get("volume")) or 0.0,
            amount=num(r.get("turnover", r.get("amount"))),
        ))
    bars.sort(key=lambda b: b.date)
    # 同一天重复只留最后一条
    dedup: dict[str, Bar] = {b.date: b for b in bars}
    return list(dedup.values())


def load_bars(path: str | Path, code: str | None = None) -> list[Bar]:
    """读取日线，返回按日期升序的 Bar 列表。

    支持：CSV；fuyao 历史 K 线 JSON（单标的）；fuyao 批量 K 线 JSON（用 code 或 '文件#代码' 指定标的）。
    """
    p = str(path)
    if "#" in p and not Path(p).exists():
        p, code = p.rsplit("#", 1)
    if not Path(p).exists():
        die(f"找不到行情文件 {p}")
    if p.lower().endswith(".csv"):
        with open(p, newline="", encoding="utf-8-sig") as f:
            reader = csv.DictReader(f)
            mapping = {h: _normalize_header(h) for h in reader.fieldnames or []}
            missing = {"date", "close"} - set(mapping.values())
            if missing:
                die(f"{p}: 缺少必需列 {sorted(missing)}，现有列 {reader.fieldnames}")
            rows = [{mapping[k]: v for k, v in row.items() if mapping.get(k)} for row in reader]
        bars = _bars_from_rows(rows, p)
    else:
        data = load_data(p)
        rows = items_of(data)
        if rows and isinstance(rows[0], dict) and "item" in rows[0] and "thscode" in rows[0]:  # 批量接口
            groups = {g["thscode"]: g.get("item") or [] for g in rows}
            if code is None:
                if len(groups) != 1:
                    die(f"{p} 是批量 K 线文件，含 {len(groups)} 个标的，请用 '文件#代码' 指定：{', '.join(list(groups)[:8])}")
                code = next(iter(groups))
            if code not in groups:
                die(f"{p} 里没有 {code}，现有 {', '.join(list(groups)[:8])}")
            rows = groups[code]
        bars = _bars_from_rows(rows, p)
    if not bars:
        die(f"{p}: 没有有效行情数据")
    return bars


def try_load_bars(path: str | Path | None, min_len: int = 1) -> list[Bar] | None:
    """文件不存在或数据太少时返回 None（用于可选输入）。"""
    if not path or not Path(str(path).split("#")[0]).exists():
        return None
    try:
        bars = load_bars(path)
    except SystemExit:
        return None
    return bars if len(bars) >= min_len else None


def load_names(path: str | Path | None) -> dict[str, str]:
    """代码 → 名称：支持 {code: name}、目录接口 {item: [{thscode, name}]}。"""
    if not path or not Path(path).exists():
        return {}
    data = load_data(path)
    if isinstance(data, dict) and "item" not in data:
        return {str(k): str(v) for k, v in data.items() if isinstance(v, str)}
    return {r["thscode"]: r.get("name") or r["thscode"] for r in items_of(data) if isinstance(r, dict) and r.get("thscode")}


def load_bar_dir(directory: str | Path, min_len: int = 30) -> dict[str, tuple[str, list[Bar]]]:
    """读取一个目录下的全部日线文件（*.json / *.csv），返回 {代码: (名称, bars)}。

    一个文件一个标的（文件名 = 代码）；批量接口的原始返回（一个文件含多个标的）也可以直接放进来，会自动拆开。
    名称来自同目录的 _catalog.json / _names.json；没有就用代码。
    """
    d = Path(directory)
    if not d.is_dir():
        return {}
    names: dict[str, str] = {}
    for meta in ("_catalog.json", "_names.json"):
        if (d / meta).exists():
            raw = load_data(d / meta)
            if isinstance(raw, dict) and "item" not in raw:   # {代码: 名称} 或 {代码: {name, style}}
                names.update({k: (v.get("name") if isinstance(v, dict) else v) for k, v in raw.items() if v})
            else:
                names.update(load_names(d / meta))
    out: dict[str, tuple[str, list[Bar]]] = {}

    def put(code: str, bars: list[Bar]) -> None:
        if len(bars) >= min_len:
            out[code] = (names.get(code) or code, bars)

    for f in sorted(d.iterdir()):
        if f.name.startswith("_") or f.suffix.lower() not in (".json", ".csv"):
            continue
        if f.suffix.lower() == ".json":
            try:
                rows = items_of(load_data(f))
            except (ValueError, SystemExit):
                continue
            if rows and isinstance(rows[0], dict) and "item" in rows[0] and "thscode" in rows[0]:  # 批量返回
                for g in rows:
                    put(g["thscode"], _bars_from_rows(g.get("item") or [], str(f)))
                continue
            put(f.stem, _bars_from_rows(rows, str(f)))
        else:
            bars = try_load_bars(f, min_len)
            if bars:
                put(f.stem, bars)
    return out


def pair(s: str) -> tuple[str, str]:
    """命令行里的 '名称=路径'。"""
    if "=" not in s:
        raise ValueError(f"需要 名称=路径 形式：{s}")
    k, v = s.split("=", 1)
    return k.strip(), v.strip()


# ---------- 统计 ----------

def sma(values: list[float], n: int) -> list[float | None]:
    out: list[float | None] = [None] * len(values)
    if n <= 0:
        return out
    running = 0.0
    for i, v in enumerate(values):
        running += v
        if i >= n:
            running -= values[i - n]
        if i >= n - 1:
            out[i] = running / n
    return out


def pct_change(a: float | None, b: float | None) -> float | None:
    """(b / a - 1)，任一缺失返回 None。"""
    if a is None or b is None or a == 0:
        return None
    return b / a - 1


def ret_n(closes: list[float], n: int) -> float | None:
    if len(closes) <= n:
        return None
    return pct_change(closes[-n - 1], closes[-1])


def max_drawdown(closes: list[float]) -> float | None:
    if not closes:
        return None
    peak, mdd = closes[0], 0.0
    for c in closes:
        peak = max(peak, c)
        mdd = min(mdd, c / peak - 1)
    return mdd


def ann_volatility(closes: list[float], n: int = 60) -> float | None:
    if len(closes) <= n:
        return None
    window = closes[-n - 1:]
    rets = [math.log(window[i] / window[i - 1]) for i in range(1, len(window))]
    return statistics.stdev(rets) * math.sqrt(244)


def atr(bars: list[Bar], n: int = 14) -> float | None:
    if len(bars) <= n:
        return None
    trs = []
    for i in range(len(bars) - n, len(bars)):
        b, prev = bars[i], bars[i - 1].close
        trs.append(max(b.high - b.low, abs(b.high - prev), abs(b.low - prev)))
    return sum(trs) / n


def median(values) -> float | None:
    vals = [v for v in values if v is not None]
    return statistics.median(vals) if vals else None


def mean(values) -> float | None:
    vals = [v for v in values if v is not None]
    return sum(vals) / len(vals) if vals else None


def align(a: list[Bar], b: list[Bar]) -> tuple[list[Bar], list[Bar]]:
    """按日期取交集对齐两条序列。"""
    bm = {x.date: x for x in b}
    pairs = [(x, bm[x.date]) for x in a if x.date in bm]
    return [p[0] for p in pairs], [p[1] for p in pairs]


def scale(v: float | None, lo: float, hi: float) -> float | None:
    """线性映射到 0~100：v<=lo → 0，v>=hi → 100（lo>hi 时方向相反）。"""
    if v is None:
        return None
    if lo == hi:
        return 50.0
    x = (v - lo) / (hi - lo)
    return 100.0 * max(0.0, min(1.0, x))


# ---------- 代码与板块 ----------

def split_code(code: str) -> tuple[str, str]:
    """'600519.SH' / 'sh600519' / '600519' → ('600519', 'SH'|'SZ'|'BJ'|'')。"""
    c = (code or "").strip().upper()
    if "." in c:
        t, ex = c.split(".", 1)
        return t, ex
    if c[:2] in ("SH", "SZ", "BJ") and c[2:].isdigit():
        return c[2:], c[:2]
    if c.isdigit() and len(c) == 6:
        ex = "SH" if c[0] in "65" or c.startswith("9") and not c.startswith("92") else "BJ" if c[0] in "48" or c.startswith("92") else "SZ"
        return c, ex
    return c, ""


def board_of(code: str, name: str = "") -> dict:
    """板块与涨跌幅限制。主板风险警示股自 2026-07-06 起由 5% 调整为 10%（沪深交易所《交易规则（2026 年修订）》）。"""
    t, ex = split_code(code)
    st = "ST" in (name or "").upper()
    if ex == "BJ" or t[:1] in ("4", "8") or t.startswith("92"):
        return {"board": "bse", "label": "北交所", "limit": 0.30, "st": st}
    if t.startswith(("300", "301")):
        return {"board": "gem", "label": "创业板", "limit": 0.20, "st": st}
    if t.startswith(("688", "689")):
        return {"board": "star", "label": "科创板", "limit": 0.20, "st": st}
    return {"board": "main", "label": "沪深主板" + ("（风险警示）" if st else ""), "limit": 0.10, "st": st}


# ---------- 输出 ----------

def fmt_pct(v: float | None, digits: int = 1, signed: bool = True) -> str:
    if v is None:
        return "—"
    return f"{v * 100:+.{digits}f}%" if signed else f"{v * 100:.{digits}f}%"


def fmt_num(v: float | None, digits: int = 2) -> str:
    return "—" if v is None else f"{v:,.{digits}f}"


def fmt_yi(v: float | None, digits: int = 0) -> str:
    """元 → 亿元。"""
    return "—" if v is None else f"{v / 1e8:,.{digits}f} 亿"


def load_series(path: str | Path, column: str) -> list[tuple[str, float]]:
    """读取 date + 任意数值列（如 pe_ttm、pb），返回 [(date, value)] 升序，跳过空值。"""
    with open(path, newline="", encoding="utf-8-sig") as f:
        reader = csv.DictReader(f)
        fields = reader.fieldnames or []
        date_col = next((h for h in fields if _normalize_header(h) == "date"), None)
        if not date_col or column not in fields:
            die(f"{path}: 需要日期列和 {column} 列，现有列 {fields}")
        out = [(norm_date(row[date_col]), v) for row in reader if (v := num(row.get(column))) is not None]
    out.sort()
    return out
