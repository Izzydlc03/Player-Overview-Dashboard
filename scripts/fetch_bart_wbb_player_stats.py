#!/usr/bin/env python3
"""Download Bart Torvik WBB player advanced stats for a season and write
data/bart_<ending_year>_player_stats.csv in the dashboard's named-column format.

    python3 scripts/fetch_bart_wbb_player_stats.py 2026-27
    python3 scripts/fetch_bart_wbb_player_stats.py 2026-27 --source saved.json   # offline

Source: https://barttorvik.com/ncaaw/getadvstats.php?year=<ending_year>, a public
JSON list with one unlabeled 78-value array per player. Each index used below was
verified against the named 2025-26 file (opponents/overall_data/wbb_d1_processed_players.csv)
by Bart player id over 4,676 players: counting stats match exactly, and every rating
column correlates at r >= 0.9997 with its named value (vs <= 0.94 for any other index;
the small differences are Bart re-running his model after the file was saved).
Jersey (num) matched the official rosters for 53 of 53 players checked.
Columns that could not be verified are left out rather than guessed.

Rate columns (orb_pct, drb_pct, ast_pct, to_pct, blk_pct, stl_pct) are written in
percent units and flagged rate_scale=percent, because the 2025-26 file mixed
fraction and percent values. Shares and FG% are fractions, as in the 2025-26 file.
"""
import argparse
import csv
import json
import os
import sys
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, "data")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from import_bart_wbb_player_stats import bart_year, validate_csv  # noqa: E402

ROW_LEN = 78
# Bart role -> the position labels used in the 2025-26 file (identical counts in 2025-26).
ROLE_TO_POS = {"Wing G": "G/F", "Combo G": "G", "Scoring PG": "G", "Pure PG": "G",
               "PF/C": "F/C", "Stretch 4": "F/C", "Wing F": "F", "C": "C"}

COLUMNS = ["id", "name", "team", "conf", "confName", "num", "pos", "role", "cls", "heightIn",
           "gp", "mpg", "ppg", "rpg", "apg", "spg", "bpg",
           "fg", "tp", "ft", "ts", "efg", "usg", "ast_tov",
           "bpm", "porpag", "adjoe", "ortg", "drtg", "adrtg", "dporpag",
           "orb_pct", "drb_pct", "ast_pct", "to_pct", "blk_pct", "stl_pct", "rate_scale",
           "ft_rate", "three_pa_per_100",
           "ftm", "fta", "twopm", "twopa", "twop_pct", "tpm", "tpa",
           "rimmade", "rimatt", "rim_pct", "midmade", "midatt", "mid_pct",
           "rim_attempted", "mid_attempted", "three_attempted", "total_attempted",
           "rim_pct_of_total_attempts", "mid_pct_of_total_attempts", "three_pct_of_total_attempts",
           "pct_rim_made_assisted", "pct_mid_made_assisted", "pct_three_made_assisted",
           "has_season_row", "source_year"]


def num(v):
    return None if v is None or isinstance(v, bool) or not isinstance(v, (int, float)) else float(v)


def div(a, b):
    return a / b if a is not None and b else None


def scale(v, s):
    return None if v is None else v * s


def height_in(h):
    try:
        ft, inch = str(h).split("-")
        return int(ft) * 12 + int(inch)
    except (ValueError, AttributeError):
        return None


def convert(r):
    if len(r) != ROW_LEN:
        raise ValueError(f"expected {ROW_LEN} values per player, got {len(r)} (Bart changed the format?)")
    n = {i: num(r[i]) for i in range(ROW_LEN)}
    rimatt, midatt, tpa = n[37], n[39], n[20]
    total = (rimatt or 0) + (midatt or 0) + (tpa or 0) if None not in (rimatt, midatt, tpa) else None
    fga = (n[17] or 0) + (n[20] or 0)
    cls = str(r[25] or "").upper()
    return {
        "id": r[32], "name": r[0], "team": r[1], "conf": r[2], "confName": r[2], "num": r[27],
        "pos": ROLE_TO_POS.get(r[64], ""), "role": r[64] or "", "cls": "" if cls in ("--", "NONE") else cls,
        "heightIn": height_in(r[26]),
        "gp": n[3], "mpg": n[54], "ppg": n[63], "rpg": n[59], "apg": n[60], "spg": n[61], "bpg": n[62],
        "fg": div((n[16] or 0) + (n[19] or 0), fga), "tp": n[21], "ft": n[15],
        "ts": scale(n[8], 0.01), "efg": scale(n[7], 0.01), "usg": scale(n[6], 0.01), "ast_tov": n[35],
        "bpm": n[50], "porpag": n[28], "adjoe": n[29], "ortg": n[5], "drtg": n[46], "adrtg": n[47], "dporpag": n[48],
        "orb_pct": n[9], "drb_pct": n[10], "ast_pct": n[11], "to_pct": n[12], "blk_pct": n[22], "stl_pct": n[23],
        "rate_scale": "percent",
        "ft_rate": n[24], "three_pa_per_100": n[65],
        "ftm": n[13], "fta": n[14], "twopm": n[16], "twopa": n[17], "twop_pct": n[18], "tpm": n[19], "tpa": n[20],
        "rimmade": n[36], "rimatt": rimatt, "rim_pct": n[40], "midmade": n[38], "midatt": midatt, "mid_pct": n[41],
        "rim_attempted": rimatt, "mid_attempted": midatt, "three_attempted": tpa, "total_attempted": total,
        "rim_pct_of_total_attempts": div(rimatt, total), "mid_pct_of_total_attempts": div(midatt, total),
        "three_pct_of_total_attempts": div(tpa, total),
        "pct_rim_made_assisted": scale(n[68], 0.01), "pct_mid_made_assisted": scale(n[69], 0.01),
        "pct_three_made_assisted": scale(n[71], 0.01),
        "has_season_row": True, "source_year": r[31],
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("season", help="e.g. 2026-27 (or the ending year, 2027)")
    ap.add_argument("--source", help="read a saved getadvstats JSON instead of downloading")
    ap.add_argument("--out-dir", default=DATA_DIR)
    args = ap.parse_args()

    year = bart_year(args.season)
    if args.source:
        with open(os.path.expanduser(args.source), encoding="utf-8") as fh:
            rows = json.load(fh)
        label = args.source
    else:
        url = f"https://barttorvik.com/ncaaw/getadvstats.php?year={year}"
        req = urllib.request.Request(url, headers={"User-Agent": "Player-Overview-Dashboard/1.0"})
        with urllib.request.urlopen(req, timeout=60) as resp:
            rows = json.loads(resp.read().decode("utf-8"))
        label = url
    if not isinstance(rows, list) or not rows:
        raise ValueError("source returned no players")

    out = [convert(r) for r in rows]
    years = {o["source_year"] for o in out}
    if years != {year}:
        raise ValueError(f"source rows are for season year(s) {sorted(years)}, expected {year}")
    ids = [o["id"] for o in out]
    if len(ids) != len(set(ids)):
        raise ValueError("duplicate Bart player ids in source")

    os.makedirs(args.out_dir, exist_ok=True)
    out_path = os.path.join(args.out_dir, f"bart_{year}_player_stats.csv")
    tmp = out_path + ".tmp"
    with open(tmp, "w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=COLUMNS)
        w.writeheader()
        for o in out:
            w.writerow({k: ("" if v is None else round(v, 6) if isinstance(v, float) else v) for k, v in o.items()})
    n = validate_csv(tmp)  # same checks as import_bart_wbb_player_stats.py
    os.replace(tmp, out_path)
    print(f"wrote {out_path} ({n} players) from {label}")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        sys.exit(1)
