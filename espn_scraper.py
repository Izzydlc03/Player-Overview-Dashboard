#!/usr/bin/env python3
"""
Scrape Big West women's basketball games from ESPN and emit the same four
linked CSVs that bigwest_scraper.py / run_season.py produce from SIDEARM
Sports, so build_data.py and the dashboard need no changes.

One source for every team: no per-school site, no per-site HTML templates.

ESPN has no official public API. This uses the same unauthenticated JSON the
espn.com pages load (site.api.espn.com), so no key or login is needed. It is
unofficial and can change without notice, so every response is cached in
cache/espn/ (git-ignored) and requests are throttled.

Usage:
    python3 espn_scraper.py 2026-27                     # all 12 Big West teams
    python3 espn_scraper.py 2026-27 --teams ucsd,ucsb   # subset
    python3 espn_scraper.py 2026-27 --out-dir /tmp/x    # write elsewhere
    python3 espn_scraper.py 2026-27 --refresh           # ignore cached schedules

Then rebuild the dashboard data:   python3 build_data.py 2026-27

Output (in <season>/ unless --out-dir):
    csv1_game_index.csv         one row per completed game
    csv2_boxscore_players.csv   player lines + a TEAM row (team rebounds/turnovers)
    csv3_playbyplay.csv         play-by-play; ESPN also gives shot x/y, kept in x,y
    csv4_play_analysis.csv      per-team quarter splits and team-stat extras

Where each csv4 column comes from:
    official ESPN team stats   pts_in_paint, fast_break_pts, pts_off_turnovers,
                               technical_fouls, lead_changes
    counted from play-by-play  q1..q4/ot FG/3P/FT splits, totals, scores_tied,
                               second_chance_pts (points on the possession after
                               an offensive rebound - ESPN does not publish it)
    counted from the box score bench_pts (points by non-starters)
"""
import argparse
import csv
import hashlib
import json
import os
import re
import sys
import time
import unicodedata
from datetime import datetime, timedelta

import requests

ROOT = os.path.dirname(os.path.abspath(__file__))
CACHE_DIR = os.path.join(ROOT, "cache", "espn")
BASE = "https://site.api.espn.com/apis/site/v2/sports/basketball/womens-college-basketball"
HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; wbb-dashboard-research/1.0)"}
REQUEST_DELAY_SECONDS = 0.4
MAX_RETRIES = 4
REQUEST_TIMEOUT = 30

# key -> (ESPN team id, name as it appears in build_data.TEAM_META / existing CSVs)
TEAMS = {
    "ucsd":       ("28",   "UC San Diego"),
    "ucirvine":   ("300",  "UC Irvine"),
    "calpoly":    ("13",   "Cal Poly"),
    "csub":       ("2934", "CSU Bakersfield"),
    "csuf":       ("2239", "Cal St. Fullerton"),
    "csun":       ("2463", "CSUN"),
    "csulb":      ("299",  "Long Beach St."),
    "ucr":        ("27",   "UC Riverside"),
    "ucsb":       ("2540", "UC Santa Barbara"),
    "cbu":        ("2856", "California Baptist"),
    "sacstate":   ("16",   "Sacramento St."),
    "utahvalley": ("3084", "Utah Valley"),
}
ESPN_ID_TO_NAME = {espn_id: name for espn_id, name in TEAMS.values()}

CSV1_HEADER = ["game_id", "date", "home_team", "away_team", "home_score", "away_score", "winner",
               "site_location", "home_away_neutral", "is_conference_game", "season", "source_url"]
CSV2_HEADER = ["game_id", "team", "jersey", "player", "started", "min", "fg_m", "fg_a", "fg_pct",
               "3p_m", "3p_a", "3p_pct", "ft_m", "ft_a", "ft_pct", "oreb", "dreb", "reb", "pf",
               "ast", "to", "blk", "stl", "pts"]
CSV3_HEADER = ["game_id", "period", "time_remaining", "team", "player", "play", "away_score",
               "home_score", "x", "y"]
CSV4_HEADER = ["game_id", "team",
               "q1_fg", "q1_3p", "q1_ft", "q2_fg", "q2_3p", "q2_ft", "q3_fg", "q3_3p", "q3_ft",
               "q4_fg", "q4_3p", "q4_ft", "ot1_fg", "ot1_3p", "ot1_ft",
               "total_fg", "total_3p", "total_ft", "technical_fouls", "second_chance_pts",
               "scores_tied", "pts_in_paint", "fast_break_pts", "lead_changes",
               "pts_off_turnovers", "bench_pts"]

NAME_SUFFIXES = {"jr", "jr.", "sr", "sr.", "ii", "iii", "iv", "v"}
TURNOVER_WORDS = ("turnover", "steal")


# --------------------------------------------------------------------------- fetch

def slugify(name):
    name = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode("ascii")
    name = re.sub(r"[^\w\s-]", "", name.lower()).strip()
    return re.sub(r"[\s-]+", "_", name)


def _cache_file(url):
    os.makedirs(CACHE_DIR, exist_ok=True)
    tail = re.sub(r"[^a-zA-Z0-9]+", "_", url.split("womens-college-basketball/")[-1])[-60:]
    return os.path.join(CACHE_DIR, f"{hashlib.sha256(url.encode()).hexdigest()[:12]}_{tail}.json")


def get_json(url, use_cache=True):
    path = _cache_file(url)
    if use_cache and os.path.exists(path):
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    last = None
    for attempt in range(MAX_RETRIES):
        try:
            resp = requests.get(url, headers=HEADERS, timeout=REQUEST_TIMEOUT)
            if resp.status_code == 200:
                data = resp.json()
                with open(path, "w", encoding="utf-8") as fh:
                    json.dump(data, fh)
                time.sleep(REQUEST_DELAY_SECONDS)
                return data
            last = RuntimeError(f"HTTP {resp.status_code} for {url}")
        except (requests.RequestException, ValueError) as exc:
            last = exc
        time.sleep(REQUEST_DELAY_SECONDS * (attempt + 1))
    raise RuntimeError(f"Failed to fetch {url}: {last}")


def espn_year(season):
    """'2026-27' -> 2027 (ESPN names a season by the year it ends)."""
    start = int(season.split("-")[0])
    return start + 1


# --------------------------------------------------------------------------- names

def _alias_key(name):
    name = unicodedata.normalize("NFKD", name or "").encode("ascii", "ignore").decode().lower()
    name = re.sub(r"\bst\b\.?", "state", name)
    name = re.sub(r"\bariz\b\.?", "arizona", name)
    name = re.sub(r"\bint'?l\b\.?", "international", name)
    return re.sub(r"[^a-z0-9]+", " ", name).strip()


def load_known_names():
    """Opponent names exactly as earlier SIDEARM scrapes spelled them, so ESPN games
    land on the same opponent labels (e.g. ESPN 'San Diego State' -> 'San Diego St.')."""
    known = {}
    for entry in sorted(os.listdir(ROOT)):
        path = os.path.join(ROOT, entry, "csv1_game_index.csv")
        if not os.path.exists(path):
            continue
        with open(path, newline="", encoding="utf-8") as fh:
            for row in csv.DictReader(fh):
                for col in ("home_team", "away_team"):
                    known.setdefault(_alias_key(row[col]), row[col])
    return known


class Namer:
    def __init__(self):
        self.known = load_known_names()
        self.unmatched = set()

    def __call__(self, team):
        if team["id"] in ESPN_ID_TO_NAME:
            return ESPN_ID_TO_NAME[team["id"]]
        location = team.get("location") or team.get("displayName")
        hit = self.known.get(_alias_key(location))
        if hit:
            return hit
        self.unmatched.add(location)
        return location


def last_first(display_name):
    """'Erin Condron' -> 'Condron, Erin' (the format the SIDEARM CSVs use)."""
    parts = (display_name or "").replace(",", " ").split()
    if len(parts) < 2:
        return display_name or ""
    cut = 2 if parts[-1].lower() in NAME_SUFFIXES and len(parts) > 2 else 1
    return f"{' '.join(parts[-cut:])}, {' '.join(parts[:-cut])}"


# --------------------------------------------------------------------------- schedule

def local_date(iso_utc):
    """ESPN dates are UTC. Every Big West tip-off is on the US west coast or
    further east, so UTC-9 lands on the local calendar day."""
    dt = datetime.strptime(iso_utc, "%Y-%m-%dT%H:%MZ") - timedelta(hours=9)
    return dt.strftime("%Y-%m-%d")


def completed_event_ids(team_keys, season, refresh=False):
    """event id -> iso date, for completed games on any chosen team's schedule."""
    events = {}
    for key in team_keys:
        espn_id, name = TEAMS[key]
        url = f"{BASE}/teams/{espn_id}/schedule?season={espn_year(season)}"
        data = get_json(url, use_cache=not refresh)
        done = 0
        for ev in data.get("events", []):
            comp = ev["competitions"][0]
            if comp["status"]["type"]["name"] != "STATUS_FINAL":
                continue
            events[ev["id"]] = ev["date"]
            done += 1
        print(f"[schedule] {name}: {done} completed games", flush=True)
    return events


# --------------------------------------------------------------------------- box score

def parse_made_att(value):
    m = re.fullmatch(r"\s*(\d+)\s*-\s*(\d+)\s*", value or "")
    return (int(m.group(1)), int(m.group(2))) if m else (0, 0)


def to_int(value):
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return 0


def pct(made, att):
    return f"{made / att:.3f}".rstrip("0").rstrip(".") if att else ""


def team_stat(team_block, name):
    for stat in team_block.get("statistics", []):
        if stat.get("name") == name:
            return to_int(stat.get("displayValue"))
    return 0


def player_rows(game_id, players_block, team_name, team_totals):
    """csv2 rows for one team + the TEAM row. Returns (rows, athlete_id -> name, bench_pts)."""
    rows, names, bench = [], {}, 0
    sums = {"oreb": 0, "dreb": 0, "to": 0}
    groups = players_block.get("statistics") or []
    if not groups:
        return rows, names, bench
    group = groups[0]
    labels = group["labels"]
    for ath in group["athletes"]:
        athlete = ath["athlete"]
        # Small programs sometimes have only a short name ("M. Morales") and no id.
        full_name = athlete.get("displayName") or athlete.get("shortName") or "Unknown"
        names[athlete.get("id", full_name)] = full_name
        if ath.get("didNotPlay") or not ath.get("stats"):
            continue
        s = dict(zip(labels, ath["stats"]))
        fgm, fga = parse_made_att(s.get("FG"))
        tpm, tpa = parse_made_att(s.get("3PT"))
        ftm, fta = parse_made_att(s.get("FT"))
        oreb, dreb = to_int(s.get("OREB")), to_int(s.get("DREB"))
        pts = to_int(s.get("PTS"))
        to = to_int(s.get("TO"))
        sums["oreb"] += oreb
        sums["dreb"] += dreb
        sums["to"] += to
        if not ath.get("starter"):
            bench += pts
        rows.append({
            "game_id": game_id, "team": team_name, "jersey": athlete.get("jersey", ""),
            "player": last_first(full_name), "started": bool(ath.get("starter")),
            "min": to_int(s.get("MIN")),
            "fg_m": fgm, "fg_a": fga, "fg_pct": pct(fgm, fga),
            "3p_m": tpm, "3p_a": tpa, "3p_pct": pct(tpm, tpa),
            "ft_m": ftm, "ft_a": fta, "ft_pct": pct(ftm, fta),
            "oreb": oreb, "dreb": dreb, "reb": oreb + dreb, "pf": to_int(s.get("PF")),
            "ast": to_int(s.get("AST")), "to": to, "blk": to_int(s.get("BLK")),
            "stl": to_int(s.get("STL")), "pts": pts,
        })
    # Team rebounds / team turnovers are not credited to a player. SIDEARM's TEAM row
    # carried them, and build_data.py adds that row into team totals, so rebuild it as
    # (official team total) - (sum of player lines).
    t_oreb = max(0, team_stat(team_totals, "offensiveRebounds") - sums["oreb"])
    t_dreb = max(0, team_stat(team_totals, "defensiveRebounds") - sums["dreb"])
    t_to = max(0, team_stat(team_totals, "totalTurnovers") - sums["to"])
    rows.append({
        "game_id": game_id, "team": team_name, "jersey": "TM", "player": "TEAM", "started": False,
        "min": 0, "fg_m": 0, "fg_a": 0, "fg_pct": "", "3p_m": 0, "3p_a": 0, "3p_pct": "",
        "ft_m": 0, "ft_a": 0, "ft_pct": "", "oreb": t_oreb, "dreb": t_dreb, "reb": t_oreb + t_dreb,
        "pf": 0, "ast": 0, "to": t_to, "blk": 0, "stl": 0, "pts": 0,
    })
    return rows, names, bench


# --------------------------------------------------------------------------- play-by-play

def period_key(number):
    return f"q{number}" if number <= 4 else "ot1"   # 2OT+ folds into ot1 (csv4 has one OT column)


def clock_text(display):
    m = re.fullmatch(r"(\d+):(\d+)", display or "")
    return f"{int(m.group(1)):02d}:{m.group(2)}" if m else (display or "")


def is_free_throw(play):
    return play.get("shootingPlay") and play.get("pointsAttempted") == 1


def is_field_goal(play):
    return play.get("shootingPlay") and play.get("pointsAttempted") in (2, 3)


def second_chance_points(plays):
    """Points each team scores on a possession that began with a recorded offensive
    rebound of its own (including free throws after a foul on that possession).
    Team/dead-ball rebounds are not counted. Against the SIDEARM figures for the
    same 27 games this is within ~1 point per team-game on average."""
    total = {}
    live = None            # team id currently on a second-chance possession
    ended_on_make = False  # a make ended the possession; only its free throws still count
    for play in plays:
        text = play["type"]["text"]
        team = (play.get("team") or {}).get("id")
        low = text.lower()
        if text == "Offensive Rebound":
            live, ended_on_make = team, False
        elif "rebound" in low or any(w in low for w in TURNOVER_WORDS) or text in ("End Period", "Jumpball"):
            live, ended_on_make = None, False
        elif live and play.get("scoringPlay") and team == live:
            total[live] = total.get(live, 0) + to_int(play.get("scoreValue"))
            if is_field_goal(play):
                ended_on_make = True
        elif live and play.get("scoringPlay") and team != live:
            live = None
        elif live and is_field_goal(play) and (ended_on_make or team != live):
            live = None
    return total


def analyse_plays(plays, home_id, away_id):
    """Quarter splits, totals and ties counted from the play-by-play."""
    keys = [f"{p}_{k}" for p in ("q1", "q2", "q3", "q4", "ot1") for k in ("fg", "3p", "ft")]
    split = {tid: {k: [0, 0] for k in keys} for tid in (home_id, away_id)}
    ties, last_tied = {home_id: 0, away_id: 0}, False
    for play in plays:
        team = (play.get("team") or {}).get("id")
        if play.get("shootingPlay") and team in split:
            pk = period_key(play["period"]["number"])
            made = 1 if play.get("scoringPlay") else 0
            if is_free_throw(play):
                split[team][f"{pk}_ft"][0] += made
                split[team][f"{pk}_ft"][1] += 1
            elif is_field_goal(play):
                split[team][f"{pk}_fg"][0] += made
                split[team][f"{pk}_fg"][1] += 1
                if play["pointsAttempted"] == 3:
                    split[team][f"{pk}_3p"][0] += made
                    split[team][f"{pk}_3p"][1] += 1
        if play.get("scoringPlay"):
            tied = play.get("homeScore") == play.get("awayScore") and play.get("homeScore", 0) > 0
            if tied and not last_tied:
                ties[home_id] += 1
                ties[away_id] += 1
            last_tied = tied
    return split, ties


def build_game(event_id, season, namer, refresh=False):
    summary = get_json(f"{BASE}/summary?event={event_id}", use_cache=True)
    header = summary["header"]["competitions"][0]
    box = summary.get("boxscore") or {}
    if not box.get("players"):
        return None, "no box score on ESPN"
    comps = {c["homeAway"]: c for c in header["competitors"]}
    home, away = comps["home"], comps["away"]
    if header["status"]["type"]["name"] != "STATUS_FINAL":
        return None, "not final"
    names = {c["team"]["id"]: namer(c["team"]) for c in (home, away)}
    iso = local_date(header["date"])
    game_id = f"{iso}_{slugify(names[home['team']['id']])}_{slugify(names[away['team']['id']])}"
    home_id, away_id = home["team"]["id"], away["team"]["id"]
    home_score, away_score = to_int(home["score"]), to_int(away["score"])

    venue = (summary.get("gameInfo") or {}).get("venue") or {}
    addr = venue.get("address") or {}
    site = ", ".join(x for x in (venue.get("fullName"), addr.get("city"), addr.get("state")) if x)
    bw_home, bw_away = home_id in ESPN_ID_TO_NAME, away_id in ESPN_ID_TO_NAME
    if header.get("neutralSite"):
        hom = "neutral"
    else:
        hom = "home" if bw_home or not bw_away else "away"

    csv1 = {
        "game_id": game_id, "date": iso,
        "home_team": names[home_id], "away_team": names[away_id],
        "home_score": home_score, "away_score": away_score,
        "winner": names[home_id] if home_score > away_score else names[away_id],
        "site_location": site, "home_away_neutral": hom,
        "is_conference_game": bool(header.get("conferenceCompetition")),
        "season": season,
        "source_url": f"https://www.espn.com/womens-college-basketball/game/_/gameId/{event_id}",
    }

    team_blocks = {t["team"]["id"]: t for t in box["teams"]}
    csv2, athlete_names, bench = [], {}, {}
    for block in box["players"]:
        tid = block["team"]["id"]
        rows, ids, bench[tid] = player_rows(game_id, block, names[tid], team_blocks[tid])
        csv2.extend(rows)
        athlete_names.update(ids)

    plays = summary.get("plays") or []
    csv3 = []
    for play in plays:
        athletes = [p["athlete"]["id"] for p in play.get("participants", []) if "athlete" in p]
        tid = (play.get("team") or {}).get("id")
        coord = play.get("coordinate") or {}
        shot = play.get("shootingPlay")
        csv3.append({
            "game_id": game_id, "period": play["period"]["number"],
            "time_remaining": clock_text((play.get("clock") or {}).get("displayValue")),
            "team": names.get(tid, ""), "player": last_first(athlete_names.get(athletes[0], "")) if athletes else "",
            "play": play.get("text", ""), "away_score": play.get("awayScore", ""),
            "home_score": play.get("homeScore", ""),
            "x": coord.get("x", "") if shot else "", "y": coord.get("y", "") if shot else "",
        })

    split, ties = analyse_plays(plays, home_id, away_id)
    second = second_chance_points(plays)
    csv4 = []
    for tid in (home_id, away_id):
        stats = team_blocks[tid]
        row = {"game_id": game_id, "team": names[tid]}
        totals = {"fg": [0, 0], "3p": [0, 0], "ft": [0, 0]}
        for key, (made, att) in split[tid].items():
            kind = key.split("_")[1]
            if key.startswith("ot1") and att == 0:
                row[key] = ""
                continue
            row[key] = f"{made}-{att}"
            totals[kind][0] += made
            totals[kind][1] += att
        for kind in ("fg", "3p", "ft"):
            row[f"total_{kind}"] = f"{totals[kind][0]}-{totals[kind][1]}"
        row.update({
            "technical_fouls": team_stat(stats, "technicalFouls"),
            "second_chance_pts": second.get(tid, 0),
            "scores_tied": ties[tid],
            "pts_in_paint": team_stat(stats, "pointsInPaint"),
            "fast_break_pts": team_stat(stats, "fastBreakPoints"),
            "lead_changes": team_stat(stats, "leadChanges"),
            "pts_off_turnovers": team_stat(stats, "turnoverPoints"),
            "bench_pts": bench[tid],
        })
        csv4.append(row)
    return {"id": game_id, "csv1": csv1, "csv2": csv2, "csv3": csv3, "csv4": csv4}, None


def check_game(game):
    """Cross-check play-by-play counts against the box score; return problems."""
    problems = []
    box = {}
    for r in game["csv2"]:
        t = box.setdefault(r["team"], [0, 0, 0, 0, 0, 0])
        t[0] += r["fg_m"]; t[1] += r["fg_a"]; t[2] += r["3p_m"]; t[3] += r["3p_a"]
        t[4] += r["ft_m"]; t[5] += r["ft_a"]
    for r in game["csv4"]:
        fg, tp, ft = (tuple(map(int, r[f"total_{k}"].split("-"))) for k in ("fg", "3p", "ft"))
        if [*fg, *tp, *ft] != box[r["team"]]:
            problems.append(f"{r['team']}: play-by-play {fg}/{tp}/{ft} != box {box[r['team']]}")
    c1 = game["csv1"]
    pts = {}
    for r in game["csv2"]:
        pts[r["team"]] = pts.get(r["team"], 0) + r["pts"]
    if pts.get(c1["home_team"]) != c1["home_score"] or pts.get(c1["away_team"]) != c1["away_score"]:
        problems.append(f"player points {pts} != final {c1['home_score']}-{c1['away_score']}")
    return problems


# --------------------------------------------------------------------------- main

def write_csv(path, header, rows):
    with open(path, "w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=header, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("season", help="e.g. 2026-27")
    ap.add_argument("--teams", help="comma-separated keys (default: all 12): " + ",".join(TEAMS))
    ap.add_argument("--out-dir", help="default: <repo>/<season>")
    ap.add_argument("--refresh", action="store_true", help="re-download schedules (game boxes are cached)")
    args = ap.parse_args()

    keys = args.teams.split(",") if args.teams else list(TEAMS)
    unknown = [k for k in keys if k not in TEAMS]
    if unknown:
        sys.exit(f"unknown team key(s): {', '.join(unknown)}")
    out_dir = args.out_dir or os.path.join(ROOT, args.season)
    os.makedirs(out_dir, exist_ok=True)

    events = completed_event_ids(keys, args.season, refresh=args.refresh)
    print(f"[games] {len(events)} completed games across {len(keys)} team(s)", flush=True)

    namer, games, skipped, flagged = Namer(), [], [], []
    for event_id in sorted(events, key=lambda e: events[e]):
        game, why = build_game(event_id, args.season, namer)
        if game is None:
            skipped.append((event_id, local_date(events[event_id]), why))
            continue
        problems = check_game(game)
        if problems:
            flagged.append((game["id"], problems))
        games.append(game)

    games.sort(key=lambda g: (g["csv1"]["date"], g["id"]))
    write_csv(os.path.join(out_dir, "csv1_game_index.csv"), CSV1_HEADER, [g["csv1"] for g in games])
    write_csv(os.path.join(out_dir, "csv2_boxscore_players.csv"), CSV2_HEADER, [r for g in games for r in g["csv2"]])
    write_csv(os.path.join(out_dir, "csv3_playbyplay.csv"), CSV3_HEADER, [r for g in games for r in g["csv3"]])
    write_csv(os.path.join(out_dir, "csv4_play_analysis.csv"), CSV4_HEADER, [r for g in games for r in g["csv4"]])

    print(f"[done] {len(games)} games -> {out_dir}")
    for event_id, date, why in skipped:
        print(f"[skipped] {date} event {event_id}: {why}")
    for game_id, problems in flagged:
        print(f"[check] {game_id}: " + "; ".join(problems))
    if namer.unmatched:
        print("[names] not seen in earlier scrapes (kept ESPN spelling): " + ", ".join(sorted(namer.unmatched)))


if __name__ == "__main__":
    main()
