#!/usr/bin/env python3
"""
jugaad_fetch.py — tiny JSON CLI used by server.mjs (MarketViewer).

Fetches REAL Indian market data through the public-domain `jugaad-data` library
(pip install jugaad-data — no API key, no account):

  stock  SYM  FROM TO        NSE equity daily bars (official historical API, EQ series)
  index  NAME FROM TO        NSE index daily bars (niftyindices.com, full history to 1999)
  nav    CODE AMC FROM TO    AMFI mutual-fund NAV bars (AMFI caps requests at 90 days,
                             so long ranges are chunked on a fixed 90-day grid and
                             downloaded 4-way in parallel; the grid keeps jugaad-data's
                             own disk cache keys stable)
  schemes FROM TO            AMFI scheme index for symbol search (all AMCs, code/name/
                             plan/option/AMC/latest NAV)
  amcmap                     Probe AMFI AMC codes -> {"<amc name>": <code>}

Output is a single JSON object on stdout: {"ok":true,...} or {"ok":false,"error":"..."}.
Exit code 0 on success, 1 on failure. Nothing else is ever printed to stdout
(warnings go to stderr). Dates are YYYY-MM-DD. Bar timestamps are epoch seconds
at 09:15 IST — the same market-open convention Yahoo uses for daily bars.
"""
import json
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone

IST = timezone(timedelta(hours=5, minutes=30))


def fail(msg):
    print(json.dumps({"ok": False, "error": str(msg)}))
    sys.exit(1)


def pdate(s):
    return datetime.strptime(s, "%Y-%m-%d").date()


def t915(d):
    """Trading date -> epoch seconds at 09:15 IST (Yahoo daily-bar convention)."""
    return int(datetime(d.year, d.month, d.day, 9, 15, tzinfo=IST).timestamp())


def fnum(v):
    if v is None or v == "":
        return None
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def finish(bars, label):
    if not bars:
        fail("no rows for " + label)
    bars.sort(key=lambda b: b["t"])
    print(json.dumps({"ok": True, "bars": bars}, separators=(",", ":")))


# ------------------------------------------------------------------ stock ----
def cmd_stock(sym, frm, to):
    """Official NSE equity daily bars. Filters to the EQ series (the endpoint also
    returns block-deal series like BL) and to the requested window."""
    from jugaad_data.nse import stock_raw

    rows = stock_raw(symbol=sym, from_date=frm, to_date=to, series="EQ")
    by_t = {}
    for r in rows or []:
        if (r.get("CH_SERIES") or "").strip() != "EQ":
            continue
        try:
            d = datetime.strptime(r["mTIMESTAMP"], "%d-%b-%Y").date()
        except (KeyError, ValueError):
            continue
        if not (frm <= d <= to):
            continue
        c = fnum(r.get("CH_CLOSING_PRICE"))
        if c is None:
            continue
        o, h, l = fnum(r.get("CH_OPENING_PRICE")), fnum(r.get("CH_TRADE_HIGH_PRICE")), fnum(r.get("CH_TRADE_LOW_PRICE"))
        bar = {
            "t": t915(d),
            "o": c if o is None else o,
            "h": c if h is None else h,
            "l": c if l is None else l,
            "c": c,
            "v": int(fnum(r.get("CH_TOT_TRADED_QTY")) or 0),
        }
        vw, dl = fnum(r.get("VWAP")), fnum(r.get("COP_DELIV_PERC"))
        if vw is not None:
            bar["vwap"] = vw
        if dl is not None:
            bar["del"] = dl
        by_t.setdefault(bar["t"], bar)   # first row wins (EQ is unique per date)
    return list(by_t.values())


# ------------------------------------------------------------------ index ----
def cmd_index(name, frm, to):
    """niftyindices.com daily index bars (no volume is published -> v = 0)."""
    from jugaad_data.nse import index_raw

    rows = index_raw(name, frm, to)
    by_t = {}
    for r in rows or []:
        try:
            d = datetime.strptime((r.get("HistoricalDate") or "").strip(), "%d %b %Y").date()
        except (KeyError, ValueError):
            continue
        if not (frm <= d <= to):
            continue
        c = fnum(r.get("CLOSE"))
        if c is None:
            continue
        o, h, l = fnum(r.get("OPEN")), fnum(r.get("HIGH")), fnum(r.get("LOW"))
        by_t.setdefault(t915(d), {
            "t": t915(d),
            "o": c if o is None else o,
            "h": c if h is None else h,
            "l": c if l is None else l,
            "c": c,
            "v": 0,
        })
    return list(by_t.values())


# -------------------------------------------------------------------- nav ----
def anchors90(frm, to):
    """Fixed 90-day windows covering [frm, to] (grid anchored at 2000-01-01 so
    repeated calls reuse the same windows -> stable jugaad-data cache keys).
    AMFI's new portal rejects requests longer than ~90 days with an HTML error."""
    epoch = date(2000, 1, 1)
    start = epoch + timedelta(days=((frm - epoch).days // 90) * 90)
    end = epoch + timedelta(days=((to - epoch).days // 90) * 90)
    out, a = [], start
    while a <= end:
        out.append((a, a + timedelta(days=89)))
        a += timedelta(days=90)
    return out


def cmd_nav(code, amc, frm, to):
    """AMFI NAV history for one scheme code, via its AMC code (AMFI only filters
    by AMC, never by scheme). OHLC are all the NAV: a NAV is a single daily value."""
    from jugaad_data.amfi import AMFI

    wins = anchors90(frm, to)

    def fetch(w):
        try:
            return AMFI().nav_history_raw(w[0], w[1], mf=str(amc))
        except Exception:
            return []   # one bad window must not sink the rest

    with ThreadPoolExecutor(max_workers=4) as ex:
        parts = list(ex.map(fetch, wins))
    by_t = {}
    for rows in parts:
        for r in rows or []:
            if str(r.get("scheme_code") or "").strip() != str(code):
                continue
            try:
                d = datetime.strptime(r["date"], "%d-%b-%Y").date()
            except (KeyError, ValueError):
                continue
            if not (frm <= d <= to):
                continue
            nav = fnum(r.get("nav"))
            if nav is None:
                continue
            by_t[t915(d)] = {"t": t915(d), "o": nav, "h": nav, "l": nav, "c": nav, "v": 0}
    return list(by_t.values())


# --------------------------------------------------------------- schemes ----
def cmd_schemes(frm, to):
    """All AMCs' NAV rows for a short window -> the scheme index used by symbol
    search and MF quotes (one row per scheme code per date)."""
    from jugaad_data.amfi import AMFI

    rows = AMFI().nav_history_raw(frm, to, mf="")
    out = []
    for r in rows or []:
        code = str(r.get("scheme_code") or "").strip()
        nav = fnum(r.get("nav"))
        if not code or nav is None:
            continue
        try:
            d = datetime.strptime(r["date"], "%d-%b-%Y").date()
        except (KeyError, ValueError):
            continue
        out.append({
            "code": code,
            "name": (r.get("scheme_name") or "").strip(),
            "plan": (r.get("plan") or "").strip(),
            "option": (r.get("option") or "").strip(),
            "amc": (r.get("amc") or "").strip(),
            "nav": nav,
            "date": d.isoformat(),
        })
    return out


# ---------------------------------------------------------------- amcmap -----
def cmd_amcmap():
    """Probe AMFI's AMC codes (the NAV report only filters by numeric code, so we
    build name -> code once and cache it. Invalid codes return an HTML error page
    whose parsed 'amc' field is markup like <center> — those are skipped.)"""
    from jugaad_data.amfi import AMFI

    frm, to = date.today() - timedelta(days=7), date.today()
    m = {}
    for code in range(1, 251):
        try:
            rows = AMFI().nav_history_raw(frm, to, mf=str(code))
        except Exception:
            rows = []
        for r in rows or []:
            name = (r.get("amc") or "").strip()
            if name and "<" not in name and ";" not in name:
                m[name] = code
                break
        time.sleep(0.03)
    return m


def main(argv):
    if len(argv) < 2:
        fail("usage: jugaad_fetch.py <stock|index|nav|schemes|amcmap> ...")
    cmd = argv[1]
    try:
        if cmd == "stock":
            if len(argv) != 5:
                fail("stock needs: SYM FROM TO")
            bars = cmd_stock(argv[2].upper(), pdate(argv[3]), pdate(argv[4]))
            finish(bars, f"stock {argv[2]}")
        elif cmd == "index":
            if len(argv) != 5:
                fail("index needs: NAME FROM TO")
            bars = cmd_index(argv[2], pdate(argv[3]), pdate(argv[4]))
            finish(bars, f"index {argv[2]}")
        elif cmd == "nav":
            if len(argv) != 6:
                fail("nav needs: CODE AMC FROM TO")
            bars = cmd_nav(argv[2], argv[3], pdate(argv[4]), pdate(argv[5]))
            finish(bars, f"nav {argv[2]}")
        elif cmd == "schemes":
            if len(argv) != 4:
                fail("schemes needs: FROM TO")
            rows = cmd_schemes(pdate(argv[2]), pdate(argv[3]))
            if not rows:
                fail("no AMFI scheme rows")
            print(json.dumps({"ok": True, "rows": rows}, separators=(",", ":")))
        elif cmd == "amcmap":
            m = cmd_amcmap()
            if not m:
                fail("AMC probe found no codes")
            print(json.dumps({"ok": True, "map": m}, separators=(",", ":")))
        else:
            fail("unknown command: " + cmd)
    except SystemExit:
        raise
    except Exception as e:   # noqa: BLE001 — any failure must be a JSON error
        fail(f"{type(e).__name__}: {e}")


if __name__ == "__main__":
    main(sys.argv)
