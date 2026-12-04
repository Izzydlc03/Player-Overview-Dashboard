/* ============================= REAL DATA LOADER =============================
   Season data is pre-aggregated from the scraped CSVs by build_data.py into
   data/<season>.json — one file per season, shaped as:
     { teamKey: { name, short, mascot, players:[...], games:[...] } }
   TEAMS/TEAM_KEYS are populated by loadSeason() before the first render and
   whenever the season picker changes; every view function below just reads
   them as plain globals.
*/
const ICONS = {
  overview: '<svg class="ic" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="2.5" y="10.5" width="3.4" height="7"/><rect x="8.3" y="5.5" width="3.4" height="12"/><rect x="14.1" y="2.5" width="3.4" height="15"/></svg>',
  gamelog: '<svg class="ic" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="2.5" y="3.2" width="15" height="14" rx="1.6"/><path d="M2.5 8h15M7 3.2v-1M13 3.2v-1"/></svg>',
  roster: '<svg class="ic" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="10" cy="6.3" r="3"/><path d="M3.3 17c0-3.6 3-6 6.7-6s6.7 2.4 6.7 6"/></svg>',
  cplayers: '<svg class="ic" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="6.5" cy="6.5" r="2.6"/><circle cx="13.5" cy="6.5" r="2.6"/><path d="M2 17c0-2.8 2-4.7 4.5-4.7M18 17c0-2.8-2-4.7-4.5-4.7"/></svg>',
  cteams: '<svg class="ic" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M10 2.3l2.2 4.4 4.9.7-3.5 3.4.8 4.9L10 13.3l-4.4 2.4.8-4.9-3.5-3.4 4.9-.7z"/></svg>',
};

let TEAMS = {};
let TEAM_KEYS = [];
const SEASON_CACHE = {};
const BART_CACHE = {};
const BART_PLAYER_CACHE = {};
const ARCHETYPE_CACHE = {};
const DATA_VERSION = '20261204-bart-2027';
const CURRENT_ROSTER_SEASON = '2026-27';
const OFFICIAL_ROSTER_CACHE = {};
let lastSeasonPlayerRows = null;
const lastSeasonPlayerIndex = new Map();
let lastSeasonStatsLoading = false;
let lastSeasonStatsError = '';
let lastSeasonTeams = null;
// Verified 2026–27 roster names -> 2025–26 dataset names, scoped to both schools.
const LAST_SEASON_PLAYER_ALIASES = [
  {currentTeam:'UC San Diego', currentName:'Alexandra Cummins', sourceTeam:'San Jose St.', sourceName:'Allie Cummins'},
  {currentTeam:'UC Santa Barbara', currentName:'Maddie Naro', sourceTeam:'UC Santa Barbara', sourceName:'Madison Naro'},
  {currentTeam:'UC Riverside', currentName:'Lucia Moreno', sourceTeam:'UC Riverside', sourceName:'Lucia Moreno Tallon'},
  {currentTeam:'Long Beach State', currentName:'Selene Romero Olvera', sourceTeam:'FIU', sourceName:'Selene Romero'},
];

async function loadLastSeasonTeamStats(){
  if(lastSeasonTeams) return;
  const response = await fetch(`data/2025-26.json?v=${DATA_VERSION}`);
  if(!response.ok) throw new Error('Could not load 2025–26 team statistics. Please try again.');
  const teams = await response.json();
  const opponents = await Promise.all(Object.keys(OPPONENT_TEAMS).map(async key => {
    const team = await loadOpponentSeason(key, '2025-26');
    if(!team.games.length) throw new Error(`No 2025–26 team statistics found for ${team.name}.`);
    return [key, team];
  }));
  await Promise.all([loadBartRatings('2025-26'), loadBartPlayerStats('2025-26')]);
  lastSeasonTeams = Object.fromEntries(Object.entries({...teams, ...Object.fromEntries(opponents)})
    .map(([key, team]) => [key, {...team, statsSeason:'2025-26'}]));
}

function teamStatsData(team, teamKey = state.team){
  if(team.rosterOnly && state.showLastSeasonStats && lastSeasonTeams?.[teamKey]){
    return analysisTeam(lastSeasonTeams[teamKey]);
  }
  return team;
}

async function loadLastSeasonPlayerStats(){
  if(lastSeasonPlayerRows) return;
  const response = await fetch(`data/bart_2026_player_stats.csv?v=${DATA_VERSION}`);
  if(!response.ok) throw new Error('Could not load 2025–26 player statistics. Please try again.');
  const rows = parseCsv(await response.text()).filter(row => row.name && row.team && Number(row.gp) > 0);
  if(!rows.length) throw new Error('No 2025–26 player statistics are available.');
  for(const row of rows){
    const key = lastSeasonNameKey(row.name);
    if(!lastSeasonPlayerIndex.has(key)) lastSeasonPlayerIndex.set(key, []);
    lastSeasonPlayerIndex.get(key).push(row);
  }
  lastSeasonPlayerRows = rows;
}

function lastSeasonNameKey(name){
  return loosePlayerNameKey(name).replace(/ /g, '');
}

function lastSeasonPlayerMatch(team, player){
  const alias = LAST_SEASON_PLAYER_ALIASES.find(entry =>
    normTeamName(entry.currentTeam) === normTeamName(team.name)
    && lastSeasonNameKey(entry.currentName) === lastSeasonNameKey(player.name));
  if(alias){
    const matches = (lastSeasonPlayerIndex.get(lastSeasonNameKey(alias.sourceName)) || [])
      .filter(row => normTeamName(row.team) === normTeamName(alias.sourceTeam));
    return matches.length === 1 ? matches[0] : null;
  }
  const candidates = lastSeasonPlayerIndex.get(lastSeasonNameKey(player.name)) || [];
  if(candidates.length === 1) return candidates[0];
  // Resolve duplicate full names by school; never guess between unrelated players.
  const schools = [team.name, player.previousSchool].filter(Boolean).map(normTeamName);
  const matches = candidates.filter(row => schools.includes(normTeamName(row.team)));
  return matches.length === 1 ? matches[0] : null;
}

function applyLastSeasonPlayerStats(){
  if(state.season !== CURRENT_ROSTER_SEASON) return;
  for(const [key, team] of Object.entries(TEAMS)){
    if(!team.rosterOnly) continue; // teams with played games keep their real 2026–27 stats
    const officialPlayers = OFFICIAL_ROSTER_CACHE[CURRENT_ROSTER_SEASON].teams[key].players;
    team.players = officialPlayers.map(player => {
      const base = {...player, statsUnavailable:true, gp:0, min:0, fgm:0, fga:0,
        tpm:0, tpa:0, ftm:0, fta:0, oreb:0, dreb:0, ast:0, stl:0, blk:0, to:0, pts:0};
      const prior = state.showLastSeasonStats ? lastSeasonPlayerMatch(team, player) : null;
      if(!prior) return base;
      const n = field => Number(prior[field] || 0);
      const gp = n('gp');
      return {...base, statsUnavailable:false, priorStatsSeason:'2025-26', priorStatsTeam:prior.team,
        advanced:{...prior, pos:player.pos, cls:player.classYear}, gp, min:n('mpg'), fgm:n('twopm') + n('tpm'), fga:n('twopa') + n('tpa'),
        tpm:n('tpm'), tpa:n('tpa'), ftm:n('ftm'), fta:n('fta'),
        // Per-game values below retain the source precision; scaled counts support existing rate helpers.
        pts:n('ppg')*gp, ast:n('apg')*gp, stl:n('spg')*gp, blk:n('bpg')*gp, to:n('tov')*gp,
        priorPerGame:{ppg:n('ppg'), rpg:n('rpg'), apg:n('apg'), stlpg:n('spg'), blkpg:n('bpg'),
          topg:n('tov'), mpg:n('mpg'), fgPct:n('fg')*100, tpPct:n('tp')*100, ftPct:n('ft')*100}};
    });
  }
}

function priorStatsLabel(player){
  if(state.season !== CURRENT_ROSTER_SEASON || !state.showLastSeasonStats) return '';
  if(!player.statsUnavailable && !player.priorStatsSeason) return ''; // real 2026–27 stats, not a last-season placeholder
  return player.statsUnavailable ? 'No 2025–26 stats found' : `2025–26 · ${player.priorStatsTeam}`;
}

/* ---- Played 2026–27 games -----------------------------------------------------------------
   Overlays the scraped season totals (data/2026-27.json) on a team's official roster so players
   keep their photos, heights and class years. Box-score players the official roster doesn't list
   are appended so team totals still add up. */
const PLAYED_STAT_KEYS = ['gp','min','fgm','fga','tpm','tpa','ftm','fta','oreb','dreb','ast','stl','blk','to','pts'];

function matchPlayedPlayer(player, playedPlayers, used){
  const key = lastSeasonNameKey(player.name);
  let idx = playedPlayers.findIndex((p, i) => !used.has(i) && lastSeasonNameKey(p.name) === key);
  if(idx >= 0) return idx;
  // Same jersey and same last name covers nickname / spelling differences between the two sources.
  const last = name => loosePlayerNameKey(name).split(' ').slice(-1)[0];
  idx = playedPlayers.findIndex((p, i) => !used.has(i) && String(p.num) === String(player.num) && last(p.name) === last(player.name));
  return idx;
}

function withPlayedGames(team, played){
  const used = new Set();
  const zero = Object.fromEntries(PLAYED_STAT_KEYS.map(k => [k, 0]));
  const players = team.players.map(player => {
    const idx = matchPlayedPlayer(player, played.players, used);
    if(idx >= 0) used.add(idx);
    const stats = idx >= 0 ? Object.fromEntries(PLAYED_STAT_KEYS.map(k => [k, played.players[idx][k] ?? 0])) : zero;
    return {...player, ...stats, statsUnavailable:false};
  });
  played.players.forEach((p, i) => {
    if(!used.has(i) && p.gp > 0) players.push({...p, classYear:p.classYear || p.cls || '', statsUnavailable:false});
  });
  return {...team, players, games:played.games, playerGameLogs:played.playerGameLogs || {}, rosterOnly:false};
}

/* A 2026–27 team still counts as "roster only" until it has a played game. Compare pages look at
   the teams actually on screen so one side with stats isn't blanked by the other's placeholder. */
function comparedTeamKeys(){
  if(state.view === 'cplayers') return [state.p1.team, state.p2.team];
  if(state.view === 'cteams') return [state.t1, state.t2];
  return [state.team];
}
function placeholderTeamKeys(){
  return state.season === CURRENT_ROSTER_SEASON ? comparedTeamKeys().filter(key => TEAMS[key]?.rosterOnly) : [];
}
function comparePlaceholderActive(){ return placeholderTeamKeys().length > 0; }
function comparePriorBadge(){
  const placeholders = placeholderTeamKeys().length;
  if(!placeholders || !state.showLastSeasonStats) return '';
  return placeholders === comparedTeamKeys().length ? `${PRIOR_STATS_SEASON} stats` : `${PRIOR_STATS_SEASON} stats for roster-only teams`;
}
const UPCOMING_SEASON = CURRENT_ROSTER_SEASON;
const PRIOR_STATS_SEASON = '2025-26';

function possessionRatePercent(raw, key = ''){
  const num = Number(raw || 0);
  if(!Number.isFinite(num)) return 0;
  const alreadyPercentThreshold = ['stl_pct', 'blk_pct'].includes(key) ? 0.2 : 0.5;
  return Math.abs(num) >= alreadyPercentThreshold ? num : num * 100;
}

function bartSeasonYear(season){
  const end = season.split('-')[1];
  return Number(`20${end}`);
}

function bartTeamName(teamKey, team){
  const aliases = {
    ucsd: 'UC San Diego',
    ucdavis: 'UC Davis',
    ucirvine: 'UC Irvine',
    hawaii: 'Hawaii',
    csub: 'Cal St. Bakersfield',
    csulb: 'Long Beach St.',
    ucr: 'UC Riverside',
    ucsb: 'UC Santa Barbara',
    csun: 'Cal St. Northridge',
    calpoly: 'Cal Poly',
    csuf: 'Cal St. Fullerton',
    lmu: 'Loyola Marymount',
    cbu: 'Cal Baptist',
    sacstate: 'Sacramento St.',
    portlandstate: 'Portland St.',
  };
  return aliases[teamKey] || team.name;
}

function bartOpponentName(name){
  const aliases = {
    "Hawai'i": 'Hawaii',
    'Cal State Northridge': 'Cal St. Northridge',
    'Long Beach State': 'Long Beach St.',
    'Cal State Bakersfield': 'Cal St. Bakersfield',
    'Cal State Fullerton': 'Cal St. Fullerton',
    'LMU (CA)': 'Loyola Marymount',
  };
  return aliases[name] || name;
}

function normTeamName(name){
  return bartOpponentName(name).replace(/[.'’]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function rankPercentile(rank, count, lowerRankBetter = true){
  if(!rank || !count || count <= 1) return 0;
  return lowerRankBetter ? ((count - rank) / (count - 1)) * 100 : ((rank - 1) / (count - 1)) * 100;
}

function valuePercentile(rows, key, value, higherBetter = true){
  const vals = rows.map(row => row[key]).filter(Number.isFinite).sort((a,b)=>a-b);
  if(!Number.isFinite(value) || vals.length <= 1) return 0;
  const below = vals.filter(v => v < value).length;
  const equal = vals.filter(v => v === value).length;
  const pct = ((below + Math.max(equal - 1, 0) / 2) / (vals.length - 1)) * 100;
  return higherBetter ? pct : 100 - pct;
}

async function loadBartRatings(season){
  const year = bartSeasonYear(season);
  if(!BART_CACHE[year]){
    try{
      const res = await fetch(`data/bart_${year}_team_results.csv`);
      const text = res.ok ? await res.text() : '';
      if(!text){
        BART_CACHE[year] = { rows: [], byTeam: {} };
      } else {
        const rows = parseCsv(text).map(row => ({
          team: row.team,
          conf: row.conf,
          record: row.record,
          rank: Number(row.rank || 0),
          adjoe: Number(row.adjoe || 0),
          oeRank: Number(row['oe Rank'] || 0),
          adjde: Number(row.adjde || 0),
          deRank: Number(row['de Rank'] || 0),
          barthag: Number(row.barthag || 0),
          sos: Number(row.sos || 0),
          ncsos: Number(row.ncsos || 0),
          wab: Number(row.WAB || 0),
          wabRank: Number(row['WAB Rk'] || 0),
          adjt: Number(row.adjt || 0),
        }));
        BART_CACHE[year] = {
          rows,
          byTeam: Object.fromEntries(rows.map(row => [row.team, row])),
          teamNames: new Set(rows.map(row => normTeamName(row.team))),
        };
      }
    } catch {
      BART_CACHE[year] = { rows: [], byTeam: {} };
    }
  }
  return BART_CACHE[year];
}

function bartPlayerKey(teamName, playerName){
  // Accent-insensitive on both sides: Bart writes "Nazario" where rosters write "Nazário".
  const name = normalizePlayerName(playerName).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return `${normTeamName(teamName)}::${name}`;
}

async function loadBartPlayerStats(season){
  const year = bartSeasonYear(season);
  if(!BART_PLAYER_CACHE[year]){
    try{
      const res = await fetch(`data/bart_${year}_player_stats.csv`);
      const text = res.ok ? await res.text() : '';
      if(!text){
        BART_PLAYER_CACHE[year] = { rows: [], byKey: {} };
      } else {
        const rows = parseCsv(text).map(row => {
          const midmade = Number(row.midmade || 0);
          const midatt = Number(row.midatt || 0);
          const tpm = Number(row.tpm || 0);
          const tpa = Number(row.tpa || 0);
          const nonRimAtt = midatt + tpa;
          // Files from fetch_bart_wbb_player_stats.py say rate_scale=percent; older files mix
          // fractions and percents, so their scale is inferred.
          const rate = (raw, key) => row.rate_scale === 'percent' ? (Number(raw) || 0) : possessionRatePercent(raw, key);
          const orbPct = rate(row.orb_pct, 'orb_pct');
          const drbPct = rate(row.drb_pct, 'drb_pct');
          const stlPct = rate(row.stl_pct, 'stl_pct');
          const blkPct = rate(row.blk_pct, 'blk_pct');
          return {
            name: row.name,
            team: row.team,
            conf: row.conf,
            num: row.num ?? '',
            pos: row.pos || '',
            gp: Number(row.gp || 0),
            mpg: Number(row.mpg || 0),
            ppg: Number(row.ppg || 0),
            rpg: Number(row.rpg || 0),
            apg: Number(row.apg || 0),
            fgPct: Number(row.fg || 0) * 100,
            tpPct: Number(row.tp || 0) * 100,
            porpag: Number(row.porpag || 0),
            adjoe: Number(row.adjoe || 0),
            drtg: Number(row.drtg || 0),
            bpm: Number(row.bpm || 0),
            usage: Number(row.usg || 0) * 100,
            ts: Number(row.ts || 0) * 100,
            efg: Number(row.efg || 0) * 100,
            astPct: rate(row.ast_pct, 'ast_pct'),
            toPct: rate(row.to_pct, 'to_pct'),
            drbPct,
            orbPct,
            stlPct,
            blkPct,
            reboundProfile: (orbPct + drbPct) / 2,
            defenseProfile: (stlPct + blkPct) / 2,
            rimmade: Number(row.rimmade || 0),
            rimatt: Number(row.rimatt || 0),
            rimPct: Number(row.rim_pct || 0) * 100,
            midmade,
            midatt,
            midPct: Number(row.mid_pct || 0) * 100,
            tpm,
            tpa,
            nonRimAtt,
            nonRimFgPct: nonRimAtt > 0 ? ((midmade + tpm) / nonRimAtt) * 100 : NaN,
            rimShare: Number(row.rim_pct_of_total_attempts || 0) * 100,
            midShare: Number(row.mid_pct_of_total_attempts || 0) * 100,
            threeShare: Number(row.three_pct_of_total_attempts || 0) * 100,
            rimAssistPct: Number(row.pct_rim_made_assisted || 0) * 100,
            midAssistPct: Number(row.pct_mid_made_assisted || 0) * 100,
            threeAssistPct: Number(row.pct_three_made_assisted || 0) * 100,
          };
        }).filter(row => row.name && row.team);
        BART_PLAYER_CACHE[year] = { rows, byKey: Object.fromEntries(rows.map(row => [bartPlayerKey(row.team, row.name), row])) };
      }
    } catch {
      BART_PLAYER_CACHE[year] = { rows: [], byKey: {} };
    }
  }
  return BART_PLAYER_CACHE[year];
}

function seasonEndYear(season){
  return Number(`20${season.split('-')[1]}`);
}

function archetypeTeamName(teamKey, team){
  const aliases = {
    csub: 'Cal St. Bakersfield',
    csuf: 'Cal St. Fullerton',
    csulb: 'Long Beach St.',
    csun: 'Cal St. Northridge',
    portlandstate: 'Portland St.',
    nau: 'Northern Arizona',
  };
  return aliases[teamKey] || bartTeamName(teamKey, team);
}

function archetypeKey(seasonYear, teamName, playerName){
  return `${seasonYear}::${normTeamName(teamName)}::${normalizePlayerName(playerName)}`;
}

function archetypeLooseKey(seasonYear, teamName, playerName){
  return `${seasonYear}::${normTeamName(teamName)}::${loosePlayerNameKey(playerName)}`;
}

function archetypePlayerAliases(seasonYear, teamName, playerName){
  const key = archetypeLooseKey(seasonYear, teamName, playerName);
  const aliases = {
    '2026::uc irvine::nohe alani stores': ['Nohealani Stores'],
    '2026::uc santa barbara::maddie naro': ['Madison Naro'],
    '2026::uc santa barbara::helena shum koubek': ['Helena Koubek'],
  };
  return aliases[key] || [];
}

async function loadArchetypes(){
  if(!ARCHETYPE_CACHE.allSeasons){
    try{
      const res = await fetch(`data/all_player_seasons_2021_2026_k8_archetypes.csv?v=${DATA_VERSION}`);
      const text = res.ok ? await res.text() : '';
      const rows = text ? parseCsv(text).map(row => ({
        season: Number(row.season || 0),
        playerId: row.player_id || '',
        name: row.name || '',
        team: row.team || '',
        role: row.role || '',
        code: row.dominant_archetype_code || row.top_1_code || '',
        archetype: row.dominant_archetype || row.top_1_archetype || '',
        confidence: Number(row.top_1_pct || 0),
        top: [
          { code: row.top_1_code, archetype: row.top_1_archetype, pct: Number(row.top_1_pct || 0) },
          { code: row.top_2_code, archetype: row.top_2_archetype, pct: Number(row.top_2_pct || 0) },
          { code: row.top_3_code, archetype: row.top_3_archetype, pct: Number(row.top_3_pct || 0) },
        ].filter(item => item.archetype),
      })).filter(row => row.season && row.name && row.team && row.archetype) : [];
      ARCHETYPE_CACHE.allSeasons = {
        rows,
        byTeamPlayer: Object.fromEntries(rows.map(row => [archetypeKey(row.season, row.team, row.name), row])),
        byLooseTeamPlayer: Object.fromEntries(rows.map(row => [archetypeLooseKey(row.season, row.team, row.name), row])),
      };
    } catch {
      ARCHETYPE_CACHE.allSeasons = { rows: [], byTeamPlayer: {} };
    }
  }
  return ARCHETYPE_CACHE.allSeasons;
}

function playerArchetype(teamKey, team, player, season = state.season){
  if(player.priorStatsSeason){
    season = player.priorStatsSeason;
    team = {...team, name:player.priorStatsTeam};
    teamKey = '';
    player = {...player, name:player.advanced.name};
  }
  const data = ARCHETYPE_CACHE.allSeasons;
  if(!data) return null;
  const year = seasonEndYear(season);
  const teamName = archetypeTeamName(teamKey, team);
  const displayName = displayPlayerName(player.name);
  const teamNames = [...new Set([player.priorTeam, teamName, team.name].filter(Boolean))];
  const playerNames = [...new Set([
    displayName,
    player.name,
    ...teamNames.flatMap(name => archetypePlayerAliases(year, name, displayName)),
  ].filter(Boolean))];
  for(const candidateTeam of teamNames){
    for(const candidateName of playerNames){
      const match = data.byTeamPlayer?.[archetypeKey(year, candidateTeam, candidateName)]
        || data.byLooseTeamPlayer?.[archetypeLooseKey(year, candidateTeam, candidateName)];
      if(match) return match;
    }
  }
  return null;
}

function displayArchetypeName(name){
  return name === 'Low-Production Player' ? 'Role Player' : name;
}

function archetypeDisplayItems(archetype, threshold = 0.10){
  if(!archetype) return [];
  const topScore = archetype.top?.[0]?.pct ?? archetype.confidence ?? 0;
  const items = (archetype.top?.length ? archetype.top : [{ archetype: archetype.archetype, pct: archetype.confidence }])
    .filter(item => item.archetype && item.pct >= topScore - threshold)
    .map(item => ({ ...item, archetype: displayArchetypeName(item.archetype) }));
  return items.length ? items : [{ archetype: displayArchetypeName(archetype.archetype), pct: archetype.confidence }];
}

function archetypeLabel(archetype){
  return archetypeDisplayItems(archetype).map(item => item.archetype).join(' / ');
}

function archetypeChips(archetype, className = ''){
  if(!archetype) return '';
  return `<span class="archetype-chip-stack ${className}">
    ${archetypeDisplayItems(archetype).map(item => `<span class="archetype-chip">${item.archetype}</span>`).join('')}
  </span>`;
}

function archetypePill(archetype, className = ''){
  return archetypeChips(archetype, className);
}

function injectDynamicTeams(){
  for(const key in OPPONENT_TEAMS){
    if(REMOTE_TEAM_SEASONS[key]?.includes(state.season) && !TEAMS[key]){
      const cfg = OPPONENT_TEAMS[key];
      TEAMS[key] = { name: cfg.name, short: cfg.short, mascot: cfg.mascot, players: [], games: [] };
    }
  }
}

async function fetchSeasonJson(season){
  if(!SEASON_CACHE[season]){
    const res = await fetch(`data/${season}.json?v=${DATA_VERSION}`);
    if(!res.ok) throw new Error(`Failed to load data/${season}.json (${res.status})`);
    SEASON_CACHE[season] = await res.json();
  }
}

async function loadSeason(season){
  await fetchSeasonJson(season);
  if(season === CURRENT_ROSTER_SEASON){
    if(!OFFICIAL_ROSTER_CACHE[season]){
      const res = await fetch(`data/rosters-${season}.json?v=${DATA_VERSION}`);
      if(!res.ok) throw new Error(`Failed to load official rosters (${res.status})`);
      const official = await res.json();
      // Keep the newer schedule and additional schools, with verified official rosters taking precedence.
      official.teams = Object.fromEntries(Object.entries({...SEASON_CACHE[season], ...official.teams})
        .map(([key, team]) => [key, {...team, schedule:SEASON_CACHE[season][key]?.schedule || [],
          players:team.players.map(player => ({...player, classYear:player.classYear || player.cls || ''}))}]));
      OFFICIAL_ROSTER_CACHE[season] = official;
    }
    await Promise.all([loadStandings(), loadArchetypes()]);
    /* data/<season>.json carries the games scraped so far (build_data.py). A team with at least
       one played game becomes a regular stats team; every other team stays roster-only. */
    const played = SEASON_CACHE[season] || {};
    TEAMS = Object.fromEntries(Object.entries(OFFICIAL_ROSTER_CACHE[season].teams)
      .map(([key, team]) => [key, played[key]?.games?.length
        ? withPlayedGames(team, played[key])
        : {...team, rosterOnly:true, games:[], playerGameLogs:{}}]));
    TEAM_KEYS = Object.keys(TEAMS);
    if(!TEAMS[state.team]) state.team = TEAM_KEYS[0];
    for(const key of ['t1','t2']) if(!TEAMS[state[key]]) state[key] = TEAM_KEYS[0];
    for(const key of ['p1','p2']){
      if(!TEAMS[state[key].team]) state[key] = {team:TEAM_KEYS[0], idx:0};
      if(!TEAMS[state[key].team].players[state[key].idx]) state[key].idx = 0;
    }
    state.selectedPlayer = state.rosterCardPlayer = state.compareTeamPlayer = null;
    // Current-season Bart Torvik ratings (D1 games only); empty if not published yet.
    await Promise.all([loadBartRatings(season), loadBartPlayerStats(season)]);
    applyLastSeasonPlayerStats();
    return;
  }
  await loadBartRatings(season);
  await loadBartPlayerStats(season);
  await loadArchetypes();
  await loadStandings();
  TEAMS = { ...SEASON_CACHE[season] };
  injectDynamicTeams();
  TEAM_KEYS = Object.keys(TEAMS);
  // A team can be missing from a given season (e.g. CSUN sat out 2020-21) —
  // fall back to the first available team for any state pointing at one
  // that doesn't exist in the season we just loaded.
  const fallback = TEAM_KEYS[0];
  if(!TEAMS[state.team]) state.team = fallback;
  if(!TEAMS[state.t1]) state.t1 = fallback;
  if(!TEAMS[state.t2]) state.t2 = TEAM_KEYS[1] || fallback;
  if(!TEAMS[state.p1.team]) state.p1 = {team:fallback, idx:0};
  if(!TEAMS[state.p2.team]) state.p2 = {team:TEAM_KEYS[1] || fallback, idx:0};
}

/* Team logo filenames, sitting alongside index.html/style.css/script.js.
   Keys match every Big West team build_data.py aggregates into TEAMS. */
const TEAM_LOGOS = {
  ucsd: 'Team_Logos/ucsdLogo.jpg',
  ucirvine: 'Team_Logos/uciLogo.webp',
  csub: 'Team_Logos/csubLogo.jpg',
  csulb: 'Team_Logos/csulbLogo.jpg',
  ucr: 'Team_Logos/ucrLogo.jpg',
  ucsb: 'Team_Logos/ucsbLogo.jpg',
  csun: 'Team_Logos/csunLogo.jpg',
  calpoly: 'Team_Logos/calpolyLogo.jpg',
  csuf: 'Team_Logos/csufLogo.jpg',
  lmu: 'opponent_team_logos/LMU/loyola-marymount.svg',
};

const ROSTER_HEADSHOTS = {
  ucsd: {
    'makayla rose': 'https://ucsdtritons.com/images/2025/8/18/Makayla_Rose_26813.jpg?width=300',
    'dymonique maxie': 'https://ucsdtritons.com/images/2025/8/18/Dymonique_Maxie_26827.jpg?width=300',
    'erin condron': 'https://ucsdtritons.com/images/2024/10/30/Erin_Condron_3480.jpg?width=300',
    'rosa smith': 'https://ucsdtritons.com/images/2024/10/30/Rosa_Smith_3445.jpg?width=300',
    'sabrina ma': 'https://ucsdtritons.com/images/2024/10/30/Sabrina_Ma_3475.jpg?width=300',
    'lev feiman': 'https://ucsdtritons.com/images/2025/8/18/Lev_Feiman__26808.jpg?width=300',
    'niya price': 'https://ucsdtritons.com/images/2025/8/18/Niya_Price_26844.jpg?width=300',
    'michaela fairwell': 'https://ucsdtritons.com/images/2025/8/18/Michaela_Fairwell_26836.jpg?width=300',
    'tatum jones': 'https://ucsdtritons.com/images/2025/8/18/Tatum_Jones_26823.jpg?width=300',
    'nicki polocheck': 'https://ucsdtritons.com/images/2024/10/30/Nicki_Polocheck_3492.jpg?width=300',
    'gracie gallegos': 'https://ucsdtritons.com/images/2024/10/30/Gracie_Gallegos_3467.jpg?width=300',
    'junaé mahan': 'https://ucsdtritons.com/images/2024/10/30/Junae_Mahan_3460.jpg?width=300',
    'junae mahan': 'https://ucsdtritons.com/images/2024/10/30/Junae_Mahan_3460.jpg?width=300',
    'damilola sule': 'https://ucsdtritons.com/images/2024/10/30/Damilola_Sule_3426.jpg?width=300',
  },
  ucdavis: {
    'ryann bennett': 'https://ucdavisaggies.com/images/2025/9/17/Ryan_Bennett.jpg?width=300',
    'nya epps': 'https://ucdavisaggies.com/images/2025/9/17/Nya_Epps.jpg?width=300',
    'megan norris': 'https://ucdavisaggies.com/images/2025/9/17/Megan_Norris.jpg?width=300',
    'avery sussex': 'https://ucdavisaggies.com/images/2025/9/17/Avery_Sussex.jpg?width=300',
    'carrington davis': 'https://ucdavisaggies.com/images/2025/9/17/Carrington_Davis.jpg?width=300&quality=90',
    'emmy ersdala': 'https://ucdavisaggies.com/images/2025/9/17/Emmy_Ersdala.jpg?width=300&quality=90',
    'sahana kanagasabay': 'https://ucdavisaggies.com/images/2025/9/17/Sahana_Kanagasabay.jpg?width=300&quality=90',
    'sophie lentfer': 'https://ucdavisaggies.com/images/2025/9/17/Sophie_Lentfer.jpg?width=300&quality=90',
    'tegan young': 'https://ucdavisaggies.com/images/2025/9/17/Tegan_Young.jpg?width=300',
    'theoni tsami': 'https://ucdavisaggies.com/images/2025/9/17/Theoni_Tsami.jpg?width=300&quality=90',
  },
  hawaii: {
    'bailey flavell': 'https://hawaiiathletics.com/images/2025/10/16/Flavell__Bailey25_7613_ZgF4m.JPG?width=300&quality=90',
    'fiamma serra': 'https://hawaiiathletics.com/images/2025/10/16/Serra__Fiamma25_8132_GPt3Z.JPG?width=300&quality=90',
    'jade peacock': 'https://hawaiiathletics.com/images/2025/10/16/Peacock__Jade25_7961_9x7TF.JPG?width=300&quality=90',
    'jovi lefotu': 'https://hawaiiathletics.com/images/2025/10/16/Lefotu__Jovi25_7898_hE0nA.JPG?width=300&quality=90',
    'kyra webb': 'https://hawaiiathletics.com/images/2025/10/16/Webb__Kyra25_7559_88EOg.JPG?width=300&quality=90',
    'rebecca moors': 'https://hawaiiathletics.com/images/2025/10/16/Moors__Rebecca25_8235_d2F1t.JPG?width=300&quality=90',
    'ritorya tamilo': 'https://hawaiiathletics.com/images/2025/10/16/Tamilo__Ritorya25_7707_yU2nA.JPG?width=300&quality=90',
    'teyahna bond': 'https://hawaiiathletics.com/images/2025/10/16/Bond__Teyahna25_8065_NET1o.JPG?width=300&quality=90',
  },
  ucirvine: {
    'ameerah grant': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fucirvine.sidearmsports.com%2Fimages%2F2026%2F8%2F31%2FAmeerah_Grant_2026.jpg&width=603&height=803&type=webp',
    'daniela falcon hernandez': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fucirvine.sidearmsports.com%2Fimages%2F2026%2F8%2F31%2FDaniela_Falcon_Hernandez_2026.jpg&width=603&height=803&type=webp',
    'haley hernandez': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fucirvine.sidearmsports.com%2Fimages%2F2026%2F8%2F31%2FHaley_Hernandez_2026.jpg&width=603&height=803&type=webp',
    'lauryn madsen': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fucirvine.sidearmsports.com%2Fimages%2F2026%2F8%2F31%2FLauryn_Madsen_2026.jpg&width=603&height=803&type=webp',
    'nohe alani stores': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fucirvine.sidearmsports.com%2Fimages%2F2026%2F8%2F31%2FNohe_alani_Stores_2026.jpg&width=603&height=803&type=webp',
    'nohealani stores': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fucirvine.sidearmsports.com%2Fimages%2F2026%2F8%2F31%2FNohe_alani_Stores_2026.jpg&width=603&height=803&type=webp',
    'reese noa': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fucirvine.sidearmsports.com%2Fimages%2F2026%2F8%2F31%2FReese_Noa_2026.jpg&width=603&height=803&type=webp',
    'shirel nahum': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fucirvine.sidearmsports.com%2Fimages%2F2026%2F8%2F31%2FShirel_Nahum_2026.jpg&width=603&height=803&type=webp',
    'summah hanson': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fucirvine.sidearmsports.com%2Fimages%2F2026%2F8%2F31%2FSummah_Hanson_2026.jpg&width=603&height=803&type=webp',
    'hunter hernandez': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fucirvine.sidearmsports.com%2Fimages%2F2025%2F10%2F12%2F250928_UCI_Player_Head_Shots_09_6iZcJ.jpg&width=603&height=803&gravity=north&type=webp',
    'jada wynn': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fucirvine.sidearmsports.com%2Fimages%2F2025%2F10%2F12%2F250928_UCI_Player_Head_Shots_35_hpvN3.jpg&width=603&height=803&gravity=north&type=webp',
    'naomy zonzon huyghe': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fucirvine.sidearmsports.com%2Fimages%2F2025%2F10%2F12%2F250928_UCI_Player_Head_Shots_12_okmtR.jpg&width=603&height=803&gravity=north&type=webp',
    'despoina baltzi': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fucirvine.sidearmsports.com%2Fimages%2F2025%2F10%2F12%2F250928_UCI_Player_Head_Shots_23_kybho.jpg&width=603&height=803&gravity=north&type=webp',
    'kianna wormly': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fucirvine.sidearmsports.com%2Fimages%2F2025%2F10%2F12%2F250928_UCI_Player_Head_Shots_06_pD29Z.jpg&width=603&height=803&gravity=north&type=webp',
  },
  ucsb: {
    'ava rawlins': 'https://ucsbgauchos.com/images/2026/9/11/Headshots_Ava_Rawlins_WBB_Headshot_2026_2027_0001.jpg?width=300&quality=90',
    'chauncey andersen': 'https://ucsbgauchos.com/images/2026/9/11/Headshots_Chauncey_Andersen_WBB_Headshot_2026_2027_0001.jpg?width=300&quality=90',
    'maddie naro': 'https://ucsbgauchos.com/images/2026/9/11/Headshots_Maddie_Naro_WBB_Headshot_2026_2027_0001.jpg?width=300&quality=90',
    'zoe borter': 'https://ucsbgauchos.com/images/2026/9/11/Headshots_Zoe_Borter_WBB_Headshot_2026_2027_0001.jpg?width=300&quality=90',
    'zoe shaw': 'https://ucsbgauchos.com/images/2026/9/11/Headshots_Zoe_Shaw_WBB_Headshot_2026_2027_0001.jpg?width=300&quality=90',
    'olivia bradley': 'https://ucsbgauchos.com/images/2025/10/21/Headshots_Olivia_Bradley_WBB_Headshots_2026_0009.jpg?width=300&quality=90',
    'skylar burke': 'https://ucsbgauchos.com/images/2025/10/21/Headshots_Skylar_Burke_WBB_Headshots_2026_0020.jpg?width=300&quality=90',
    'jessica grant': 'https://ucsbgauchos.com/images/2025/10/21/Headshots_Jessica_Grant_WBB_Headshots_2026_0016.jpg?width=300&quality=90',
    'júlia puente-valverde': 'https://ucsbgauchos.com/images/2025/10/21/Headshots_Ju_lia_Puente-Valverde_WBB_Headshots_2026_0008.jpg?width=300&quality=90',
    'julia puente valverde': 'https://ucsbgauchos.com/images/2025/10/21/Headshots_Ju_lia_Puente-Valverde_WBB_Headshots_2026_0008.jpg?width=300&quality=90',
    'bojana radnjic': 'https://ucsbgauchos.com/images/2025/10/21/Headshots_Bojana_Radnjic_WBB_Headshots_2026_0019.jpg?width=300&quality=90',
    'valentina penna': 'https://ucsbgauchos.com/images/2025/10/21/Headshots_Valentina_Penna_WBB_Headshots_2026_0012.jpg?width=300&quality=90',
    'helena shum-koubek': 'https://ucsbgauchos.com/images/2025/10/21/Headshots_Helena_Shum-Koubek_WBB_Headshots_2026_0013.jpg?width=300&quality=90',
    'malani mastora': 'https://ucsbgauchos.com/images/2025/10/21/Headshots_Malani_Mastora_WBB_Headshots_2026_0018.jpg?width=300&quality=90',
  },
  calpoly: {
    'avery knapp': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fgopoly.com%2Fimages%2F2025%2F10%2F8%2FAvery_Knapp_-_02249.jpg&width=603&height=803&type=webp',
    'dulci vail': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fgopoly.com%2Fimages%2F2025%2F10%2F8%2FDulci_Vail_-_02360.jpg&width=603&height=803&type=webp',
    'ella skrzyniarz': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fgopoly.com%2Fimages%2F2025%2F10%2F8%2FElla_Skrzyniarz_-_02106.jpg&width=603&height=803&type=webp',
    'gabby robinson': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fgopoly.com%2Fimages%2F2025%2F10%2F8%2FGabby_Robinson_-_02165.jpg&width=603&height=803&type=webp',
    'jordan billing': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fgopoly.com%2Fimages%2F2025%2F10%2F8%2FJordan_Billing_-_02166.jpg&width=603&height=803&type=webp',
    'katie peiffer': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fgopoly.com%2Fimages%2F2025%2F10%2F8%2FKatie_Peiffer_-_02204.jpg&width=603&height=803&type=webp',
    'madison butcher': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fgopoly.com%2Fimages%2F2025%2F10%2F8%2FMadison_Butcher_-_02521.jpg&width=603&height=803&type=webp',
    'nora perez': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fgopoly.com%2Fimages%2F2025%2F10%2F8%2FNora_Perez_-_02240.jpg&width=603&height=803&type=webp',
    'vanessa mcmanus': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fgopoly.com%2Fimages%2F2025%2F10%2F8%2FVanessa_McManus_-_02067.jpg&width=603&height=803&gravity=north&type=webp',
    'arissa garcia': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fgopoly.com%2Fimages%2F2025%2F10%2F8%2FArissa_Garcia_-_02068.jpg&width=603&height=803&gravity=north&type=webp',
    'gillian bears': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fgopoly.com%2Fimages%2F2025%2F10%2F8%2FGillian_Bears_-_02354.jpg&width=603&height=803&gravity=north&type=webp',
    'alana goosby': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fgopoly.com%2Fimages%2F2025%2F10%2F8%2FAlana_Goosby_-_02467.jpg&width=603&height=803&gravity=north&type=webp',
    'ana moleón hidalgo': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fgopoly.com%2Fimages%2F2025%2F10%2F8%2FAna_Moleo_n_Hidalgo_-_02489.jpg&width=603&height=803&gravity=north&type=webp',
    'ana moleon hidalgo': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fgopoly.com%2Fimages%2F2025%2F10%2F8%2FAna_Moleo_n_Hidalgo_-_02489.jpg&width=603&height=803&gravity=north&type=webp',
    'maya sharvit': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fgopoly.com%2Fimages%2F2025%2F10%2F8%2FMaya_Sharvit_-_02579.jpg&width=603&height=803&gravity=north&type=webp',
    'charish thompson': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fgopoly.com%2Fimages%2F2025%2F10%2F8%2FCharish_Thompson_-_02614.jpg&width=603&height=803&gravity=north&type=webp',
    'vivian franklin': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fgopoly.com%2Fimages%2F2025%2F10%2F8%2FVivian_Franklin_-_02639.jpg&width=603&height=803&gravity=north&type=webp',
  },
  csub: {
    'zalissa finley': 'https://gorunners.com/images/2025/9/15/ZAlissa_Finley.jpg?width=300&quality=90',
    'aliyah carter': 'https://gorunners.com/images/2025/9/15/ALiyah_Carter.jpg?width=300&quality=90',
    'ophelia powell': 'https://gorunners.com/images/2025/9/15/Ophelia_POwell.jpg?width=300&quality=90',
    'jaime gallatly': 'https://gorunners.com/images/2025/9/15/Jaime_Gallatly.jpg?width=300&quality=90',
    'marley langi': 'https://gorunners.com/images/2025/9/15/Marley_Langi.jpg?width=300&quality=90',
    'maria dias': 'https://gorunners.com/images/2025/9/15/Maria_Dias.jpg?width=300&quality=90',
    'chrishawn coleman': 'https://gorunners.com/images/2025/9/15/Chrishawn_Coleman.jpg?width=300&quality=90',
    'morgan hawkins': 'https://gorunners.com/images/2025/9/15/Morgan_Hawkins.jpg?width=300&quality=90',
    'tianna sutherland': 'https://gorunners.com/images/2025/9/15/Tianna_Sutherland.jpg?width=300&quality=90',
    'dae’jaidence kincade': 'https://gorunners.com/images/2025/9/15/Dae-Jaidence_Kinade.jpg?width=300&quality=90',
    'dae jaidence kincade': 'https://gorunners.com/images/2025/9/15/Dae-Jaidence_Kinade.jpg?width=300&quality=90',
    'tena ikidi': 'https://gorunners.com/images/2025/9/15/Tena_Ikidi.jpg?width=300&quality=90',
    'alli dioli': 'https://gorunners.com/images/2025/9/15/Alli_Dioli.jpg?width=300&quality=90',
    'adrienne puletasi': 'https://gorunners.com/images/2025/9/15/Adrienne_Puletasi.jpg?width=300&quality=90',
  },
  csun: {
    'amya moody': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fcsun.sidearmsports.com%2Fimages%2F2025%2F9%2F17%2F_1_Amya_Moody.jpg&width=603&height=803&type=webp',
    'jana canadell': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fcsun.sidearmsports.com%2Fimages%2F2025%2F9%2F17%2F_21_Jana_Canadell.jpg&width=603&height=803&type=webp',
    'maya contreras': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fcsun.sidearmsports.com%2Fimages%2F2025%2F9%2F17%2F_23_Maya_Contreras.jpg&width=603&height=803&type=webp',
    'nadia bernard': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fcsun.sidearmsports.com%2Fimages%2F2025%2F9%2F17%2F_34_Nadia_Bernard.jpg&width=603&height=803&type=webp',
    'rita nazario': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fcsun.sidearmsports.com%2Fimages%2F2025%2F9%2F17%2F_33_Rita_Nazario.jpg&width=603&height=803&type=webp',
    'saray white': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fcsun.sidearmsports.com%2Fimages%2F2025%2F9%2F17%2F_2_Saray_White.jpg&width=603&height=803&type=webp',
    'jite gbemuotor': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fcsun.sidearmsports.com%2Fimages%2F2025%2F9%2F17%2F_0_Jite_Gbemuotor.jpg&width=603&height=803&gravity=north&type=webp',
    'kelly tumlin': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fcsun.sidearmsports.com%2Fimages%2F2025%2F9%2F17%2F_3_Kelly_Tumlin.jpg&width=603&height=803&gravity=north&type=webp',
    'morgan edwards': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fcsun.sidearmsports.com%2Fimages%2F2025%2F9%2F17%2F_4_Morgan_Edwards.jpg&width=603&height=803&gravity=north&type=webp',
    'alondra lizama': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fcsun.sidearmsports.com%2Fimages%2F2025%2F9%2F17%2F_10_Alondra_Lizama.jpg&width=603&height=803&gravity=north&type=webp',
    'erika aspajo': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fcsun.sidearmsports.com%2Fimages%2F2025%2F9%2F17%2F_12_Erika_Aspajo.jpg&width=603&height=803&gravity=north&type=webp',
    'laini dahlin': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fcsun.sidearmsports.com%2Fimages%2F2025%2F9%2F17%2F_22_Laini_Dahlin.jpg&width=603&height=803&gravity=north&type=webp',
    'mariona cos morales': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fcsun.sidearmsports.com%2Fimages%2F2025%2F9%2F17%2F_24_Mariona_Cos-Morales.jpg&width=603&height=803&gravity=north&type=webp',
  },
  csuf: {
    'dylan swindle': 'https://fullertontitans.com/images/2026/9/9/10-Dylan_Swindle_HS-CSF_WBB.jpg?width=300&quality=90',
    'jana falsdottir': 'https://fullertontitans.com/images/2026/9/9/4-Jana_Falsdottir_HS-CSF_WBB.jpg?width=300&quality=90',
    'maxine sutisna': 'https://fullertontitans.com/images/2026/9/9/5-Maxine_Sutisna_HS-CSF_WBB.jpg?width=300&quality=90',
    'mimi moon': 'https://fullertontitans.com/images/2026/9/9/1-Mimi_Moon_HS-CSF_WBB.jpg?width=300&quality=90',
    'talia maxwell': 'https://fullertontitans.com/images/2026/9/9/23-Talia_Maxwell_HS-CSF_WBB.jpg?width=300&quality=90',
    'nicole steiner': 'https://fullertontitans.com/images/2025/9/8/0-NicoleSteinerCSFWBBHS.jpg?width=300&quality=90',
    'maddy tauro': 'https://fullertontitans.com/images/2025/9/8/03-MaddyTauroCSFWBBHS.jpg?width=300&quality=90',
    'lilliana petersen': 'https://fullertontitans.com/images/2025/9/8/13-LillianaPetersenCSFWBBHS.jpg?width=300&quality=90',
    'madelynn muniz': 'https://fullertontitans.com/images/2025/9/8/22-MadelynnMunizCSFWBBHS.jpg?width=300&quality=90',
    'basak orhan': 'https://fullertontitans.com/images/2025/9/8/24-BasakOrhanCSFWBBHS.jpg?width=300&quality=90',
    'kya pearson': 'https://fullertontitans.com/images/2025/9/8/33-KyaPearsonCSFWBBHS.jpg?width=300&quality=90',
    'cristina jones': 'https://fullertontitans.com/images/2025/9/8/55-CristinaJonesCSFWBBHS.jpg?width=300&quality=90',
  },
  csulb: {
    'rosie akot': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Flongbeachstate.com%2Fimages%2F2026%2F8%2F17%2F99266548_KAco_08052026_WBB_Headshots_0001.jpg&width=603&height=803&gravity=north&type=webp',
  },
  ucr: {
    'hannah wickstrom': 'https://images.sidearmdev.com/resize?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fgohighlanders.com%2Fimages%2F2026%2F1%2F21%2FHannah.png&height=340&type=webp',
  },
  lmu: {
    'jess lawson': 'https://d2vhz6gv4pigvw.cloudfront.net/images/2025/10/2/Jess_Lawson.jpg?width=600&quality=90',
    'mari somvichian': 'https://d2vhz6gv4pigvw.cloudfront.net/images/2025/10/2/Mari_Somvichian.jpg?width=600&quality=90',
    'allison clarke': 'https://d2vhz6gv4pigvw.cloudfront.net/images/2025/10/2/Allison_Clarke.jpg?width=600&quality=90',
    'carly heidger': 'https://d2vhz6gv4pigvw.cloudfront.net/images/2025/10/2/Carly_Heidger.jpg?width=600&quality=90',
    'ana milanovic': 'https://d2vhz6gv4pigvw.cloudfront.net/images/2025/10/2/Ana_Milanovic.jpg?width=600&quality=90',
    'lova lagerlid': 'https://d2vhz6gv4pigvw.cloudfront.net/images/2025/10/2/Lova_Lagerlid.jpg?width=600&quality=90',
    'ivana krajina': 'https://d2vhz6gv4pigvw.cloudfront.net/images/2025/10/2/Ivana_Krajina.jpg?width=600&quality=90',
    "ali'a matavao": 'https://d2vhz6gv4pigvw.cloudfront.net/images/2025/10/2/Ali_a_Matavao.jpg?width=600&quality=90',
    'kayla jones': 'https://d2vhz6gv4pigvw.cloudfront.net/images/2025/10/2/Kayla_Jones.jpg?width=600&quality=90',
    'andjela matic': 'https://d2vhz6gv4pigvw.cloudfront.net/images/2025/10/2/Andjela_Matic.jpg?width=600&quality=90',
    'paula reus piza': 'https://d2vhz6gv4pigvw.cloudfront.net/images/2025/10/2/Paula_Reus_Piza.jpg?width=600&quality=90',
    'zawadi ogot': 'https://d2vhz6gv4pigvw.cloudfront.net/images/2025/10/2/Zawadi_Ogot.jpg?width=600&quality=90',
    'maya hernandez': 'https://d2vhz6gv4pigvw.cloudfront.net/images/2025/10/2/Maya_Hernandez.jpg?width=600&quality=90',
    'danae powell': 'https://d2vhz6gv4pigvw.cloudfront.net/images/2026/7/28/0D3A5674.jpg?width=300&quality=90',
    'erica finney': 'https://d2vhz6gv4pigvw.cloudfront.net/images/2026/7/28/0D3A1572.jpg?width=300&quality=90',
    'janay brantley': 'https://d2vhz6gv4pigvw.cloudfront.net/images/2026/7/28/0D3A0691.jpg?width=300&quality=90',
    'sarah deng': 'https://d2vhz6gv4pigvw.cloudfront.net/images/2026/7/28/0D3A6472.jpg?width=300&quality=90',
    'shanayka ismar': 'https://d2vhz6gv4pigvw.cloudfront.net/images/2026/7/27/IMG_3718.JPG?width=300&quality=90',
    'shawnee nordstrom': 'https://d2vhz6gv4pigvw.cloudfront.net/images/2026/7/28/0D3A9542.jpg?width=300&quality=90',
  },
  washington: {
    'olivia anderson': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fwashington.sidearmsports.com%2Fimages%2F2025%2F10%2F27%2F25-26-Headshot-Anderson.png&width=603&height=803&gravity=north&type=webp',
    'chloe briggs': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fwashington.sidearmsports.com%2Fimages%2F2025%2F10%2F27%2F25-25-Headshot-Briggs.png&width=603&height=803&gravity=north&type=webp',
    'teagan brown': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fwashington.sidearmsports.com%2Fimages%2F2025%2F10%2F11%2F25-26-Headshot-Brown.png&width=603&height=803&gravity=north&type=webp',
    'nina cain': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fwashington.sidearmsports.com%2Fimages%2F2025%2F10%2F11%2F25-26-Headshot-Cain.png&width=603&height=803&gravity=north&type=webp',
    'devin coppinger': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fwashington.sidearmsports.com%2Fimages%2F2025%2F10%2F11%2F25-26-Headshot-Coppinger.png&width=603&height=803&gravity=north&type=webp',
    'shayla gillmer': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fwashington.sidearmsports.com%2Fimages%2F2025%2F10%2F11%2F25-26-Headshot-Gillmer_GaALl.png&width=603&height=803&gravity=north&type=webp',
    'yulia grabovskaia': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fwashington.sidearmsports.com%2Fimages%2F2025%2F10%2F11%2F25-26-Headshot-Grabovskaia.png&width=603&height=803&gravity=north&type=webp',
    'sienna harvey': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fwashington.sidearmsports.com%2Fimages%2F2025%2F10%2F11%2F25-26-Headshot-Harvey.png&width=603&height=803&gravity=north&type=webp',
    'avery howell': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fwashington.sidearmsports.com%2Fimages%2F2025%2F10%2F11%2F25-26-Headshot-Howell_WvxSF.png&width=603&height=803&gravity=north&type=webp',
    'elle ladine': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fwashington.sidearmsports.com%2Fimages%2F2025%2F10%2F11%2F25-26-Headshot-Ladine.png&width=603&height=803&gravity=north&type=webp',
    'brynn mcgaughy': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fwashington.sidearmsports.com%2Fimages%2F2025%2F12%2F5%2FBrynn_McGaughy_Headshot_MBbqa.png&width=603&height=803&gravity=north&type=webp',
    'sayvia sellers': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fwashington.sidearmsports.com%2Fimages%2F2025%2F10%2F11%2F25-26-Headshot-Sellers__2_.png&width=603&height=803&gravity=north&type=webp',
    'hannah stines': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fwashington.sidearmsports.com%2Fimages%2F2025%2F10%2F11%2F25-26-Headshot-Stines__2_.png&width=603&height=803&gravity=north&type=webp',
  },
  usandiego: {
    'jessica ajayi': 'https://usdtoreros.com/images/2025/10/15/Jessica_Ajayi_Head_Shot.png?width=300&quality=90',
    'lilly amor': 'https://usdtoreros.com/images/2025/10/15/Lilly_Amor_Head_Shot.png?width=300&quality=90',
    'kylie ray': 'https://usdtoreros.com/images/2025/10/15/Kylie_Ray_Head_Shot.png?width=300&quality=90',
    'eva ruse': 'https://usdtoreros.com/images/2025/10/15/Eva_Ruse_Headshot.png?width=300&quality=90',
    'ayla williams': 'https://usdtoreros.com/images/2025/10/15/Ayla_Williams_Headshot.png?width=300&quality=90',
    'ysabella von seipler': 'https://usdtoreros.com/images/2025/10/15/Ysabella_Von_Seipler_Head_Shot.png?width=300&quality=90',
    'dresha moore': 'https://usdtoreros.com/images/2025/10/15/Dresha_Moore_Headshot.png?width=300&quality=90',
    'helen holley': 'https://usdtoreros.com/images/2025/10/15/Helen_Holley_Head_Shot.png?width=300&quality=90',
    'malia tharpe': 'https://usdtoreros.com/images/2025/10/15/Malia_Tharpe_Head_Shot.png?width=300&quality=90',
    'erica carr': 'https://usdtoreros.com/images/2025/10/15/Erica_Carr_Headshot.png?width=300&quality=90',
    'jayden rhodes': 'https://usdtoreros.com/images/2025/10/15/Jayden_Rhodes_Head_Shot.png?width=300&quality=90',
    'hallie rhodes': 'https://usdtoreros.com/images/2025/10/15/Hallie_Rhodes_Head_Shot.png?width=300&quality=90',
    'olivia owens': 'https://usdtoreros.com/images/2025/10/15/Olivia_Owens_Head_Shot.png?width=300&quality=90',
  },
  portlandstate: {
    'kyleigh brown': 'https://goviks.com/images/2025/10/15/12_-_Kyleigh_Tp50Y.png?width=300&quality=90',
    'ryme jaekel': 'https://goviks.com/images/2025/10/15/22_-_Ryme_Jaekel_vD2tT.png?width=300&quality=90',
    'kirstine munk': 'https://goviks.com/images/2025/10/15/10_-_Kirstine_Munk_VRLZN.png?width=300&quality=90',
    'laynee torres-kahapea': 'https://goviks.com/images/2025/10/15/11_-_Laynee_Torres-Kahapea_YBSYM.png?width=300&quality=90',
    'jamia carter': 'https://goviks.com/images/2025/10/15/2_-_Jamia_Carter_pTHk2.png?width=300&quality=90',
    'sophie buzzard': 'https://goviks.com/images/2025/10/15/4_-_Sophie_Buzzard_d0Maa.png?width=300&quality=90',
    'ajae yoakum': 'https://goviks.com/images/2025/10/15/5_-_Ajae_Yoakum_PlwDD.png?width=300&quality=90',
    'cici ellington': 'https://goviks.com/images/2025/10/15/8_-_Cici_Ellington_z7v0t.png?width=300&quality=90',
    'hannah chicken': 'https://goviks.com/images/2025/10/15/9_-_Hannah_Chicken_uqDKi.png?width=300&quality=90',
    'alani encinas': 'https://goviks.com/images/2025/10/15/13_-_Alani_Encinas_eglxU.png?width=300&quality=90',
    'katelyn best': 'https://goviks.com/images/2025/10/15/20_-_Katelyn_Best_Jok9a.png?width=300&quality=90',
    'taylor moffat': 'https://goviks.com/images/2025/10/15/23_-_Taylor_Moffat_fzRwA.png?width=300&quality=90',
  },
  usf: {
    'aina cargol': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fusfca.sidearmsports.com%2Fimages%2F2025%2F10%2F14%2F9_Aina_Cargol_Headshot.jpg&width=603&height=803&gravity=north&type=webp',
    'candy edokpaigbe': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fusfca.sidearmsports.com%2Fimages%2F2025%2F10%2F14%2F23_Candy_Edkopaigbe_Headshot.jpg&width=603&height=803&gravity=north&type=webp',
    'noelia mouriño': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fusfca.sidearmsports.com%2Fimages%2F2025%2F10%2F14%2F3_Noelia_Mourino_Headshot.jpg&width=603&height=803&gravity=north&type=webp',
    'nataša taušová': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fusfca.sidearmsports.com%2Fimages%2F2025%2F10%2F14%2F12_Natasa_Tausova_Headshot.jpg&width=603&height=803&gravity=north&type=webp',
    'paula tirado': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fusfca.sidearmsports.com%2Fimages%2F2025%2F10%2F14%2F22_Paula_Tirado_Headshot.jpg&width=603&height=803&gravity=north&type=webp',
    'mara neira': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fusfca.sidearmsports.com%2Fimages%2F2025%2F10%2F14%2F2_Mara_Neira_Headshot.jpg&width=603&height=803&gravity=north&type=webp',
    'meghan mcintyre': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fusfca.sidearmsports.com%2Fimages%2F2025%2F10%2F14%2F4_Meghan_McIntyre_Headshot.jpg&width=603&height=803&gravity=north&type=webp',
    'nevaeh ferrara horne': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fusfca.sidearmsports.com%2Fimages%2F2025%2F10%2F14%2F7_Nevaeh_Ferrera_Horne_Headshot.jpg&width=603&height=803&gravity=north&type=webp',
    'amy pateman': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fusfca.sidearmsports.com%2Fimages%2F2025%2F10%2F14%2F10_Amy_Pateman_Headshot.jpg&width=603&height=803&gravity=north&type=webp',
    'michelle ugwah': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fusfca.sidearmsports.com%2Fimages%2F2025%2F10%2F14%2F14_Michelle_Ugwah_Headshot.jpg&width=603&height=803&gravity=north&type=webp',
    'olivia williams': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fusfca.sidearmsports.com%2Fimages%2F2025%2F10%2F14%2F21_Olivia_Williams_Headshot.jpg&width=603&height=803&gravity=north&type=webp',
    'sol castro': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fusfca.sidearmsports.com%2Fimages%2F2025%2F10%2F14%2F24_Sol_Castro_Headshot.jpg&width=603&height=803&gravity=north&type=webp',
    'sophia priestley': 'https://images.sidearmdev.com/crop?url=https%3A%2F%2Fdxbhsrqyrr690.cloudfront.net%2Fsidearm.nextgen.sites%2Fusfca.sidearmsports.com%2Fimages%2F2025%2F10%2F14%2F32_Sophia_Priestley_Headshot.jpg&width=603&height=803&gravity=north&type=webp',
  },
  nau: {
    'emma dasovich': 'https://nauathletics.com/images/2025/10/24/Dasovich-HS-2526.png?width=300&quality=90',
    'alyssa harris': 'https://nauathletics.com/images/2025/10/24/Harris-HS-2526.png?width=300&quality=90',
    'madison watts': 'https://nauathletics.com/images/2025/10/24/Watts-HS-2526.png?width=300&quality=90',
    'eri blithikioti': 'https://nauathletics.com/images/2025/10/24/Blithikioti-HS-2526.png?width=300&quality=90',
    'layla davis': 'https://nauathletics.com/images/2025/10/22/Davis.jpeg?width=300&quality=90',
    'hannah williams': 'https://nauathletics.com/images/2025/10/24/HWilliams-HS-2526.png?width=300&quality=90',
    'audrey taylor': 'https://nauathletics.com/images/2025/10/24/Taylor-HS-2526.png?width=300&quality=90',
    'addison dunn': 'https://nauathletics.com/images/2025/10/24/Dunn-HS-2526.png?width=300&quality=90',
    "j'bionna robinson": 'https://nauathletics.com/images/2025/10/24/Robinson-HS-2526.png?width=300&quality=90',
    'valentina saric': 'https://nauathletics.com/images/2025/10/24/Saric-HS-2526.png?width=300&quality=90',
    'kayla williams': 'https://nauathletics.com/images/2025/10/24/KWilliams-HS-2526.png?width=300&quality=90',
    'naomi white': 'https://nauathletics.com/images/2025/10/22/White.png?width=300&quality=90',
    'faith curry': 'https://nauathletics.com/images/2025/10/22/curry30.png?width=300&quality=90',
    'simone morris': 'https://nauathletics.com/images/2025/10/24/Morris-HS-2526.png?width=300&quality=90',
  },
};
/* Returns an <img> tag if a logo exists for this team key, otherwise falls
   back to the given initials/text inside the same circle. */
function avatarContent(teamKey, fallbackText){
  const logo = TEAM_LOGOS[teamKey];
  return logo ? `<img src="${logo}" alt="${teamKey} logo">` : fallbackText;
}
function displayPos(pos){
  return pos && pos !== '—' ? pos : '';
}
function displayPlayerName(name){
  const parts = name.split(',').map(part => part.trim());
  return parts.length === 2 ? `${parts[1]} ${parts[0]}` : name;
}
function displayClassYear(player){
  if(player.classYear) return player.classYear;
  const cls = player.cls || player.advanced?.cls;
  const labels = {
    FR: 'Fr.',
    SO: 'So.',
    JR: 'Jr.',
    SR: 'Sr.',
    GR: 'Gr.',
    'R-SO': 'R-So.',
    'R-JR': 'R-Jr.',
    'R-SR': 'R-Sr.',
  };
  return labels[cls] || cls || state.season.slice(2);
}
function displayListedPosition(player){
  return displayPos(player.pos || player.advanced?.pos) || 'Player';
}
function compactRoleLabel(role){
  const value = (role || '').trim();
  if(!value || value === 'Player') return '';
  const lower = value.toLowerCase();
  if(lower.includes('wing') || lower === 'g/f' || lower === 'gf') return 'G/F';
  if(lower === 'f/c' || lower === 'fc' || lower.includes('pf/c')) return 'F/C';
  if(['pg', 'sg', 'g'].includes(lower) || /\b(pg|sg|g)\b/.test(lower) || lower.includes('guard')) return 'G';
  if(lower.includes('forward') || lower === 'f' || lower === 'pf' || lower === 'sf') return 'F';
  if(lower.includes('center') || lower === 'c') return 'C';
  return value;
}
function displayPlayerRole(teamKey, team, player){
  const listed = displayPos(player.pos || player.advanced?.pos);
  return listed || playerArchetype(teamKey, team, player)?.role || 'Player';
}
function displayCompactPlayerRole(teamKey, team, player){
  return compactRoleLabel(displayPlayerRole(teamKey, team, player)) || 'Player';
}
function playerHeadshot(teamKey, playerName){
  if(state.season === CURRENT_ROSTER_SEASON){
    return TEAMS[teamKey]?.players.find(p => normalizePlayerName(p.name) === normalizePlayerName(playerName))?.headshot || '';
  }
  const teamShots = ROSTER_HEADSHOTS[teamKey] || {};
  return teamShots[normalizePlayerName(playerName)]
    || teamShots[asciiPlayerNameKey(playerName)]
    || teamShots[loosePlayerNameKey(playerName)]
    || '';
}
function rotationPhotoHtml(teamKey, player){
  const name = displayPlayerName(player.name);
  const headshot = playerHeadshot(teamKey, player.name);
  const fallback = `<div class="rotation-photo-fallback">
    ${avatarContent(teamKey, initials(name))}
    <span>${initials(name)}</span>
  </div>`;
  if(headshot){
    return `${fallback}<img class="rotation-headshot" src="${headshot}" alt="${name} headshot" referrerpolicy="no-referrer" onerror="this.remove()">`;
  }
  return fallback;
}
function teamColor(key){ return key===state.team ? 'var(--series-a)' : 'var(--series-b)'; }

/* Non-conference opponents scraped straight into opponents/<folder>/<season>/
   and loaded client-side (current season only) rather than pre-aggregated by
   build_data.py — see opponents/OPPONENT_ANALYSIS_PLAN.md. boxscoreName must
   match the team-name string exactly as scraped into csv1/csv2; advancedName
   matches the "team" column in opponents/overall_data/wbb_d1_processed_players.csv. */
const OPPONENT_TEAMS = {
  lmu: { folder: 'LMU', boxscoreName: 'LMU (CA)', advancedName: 'Loyola Marymount',
    name: 'Loyola Marymount', short: 'LMU', mascot: 'Lions',
    nonD1GameIds: new Set(['2025-12-16_lmu_ca_chapman']) },
  washington: { folder: 'Washington', boxscoreName: 'Washington', advancedName: 'Washington',
    name: 'Washington', short: 'UW', mascot: 'Huskies', nonD1GameIds: new Set() },
  usandiego: { folder: 'USD', boxscoreName: 'San Diego', advancedName: 'San Diego',
    name: 'San Diego', short: 'USD', mascot: 'Toreros', nonD1GameIds: new Set() },
  portlandstate: { folder: 'PortlandState', boxscoreName: 'Portland St.', advancedName: 'Portland St.',
    name: 'Portland State', short: 'PSU', mascot: 'Vikings',
    nonD1GameIds: new Set(['2025-10-30_portland_st_warner_pacific']) },
  usf: { folder: 'USF', boxscoreName: 'San Francisco', advancedName: 'San Francisco',
    name: 'San Francisco', short: 'USF', mascot: 'Dons', nonD1GameIds: new Set() },
  nau: { folder: 'NAU', boxscoreName: 'Northern Ariz.', advancedName: 'Northern Arizona',
    name: 'Northern Arizona', short: 'NAU', mascot: 'Lumberjacks', nonD1GameIds: new Set() },
};

const REMOTE_TEAM_SEASONS = Object.fromEntries(
  Object.keys(OPPONENT_TEAMS).map(key => [key, ['2025-26']])
);

const teamDataCache = {};
const teamLoadCache = {};
let advancedRowsPromise = null;

function teamCacheKey(teamKey, season){
  return `${teamKey}::${season}`;
}

function availableSeasonsForTeam(teamKey){
  const historic = REMOTE_TEAM_SEASONS[teamKey] || seasonOptions().filter(s => s !== CURRENT_ROSTER_SEASON);
  return [CURRENT_ROSTER_SEASON, ...historic];
}

/* A team that's normally loaded client-side (opponents) is treated as a plain
   JSON team for any season whose data/<season>.json already includes it
   (e.g. the upcoming 2026-27 roster-only season). */
function hasSeasonData(teamKey, season){
  return !!SEASON_CACHE[season]?.[teamKey] || availableSeasonsForTeam(teamKey).includes(season);
}

function preferredSeasonForTeam(teamKey, currentSeason){
  if(hasSeasonData(teamKey, currentSeason)) return currentSeason;
  return availableSeasonsForTeam(teamKey)[0];
}

function isDynamicTeam(teamKey, season = state.season){
  return season !== CURRENT_ROSTER_SEASON && teamKey in REMOTE_TEAM_SEASONS && !SEASON_CACHE[season]?.[teamKey];
}

function getTeamData(teamKey, season){
  if(season === CURRENT_ROSTER_SEASON) return TEAMS[teamKey];
  return teamDataCache[teamCacheKey(teamKey, season)] || TEAMS[teamKey];
}

/* Comparisons share the global prior-season switch and current roster identities. */
function compareTeamFor(teamKey, analysis = false){
  const team = getTeamData(teamKey, state.season);
  return analysis ? analysisTeam(team) : team;
}
function compareStatsTeam(teamKey, shell){
  return {team: teamStatsData(shell, teamKey)};
}

function parseCsv(text){
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for(let i = 0; i < text.length; i++){
    const ch = text[i];
    if(inQuotes){
      if(ch === '"'){
        if(text[i + 1] === '"'){
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if(ch === '"'){
      inQuotes = true;
    } else if(ch === ','){
      row.push(cell);
      cell = '';
    } else if(ch === '\n'){
      row.push(cell.replace(/\r$/, ''));
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if(cell.length || row.length){
    row.push(cell.replace(/\r$/, ''));
    rows.push(row);
  }

  if(!rows.length) return [];
  const [header, ...body] = rows;
  return body
    .filter(cols => cols.length && cols.some(val => val !== ''))
    .map(cols => Object.fromEntries(header.map((key, idx) => [key, cols[idx] || ''])));
}

function parseMadeAttempt(stat){
  const [made, att] = stat.split('-').map(Number);
  return { made, att };
}

function normalizePlayerName(name){
  const parts = name.split(',').map(p => p.trim());
  if(parts.length === 2) name = `${parts[1]} ${parts[0]}`;
  return name.replace(/\./g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function asciiPlayerNameKey(name){
  return normalizePlayerName(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function loosePlayerNameKey(name){
  return asciiPlayerNameKey(name).replace(/[^a-z0-9]+/g, ' ').trim();
}

function pointsFromSplit(fg, tp, ft){
  const fgSplit = parseMadeAttempt(fg);
  const tpSplit = parseMadeAttempt(tp);
  const ftSplit = parseMadeAttempt(ft);
  return (2 * fgSplit.made) + tpSplit.made + ftSplit.made;
}

async function loadAdvancedRowsIndex(){
  if(!advancedRowsPromise){
    advancedRowsPromise = fetch('opponents/overall_data/wbb_d1_processed_players.csv')
      .then(r => r.text())
      .then(text => parseCsv(text));
  }
  return advancedRowsPromise;
}

async function loadAdvancedRowsFor(teamName){
  const rows = await loadAdvancedRowsIndex();
  const filtered = rows.filter(row => row.team === teamName);
  return Object.fromEntries(filtered.map(row => [normalizePlayerName(row.name), row]));
}

async function loadOpponentSeason(teamKey, season){
  const cfg = OPPONENT_TEAMS[teamKey];
  const base = `opponents/${cfg.folder}/${season}`;
  const [csv1Text, csv2Text, csv4Text, advancedRows] = await Promise.all([
    fetch(`${base}/csv1_game_index.csv`).then(r => r.text()),
    fetch(`${base}/csv2_boxscore_players.csv`).then(r => r.text()),
    fetch(`${base}/csv4_play_analysis.csv`).then(r => r.text()),
    loadAdvancedRowsFor(cfg.advancedName),
  ]);

  const csv1 = parseCsv(csv1Text);
  const csv2 = parseCsv(csv2Text);
  const csv4 = parseCsv(csv4Text);
  const teamName = cfg.boxscoreName;
  const nonD1GameIds = cfg.nonD1GameIds;

  const gameRows = csv1.filter(row => row.home_team === teamName || row.away_team === teamName);
  const playerRows = csv2.filter(row => row.team === teamName);
  const analysisRows = csv4.filter(row => row.team === teamName);

  const analysisByGame = Object.fromEntries(analysisRows.map(row => [row.game_id, row]));
  const boxRowsByGameTeam = {};
  csv2.forEach(row => {
    const key = `${row.game_id}::${row.team}`;
    if(!boxRowsByGameTeam[key]) boxRowsByGameTeam[key] = [];
    boxRowsByGameTeam[key].push(row);
  });
  const playerRowsByGame = {};
  playerRows.forEach(row => {
    if(!playerRowsByGame[row.game_id]) playerRowsByGame[row.game_id] = [];
    playerRowsByGame[row.game_id].push(row);
  });
  const totalsFor = (gameId, team) => (boxRowsByGameTeam[`${gameId}::${team}`] || [])
    .reduce((acc, playerRow) => {
      acc.fgm += Number(playerRow.fg_m || 0);
      acc.fga += Number(playerRow.fg_a || 0);
      acc.tpm += Number(playerRow['3p_m'] || 0);
      acc.tpa += Number(playerRow['3p_a'] || 0);
      acc.ftm += Number(playerRow.ft_m || 0);
      acc.fta += Number(playerRow.ft_a || 0);
      acc.oreb += Number(playerRow.oreb || 0);
      acc.dreb += Number(playerRow.dreb || 0);
      acc.ast += Number(playerRow.ast || 0);
      acc.to += Number(playerRow.to || 0);
      acc.stl += Number(playerRow.stl || 0);
      acc.blk += Number(playerRow.blk || 0);
      acc.pf += Number(playerRow.pf || 0);
      acc.pts += Number(playerRow.pts || 0);
      return acc;
    }, { fgm:0, fga:0, tpm:0, tpa:0, ftm:0, fta:0, oreb:0, dreb:0, ast:0, to:0, stl:0, blk:0, pf:0, pts:0 });

  const games = gameRows.map(row => {
    const teamIsHome = row.home_team === teamName;
    const oppName = teamIsHome ? row.away_team : row.home_team;
    const teamScore = Number(teamIsHome ? row.home_score : row.away_score);
    const oppScore = Number(teamIsHome ? row.away_score : row.home_score);
    const analysis = analysisByGame[row.game_id];
    const shooting = analysis ? parseMadeAttempt(analysis.total_fg) : { made: 0, att: 0 };
    const boxRows = playerRowsByGame[row.game_id] || [];
    const totals = boxRows.reduce((acc, playerRow) => {
      acc.reb += Number(playerRow.reb || 0);
      acc.ast += Number(playerRow.ast || 0);
      acc.to += Number(playerRow.to || 0);
      if(playerRow.player !== 'TEAM'){
        acc.fouls += Number(playerRow.pf || 0);
      }
      return acc;
    }, { reb: 0, ast: 0, to: 0, fouls: 0 });
    const teamTotals = totalsFor(row.game_id, teamName);
    const oppTotals = totalsFor(row.game_id, oppName);
    const quarterPoints = analysis ? ['q1', 'q2', 'q3', 'q4'].map(q =>
      pointsFromSplit(analysis[`${q}_fg`], analysis[`${q}_3p`], analysis[`${q}_ft`])
    ) : [0, 0, 0, 0];

    return {
      game_id: row.game_id,
      date: row.date,
      opp: oppName,
      home: row.home_away_neutral === 'home',
      pf: teamScore,
      pa: oppScore,
      fgm: shooting.made || teamTotals.fgm,
      fga: shooting.att || teamTotals.fga,
      tpm: teamTotals.tpm,
      tpa: teamTotals.tpa,
      ftm: teamTotals.ftm,
      fta: teamTotals.fta,
      oreb: teamTotals.oreb,
      dreb: teamTotals.dreb,
      reb: totals.reb,
      ast: totals.ast,
      to: totals.to,
      stl: teamTotals.stl,
      blk: teamTotals.blk,
      fouls: totals.fouls,
      oppFgm: oppTotals.fgm,
      oppFga: oppTotals.fga,
      oppTpm: oppTotals.tpm,
      oppTpa: oppTotals.tpa,
      oppFtm: oppTotals.ftm,
      oppFta: oppTotals.fta,
      oppOreb: oppTotals.oreb,
      oppDreb: oppTotals.dreb,
      oppReb: oppTotals.oreb + oppTotals.dreb,
      oppAst: oppTotals.ast,
      oppTo: oppTotals.to,
      oppStl: oppTotals.stl,
      oppBlk: oppTotals.blk,
      oppPf: oppTotals.pf,
      paintPts: Number(analysis?.pts_in_paint || 0),
      fastBreakPts: Number(analysis?.fast_break_pts || 0),
      secondChancePts: Number(analysis?.second_chance_pts || 0),
      ptsOffTurnovers: Number(analysis?.pts_off_turnovers || 0),
      benchPts: Number(analysis?.bench_pts || 0),
      quarterPoints,
      isD1: !nonD1GameIds.has(row.game_id),
      win: teamScore > oppScore,
    };
  });

  function aggregatePlayers(rows){
    const playersByKey = {};
    rows
      .filter(row => row.player !== 'TEAM')
      .forEach(row => {
        const key = row.player;
        if(!playersByKey[key]){
          playersByKey[key] = {
            num: row.jersey,
            name: row.player,
            pos: '—',
            gp: 0,
            minTotal: 0,
            fgm: 0, fga: 0, tpm: 0, tpa: 0, ftm: 0, fta: 0,
            oreb: 0, dreb: 0, ast: 0, stl: 0, blk: 0, to: 0, pts: 0,
            jerseyCounts: {},
          };
        }
        const player = playersByKey[key];
        player.jerseyCounts[row.jersey] = (player.jerseyCounts[row.jersey] || 0) + 1;
        player.gp += 1;
        player.minTotal += Number(row.min || 0);
        player.fgm += Number(row.fg_m || 0);
        player.fga += Number(row.fg_a || 0);
        player.tpm += Number(row['3p_m'] || 0);
        player.tpa += Number(row['3p_a'] || 0);
        player.ftm += Number(row.ft_m || 0);
        player.fta += Number(row.ft_a || 0);
        player.oreb += Number(row.oreb || 0);
        player.dreb += Number(row.dreb || 0);
        player.ast += Number(row.ast || 0);
        player.stl += Number(row.stl || 0);
        player.blk += Number(row.blk || 0);
        player.to += Number(row.to || 0);
        player.pts += Number(row.pts || 0);
      });

    return Object.values(playersByKey)
      .map(player => {
        const primaryJersey = Object.entries(player.jerseyCounts)
          .sort((a, b) => b[1] - a[1])[0]?.[0] || player.num;
        return {
          num: primaryJersey,
          name: player.name,
          pos: player.pos,
          gp: player.gp,
          min: Math.round((player.minTotal / Math.max(player.gp, 1)) * 10) / 10,
          fgm: player.fgm,
          fga: player.fga,
          tpm: player.tpm,
          tpa: player.tpa,
          ftm: player.ftm,
          fta: player.fta,
          oreb: player.oreb,
          dreb: player.dreb,
          ast: player.ast,
          stl: player.stl,
          blk: player.blk,
          to: player.to,
          pts: player.pts,
          advanced: advancedRows[normalizePlayerName(player.name)] || null,
        };
      })
      .sort((a, b) => b.pts - a.pts);
  }

  const players = aggregatePlayers(playerRows);
  const d1Players = aggregatePlayers(playerRows.filter(row => !nonD1GameIds.has(row.game_id)));
  const d1Games = games.filter(game => game.isD1);
  const d1GameMeta = Object.fromEntries(d1Games.map(game => [game.game_id, game]));
  const playerGameLogs = {};
  playerRows
    .filter(row => row.player !== 'TEAM' && !nonD1GameIds.has(row.game_id))
    .forEach(row => {
      const key = normalizePlayerName(row.player);
      const game = d1GameMeta[row.game_id];
      if(!game) return;
      if(!playerGameLogs[key]) playerGameLogs[key] = [];
      const fgm = Number(row.fg_m || 0);
      const fga = Number(row.fg_a || 0);
      const tpm = Number(row['3p_m'] || 0);
      const tpa = Number(row['3p_a'] || 0);
      const ftm = Number(row.ft_m || 0);
      const fta = Number(row.ft_a || 0);
      const oreb = Number(row.oreb || 0);
      const dreb = Number(row.dreb || 0);
      playerGameLogs[key].push({
        gameId: row.game_id,
        date: game.date,
        opp: game.opp,
        home: game.home,
        win: game.win,
        min: Number(row.min || 0),
        fgm, fga, tpm, tpa, ftm, fta,
        oreb, dreb,
        reb: oreb + dreb,
        ast: Number(row.ast || 0),
        stl: Number(row.stl || 0),
        blk: Number(row.blk || 0),
        to: Number(row.to || 0),
        pts: Number(row.pts || 0),
        fgPct: pct(fgm, fga),
        tpPct: pct(tpm, tpa),
        ftPct: pct(ftm, fta),
      });
    });

  return {
    name: cfg.name,
    short: cfg.short,
    mascot: cfg.mascot,
    players,
    games,
    d1Players,
    d1Games,
    playerGameLogs,
  };
}

function analysisTeam(team){
  if(team.d1Players && team.d1Games){
    return { ...team, players: team.d1Players, games: team.d1Games };
  }
  return team;
}

async function ensureTeamData(teamKey, season){
  const cacheKey = teamCacheKey(teamKey, season);
  if(teamDataCache[cacheKey] || !isDynamicTeam(teamKey) || !hasSeasonData(teamKey, season)){
    return teamDataCache[cacheKey] || TEAMS[teamKey];
  }
  if(!teamLoadCache[cacheKey]){
    teamLoadCache[cacheKey] = loadOpponentSeason(teamKey, season).then(data => {
      teamDataCache[cacheKey] = data;
      return data;
    });
  }
  return teamLoadCache[cacheKey];
}

function loadingCard(teamKey, season){
  return `<div class="card"><div class="card-title"><h3>Loading ${TEAMS[teamKey].name}</h3><span class="hint">${season}</span></div><p class="muted">Pulling the local ${TEAMS[teamKey].short} season data into the dashboard.</p></div>`;
}

function unavailableCard(teamKey, season){
  const fallback = preferredSeasonForTeam(teamKey, season);
  return `<div class="card"><div class="card-title"><h3>${TEAMS[teamKey].name}</h3><span class="hint">Season unavailable</span></div><p class="muted">This dashboard currently has ${TEAMS[teamKey].name} data for ${fallback} only.</p></div>`;
}

/* ============================= DERIVED STATS ============================= */
function pct(m,a){ return a>0 ? (m/a*100) : 0; }
function fmtPct(m,a){ return a>0 ? (m/a*100).toFixed(1)+'%' : '—'; }
function avg(sum,gp){ return gp>0 ? sum/gp : 0; }
function fmt1(n){ return n.toFixed(1); }

function seasonTotals(team){
  const p = team.players;
  const sum = k => p.reduce((s,x)=>s+x[k],0);
  const gp = Math.max(...p.map(x=>x.gp));
  const totals = {
    gp, fgm:sum('fgm'), fga:sum('fga'), tpm:sum('tpm'), tpa:sum('tpa'),
    ftm:sum('ftm'), fta:sum('fta'), oreb:sum('oreb'), dreb:sum('dreb'),
    ast:sum('ast'), stl:sum('stl'), blk:sum('blk'), to:sum('to'), pts:sum('pts'),
  };
  totals.reb = totals.oreb + totals.dreb;
  const g = team.games;
  const record = { w:g.filter(x=>x.win).length, l:g.filter(x=>!x.win).length };
  const oppPts = g.reduce((s,x)=>s+x.pa,0)/Math.max(g.length,1);
  return {...totals, record, gpFromGames:g.length, ppg:avg(totals.pts,gp), rpg:avg(totals.reb,gp),
    apg:avg(totals.ast,gp), topg:avg(totals.to,gp), stlpg:avg(totals.stl,gp), blkpg:avg(totals.blk,gp),
    oppPpg:oppPts, fgPct:pct(totals.fgm,totals.fga), tpPct:pct(totals.tpm,totals.tpa), ftPct:pct(totals.ftm,totals.fta)};
}

function d1GamesOnly(games, season = state.season){
  const bartData = BART_CACHE[bartSeasonYear(season)];
  const d1Names = bartData?.teamNames;
  if(!d1Names?.size) return games;
  return games.filter(game => d1Names.has(normTeamName(game.opp)));
}

/* Extends seasonTotals with the derived efficiency stats used on the
   Compare Teams page. When game-level box totals are available, use them so
   opponent shooting, rebounding rates, and forced-turnover rate are real
   box-score-derived values. */
function teamAdvancedStats(team, teamKey){
  team = teamStatsData(team, teamKey);
  const statsSeason = team.statsSeason || state.season;
  const fallback = seasonTotals(team);
  const bartData = BART_CACHE[bartSeasonYear(statsSeason)];
  const bart = bartData?.byTeam?.[bartTeamName(teamKey, team)];
  const assistedFgPct = bartTeamAssistedFgPct(teamKey, team, statsSeason);
  const allGames = team.games || [];
  const games = d1GamesOnly(allGames, statsSeason);
  const hasGameBox = games.some(game => game.oppFga !== undefined);
  if(!hasGameBox){
    const poss = fallback.gp>0 ? (fallback.fga - fallback.oreb + fallback.to + 0.44*fallback.fta) / fallback.gp : 0;
    const ppp = poss>0 ? fallback.ppg/poss : 0;
    const ortg = poss>0 ? (fallback.ppg/poss)*100 : 0;
    const drtg = poss>0 ? (fallback.oppPpg/poss)*100 : 0;
    const tovPct = poss>0 ? (fallback.topg/poss)*100 : 0;
    const astPct = fallback.fgm>0 ? (fallback.ast/fallback.fgm)*100 : 0;
    const plusMinus = fallback.ppg - fallback.oppPpg;
    const tsPct = (fallback.fga+0.44*fallback.fta)>0 ? (fallback.pts/(2*(fallback.fga+0.44*fallback.fta)))*100 : 0;
    const efgPct = fallback.fga>0 ? ((fallback.fgm + 0.5*fallback.tpm)/fallback.fga)*100 : 0;
    const twoPct = (fallback.fga-fallback.tpa)>0 ? ((fallback.fgm-fallback.tpm)/(fallback.fga-fallback.tpa))*100 : 0;
    const ftRate = fallback.fga>0 ? fallback.fta/fallback.fga : 0;
    const raw = {...fallback, poss, ppp, ortg, drtg, tovPct, astPct, assistedFgPct, plusMinus, tsPct, efgPct, twoPct, ftRate, drebPct:0, orebPct:0, oppFgPct:0, oppEfgPct:0, forcedTovPct:0};
    return addBartContext(raw, bart, bartData);
  }

  const sum = key => games.reduce((total, game) => total + Number(game[key] || 0), 0);
  const gp = games.length;
  const totals = {
    gp,
    record: { w: games.filter(game => game.win).length, l: games.filter(game => !game.win).length },
    pts: sum('pf'), oppPts: sum('pa'),
    fgm: sum('fgm'), fga: sum('fga'), tpm: sum('tpm'), tpa: sum('tpa'), ftm: sum('ftm'), fta: sum('fta'),
    oreb: sum('oreb'), dreb: sum('dreb'), ast: sum('ast'), stl: sum('stl'), blk: sum('blk'), to: sum('to'),
    oppFgm: sum('oppFgm'), oppFga: sum('oppFga'), oppTpm: sum('oppTpm'), oppTpa: sum('oppTpa'),
    oppFtm: sum('oppFtm'), oppFta: sum('oppFta'), oppOreb: sum('oppOreb'), oppDreb: sum('oppDreb'),
    oppTo: sum('oppTo'),
  };
  totals.reb = totals.oreb + totals.dreb;
  const ppg = avg(totals.pts, gp);
  const oppPpg = avg(totals.oppPts, gp);
  const possTotal = totals.fga - totals.oreb + totals.to + 0.44*totals.fta;
  const oppPossTotal = totals.oppFga - totals.oppOreb + totals.oppTo + 0.44*totals.oppFta;
  const poss = avg(possTotal, gp);
  const oppPoss = avg(oppPossTotal, gp);
  const ppp = poss>0 ? ppg/poss : 0;
  const ortg = poss>0 ? (ppg/poss)*100 : 0;
  const drtg = oppPoss>0 ? (oppPpg/oppPoss)*100 : 0;
  const tovPct = poss>0 ? (avg(totals.to, gp)/poss)*100 : 0;
  const astPct = totals.fgm>0 ? (totals.ast/totals.fgm)*100 : 0;
  const plusMinus = ppg - oppPpg;
  const tsPct = (totals.fga+0.44*totals.fta)>0 ? (totals.pts/(2*(totals.fga+0.44*totals.fta)))*100 : 0;
  const efgPct = totals.fga>0 ? ((totals.fgm + 0.5*totals.tpm)/totals.fga)*100 : 0;
  const oppEfgPct = totals.oppFga>0 ? ((totals.oppFgm + 0.5*totals.oppTpm)/totals.oppFga)*100 : 0;
  const twoPct = (totals.fga-totals.tpa)>0 ? ((totals.fgm-totals.tpm)/(totals.fga-totals.tpa))*100 : 0;
  const ftRate = totals.fga>0 ? totals.fta/totals.fga : 0;
  const drebPct = pct(totals.dreb, totals.dreb + totals.oppOreb);
  const orebPct = pct(totals.oreb, totals.oreb + totals.oppDreb);
  const oppFgPct = pct(totals.oppFgm, totals.oppFga);
  const forcedTovPct = oppPossTotal>0 ? (totals.oppTo/oppPossTotal)*100 : 0;
  const styleGames = games;
  const styleGp = styleGames.length;
  const styleSum = key => styleGames.reduce((total, game) => total + Number(game[key] || 0), 0);
  return addBartContext({
    ...totals,
    gpFromGames: gp,
    ppg, oppPpg,
    rpg: avg(totals.reb, gp), apg: avg(totals.ast, gp), topg: avg(totals.to, gp),
    stlpg: avg(totals.stl, gp), blkpg: avg(totals.blk, gp),
    fgPct: pct(totals.fgm, totals.fga), tpPct: pct(totals.tpm, totals.tpa), ftPct: pct(totals.ftm, totals.fta),
    poss, oppPoss, ppp, ortg, drtg, tovPct, astPct, assistedFgPct, plusMinus, tsPct, efgPct, oppEfgPct, twoPct, ftRate, drebPct, orebPct, oppFgPct, forcedTovPct,
    styleGameCount: styleGp,
    paintPpg: avg(styleSum('paintPts'), styleGp),
    fastBreakPpg: avg(styleSum('fastBreakPts'), styleGp),
    secondChancePpg: avg(styleSum('secondChancePts'), styleGp),
    ptsOffTurnoversPpg: avg(styleSum('ptsOffTurnovers'), styleGp),
    benchPpg: avg(styleSum('benchPts'), styleGp),
  }, bart, bartData);
}

function addBartContext(stats, bart, bartData){
  if(!bart) return {...stats, bart:null};
  const rows = bartData?.rows || [];
  const count = rows.length;
  return {
    ...stats,
    rawOrtg: stats.ortg,
    rawDrtg: stats.drtg,
    rawPoss: stats.poss,
    ortg: bart.adjoe,
    drtg: bart.adjde,
    adjEm: bart.adjoe - bart.adjde,
    poss: bart.adjt,
    barthag: bart.barthag,
    sos: bart.sos,
    ncsos: bart.ncsos,
    wab: bart.wab,
    bart,
    nationalRank: bart.rank,
    adjOffPct: rankPercentile(bart.oeRank, count),
    adjDefPct: rankPercentile(bart.deRank, count),
    adjTempoPct: valuePercentile(rows, 'adjt', bart.adjt),
    adjEmPct: valuePercentile(rows.map(row => ({...row, adjEm: row.adjoe - row.adjde})), 'adjEm', bart.adjoe - bart.adjde),
    barthagPct: rankPercentile(bart.rank, count),
    sosPct: valuePercentile(rows, 'sos', bart.sos),
    wabPct: rankPercentile(bart.wabRank, count),
  };
}

function playerPerGame(pl){
  if(pl.priorPerGame) return {...pl.priorPerGame};
  return {
    ppg:avg(pl.pts,pl.gp), rpg:avg(pl.oreb+pl.dreb,pl.gp), apg:avg(pl.ast,pl.gp),
    stlpg:avg(pl.stl,pl.gp), blkpg:avg(pl.blk,pl.gp), topg:avg(pl.to,pl.gp),
    fgPct:pct(pl.fgm,pl.fga), tpPct:pct(pl.tpm,pl.tpa), ftPct:pct(pl.ftm,pl.fta), mpg:pl.min, /* pl.min is already a per-game average in the mock data — don't divide by gp again */
  };
}
/* Effective FG% — weights made 3s at 1.5x, standard advanced-stat formula. */
function efgPct(pl){ return pl.fga>0 ? ((pl.fgm + 0.5*pl.tpm)/pl.fga*100) : 0; }
/* Assist-to-turnover ratio. */
function astToRatio(pl){ return pl.to>0 ? pl.ast/pl.to : pl.ast; }
/* Usage Rate — standard box-score estimate: share of a team's total plays
   (shot attempts + free-throw trips + turnovers) that a player used while
   on the floor, scaled by minutes share. Team minutes are approximated as
   a standard 40-minute college game (5 players) times games played, since
   we don't track actual team minutes in this schema. */
function usageRate(team, pl){
  const s = seasonTotals(team);
  const teamMin = 5*40*s.gp;
  const playerMin = pl.min*pl.gp;
  if(playerMin<=0 || s.gp<=0) return 0;
  const num = (pl.fga + 0.44*pl.fta + pl.to) * teamMin;
  const den = playerMin * (s.fga + 0.44*s.fta + s.to);
  return den>0 ? (num/den)*100 : 0;
}
function initials(name){ return name.split(' ').map(w=>w[0]).slice(0,2).join(''); }

/* Deterministic pseudo-random per-game series for a player's trend
   sparkline (illustrative only until real per-game rows are wired in).
   opts.decimals controls rounding precision (default 0, whole numbers);
   opts.min/opts.max clamp the range (default min:0, max:Infinity) — pass
   min:-Infinity for stats like plus/minus that can go negative. */
function seededSeries(seed, n, mean, spread, opts){
  opts = opts || {};
  const decimals = opts.decimals || 0;
  const lo = opts.min===undefined ? 0 : opts.min;
  const hi = opts.max===undefined ? Infinity : opts.max;
  let s = seed;
  const rnd = () => { s = (s*9301+49297)%233280; return s/233280; };
  const f = Math.pow(10, decimals);
  return Array.from({length:n},()=>{
    const v = Math.max(lo, Math.min(hi, mean + (rnd()-.5)*2*spread));
    return Math.round(v*f)/f;
  });
}

/* Deterministic pseudo-random single value from a string seed, mapped to [min,max].
   Used for "made up" illustrative stats (quarter splits, fouls, shot chart)
   so numbers stay stable across re-renders instead of flickering. */
function seededVal(seedStr, min, max){
  let s = 0;
  for(let i=0;i<seedStr.length;i++) s += seedStr.charCodeAt(i)*(i+7);
  s = (s*9301+49297)%233280;
  return min + (s/233280)*(max-min);
}

/* Made-up quarter-by-quarter scoring split that sums to the team's PPG. */
function hasQuarterPoints(g){ return Array.isArray(g.quarterPoints) && g.quarterPoints.length === 4; }
function quarterAverages(team){
  // Real quarter scores, averaged over the games that have them (a game with no
  // play-by-play has none, and is left out rather than counted as zeros).
  const withQ = team.games.filter(hasQuarterPoints);
  if(withQ.length){
    return [0,1,2,3].map(idx => avg(withQ.reduce((sum, g) => sum + g.quarterPoints[idx], 0), withQ.length));
  }
  const ppg = seasonTotals(team).ppg;
  const weights = [0,1,2,3].map(q => 0.85 + seededVal(team.short+'q'+q, 0, 0.3));
  const total = weights.reduce((a,b)=>a+b,0);
  return weights.map(wgt => (wgt/total)*ppg);
}

/* Made-up per-game team foul counts, aligned 1:1 with team.games. */
function foulsForGames(games){
  if(games.length && games.every(g => typeof g.fouls === 'number')){
    return games.map(g => g.fouls);
  }
  return games.map(g => Math.round(seededVal(g.date+g.opp, 12, 22)));
}

/* ============================= STATE / NAV ============================= */
const state = { view:'overview', team:'ucsd', season:CURRENT_ROSTER_SEASON, gameSort:{key:'date',dir:1},
  showLastSeasonStats:false,
  p1:{team:'ucsd',idx:0}, p2:{team:'ucsb',idx:0}, t1:'ucsd', t2:'ucsb',
  selectedPlayer:null, rosterCardPlayer:null, compareTeamPlayer:null, compareTeamsTab:'top5', comparePlayersTab:'radar', comparePerMode:'game', leaderTab:'scorers', playerStatKey:'pts', playerTrendWindow:'all', playerGameFocus:null, rosterMode:'pergame', rosterTableView:'main', shootingMode:'basic', rosterScrollLeft:0,
  rosterSortMain:{key:'ppg',dir:-1}, rosterSortShooting:{key:'tsPct',dir:-1}, rosterSortEfficiency:{key:'tsPct',dir:-1} };

const NAV = [
  {id:'overview', label:'Team Overview'},
  {id:'gamelog', label:'Game Log'},
  {id:'roster', label:'Players'},
  {id:'cplayers', label:'Compare Players'},
  {id:'cteams', label:'Compare Teams'},
];

function renderNav(){
  const nav = document.getElementById('nav');
  nav.innerHTML = '<div class="eyebrow nav-label">Views</div>' + NAV.map(v=>`
    <button class="nav-btn ${state.view===v.id?'active':''}" data-view="${v.id}">
      ${ICONS[v.id]}<span>${v.label}</span>
    </button>`).join('');
  nav.querySelectorAll('.nav-btn').forEach(b=>b.addEventListener('click',()=>{
    state.view = b.dataset.view; state.selectedPlayer=null; state.playerGameFocus=null; render();
  }));
}

function teamSelect(id, selected, opts){
  opts = opts || {};
  return `<select id="${id}" ${opts.attrs||''}>${TEAM_KEYS.map(k=>{
    const team = getTeamData(k, state.season);
    return `<option value="${k}" ${k===selected?'selected':''}>${team.name} ${opts.mascot?('· '+team.mascot):''}</option>`;
  }
  ).join('')}</select>`;
}

function seasonOptions(){
  const seasons = [];
  for(let startYear=2026; startYear >= 2019; startYear--){
    const end = String(startYear + 1).slice(-2);
    seasons.push(`${startYear}-${end}`);
  }
  return seasons;
}

function seasonSelect(id, selected){
  const opts = seasonOptions()
    .map(s => `<option value="${s}" ${s===selected?'selected':''}>${s}</option>`)
    .join('');
  return `<select id="${id}">${opts}</select>`;
}

/* ============================= TOPBAR ============================= */
function renderTopbar(){
  const bar = document.getElementById('topbar');
  const titles = {
    overview:['Team Overview','Season averages for your team'],
    gamelog:['Game Log','Every game this season, sortable'],
    roster:['Stats Page','Full roster with season per-game averages'],
    rostercards:['Roster Page','Visual player cards for the current roster'],
    cplayers:['Compare Players','Any two players, same team or different teams'],
    cteams:['Compare Teams','Season-long team stats, side by side'],
  };
  const [title,sub] = titles[state.view];
  let controls = '';
  if(['overview','gamelog','roster','rostercards'].includes(state.view)){
    controls = `
      <div class="topbar-controls">
        <span class="vslabel">Select Team</span>${teamSelect('team-picker', state.team)}
        <span class="vslabel">Select Season</span>${seasonSelect('season-picker', state.season)}
      </div>`;
  } else if(['cplayers','cteams'].includes(state.view)){
    controls = `
      <div class="topbar-controls">
        <span class="vslabel">Select Season</span>${seasonSelect('season-picker', state.season)}
      </div>`;
  }

  bar.innerHTML = `<div><h1>${title}</h1><div class="sub">${sub}</div></div>${controls}`;

  const tp = document.getElementById('team-picker');
  if(tp) tp.addEventListener('change', e=>{
    state.team = e.target.value;
    state.season = preferredSeasonForTeam(state.team, state.season);
    state.selectedPlayer = null;
    state.playerGameFocus = null;
    render();
  });

  const sp = document.getElementById('season-picker');
  if(sp) sp.addEventListener('change', async e=>{
    state.season = e.target.value;
    state.selectedPlayer = null;
    state.playerGameFocus = null;
    await loadSeason(state.season);
    render();
  });
}

/* ============================= LINE CHART (points trend) ============================= */
function lineChart(games, w, h){
  const pad = {l:30,r:14,t:14,b:22};
  const iw = w-pad.l-pad.r, ih = h-pad.t-pad.b;
  const vals = games.flatMap(g=>[g.pf,g.pa]);
  const max = Math.ceil(Math.max(...vals)/10)*10 + 5;
  const min = Math.max(0, Math.floor(Math.min(...vals)/10)*10 - 5);
  const x = i => pad.l + (games.length===1?0:i/(games.length-1))*iw;
  const y = v => pad.t + ih - ((v-min)/(max-min))*ih;
  const path = arr => arr.map((g,i)=> (i===0?'M':'L')+x(i).toFixed(1)+','+y(g).toFixed(1)).join(' ');
  const gridY = [0,.25,.5,.75,1].map(t=> min + t*(max-min));

  const pts = games.map((g,i)=>`<circle class="pt-a" cx="${x(i)}" cy="${y(g.pf)}" r="3" fill="var(--series-a)" data-i="${i}"/>
    <circle class="pt-b" cx="${x(i)}" cy="${y(g.pa)}" r="3" fill="var(--series-b)" data-i="${i}"/>`).join('');
  const hitW = games.length>1 ? iw/(games.length-1) : iw;

  return `<div class="chart-wrap" data-chart="trend">
    <svg class="chart" viewBox="0 0 ${w} ${h}">
      ${gridY.map(v=>`<line class="gridline" x1="${pad.l}" x2="${w-pad.r}" y1="${y(v)}" y2="${y(v)}"/><text class="axislabel" x="2" y="${y(v)+3}">${Math.round(v)}</text>`).join('')}
      <path d="${path(games.map(g=>g.pf))}" fill="none" stroke="var(--series-a)" stroke-width="2"/>
      <path d="${path(games.map(g=>g.pa))}" fill="none" stroke="var(--series-b)" stroke-width="2" stroke-dasharray="4 3"/>
      ${pts}
      <line id="hoverline" class="hover-x" x1="0" x2="0" y1="${pad.t}" y2="${h-pad.b}"/>
      ${games.map((g,i)=>`<rect class="hit" x="${x(i)-hitW/2}" y="${pad.t}" width="${hitW}" height="${ih}" data-i="${i}"/>`).join('')}
    </svg>
  </div>`;
}
function wireTrendChart(container, games){
  const wrap = container.querySelector('[data-chart="trend"]');
  if(!wrap) return;
  const svg = wrap.querySelector('svg');
  const tooltip = document.getElementById('tooltip');
  const hoverline = wrap.querySelector('#hoverline');
  svg.querySelectorAll('.hit').forEach(hit=>{
    hit.addEventListener('mouseenter', ()=>{
      const i = +hit.dataset.i, g = games[i];
      const cA = svg.querySelector(`.pt-a[data-i="${i}"]`);
      hoverline.setAttribute('x1', cA.getAttribute('cx')); hoverline.setAttribute('x2', cA.getAttribute('cx'));
      hoverline.style.opacity = 1;
      const rect = svg.getBoundingClientRect(), wrapAbs = wrap.getBoundingClientRect();
      const px = (cA.getAttribute('cx')/svg.viewBox.baseVal.width)*rect.width;
      const py = (cA.getAttribute('cy')/svg.viewBox.baseVal.height)*rect.height;
      tooltip.innerHTML = `<div>${g.win?'W':'L'} ${g.pf}–${g.pa} <span class="t-sub">vs ${g.opp}</span></div>`;
      tooltip.style.transform = 'translate(-50%,-125%)';
      tooltip.style.left = (wrapAbs.left+window.scrollX+px)+'px'; tooltip.style.top = (wrapAbs.top+window.scrollY+py)+'px';
      tooltip.classList.add('show');
    });
    hit.addEventListener('mouseleave', ()=>{ hoverline.style.opacity=0; tooltip.classList.remove('show'); });
  });
}

/* ============================= QUARTER-BY-QUARTER BAR CHART ============================= */
function quarterBarChart(quarters, w, h){
  const pad = {l:26,r:10,t:16,b:22};
  const iw = w-pad.l-pad.r, ih = h-pad.t-pad.b;
  const max = Math.ceil(Math.max(...quarters)/5)*5 + 5;
  const gap = iw/quarters.length, bw = gap*0.64;
  const gridY = [0,.5,1].map(t=>t*max);
  const bars = quarters.map((v,i)=>{
    const bh = (v/max)*ih;
    const x = pad.l + i*gap + (gap-bw)/2;
    const y = pad.t + ih - bh;
    return `<rect class="quarter-bar" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="8" fill="var(--series-a)" data-i="${i}"/>
      <text class="axislabel quarter-axislabel" x="${(x+bw/2).toFixed(1)}" y="${h-4}" text-anchor="middle">Q${i+1}</text>
      <text class="quarter-val" x="${(x+bw/2).toFixed(1)}" y="${(y-8).toFixed(1)}" text-anchor="middle">${v.toFixed(1)}</text>
      <rect class="hit" x="${x.toFixed(1)}" y="${pad.t}" width="${bw.toFixed(1)}" height="${ih}" data-i="${i}" fill="transparent"/>`;
  }).join('');
  return `<div class="chart-wrap" data-chart="quarters">
    <svg class="chart" viewBox="0 0 ${w} ${h}">
      ${gridY.map(v=>`<line class="gridline" x1="${pad.l}" x2="${w-pad.r}" y1="${(pad.t+ih-(v/max)*ih).toFixed(1)}" y2="${(pad.t+ih-(v/max)*ih).toFixed(1)}"/>`).join('')}
      ${bars}
    </svg>
  </div>`;
}
function wireQuarterChart(container, quarters){
  const wrap = container.querySelector('[data-chart="quarters"]');
  if(!wrap) return;
  const svg = wrap.querySelector('svg');
  const tooltip = document.getElementById('tooltip');
  svg.querySelectorAll('.hit').forEach(hit=>{
    hit.addEventListener('mouseenter', ()=>{
      const i = +hit.dataset.i;
      const bar = svg.querySelector(`.quarter-bar[data-i="${i}"]`);
      const rect = svg.getBoundingClientRect(), wrapAbs = wrap.getBoundingClientRect();
      const px = ((Number(bar.getAttribute('x')) + Number(bar.getAttribute('width')) / 2)/svg.viewBox.baseVal.width)*rect.width;
      const py = (Number(bar.getAttribute('y'))/svg.viewBox.baseVal.height)*rect.height;
      tooltip.innerHTML = `<div>Q${i+1}: ${quarters[i].toFixed(1)} points</div>`;
      tooltip.style.transform = 'translate(-50%,-125%)';
      tooltip.style.left = (wrapAbs.left+window.scrollX+px)+'px';
      tooltip.style.top = (wrapAbs.top+window.scrollY+py)+'px';
      tooltip.classList.add('show');
    });
    hit.addEventListener('mouseleave', ()=>{ tooltip.classList.remove('show'); });
  });
}

/* ============================= TEAM FOULS PER GAME CHART ============================= */
function foulsChart(games, w, h){
  const fouls = foulsForGames(games);
  const pad = {l:26,r:10,t:14,b:22};
  const iw = w-pad.l-pad.r, ih = h-pad.t-pad.b;
  const max = Math.max(...fouls)+2, min = Math.max(0, Math.min(...fouls)-2);
  const x = i => pad.l + (games.length===1?0:i/(games.length-1))*iw;
  const y = v => pad.t + ih - ((v-min)/(max-min))*ih;
  const path = fouls.map((v,i)=>(i===0?'M':'L')+x(i).toFixed(1)+','+y(v).toFixed(1)).join(' ');
  const gridY = [0,.5,1].map(t=>min+t*(max-min));
  const hitW = games.length>1 ? iw/(games.length-1) : iw;
  const dots = games.map((g,i)=>`<circle class="foul-pt" cx="${x(i)}" cy="${y(fouls[i])}" r="3.5" fill="${g.win?'var(--good)':'var(--critical)'}" data-i="${i}"/>`).join('');

  return `<div class="chart-wrap" data-chart="fouls">
    <svg class="chart" viewBox="0 0 ${w} ${h}">
      ${gridY.map(v=>`<line class="gridline" x1="${pad.l}" x2="${w-pad.r}" y1="${y(v)}" y2="${y(v)}"/><text class="axislabel" x="1" y="${y(v)+3}">${Math.round(v)}</text>`).join('')}
      <path d="${path}" fill="none" stroke="var(--series-a)" stroke-width="2"/>
      ${dots}
      <line id="foul-hoverline" class="hover-x" x1="0" x2="0" y1="${pad.t}" y2="${h-pad.b}"/>
      ${games.map((g,i)=>`<rect class="hit" x="${x(i)-hitW/2}" y="${pad.t}" width="${hitW}" height="${ih}" data-i="${i}"/>`).join('')}
    </svg>
  </div>`;
}
function wireFoulsChart(container, games){
  const wrap = container.querySelector('[data-chart="fouls"]');
  if(!wrap) return;
  const svg = wrap.querySelector('svg');
  const tooltip = document.getElementById('tooltip');
  const hoverline = wrap.querySelector('#foul-hoverline');
  const fouls = foulsForGames(games);
  svg.querySelectorAll('.hit').forEach(hit=>{
    hit.addEventListener('mouseenter', ()=>{
      const i = +hit.dataset.i, g = games[i];
      const pt = svg.querySelector(`.foul-pt[data-i="${i}"]`);
      hoverline.setAttribute('x1', pt.getAttribute('cx')); hoverline.setAttribute('x2', pt.getAttribute('cx'));
      hoverline.style.opacity = 1;
      const rect = svg.getBoundingClientRect(), wrapAbs = wrap.getBoundingClientRect();
      const px = (pt.getAttribute('cx')/svg.viewBox.baseVal.width)*rect.width;
      const py = (pt.getAttribute('cy')/svg.viewBox.baseVal.height)*rect.height;
      tooltip.innerHTML = `<div>${g.win?'W':'L'} ${fouls[i]} fouls <span class="t-sub">vs ${g.opp}</span></div>`;
      tooltip.style.transform = 'translate(-50%,-125%)';
      tooltip.style.left = (wrapAbs.left+window.scrollX+px)+'px'; tooltip.style.top = (wrapAbs.top+window.scrollY+py)+'px';
      tooltip.classList.add('show');
    });
    hit.addEventListener('mouseleave', ()=>{ hoverline.style.opacity=0; tooltip.classList.remove('show'); });
  });
}

/* ============================= VIEW: OVERVIEW ============================= */
function teamSectionTabs(){
  const tabs = [
    {id:'overview', label:'Team Summary'},
    {id:'roster', label:'Stats Page'},
    {id:'rostercards', label:'Roster Page'},
  ];
  return `<div class="team-section-tabs" role="tablist" aria-label="Team section views">
    ${tabs.map(tab=>`<button class="team-section-tab ${state.view===tab.id?'active':''}" data-team-view="${tab.id}" role="tab" aria-selected="${state.view===tab.id}">${tab.label}</button>`).join('')}
  </div>`;
}

function rosterCardPalette(teamKey){
  const palettes = {
    lmu: {bg:'linear-gradient(180deg,#182b49 0%,#102039 100%)', border:'#c8a14d', accent:'#f1c75b', accentSoft:'rgba(241,199,91,.18)'},
    ucsd: {bg:'linear-gradient(180deg,#182b49 0%,#102039 100%)', border:'#c8a14d', accent:'#f1c75b', accentSoft:'rgba(241,199,91,.18)'},
    ucirvine: {bg:'linear-gradient(180deg,#0e4578 0%,#0b2e50 100%)', border:'#f0b53a', accent:'#ffd36f', accentSoft:'rgba(255,211,111,.18)'},
    washington: {bg:'linear-gradient(180deg,#4b2e83 0%,#331f5c 100%)', border:'#b7a57a', accent:'#e8dcb0', accentSoft:'rgba(232,220,176,.18)'},
    usandiego: {bg:'linear-gradient(180deg,#003b71 0%,#00274d 100%)', border:'#83b2d6', accent:'#a9cbe8', accentSoft:'rgba(169,203,232,.18)'},
    portlandstate: {bg:'linear-gradient(180deg,#154734 0%,#0d3024 100%)', border:'#b8b8b8', accent:'#e8e8e8', accentSoft:'rgba(232,232,232,.18)'},
    usf: {bg:'linear-gradient(180deg,#00543c 0%,#003a29 100%)', border:'#fdbb30', accent:'#ffd166', accentSoft:'rgba(255,209,102,.18)'},
    nau: {bg:'linear-gradient(180deg,#002554 0%,#001938 100%)', border:'#ffc72c', accent:'#ffd966', accentSoft:'rgba(255,217,102,.18)'},
  };
  return palettes[teamKey] || {bg:'linear-gradient(180deg,#182b49 0%,#102039 100%)', border:'#c8a14d', accent:'#f1c75b', accentSoft:'rgba(241,199,91,.18)'};
}

function rosterPageCards(team){
  const leaders = [...team.players]
    .map((player, idx) => ({ player, idx, pg: playerPerGame(player) }))
    .sort((a, b) => b.pg.mpg - a.pg.mpg);
  const palette = rosterCardPalette(state.team);
  return `<div class="roster-page-grid">
    ${leaders.map(({player, idx, pg}, rank)=>{
      const headshot = playerHeadshot(state.team, player.name);
      const archetype = playerArchetype(state.team, team, player);
      const roleLabel = displayCompactPlayerRole(state.team, team, player);
      return `<button class="roster-spotlight-card" data-roster-card="${idx}" style="--card-bg:${palette.bg};--card-border:${palette.border};--card-accent:${palette.accent};--card-accent-soft:${palette.accentSoft};">
        <div class="roster-spotlight-top">
          <span class="roster-spotlight-rank">#${player.num}</span>
          <span class="roster-spotlight-season">${roleLabel}</span>
        </div>
        <div class="roster-spotlight-art">
          <div class="roster-spotlight-logo">${avatarContent(state.team, team.short)}</div>
          ${headshot
            ? `<img class="roster-spotlight-photo" src="${headshot}" alt="${displayPlayerName(player.name)} headshot" referrerpolicy="no-referrer" onerror="this.replaceWith(document.createRange().createContextualFragment('<div class=&quot;roster-spotlight-monogram&quot;>${initials(displayPlayerName(player.name))}</div>'))">`
            : `<div class="roster-spotlight-monogram">${initials(displayPlayerName(player.name))}</div>`}
        </div>
        <div class="roster-spotlight-name">${displayPlayerName(player.name)}</div>
        ${priorStatsLabel(player) ? `<div class="prior-stats-label">${rosterText(priorStatsLabel(player))}</div>` : ''}
        ${archetypePill(archetype, 'roster-spotlight-archetype')}
        <div class="roster-spotlight-stats">
          <div class="roster-spotlight-stat"><span>PPG</span><strong>${player.statsUnavailable ? '—' : fmt1(pg.ppg)}</strong></div>
          <div class="roster-spotlight-stat"><span>RPG</span><strong>${player.statsUnavailable ? '—' : fmt1(pg.rpg)}</strong></div>
          <div class="roster-spotlight-stat"><span>APG</span><strong>${player.statsUnavailable ? '—' : fmt1(pg.apg)}</strong></div>
          <div class="roster-spotlight-stat"><span>MPG</span><strong>${player.statsUnavailable ? '—' : fmt1(pg.mpg)}</strong></div>
        </div>
      </button>`;
    }).join('')}
  </div>`;
}

function viewRosterCards(){
  if(!hasSeasonData(state.team, state.season)) return unavailableCard(state.team, state.season);
  const baseTeam = getTeamData(state.team, state.season);
  if(isDynamicTeam(state.team) && !baseTeam.players.length){
    ensureTeamData(state.team, state.season).then(()=>render());
    return loadingCard(state.team, state.season);
  }
  const team = analysisTeam(baseTeam);
  return `
    ${teamSectionTabs()}
    ${rosterPageCards(team)}
    ${state.rosterCardPlayer && state.rosterCardPlayer.team===state.team ? playerModal(team, state.rosterCardPlayer.idx, 'rosterCardPlayer') : ''}
  `;
}

function playerModal(team, idx, stateKey){
  return `<div class="roster-modal-backdrop" data-player-modal-close="${stateKey}">
    <div class="roster-modal-shell player-modal-shell" role="dialog" aria-modal="true" aria-label="${displayPlayerName(team.players[idx].name)} profile" data-player-modal-shell>
      <button class="roster-modal-close" type="button" data-player-modal-button="${stateKey}" aria-label="Close player window">×</button>
      ${playerDetail(team, idx, stateKey)}
    </div>
  </div>`;
}

function overviewTiles(team){
  team = teamStatsData(team);
  if(team.rosterOnly) return `<div class="tiles team-summary-tiles">${['Record','PPG','Opp PPG','Reb / gm','Ast / gm','FG%','3P%','TO / gm'].map(label => `<div class="tile"><div class="eyebrow">${label}</div><div class="val num">—</div></div>`).join('')}</div>`;
  const s = seasonTotals(team);
  const tile = (label,val,unit)=>`<div class="tile"><div class="eyebrow">${label}</div><div class="val num">${val}${unit?`<small>${unit}</small>`:''}</div></div>`;
  return `<div class="tiles team-summary-tiles">
    ${tile('Record', s.record.w+'–'+s.record.l)}
    ${tile('PPG', fmt1(s.ppg))}
    ${tile('Opp PPG', fmt1(s.oppPpg))}
    ${tile('Reb / gm', fmt1(s.rpg))}
    ${tile('Ast / gm', fmt1(s.apg))}
    ${tile('FG%', s.fgPct.toFixed(1),'%')}
    ${tile('3P%', s.tpPct.toFixed(1),'%')}
    ${tile('TO / gm', fmt1(s.topg))}
  </div>`;
}

/* Official Big West standings, scraped from bigwest.org by
   scripts/fetch_bigwest_standings.py into data/standings.json (site order already
   applies the conference tiebreakers). Includes former/current members that
   aren't dashboard teams, so those rows fall back to initials instead of a logo. */
let STANDINGS = null;
async function loadStandings(){
  if(STANDINGS) return STANDINGS;
  try {
    const res = await fetch(`data/standings.json?v=${DATA_VERSION}`);
    STANDINGS = res.ok ? await res.json() : { seasons: {} };
  } catch(err){
    STANDINGS = { seasons: {} };
  }
  return STANDINGS;
}

const STANDINGS_TEAM_KEYS = {
  'UC San Diego':'ucsd', 'UC Irvine':'ucirvine', 'Cal Poly':'calpoly', 'Cal State Bakersfield':'csub',
  'Cal State Fullerton':'csuf', 'CSUN':'csun', 'Long Beach State':'csulb', 'UC Riverside':'ucr', 'UC Santa Barbara':'ucsb',
};
const STANDINGS_SHORT = {
  'UC Davis':'UCD', "Hawai'i":'HAW', 'California Baptist':'CBU', 'Sacramento State':'SAC', 'Utah Valley':'UVU',
};

function standingsCard(season = state.season){
  const rows = STANDINGS?.seasons?.[season];
  if(!rows?.length){
    return `<div class="card stretch"><div class="card-title"><h3>Big West Standings</h3></div><p class="muted">Conference standings aren't available for ${season}.</p></div>`;
  }
  return `<div class="card stretch standings-card">
    <div class="card-title"><h3>Big West Standings</h3><span class="hint">${season} conference play</span></div>
    <div class="standings-head"><span>#</span><span>Team</span><span>Conf</span><span>Overall</span></div>
    <div class="standings-list">
      ${rows.map((r, i) => {
        const key = STANDINGS_TEAM_KEYS[r.school];
        const short = key ? (TEAMS[key]?.short || r.school) : (STANDINGS_SHORT[r.school] || r.school.split(' ').map(w => w[0]).join('').slice(0, 4).toUpperCase());
        return `<div class="standings-row ${key && key === state.team ? 'is-selected' : ''}">
        <span class="standings-rank num">${i + 1}</span>
        <span class="standings-team">
          <span class="standings-logo">${key ? avatarContent(key, short) : short}</span>
          <span class="standings-team-text">
            <span class="standings-name">${r.school}</span>
            <span class="standings-bar" title="${r.conf} in conference play"><span style="width:${(r.confPct * 100).toFixed(1)}%"></span></span>
          </span>
        </span>
        <span class="num standings-rec">${r.conf.replace('-', '–')}</span>
        <span class="num standings-rec muted">${r.overall.replace('-', '–')}</span>
      </div>`;
      }).join('')}
    </div>
    <p class="standings-note">Official standings from bigwest.org.</p>
  </div>`;
}

function viewOverview(){
  if(!hasSeasonData(state.team, state.season)) return unavailableCard(state.team, state.season);
  const baseTeam = getTeamData(state.team, state.season);
  if(baseTeam.rosterOnly) return currentSeasonOverview(baseTeam);
  if(isDynamicTeam(state.team) && !baseTeam.games.length){
    ensureTeamData(state.team, state.season).then(()=>render());
    return loadingCard(state.team, state.season);
  }
  const team = analysisTeam(baseTeam);
  const quarters = quarterAverages(team);
  const fouls = foulsForGames(team.games);
  const noGames = !team.games.length;
  const avgFouls = noGames ? 0 : fouls.reduce((a,b)=>a+b,0)/fouls.length;
  const emptyChart = `<div class="trend-empty trend-empty--compact"><strong>No games played yet</strong><span>This fills in after ${team.short}'s first official game of ${state.season}.</span></div>`;
  const scorers = [...team.players].sort((a,b)=>b.pts-a.pts);
  const rebounders = [...team.players].sort((a,b)=>(b.oreb+b.dreb)-(a.oreb+a.dreb));
  const assisters = [...team.players].sort((a,b)=>b.ast-a.ast);

  const tile = (label,val,unit)=>`<div class="tile"><div class="eyebrow">${label}</div><div class="val num">${val}${unit?`<small>${unit}</small>`:''}</div></div>`;

  const LEADER_TABS = [
    {key:'scorers', label:'Top Scorers', list:scorers, statKey:'ppg', statLabel:'PPG', fmt:fmt1},
    {key:'rebounders', label:'Top Rebounders', list:rebounders, statKey:'rpg', statLabel:'RPG', fmt:fmt1},
    {key:'playmakers', label:'Top Playmakers', list:assisters, statKey:'apg', statLabel:'APG', fmt:fmt1},
  ];
  const leaderCard = (tabs, activeKey)=>{
    const active = tabs.find(t=>t.key===activeKey) || tabs[0];
    return `
      <div class="card stretch">
        <div class="card-title"><h3>Roster Leaders</h3><span class="hint">Full roster</span></div>
        <div class="tab-row">
          ${tabs.map(t=>`<button class="tab-btn ${t.key===active.key?'active':''}" data-tab="${t.key}">${t.label}</button>`).join('')}
        </div>
        <div class="leaderboard-list">
          ${active.list.map((p,i)=>`
            <div class="leader-row" style="${i<active.list.length-1?'border-bottom:1px solid var(--border);':''}">
              <span class="muted num leader-rank">${i+1}</span>
              <span class="leader-face">${rotationPhotoHtml(state.team, p)}</span>
              <span class="jersey">${p.num}</span>
              <span class="leader-name">${displayPlayerName(p.name)}</span>
              <span class="num leader-stat">${active.fmt(playerPerGame(p)[active.statKey])}</span>
              <span class="stat-unit">${active.statLabel}</span>
            </div>`).join('')}
        </div>
      </div>`;
  };

  return `
    ${overviewTiles(team)}

    <div class="grid-3">
      <div class="card">
        <div class="card-title">
          <h3>Points Scored vs Allowed</h3>
          <div class="legend">
            <span class="legend-item"><span class="swatch" style="background:var(--series-a)"></span>${team.short}</span>
            <span class="legend-item"><span class="swatch" style="background:var(--series-b);border-radius:0;height:2px;"></span>Opponent</span>
          </div>
        </div>
        <div id="trend-holder">${noGames ? emptyChart : lineChart(team.games, 360, 190)}</div>
      </div>
      <div class="card">
        <div class="card-title"><h3>Average Points per Quarter</h3><span class="hint">${(()=>{ const nq = team.games.filter(hasQuarterPoints).length; return nq && nq < team.games.length ? `Season · ${nq} of ${team.games.length} games` : 'Season'; })()}</span></div>
        ${noGames ? emptyChart : quarterBarChart(quarters, 360, 190)}
      </div>
      <div class="card">
        <div class="card-title"><h3>Team Fouls per Game</h3><span class="hint">${noGames ? 'No games yet' : `Avg ${fmt1(avgFouls)} · dot = W/L`}</span></div>
        ${noGames ? emptyChart : foulsChart(team.games, 360, 190)}
      </div>
    </div>

    <div class="grid-2-even">
      ${leaderCard(LEADER_TABS, state.leaderTab)}
      ${standingsCard()}
    </div>
  `;
}

/* Show each leaderboard's scrollbar only while actively scrolling; fade it
   back out ~800ms after the last scroll event. */
function wireLeaderboardScroll(container){
  container.querySelectorAll('.leaderboard-list').forEach(list=>{
    let hideTimer = null;
    list.addEventListener('scroll', ()=>{
      list.classList.add('scrolling');
      clearTimeout(hideTimer);
      hideTimer = setTimeout(()=> list.classList.remove('scrolling'), 800);
    }, {passive:true});
  });
}

/* Switch which stat list (scorers/rebounders/playmakers) the combined
   leaderboard card is showing. */
function wireLeaderTabs(container){
  container.querySelectorAll('.tab-btn').forEach(btn=>btn.addEventListener('click',()=>{
    state.leaderTab = btn.dataset.tab; render();
  }));
}

function wireTeamSectionTabs(container){
  container.querySelectorAll('[data-team-view]').forEach(btn=>btn.addEventListener('click', ()=>{
    state.view = btn.dataset.teamView;
    render();
  }));
}

/* ============================= VIEW: GAME LOG ============================= */
const GAME_COLS = [
  {key:'date', label:'Date'}, {key:'opp', label:'Opponent'}, {key:'loc', label:'Loc'},
  {key:'result', label:'Result'}, {key:'fgpct', label:'FG%', num:true},
  {key:'reb', label:'Reb', num:true}, {key:'ast', label:'Ast', num:true}, {key:'to', label:'TO', num:true},
];
function viewGameLog(){
  if(!hasSeasonData(state.team, state.season)) return unavailableCard(state.team, state.season);
  const team = teamStatsData(getTeamData(state.team, state.season));
  if(isDynamicTeam(state.team) && !team.games.length){
    ensureTeamData(state.team, state.season).then(()=>render());
    return loadingCard(state.team, state.season);
  }
  /* A season in progress lists the played games (with box scores) and then the rest of the
     schedule: every scheduled date with no played game yet. Before the first game that is just
     the schedule; completed seasons have no schedule, so they list only played games. */
  const playedDates = new Set(team.games.map(g=>g.date));
  /* A scheduled date on or before the latest game anywhere in the season's data, with no
     result for this team, was not played as a counted game (exhibition, postponed or
     canceled): list it as "No result", not as upcoming. */
  const gamesThrough = Object.values(SEASON_CACHE[state.season] || {})
    .reduce((m, t)=>(t.games || []).reduce((mm, g)=>g.date > mm ? g.date : mm, m), '');
  const unplayed = (team.schedule || []).filter(g=>!playedDates.has(g.date));
  const toRow = (g, noResult)=>({
    date:g.date, opp:g.opp, home:g.home==='home', locCode:g.home==='home' ? 'H' : g.home==='away' ? 'A' : 'N',
    scheduled:true, noResult, time:g.time, conf:g.conf, pf:0, pa:0, win:false, fgm:0, fga:0, reb:0, ast:0, to:0,
  });
  const notCounted = unplayed.filter(g=>gamesThrough && g.date <= gamesThrough).map(g=>toRow(g, true));
  const upcoming = unplayed.filter(g=>!(gamesThrough && g.date <= gamesThrough)).map(g=>toRow(g, false));
  const scheduled = !team.games.length && upcoming.length > 0;   // nothing played yet
  const inProgress = team.games.length > 0 && upcoming.length > 0;
  const sourceGames = [...team.games, ...notCounted, ...upcoming];
  let rows = sourceGames.map(g=>({...g, fgpct:pct(g.fgm,g.fga)}));
  const {key,dir} = state.gameSort;
  const sortVal = g => key==='result' ? (g.win?1:0) : key==='loc' ? (g.home?1:0) : key==='opp' ? g.opp : g[key];
  rows = rows.sort((a,b)=>{ const av=sortVal(a), bv=sortVal(b); return av<bv?-1*dir:av>bv?1*dir:0; });

  return `
    <div class="card">
      <div class="card-title"><h3>${team.name} · ${inProgress ? `${team.games.length} played · ${upcoming.length} upcoming${notCounted.length ? ` · ${notCounted.length} no result` : ''}` : `${sourceGames.length} ${scheduled ? 'scheduled games' : 'games'}`}</h3><span class="hint">${scheduled ? 'Results and box scores fill in as games are played' : inProgress ? "Click a played game for its box score" : "Click a row for that game's box score"}</span></div>
      <div class="table-wrap">
        <table>
          <thead><tr>${GAME_COLS.map(c=>`<th class="${c.num?'num':''}"><button class="th-sort" data-key="${c.key}">${c.label} ${key===c.key?(dir>0?'↑':'↓'):''}</button></th>`).join('')}</tr></thead>
          <tbody>
            ${team.rosterOnly && !scheduled ? `<tr><td colspan="${GAME_COLS.length}"><div class="trend-empty"><strong>Game data not yet imported</strong><span>The ${state.season} roster is ready. Game logs will appear here when added.</span></div></td></tr>` : ''}
            ${rows.map(g=>`
              <tr class="${g.scheduled ? '' : 'clickable'}" data-date="${g.date}">
                <td class="muted">${g.date}</td>
                <td class="rowname">${g.opp}${g.conf ? ' <span class="muted">· Conf</span>' : ''}</td>
                <td class="muted">${g.locCode || (g.home?'H':'A')}</td>
                <td>${g.noResult
                  ? `<span class="muted" title="No result in the game data: exhibition, postponed or canceled. Not counted in the record or stats.">No result*</span>`
                  : g.scheduled
                  ? `<span class="muted">${g.time || 'TBD'}</span>`
                  : `<span class="pill ${g.win?'win':'loss'}">${g.win?'W':'L'}</span> <span class="num">${g.pf}–${g.pa}</span>`}</td>
                <td class="num">${g.scheduled ? '—' : g.fgpct.toFixed(1)+'%'}</td>
                <td class="num">${g.scheduled ? '—' : g.reb}</td>
                <td class="num">${g.scheduled ? '—' : g.ast}</td>
                <td class="num">${g.scheduled ? '—' : g.to}</td>
              </tr>
              ${g.scheduled ? '' : `<tr class="boxrow" data-boxfor="${g.date}" style="display:none;"><td colspan="${GAME_COLS.length}" style="background:var(--surface-2);padding:14px 16px;">
                <div class="eyebrow" style="margin-bottom:8px;">Team box · ${g.home?'vs':'@'} ${g.opp}</div>
                <div class="tiles" style="grid-template-columns:repeat(5,1fr)">
                  <div class="tile"><div class="eyebrow">FG</div><div class="val num" style="font-size:16px;">${g.fgm}-${g.fga}</div></div>
                  <div class="tile"><div class="eyebrow">Reb</div><div class="val num" style="font-size:16px;">${g.reb}</div></div>
                  <div class="tile"><div class="eyebrow">Ast</div><div class="val num" style="font-size:16px;">${g.ast}</div></div>
                  <div class="tile"><div class="eyebrow">TO</div><div class="val num" style="font-size:16px;">${g.to}</div></div>
                  <div class="tile"><div class="eyebrow">Final</div><div class="val num" style="font-size:16px;">${g.pf}-${g.pa}</div></div>
                </div>
              </td></tr>`}
            `).join('')}
          </tbody>
        </table>
      </div>
      ${notCounted.length ? `<div class="hint" style="margin-top:8px;">* No result in the game data: an exhibition, or a game that was postponed or canceled. Not counted in the record or stats.</div>` : ''}
    </div>
  `;
}
function wireGameLog(container){
  container.querySelectorAll('.th-sort').forEach(b=>b.addEventListener('click',()=>{
    const key = b.dataset.key;
    state.gameSort = { key, dir: state.gameSort.key===key ? -state.gameSort.dir : 1 };
    render();
  }));
  container.querySelectorAll('tr.clickable').forEach(row=>row.addEventListener('click',()=>{
    const boxrow = container.querySelector(`tr.boxrow[data-boxfor="${row.dataset.date}"]`);
    const open = boxrow.style.display !== 'none';
    container.querySelectorAll('tr.boxrow').forEach(r=>r.style.display='none');
    boxrow.style.display = open ? 'none' : 'table-row';
  }));
}

/* ============================= VIEW: ROSTER / PLAYER DETAIL ============================= */
function viewRoster(){
  if(!hasSeasonData(state.team, state.season)) return unavailableCard(state.team, state.season);
  const baseTeam = getTeamData(state.team, state.season);
  if(isDynamicTeam(state.team) && !baseTeam.players.length){
    ensureTeamData(state.team, state.season).then(()=>render());
    return loadingCard(state.team, state.season);
  }
  const team = analysisTeam(baseTeam);
  const summary = rosterGrid(team);
  if(state.selectedPlayer && state.selectedPlayer.team===state.team){
    return summary + playerModal(team, state.selectedPlayer.idx, 'selectedPlayer');
  }
  return summary;
}

function advancedNumber(player, key, fallback = 0){
  const raw = player.advanced?.[key];
  const num = Number(raw);
  return Number.isFinite(num) ? num : fallback;
}

function advancedPercent(player, key, fallback = 0){
  const possessionRateKeys = new Set(['ast_pct', 'to_pct', 'drb_pct', 'orb_pct', 'stl_pct', 'blk_pct']);
  const raw = advancedNumber(player, key, fallback);
  return possessionRateKeys.has(key) ? possessionRatePercent(raw, key) : raw * 100;
}

function playerPer40(player, key){
  const per40Key = {
    pts: 'pts_per_40',
    reb: 'reb_per_40',
    ast: 'ast_per_40',
    stl: 'stl_per_40',
    blk: 'blk_per_40',
    to: 'tov_per_40',
  }[key];
  if(per40Key && player.advanced?.[per40Key] !== undefined){
    return advancedNumber(player, per40Key);
  }
  const mpg = player.min || 0;
  return mpg > 0 ? (player[key] / Math.max(player.gp, 1)) * (40 / mpg) : 0;
}

function rosterPlayerMetrics(team, player, idx, teamKey = state.team){
  const pg = playerPerGame(player);
  const rimMakesTotal = advancedNumber(player, 'rimmade');
  const rimAttTotal = advancedNumber(player, 'rimatt');
  const midMakesTotal = advancedNumber(player, 'midmade');
  const midAttTotal = advancedNumber(player, 'midatt');
  const rimMakes = avg(rimMakesTotal, Math.max(player.gp, 1));
  const rimAtt = avg(rimAttTotal, Math.max(player.gp, 1));
  const midMakes = avg(midMakesTotal, Math.max(player.gp, 1));
  const midAtt = avg(midAttTotal, Math.max(player.gp, 1));
  const threeMakes = avg(player.tpm, Math.max(player.gp, 1));
  const threeAtt = avg(player.tpa, Math.max(player.gp, 1));
  const rimAssistShare = advancedNumber(player, 'pct_rim_made_assisted');
  const midAssistShare = advancedNumber(player, 'pct_mid_made_assisted');
  const threeAssistShare = advancedNumber(player, 'pct_three_made_assisted');
  const assistedMakesTotal = (rimMakesTotal * rimAssistShare) + (midMakesTotal * midAssistShare) + (player.tpm * threeAssistShare);
  const totalAssistPct = player.fgm > 0 ? (assistedMakesTotal / player.fgm) * 100 : 0;
  const tsPct = player.advanced?.ts !== undefined
    ? advancedPercent(player, 'ts')
    : ((player.fga + 0.44 * player.fta) > 0 ? (player.pts / (2 * (player.fga + 0.44 * player.fta))) * 100 : 0);
  const fgPct = player.advanced?.fg !== undefined ? advancedPercent(player, 'fg') : pg.fgPct;
  const tpPct = player.advanced?.tp !== undefined ? advancedPercent(player, 'tp') : pg.tpPct;
  const ftPct = player.advanced?.ft !== undefined ? advancedPercent(player, 'ft') : pg.ftPct;
  const astTo = player.advanced?.ast_tov !== undefined ? advancedNumber(player, 'ast_tov') : astToRatio(player);
  const usg = player.advanced?.usg !== undefined ? advancedPercent(player, 'usg') : usageRate(team, player);
  const metrics = {
    name: player.name,
    gp: player.gp,
    mpg: pg.mpg,
    ppg: pg.ppg,
    rpg: pg.rpg,
    apg: pg.apg,
    spg: pg.stlpg,
    bpg: pg.blkpg,
    topg: pg.topg,
    fgPct,
    tpPct,
    ftPct,
    pts40: playerPer40(player, 'pts'),
    reb40: playerPer40(player, 'reb'),
    ast40: playerPer40(player, 'ast'),
    stl40: playerPer40(player, 'stl'),
    blk40: playerPer40(player, 'blk'),
    to40: playerPer40(player, 'to'),
    tsPct,
    usg,
    rimMakes,
    rimAtt,
    midMakes,
    midAtt,
    threeMakes,
    threeAtt,
    astTo,
    astPct: advancedPercent(player, 'ast_pct'),
    toPct: advancedPercent(player, 'to_pct'),
    drbPct: advancedPercent(player, 'drb_pct'),
    orbPct: advancedPercent(player, 'orb_pct'),
    stlPct: advancedPercent(player, 'stl_pct'),
    blkPct: advancedPercent(player, 'blk_pct'),
    rimShare: advancedPercent(player, 'rim_pct_of_total_attempts'),
    midShare: advancedPercent(player, 'mid_pct_of_total_attempts'),
    threeShare: advancedPercent(player, 'three_pct_of_total_attempts'),
    rimAssistPct: rimAssistShare * 100,
    midAssistPct: midAssistShare * 100,
    threeAssistPct: threeAssistShare * 100,
    totalAssistPct,
    rimFgPct: advancedPercent(player, 'rim_pct'),
    midFgPct: advancedPercent(player, 'mid_pct'),
  };

  const bart = teamKey ? bartPlayerFor(teamKey, team, player) : null;
  if(bart){
    const gp = Math.max(bart.gp || player.gp || 1, 1);
    Object.assign(metrics, {
      mpg: bart.mpg || metrics.mpg,
      ppg: bart.ppg || metrics.ppg,
      rpg: bart.rpg || metrics.rpg,
      apg: bart.apg || metrics.apg,
      fgPct: bart.fgPct || metrics.fgPct,
      tpPct: bart.tpPct || metrics.tpPct,
      tsPct: bart.ts || metrics.tsPct,
      usg: bart.usage || metrics.usg,
      astPct: bart.astPct || metrics.astPct,
      toPct: bart.toPct || metrics.toPct,
      drbPct: bart.drbPct || metrics.drbPct,
      orbPct: bart.orbPct || metrics.orbPct,
      stlPct: bart.stlPct || metrics.stlPct,
      blkPct: bart.blkPct || metrics.blkPct,
      rimMakes: avg(bart.rimmade, gp),
      rimAtt: avg(bart.rimatt, gp),
      midMakes: avg(bart.midmade, gp),
      midAtt: avg(bart.midatt, gp),
      threeMakes: avg(bart.tpm || player.tpm, gp),
      threeAtt: avg(bart.tpa || player.tpa, gp),
      rimShare: bart.rimShare,
      midShare: bart.midShare,
      threeShare: bart.threeShare,
      rimAssistPct: bart.rimAssistPct,
      midAssistPct: bart.midAssistPct,
      threeAssistPct: bart.threeAssistPct,
      rimFgPct: bart.rimPct,
      midFgPct: bart.midPct,
    });
    const assistedMakes = (metrics.rimMakes * (metrics.rimAssistPct / 100))
      + (metrics.midMakes * (metrics.midAssistPct / 100))
      + (metrics.threeMakes * (metrics.threeAssistPct / 100));
    const totalMakes = metrics.rimMakes + metrics.midMakes + metrics.threeMakes;
    metrics.totalAssistPct = totalMakes > 0 ? (assistedMakes / totalMakes) * 100 : metrics.totalAssistPct;
  }

  return { p: player, i: idx, pg, metrics };
}

function rosterToggle(){
  const tabs = [
    {key:'pergame', label:'Per Game'},
    {key:'per40', label:'Per 40'},
  ];
  return `<div class="mini-toggle" role="tablist" aria-label="Roster stat mode">
    ${tabs.map(tab=>`<button class="mini-toggle-btn ${state.rosterMode===tab.key?'active':''}" data-roster-mode="${tab.key}" role="tab" aria-selected="${state.rosterMode===tab.key}">${tab.label}</button>`).join('')}
  </div>`;
}

function rosterTableViewToggle(){
  const tabs = [
    {key:'main', label:'General'},
    {key:'shooting', label:'Shooting'},
    {key:'efficiency', label:'Efficiency'},
  ];
  return `<div class="mini-toggle" role="tablist" aria-label="Roster table view">
    ${tabs.map(tab=>`<button class="mini-toggle-btn ${state.rosterTableView===tab.key?'active':''}" data-roster-view="${tab.key}" role="tab" aria-selected="${state.rosterTableView===tab.key}">${tab.label}</button>`).join('')}
  </div>`;
}

function shootingToggle(){
  const tabs = [
    {key:'basic', label:'Standard'},
    {key:'advanced', label:'Area Split'},
  ];
  return `<div class="mini-toggle" role="tablist" aria-label="Shooting detail mode">
    ${tabs.map(tab=>`<button class="mini-toggle-btn ${state.shootingMode===tab.key?'active':''}" data-shooting-mode="${tab.key}" role="tab" aria-selected="${state.shootingMode===tab.key}">${tab.label}</button>`).join('')}
  </div>`;
}

function renderTableHead({tableKey, columns, sortState, headerRows}){
  if(headerRows?.length){
    return headerRows.map(row=>`<tr>
      ${row.map(cell=>{
        const attrs = [
          cell.num ? 'class="num"' : '',
          cell.colSpan ? `colspan="${cell.colSpan}"` : '',
          cell.rowSpan ? `rowspan="${cell.rowSpan}"` : '',
        ].filter(Boolean).join(' ');
        if(cell.key){
          return `<th ${attrs}><button class="th-sort" data-roster-table="${tableKey}" data-roster-sort="${cell.key}">${cell.label} ${sortState.key===cell.key?(sortState.dir>0?'↑':'↓'):''}</button></th>`;
        }
        return `<th ${attrs}>${cell.label}</th>`;
      }).join('')}
    </tr>`).join('');
  }
  return `<tr>
    ${columns.map(col=>`<th class="${col.num?'num':''}"><button class="th-sort" data-roster-table="${tableKey}" data-roster-sort="${col.key}">${col.label} ${sortState.key===col.key?(sortState.dir>0?'↑':'↓'):''}</button></th>`).join('')}
  </tr>`;
}

function rosterSectionCard({title, hint, tableKey, columns, rows, sortState, headerRows = null, controls = ''}){
  const sorted = [...rows].sort((a,b)=>{
    const av = a.metrics[sortState.key];
    const bv = b.metrics[sortState.key];
    if(typeof av === 'string' || typeof bv === 'string'){
      return String(av).localeCompare(String(bv)) * sortState.dir;
    }
    return (av < bv ? -1 : av > bv ? 1 : 0) * sortState.dir;
  });

  return `<div class="card roster-section-card">
    <div class="card-title">
      <div class="card-title-copy">
        <h3>${title}</h3>
        <span class="hint">${hint}</span>
      </div>
      <div class="card-title-actions roster-card-controls">
        ${controls}
      </div>
    </div>
    <div class="table-wrap roster-table-wrap">
      <table class="roster-table">
        <thead>
          ${renderTableHead({tableKey, columns, sortState, headerRows})}
        </thead>
        <tbody>
          ${sorted.map(({p, i, metrics})=>{
            const active = state.selectedPlayer && state.selectedPlayer.team===state.team && state.selectedPlayer.idx===i;
            const headshot = playerHeadshot(state.team, p.name);
            const archetype = playerArchetype(state.team, TEAMS[state.team], p);
            const roleLabel = displayPlayerRole(state.team, TEAMS[state.team], p);
            return `<tr class="clickable ${active?'selected':''}" data-idx="${i}">
              ${columns.map(col=>{
                if(col.key === 'name'){
                  return `<td class="rowname">
                    <div class="roster-namecell">
                      <span class="roster-table-photo">
                        ${headshot ? `<img src="${headshot}" alt="${displayPlayerName(p.name)} headshot">` : avatarContent(state.team, initials(p.name))}
                      </span>
                      <span class="roster-identity">
                        <span class="roster-player">${displayPlayerName(p.name)} <span class="roster-inline-num">#${p.num}</span></span>
                        <span class="roster-meta">${roleLabel} · ${displayClassYear(p)}${p.height ? ` · ${rosterText(p.height)}` : ''}</span>
                        ${priorStatsLabel(p) ? `<span class="prior-stats-label">${rosterText(priorStatsLabel(p))}</span>` : ''}
                        ${archetype ? `<span class="roster-archetype">${archetypeLabel(archetype)}</span>` : ''}
                      </span>
                    </div>
                  </td>`;
                }
                return `<td class="${col.num?'num':''}">${p.statsUnavailable ? '—' : col.render(metrics)}</td>`;
              }).join('')}
            </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>
  </div>`;
}

function rosterGrid(team){
  const rows = team.players.map((player, idx) => rosterPlayerMetrics(team, player, idx));
  const countingPrefix = state.rosterMode === 'per40' ? '/40' : 'PG';
  const mainColumns = [
    {key:'name', label:'Name'},
    {key:'gp', label:'GP', num:true, render:m => `${m.gp}`},
    {key:'mpg', label:'MPG', num:true, render:m => fmt1(m.mpg)},
    {key:state.rosterMode === 'per40' ? 'pts40' : 'ppg', label:state.rosterMode === 'per40' ? 'PTS/40' : 'PPG', num:true, render:m => fmt1(state.rosterMode === 'per40' ? m.pts40 : m.ppg)},
    {key:state.rosterMode === 'per40' ? 'reb40' : 'rpg', label:state.rosterMode === 'per40' ? 'REB/40' : 'RPG', num:true, render:m => fmt1(state.rosterMode === 'per40' ? m.reb40 : m.rpg)},
    {key:state.rosterMode === 'per40' ? 'ast40' : 'apg', label:state.rosterMode === 'per40' ? 'AST/40' : 'APG', num:true, render:m => fmt1(state.rosterMode === 'per40' ? m.ast40 : m.apg)},
    {key:state.rosterMode === 'per40' ? 'stl40' : 'spg', label:state.rosterMode === 'per40' ? 'STL/40' : 'STLPG', num:true, render:m => fmt1(state.rosterMode === 'per40' ? m.stl40 : m.spg)},
    {key:state.rosterMode === 'per40' ? 'blk40' : 'bpg', label:state.rosterMode === 'per40' ? 'BLK/40' : 'BPG', num:true, render:m => fmt1(state.rosterMode === 'per40' ? m.blk40 : m.bpg)},
    {key:state.rosterMode === 'per40' ? 'to40' : 'topg', label:state.rosterMode === 'per40' ? 'TOV/40' : 'TOVPG', num:true, render:m => fmt1(state.rosterMode === 'per40' ? m.to40 : m.topg)},
    {key:'fgPct', label:'FG%', num:true, render:m => m.fgPct.toFixed(1)},
    {key:'tpPct', label:'3PT%', num:true, render:m => m.tpPct.toFixed(1)},
    {key:'ftPct', label:'FT%', num:true, render:m => m.ftPct.toFixed(1)},
  ];
  const shootingColumnsBasic = [
    {key:'name', label:'Name'},
    {key:'gp', label:'GP', num:true, render:m => `${m.gp}`},
    {key:'mpg', label:'MPG', num:true, render:m => fmt1(m.mpg)},
    {key:'tpPct', label:'3PT%', num:true, render:m => m.tpPct.toFixed(1)},
    {key:'ftPct', label:'FT%', num:true, render:m => m.ftPct.toFixed(1)},
    {key:'tsPct', label:'TS%', num:true, render:m => m.tsPct.toFixed(1)},
    {key:'usg', label:'USG%', num:true, render:m => m.usg.toFixed(1)},
    {key:'ppg', label:'PPG', num:true, render:m => fmt1(m.ppg)},
    {key:'threeMakes', label:'3PM/G', num:true, render:m => fmt1(m.threeMakes)},
    {key:'threeAtt', label:'3PA/G', num:true, render:m => fmt1(m.threeAtt)},
  ];
  const shootingColumnsAdvanced = [
    {key:'name', label:'Name'},
    {key:'rimMakes', label:'Rim M/G', num:true, render:m => fmt1(m.rimMakes)},
    {key:'rimAtt', label:'Rim A/G', num:true, render:m => fmt1(m.rimAtt)},
    {key:'rimAssistPct', label:'Rim Ast%', num:true, render:m => m.rimAssistPct.toFixed(1)},
    {key:'midMakes', label:'Mid M/G', num:true, render:m => fmt1(m.midMakes)},
    {key:'midAtt', label:'Mid A/G', num:true, render:m => fmt1(m.midAtt)},
    {key:'midAssistPct', label:'Mid Ast%', num:true, render:m => m.midAssistPct.toFixed(1)},
    {key:'threeMakes', label:'3PM/G', num:true, render:m => fmt1(m.threeMakes)},
    {key:'threeAtt', label:'3PA/G', num:true, render:m => fmt1(m.threeAtt)},
    {key:'threeAssistPct', label:'3 Ast%', num:true, render:m => m.threeAssistPct.toFixed(1)},
    {key:'totalAssistPct', label:'Ast Total%', num:true, render:m => m.totalAssistPct.toFixed(1)},
  ];
  const shootingHeaderRows = [
    [
      {key:'name', label:'Name', rowSpan:3},
      {label:'Area', colSpan:9},
      {key:'totalAssistPct', label:'Ast Total%', num:true, rowSpan:3},
    ],
    [
      {label:'Rim', colSpan:3},
      {label:'Mid', colSpan:3},
      {label:'3PT', colSpan:3},
    ],
    [
      {key:'rimMakes', label:'M/G', num:true},
      {key:'rimAtt', label:'A/G', num:true},
      {key:'rimAssistPct', label:'Ast%', num:true},
      {key:'midMakes', label:'M/G', num:true},
      {key:'midAtt', label:'A/G', num:true},
      {key:'midAssistPct', label:'Ast%', num:true},
      {key:'threeMakes', label:'M/G', num:true},
      {key:'threeAtt', label:'A/G', num:true},
      {key:'threeAssistPct', label:'Ast%', num:true},
    ],
  ];
  const efficiencyColumns = [
    {key:'name', label:'Name'},
    {key:'gp', label:'GP', num:true, render:m => `${m.gp}`},
    {key:'mpg', label:'MPG', num:true, render:m => fmt1(m.mpg)},
    {key:'fgPct', label:'FG%', num:true, render:m => m.fgPct.toFixed(1)},
    {key:'tpPct', label:'3PT%', num:true, render:m => m.tpPct.toFixed(1)},
    {key:'ftPct', label:'FT%', num:true, render:m => m.ftPct.toFixed(1)},
    {key:'astTo', label:'AST/TO', num:true, render:m => m.astTo.toFixed(2)},
    {key:'usg', label:'USG%', num:true, render:m => m.usg.toFixed(1)},
    {key:'astPct', label:'AST%', num:true, render:m => m.astPct.toFixed(1)},
    {key:'toPct', label:'TO%', num:true, render:m => m.toPct.toFixed(1)},
    {key:'drbPct', label:'DRB%', num:true, render:m => m.drbPct.toFixed(1)},
    {key:'orbPct', label:'ORB%', num:true, render:m => m.orbPct.toFixed(1)},
    {key:'stlPct', label:'STL%', num:true, render:m => m.stlPct.toFixed(1)},
    {key:'blkPct', label:'BLK%', num:true, render:m => m.blkPct.toFixed(1)},
  ];
  const tableViews = {
    main: {
      title: `${team.name} general`,
      hint: `${team.players.length} players · click a row for player detail`,
      tableKey: 'main',
      columns: mainColumns,
      rows,
      sortState: state.rosterSortMain,
      controls: `${rosterToggle()}${rosterTableViewToggle()}`,
    },
    shooting: {
      title: `${team.name} shooting`,
      hint: state.shootingMode === 'advanced' ? 'Grouped area shooting with makes, attempts, and assisted rates.' : 'Efficiency first with core shooting volume.',
      tableKey: 'shooting',
      columns: state.shootingMode === 'advanced' ? shootingColumnsAdvanced : shootingColumnsBasic,
      rows,
      sortState: state.rosterSortShooting,
      headerRows: state.shootingMode === 'advanced' ? shootingHeaderRows : null,
      controls: `${shootingToggle()}${rosterTableViewToggle()}`,
    },
    efficiency: {
      title: `${team.name} efficiency`,
      hint: 'Advanced rate, usage, shot-share, and assisted-finishing stats.',
      tableKey: 'efficiency',
      columns: efficiencyColumns,
      rows,
      sortState: state.rosterSortEfficiency,
      controls: rosterTableViewToggle(),
    },
  };
  return rosterSectionCard(tableViews[state.rosterTableView] || tableViews.main);
}
/* All stats shown as clickable tiles on the player detail card. `val` is the
   season per-game (or ratio/%) value shown on the tile; `decimals`/`min`/`max`
   control how the illustrative game-by-game trend is generated and clamped.
   These are limited to values we have in the player box-score logs so each
   tile can drive a real game-by-game chart. */
function playerStatDefs(team, p, pg){
  const pmLogs = playerLogsFor(team, p).map(game => Number(game.pm)).filter(Number.isFinite);
  const avgPm = pmLogs.length ? avg(pmLogs.reduce((sum, value) => sum + value, 0), pmLogs.length) : 0;
  return [
    {key:'min', label:'MIN', trendLabel:'Minutes', val:pg.mpg, fmt:fmt1, decimals:1},
    {key:'pts', label:'PTS', trendLabel:'Points', val:pg.ppg, fmt:fmt1, decimals:0},
    {key:'reb', label:'REB', trendLabel:'Rebounds', val:pg.rpg, fmt:fmt1, decimals:0},
    {key:'ast', label:'AST', trendLabel:'Assists', val:pg.apg, fmt:fmt1, decimals:0},
    {key:'stl', label:'STL', trendLabel:'Steals', val:pg.stlpg, fmt:fmt1, decimals:1},
    {key:'blk', label:'BLK', trendLabel:'Blocks', val:pg.blkpg, fmt:fmt1, decimals:1},
    {key:'fgpct', label:'FG%', trendLabel:'FG%', val:pg.fgPct, fmt:v=>v.toFixed(1), decimals:1, max:100},
    {key:'tppct', label:'3P%', trendLabel:'3P%', val:pg.tpPct, fmt:v=>v.toFixed(1), decimals:1, max:100},
    {key:'ftpct', label:'FT%', trendLabel:'FT%', val:pg.ftPct, fmt:v=>v.toFixed(1), decimals:1, max:100},
    {key:'pm', label:'+/-', trendLabel:'Plus/Minus', val:avgPm, fmt:v=>(v>=0?'+':'')+v.toFixed(1), decimals:0, min:-Infinity},
  ];
}

/* ============================= PLAYER STAT TREND CHART (x/y axis) =============================
   Full axis chart used by the player-detail view: labeled y-axis (gridlines +
   value ticks using the active stat's own formatter) and labeled x-axis
   (game number, sparse-ticked so labels don't collide on long seasons),
   plus a hover crosshair + tooltip on every point (not just the last one). */
function trendAxisSpec(active, series){
  const values = series.filter(Number.isFinite);
  const seriesMax = Math.max(...values, 0);
  const seriesMin = Math.min(...values, 0);
  const step = active.key === 'min' || active.key === 'pts' ? 10 : 5;
  const niceMax = value => Math.max(step, Math.ceil(value / step) * step);
  const niceMin = value => Math.min(0, Math.floor(value / step) * step);
  const makeTicks = (min, max) => {
    const span = max - min || 1;
    return [min, min + span * 0.25, min + span * 0.5, min + span * 0.75, max];
  };
  const presets = {
    min: { min: 0, max: 40, ticks: [0, 10, 20, 30, 40] },
    fgpct: { min: 0, max: 100, ticks: [0, 25, 50, 75, 100] },
    tppct: { min: 0, max: 100, ticks: [0, 25, 50, 75, 100] },
    ftpct: { min: 0, max: 100, ticks: [0, 25, 50, 75, 100] },
    blk: { min: 0, max: 10, ticks: [0, 2.5, 5, 7.5, 10] },
    stl: { min: 0, max: 10, ticks: [0, 2.5, 5, 7.5, 10] },
    pts: { min: 0, max: Math.max(40, Math.ceil(seriesMax / 10) * 10), ticks: null },
    reb: { min: 0, max: 20, ticks: [0, 5, 10, 15, 20] },
    ast: { min: 0, max: 20, ticks: [0, 5, 10, 15, 20] },
    pm: { min: -30, max: 30, ticks: [-30, -15, 0, 15, 30] },
  };
  const preset = presets[active.key];
  if(preset){
    let min = preset.min;
    let max = preset.max;
    if(seriesMax > max) max = niceMax(seriesMax * 1.08);
    if(seriesMin < min) min = niceMin(seriesMin);
    if(['fgpct','tppct','ftpct'].includes(active.key)){
      min = 0;
      max = 100;
    }
    const ticks = preset.ticks && min === preset.min && max === preset.max ? preset.ticks : makeTicks(min, max);
    return { min, max, ticks };
  }
  const autoMax = Math.max(5, Math.ceil(seriesMax / 5) * 5);
  return { min: 0, max: autoMax, ticks: [0, autoMax * 0.25, autoMax * 0.5, autoMax * 0.75, autoMax] };
}

function statTrendChart(series, active, games, w, h, selectedGameId = null){
  const pad = {l:46, r:16, t:16, b:34};
  const iw = w-pad.l-pad.r, ih = h-pad.t-pad.b;
  const axis = trendAxisSpec(active, series);
  const min = axis.min;
  const max = axis.max;

  const n = series.length;
  const x = i => pad.l + (n===1?iw/2:(i/(n-1))*iw);
  const axisSpan = max - min || 1;
  const y = v => pad.t + ih - ((v-min)/axisSpan)*ih;

  const yAxis = axis.ticks.map(v=>`<line class="gridline" x1="${pad.l}" x2="${w-pad.r}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/><text class="axislabel" x="${pad.l-6}" y="${(y(v)+3).toFixed(1)}" text-anchor="end">${formatTrendAxisValue(v)}</text>`).join('');

  const xTickEvery = Math.max(1, Math.ceil(n/8));
  const xAxis = series.map((v,i)=> (i%xTickEvery===0 || i===n-1) ? `<text class="axislabel" x="${x(i).toFixed(1)}" y="${h-pad.b+16}" text-anchor="middle">G${i+1}</text>` : '').join('');

  const linePath = series.map((v,i)=>(i===0?'M':'L')+x(i).toFixed(1)+','+y(v).toFixed(1)).join(' ');
  const areaPath = linePath + ` L${x(n-1).toFixed(1)},${y(min).toFixed(1)} L${x(0).toFixed(1)},${y(min).toFixed(1)} Z`;

  const dots = series.map((v,i)=>{
    const fill = games && games[i % games.length] ? (games[i % games.length].win ? 'var(--good)' : 'var(--critical)') : 'var(--series-a)';
    const selected = selectedGameId && games?.[i]?.gameId === selectedGameId;
    return `<circle class="trend-pt" cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="${selected?5.5:(i===n-1?4.5:3)}" fill="${fill}" ${(i===n-1 || selected)?'stroke="white" stroke-width="1.5"':''} data-i="${i}"/>`;
  }).join('');
  const hitW = n>1 ? iw/(n-1) : iw;
  const hits = series.map((v,i)=>`<rect class="trend-hit" x="${(x(i)-hitW/2).toFixed(1)}" y="${pad.t}" width="${hitW.toFixed(1)}" height="${ih}" data-i="${i}"/>`).join('');

  return `<div class="chart-wrap" data-chart="stat-trend">
    <svg class="chart chart--trend" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
      ${yAxis}
      <line class="gridline" x1="${pad.l}" x2="${pad.l}" y1="${pad.t}" y2="${h-pad.b}"/>
      <line class="gridline" x1="${pad.l}" x2="${w-pad.r}" y1="${h-pad.b}" y2="${h-pad.b}"/>
      ${xAxis}
      <text class="axistitle" x="${(pad.l+w-pad.r)/2}" y="${h-4}" text-anchor="middle">Game number</text>
      <text class="axistitle" x="${12}" y="${(pad.t+h-pad.b)/2}" text-anchor="middle" transform="rotate(-90 12 ${(pad.t+h-pad.b)/2})">${active.label}</text>
      <path d="${areaPath}" fill="var(--series-a)" opacity=".12"/>
      <path d="${linePath}" fill="none" stroke="var(--series-a)" stroke-width="2.25"/>
      ${dots}
      <line id="stat-hoverline" class="hover-x" x1="0" x2="0" y1="${pad.t}" y2="${h-pad.b}"/>
      ${hits}
    </svg>
  </div>`;
}

function formatTrendTooltipValue(active, value){
  if(['min','pts','reb','ast','stl','blk'].includes(active.key)){
    return `${Math.round(value)}`;
  }
  if(active.key === 'pm'){
    const rounded = Math.round(value);
    return `${rounded >= 0 ? '+' : ''}${rounded}`;
  }
  return active.fmt(value);
}

function wireStatTrendChart(container, series, active, games, onSelectGame = null){
  const wrap = container.querySelector('[data-chart="stat-trend"]');
  if(!wrap) return;
  const svg = wrap.querySelector('svg');
  const tooltip = document.getElementById('tooltip');
  const hoverline = wrap.querySelector('#stat-hoverline');
  svg.querySelectorAll('.trend-hit').forEach(hit=>{
    hit.addEventListener('mouseenter', ()=>{
      const i = +hit.dataset.i;
      const pt = svg.querySelector(`.trend-pt[data-i="${i}"]`);
      hoverline.setAttribute('x1', pt.getAttribute('cx')); hoverline.setAttribute('x2', pt.getAttribute('cx'));
      hoverline.style.opacity = 1;
      const rect = svg.getBoundingClientRect(), wrapAbs = wrap.getBoundingClientRect();
      const px = (pt.getAttribute('cx')/svg.viewBox.baseVal.width)*rect.width;
      const py = (pt.getAttribute('cy')/svg.viewBox.baseVal.height)*rect.height;
      const g = games && games.length ? games[i % games.length] : null;
      const sub = g ? `Game ${i+1} · ${g.win?'W':'L'} vs ${g.opp}` : `Game ${i+1}`;
      const displayValue = formatTrendTooltipValue(active, series[i]);
      tooltip.innerHTML = `<div>${displayValue} ${active.label} <span class="t-sub">${sub}</span></div>`;
      tooltip.style.transform = 'translate(-50%,-125%)';
      tooltip.style.left = (wrapAbs.left+window.scrollX+px)+'px'; tooltip.style.top = (wrapAbs.top+window.scrollY+py)+'px';
      tooltip.classList.add('show');
    });
    hit.addEventListener('mouseleave', ()=>{ hoverline.style.opacity=0; tooltip.classList.remove('show'); });
    hit.addEventListener('click', ()=>{
      const i = +hit.dataset.i;
      if(onSelectGame && games[i]){
        onSelectGame(games[i], i);
      }
    });
  });
}

function shotSliceColor(fgPct){
  if(fgPct >= 50) return 'var(--good)';
  if(fgPct >= 35) return '#D5A437';
  return 'var(--critical)';
}

function polarPoint(cx, cy, radius, degrees){
  const radians = ((degrees - 90) * Math.PI) / 180;
  return {
    x: cx + radius * Math.cos(radians),
    y: cy + radius * Math.sin(radians),
  };
}

function pieSlicePath(cx, cy, radius, startAngle, endAngle){
  const start = polarPoint(cx, cy, radius, endAngle);
  const end = polarPoint(cx, cy, radius, startAngle);
  const largeArc = endAngle - startAngle > 180 ? 1 : 0;
  return `M ${cx} ${cy} L ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${radius} ${radius} 0 ${largeArc} 0 ${end.x.toFixed(2)} ${end.y.toFixed(2)} Z`;
}

function shotDistributionChart(rows){
  const cx = 140;
  const cy = 120;
  const radius = 92;
  const insideLabelThreshold = 8;
  const orderedRows = [
    rows.find(row => row.label === 'Rim'),
    rows.find(row => row.label === '3PT'),
    rows.find(row => row.label === 'Mid'),
  ].filter(row => row && row.share > 0.05);
  const rimRow = orderedRows.find(row => row.label === 'Rim');
  let startAngle = rimRow ? -(rimRow.share / 100) * 180 : 0;
  const slices = orderedRows.map(row=>{
    const sweep = (row.share / 100) * 360;
    const endAngle = startAngle + sweep;
    const path = pieSlicePath(cx, cy, radius, startAngle, endAngle);
    const midAngle = startAngle + (sweep / 2);
    const labelPoint = polarPoint(cx, cy, radius * 0.58, midAngle);
    const outerPoint = polarPoint(cx, cy, radius * 1.04, midAngle);
    const calloutPoint = polarPoint(cx, cy, radius * 1.22, midAngle);
    const calloutDirection = calloutPoint.x >= cx ? 1 : -1;
    const rawCalloutX = calloutPoint.x + (calloutDirection * 14);
    const slice = {
      ...row,
      path,
      labelX: labelPoint.x,
      labelY: labelPoint.y,
      outerX: outerPoint.x,
      outerY: outerPoint.y,
      calloutX: Math.max(32, Math.min(248, rawCalloutX)),
      calloutY: calloutPoint.y,
      textAnchor: calloutDirection > 0 ? 'start' : 'end',
      labelInside: row.share >= insideLabelThreshold,
      color: shotSliceColor(row.fg),
    };
    startAngle = endAngle;
    return slice;
  });
  return `<div class="shot-pie-layout" data-shot-distribution>
    <svg class="shot-pie" viewBox="0 0 280 240" aria-label="Shot distribution pie chart">
      ${slices.map((slice, idx)=>`
        <path
          class="shot-pie-slice"
          d="${slice.path}"
          fill="${slice.color}"
          data-shot-slice="${idx}"
          data-area-key="${slice.label.toLowerCase()}"
          data-label="${slice.label}"
          data-share="${slice.share.toFixed(1)}"
          data-fg="${slice.fg.toFixed(1)}"
          data-assist-pct="${slice.assist.toFixed(1)}"
          data-assist-makes="${slice.assistMakes.toFixed(1)}"
        ></path>
      `).join('')}
      ${slices.map(slice=>`
        ${slice.labelInside
          ? `<text class="shot-pie-label" x="${slice.labelX.toFixed(1)}" y="${slice.labelY.toFixed(1)}" text-anchor="middle" dominant-baseline="middle">${slice.label}</text>`
          : `
            <path class="shot-pie-callout" d="M ${slice.outerX.toFixed(1)} ${slice.outerY.toFixed(1)} L ${slice.calloutX.toFixed(1)} ${slice.calloutY.toFixed(1)}"></path>
            <text class="shot-pie-label shot-pie-label-outside" x="${slice.calloutX.toFixed(1)}" y="${slice.calloutY.toFixed(1)}" text-anchor="${slice.textAnchor}" dominant-baseline="middle">
              ${slice.label}
            </text>
          `}
      `).join('')}
    </svg>
  </div>`;
}

function wireShotDistributionChart(container){
  const wraps = container.querySelectorAll('[data-shot-distribution]');
  if(!wraps.length) return;
  const tooltip = document.getElementById('tooltip');
  const showShotTooltip = (wrap, target, event)=>{
    tooltip.innerHTML = `<div>${target.dataset.label} <span class="t-sub">${target.dataset.share}% of all FGA · ${target.dataset.fg}% FG · ${target.dataset.assistPct}% assisted</span></div>`;
    tooltip.style.transform = 'translate(-50%,-125%)';
    tooltip.style.left = `${event.pageX}px`;
    tooltip.style.top = `${event.pageY}px`;
    tooltip.classList.add('show');
    const areaKey = target.dataset.areaKey;
    wrap.querySelector(`[data-shot-slice][data-area-key="${areaKey}"]`)?.classList.add('active');
  };
  const hideShotTooltip = (wrap, target)=>{
    tooltip.classList.remove('show');
    const areaKey = target.dataset.areaKey;
    wrap.querySelector(`[data-shot-slice][data-area-key="${areaKey}"]`)?.classList.remove('active');
  };
  wraps.forEach(wrap=>{
    wrap.querySelectorAll('[data-shot-slice]').forEach(slice=>{
      slice.addEventListener('mouseenter', event=>{
        showShotTooltip(wrap, slice, event);
      });
      slice.addEventListener('mousemove', event=>{
        tooltip.style.left = `${event.pageX}px`;
        tooltip.style.top = `${event.pageY}px`;
      });
      slice.addEventListener('mouseleave', ()=>{
        hideShotTooltip(wrap, slice);
      });
      slice.addEventListener('focus', event=>{
        const rect = slice.getBoundingClientRect();
        showShotTooltip(wrap, slice, {
          pageX: rect.left + window.scrollX + (rect.width / 2),
          pageY: rect.top + window.scrollY,
        });
      });
      slice.addEventListener('blur', ()=>{
        hideShotTooltip(wrap, slice);
      });
    });
  });
}

function d1PlayerPercentile(key, value, higherBetter = true){
  const season = state.season === CURRENT_ROSTER_SEASON && state.showLastSeasonStats ? '2025-26' : state.season;
  const rows = BART_PLAYER_CACHE[bartSeasonYear(season)]?.rows || [];
  if(!rows.length || !Number.isFinite(value)) return null;
  const eligible = rows.filter(row => row.mpg >= 1);
  if(eligible.length <= 1) return null;
  return valuePercentile(eligible, key, value, higherBetter);
}

function roleProfileScore(key, value, fallback, higherBetter = true){
  const percentile = d1PlayerPercentile(key, value, higherBetter);
  return percentile === null ? fallback : percentile;
}

function roleProfileAxes(metrics){
  const nonRimAtt = metrics.midAtt + metrics.threeAtt;
  const nonRimFgPct = nonRimAtt > 0 ? ((metrics.midMakes + metrics.threeMakes) / nonRimAtt) * 100 : NaN;
  const reboundProfile = (metrics.orbPct + metrics.drbPct) / 2;
  const defenseProfile = (metrics.stlPct + metrics.blkPct) / 2;
  return [
    {
      label: 'Scoring',
      value: roleProfileScore('ppg', metrics.ppg, Math.min(100, (metrics.ppg / 20) * 100)),
      detail: `${fmt1(metrics.ppg)} PPG`,
    },
    {
      label: 'Shooting',
      value: roleProfileScore('nonRimFgPct', nonRimFgPct, Math.min(100, Number.isFinite(nonRimFgPct) ? nonRimFgPct : metrics.tsPct)),
      detail: Number.isFinite(nonRimFgPct) ? `${fmt1(nonRimFgPct)}% on mid/3` : `${fmt1(metrics.tsPct)} TS%`,
    },
    {
      label: 'Usage',
      value: roleProfileScore('usage', metrics.usg, Math.min(100, (metrics.usg / 30) * 100)),
      detail: `${fmt1(metrics.usg)} usage%`,
    },
    {
      label: 'Defense',
      value: roleProfileScore('defenseProfile', defenseProfile, Math.min(100, (defenseProfile / 6) * 100)),
      detail: `${fmt1(metrics.stlPct)} STL% · ${fmt1(metrics.blkPct)} BLK%`,
    },
    {
      label: 'Rebound',
      value: roleProfileScore('reboundProfile', reboundProfile, Math.min(100, (reboundProfile / 20) * 100)),
      detail: `${fmt1(metrics.orbPct)} ORB% · ${fmt1(metrics.drbPct)} DRB%`,
    },
    {
      label: 'Passing',
      value: roleProfileScore('astPct', metrics.astPct, Math.min(100, (metrics.astPct / 35) * 100)),
      detail: `${fmt1(metrics.astPct)} AST%`,
    },
  ];
}

function playerRadarChart(metrics){
  const cx = 132;
  const cy = 126;
  const radius = 86;
  const axes = roleProfileAxes(metrics);
  const levels = [0.25, 0.5, 0.75, 1];
  const angleStep = (Math.PI * 2) / axes.length;
  const pointAt = (axisIdx, scale) => {
    const angle = -Math.PI / 2 + (axisIdx * angleStep);
    return {
      x: cx + Math.cos(angle) * radius * scale,
      y: cy + Math.sin(angle) * radius * scale,
    };
  };
  const rings = levels.map(level => {
    const path = axes.map((_, idx) => {
      const pt = pointAt(idx, level);
      return `${idx===0?'M':'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`;
    }).join(' ') + ' Z';
    return `<path class="radar-grid-ring" d="${path}"></path>`;
  }).join('');
  const spokes = axes.map((_, idx) => {
    const pt = pointAt(idx, 1);
    return `<line class="radar-grid-spoke" x1="${cx}" y1="${cy}" x2="${pt.x.toFixed(1)}" y2="${pt.y.toFixed(1)}"></line>`;
  }).join('');
  const areaPath = axes.map((axis, idx) => {
    const pt = pointAt(idx, axis.value / 100);
    return `${idx===0?'M':'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`;
  }).join(' ') + ' Z';
  const points = axes.map((axis, idx) => {
    const pt = pointAt(idx, axis.value / 100);
    return `<circle class="radar-point" cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="3.5"></circle>`;
  }).join('');
  const hitTargets = axes.map((axis, idx) => {
    const pt = pointAt(idx, Math.max(axis.value / 100, 0.22));
    return `<circle class="radar-hit" cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="28" tabindex="0" role="button" aria-label="${axis.label}: ${axis.detail}" data-radar-label="${axis.label}" data-radar-detail="${axis.detail}" data-radar-score="${Math.round(axis.value)}"></circle>`;
  }).join('');
  const labels = axes.map((axis, idx) => {
    const pt = pointAt(idx, 1.18);
    return `<text class="radar-axis-label" x="${pt.x.toFixed(1)}" y="${pt.y.toFixed(1)}" text-anchor="middle" dominant-baseline="middle" data-radar-axis-label="${axis.label}">${axis.label}</text>`;
  }).join('');
  return `<div class="player-radar-panel">
    <div class="card-title"><h3>Role Profile</h3><span class="hint">Hover a point for the stat</span></div>
    <svg class="player-radar" viewBox="0 0 264 252" aria-label="Player role radar chart" data-player-radar>
      ${rings}
      ${spokes}
      <path class="radar-area" d="${areaPath}"></path>
      ${points}
      ${hitTargets}
      ${labels}
    </svg>
    <div class="radar-detail-panel" data-radar-detail-panel>Click a point to pin its stat.</div>
  </div>`;
}

function wirePlayerRadarChart(container){
  const radars = container.querySelectorAll('[data-player-radar]');
  if(!radars.length) return;
  const tooltip = document.getElementById('tooltip');
  const showRadarTooltip = (radar, target, event=null)=>{
    const rect = target.getBoundingClientRect();
    const x = event?.pageX ?? rect.left + window.scrollX + rect.width / 2;
    const y = event?.pageY ?? rect.top + window.scrollY + rect.height / 2;
    const scoreText = target.dataset.radarScore.includes('/')
      ? target.dataset.radarScore
      : `${target.dataset.radarScore}/100 profile`;
    tooltip.innerHTML = target.dataset.playerOneName
      ? `<div>${target.dataset.radarLabel}
          <span class="t-sub">${target.dataset.playerOneName}: ${target.dataset.playerOneStat} · grade ${target.dataset.playerOneGrade}/100</span>
          <span class="t-sub">${target.dataset.playerTwoName}: ${target.dataset.playerTwoStat} · grade ${target.dataset.playerTwoGrade}/100</span>
        </div>`
      : `<div>${target.dataset.radarLabel} <span class="t-sub">${target.dataset.radarDetail} · ${scoreText}</span></div>`;
    tooltip.style.transform = 'translate(-50%,-125%)';
    tooltip.style.left = `${x}px`;
    tooltip.style.top = `${y}px`;
    tooltip.classList.add('show');
    radar.querySelector(`[data-radar-axis-label="${target.dataset.radarLabel}"]`)?.classList.add('active');
  };
  const hideRadarTooltip = (radar, target)=>{
    tooltip.classList.remove('show');
    radar.querySelector(`[data-radar-axis-label="${target.dataset.radarLabel}"]`)?.classList.remove('active');
  };
  const pinRadarDetail = (radar, target)=>{
    const panel = radar.closest('.card, .player-radar-panel')?.querySelector('[data-radar-detail-panel]');
    if(panel){
      if(target.dataset.playerOneName){
        panel.innerHTML = `<b>${target.dataset.radarLabel}</b>
          <span>${target.dataset.playerOneName}: ${target.dataset.playerOneStat} · grade ${target.dataset.playerOneGrade}/100</span>
          <span>${target.dataset.playerTwoName}: ${target.dataset.playerTwoStat} · grade ${target.dataset.playerTwoGrade}/100</span>`;
      } else {
        panel.innerHTML = `<b>${target.dataset.radarLabel}</b><span>${target.dataset.radarDetail}</span><em>${target.dataset.radarScore.includes('/') ? target.dataset.radarScore : `${target.dataset.radarScore}/100 profile`}</em>`;
      }
    }
    radar.querySelectorAll('.radar-hit').forEach(hit=>hit.classList.remove('active'));
    target.classList.add('active');
  };
  radars.forEach(radar=>{
    radar.querySelectorAll('.radar-hit').forEach(hit=>{
      hit.addEventListener('mouseenter', event=>showRadarTooltip(radar, hit, event));
      hit.addEventListener('mousemove', event=>{
        tooltip.style.left = `${event.pageX}px`;
        tooltip.style.top = `${event.pageY}px`;
      });
      hit.addEventListener('mouseleave', ()=>hideRadarTooltip(radar, hit));
      hit.addEventListener('focus', event=>showRadarTooltip(radar, hit, event));
      hit.addEventListener('blur', ()=>hideRadarTooltip(radar, hit));
      hit.addEventListener('click', ()=>pinRadarDetail(radar, hit));
      hit.addEventListener('keydown', event=>{
        if(event.key === 'Enter' || event.key === ' '){
          event.preventDefault();
          pinRadarDetail(radar, hit);
        }
      });
    });
  });
}

function bartShotProfileMetrics(team, player, teamKey){
  const bart = teamKey ? bartPlayerFor(teamKey, team, player) : null;
  if(!bart || (bart.rimShare + bart.midShare + bart.threeShare) <= 0) return null;
  const gp = Math.max(bart.gp || player.gp || 1, 1);
  return {
    rimMakes: avg(bart.rimmade, gp),
    rimAtt: avg(bart.rimatt, gp),
    midMakes: avg(bart.midmade, gp),
    midAtt: avg(bart.midatt, gp),
    threeMakes: avg(bart.tpm || player.tpm, gp),
    threeAtt: avg(bart.tpa || player.tpa, gp),
    rimShare: bart.rimShare,
    midShare: bart.midShare,
    threeShare: bart.threeShare,
    rimAssistPct: bart.rimAssistPct,
    midAssistPct: bart.midAssistPct,
    threeAssistPct: bart.threeAssistPct,
    rimFgPct: bart.rimPct,
    midFgPct: bart.midPct,
    tpPct: bart.tpa > 0 ? (bart.tpm / bart.tpa) * 100 : playerPerGame(player).tpPct,
  };
}

function bartRoleMetrics(team, player, teamKey){
  const bart = teamKey ? bartPlayerFor(teamKey, team, player) : null;
  if(!bart) return null;
  return {
    tsPct: bart.ts,
    usg: bart.usage,
    astPct: bart.astPct,
    toPct: bart.toPct,
    stlPct: bart.stlPct,
    blkPct: bart.blkPct,
    drbPct: bart.drbPct,
    orbPct: bart.orbPct,
  };
}

function playerShotProfileUnavailable(){
  return `<div class="trend-empty trend-empty--compact">
    <strong>Shot distribution unavailable</strong>
    <span>No rim, mid-range, or assisted-shot profile is available for this player.</span>
  </div>`;
}

function playerShotProfileCard(team, player, teamKey){
  const baseMetrics = rosterPlayerMetrics(team, player, 0).metrics;
  const metrics = {...baseMetrics, ...(bartRoleMetrics(team, player, teamKey) || {}), ...(bartShotProfileMetrics(team, player, teamKey) || {})};
  const hasShotProfile = (metrics.rimShare + metrics.midShare + metrics.threeShare) > 0;
  const rows = [
    {label:'Rim', share:metrics.rimShare, fg:metrics.rimFgPct, assist:metrics.rimAssistPct, assistMakes:metrics.rimMakes * (metrics.rimAssistPct / 100)},
    {label:'Mid', share:metrics.midShare, fg:metrics.midFgPct, assist:metrics.midAssistPct, assistMakes:metrics.midMakes * (metrics.midAssistPct / 100)},
    {label:'3PT', share:metrics.threeShare, fg:metrics.tpPct, assist:metrics.threeAssistPct, assistMakes:metrics.threeMakes * (metrics.threeAssistPct / 100)},
  ];
  return `<div class="pdetail-shot-profile">
    <div class="player-visual-grid">
      <div class="player-shot-panel">
        <div class="card-title"><h3>Shot Distribution</h3><span class="hint">Hover an area for share, FG%, and assisted%</span></div>
        ${hasShotProfile ? shotDistributionChart(rows) : playerShotProfileUnavailable()}
      </div>
      ${playerRadarChart(metrics)}
    </div>
  </div>`;
}

function playerModalOptions(team, idx){
  return team.players
    .map((player, playerIdx)=>({ player, playerIdx, mpg: playerPerGame(player).mpg }))
    .sort((a,b)=> b.mpg - a.mpg || displayPlayerName(a.player.name).localeCompare(displayPlayerName(b.player.name)))
    .map(({ player, playerIdx })=>`<option value="${playerIdx}" ${playerIdx===idx?'selected':''}>#${player.num} ${displayPlayerName(player.name)}</option>`)
    .join('');
}

function playerTrendWindowOptions(){
  const options = [
    { value: 'all', label: 'All Games' },
    { value: '10', label: 'Last 10' },
    { value: '5', label: 'Last 5' },
    { value: '3', label: 'Last 3' },
  ];
  return options.map(option => `<option value="${option.value}" ${state.playerTrendWindow===option.value?'selected':''}>${option.label}</option>`).join('');
}

function playerLogsFor(team, player){
  if(team.rosterOnly){
    if(!player.priorStatsSeason) return [];
    const source = Object.entries(lastSeasonTeams || {}).find(([key, priorTeam]) =>
      normTeamName(bartTeamName(key, priorTeam)) === normTeamName(player.priorStatsTeam));
    if(!source) return [];
    // Historical logs can use either the roster name or the dataset's name.
    const entries = [player.name, player.advanced.name].flatMap(name => playerLogsFor(source[1], {...player, name}));
    return [...new Map(entries.map(game => [game.gameId, game])).values()]
      .sort((a,b) => a.date.localeCompare(b.date) || a.gameId.localeCompare(b.gameId));
  }
  const logs = team.playerGameLogs || {};
  const candidateKeys = [
    normalizePlayerName(player.name),
    normalizePlayerName(displayPlayerName(player.name)),
    asciiPlayerNameKey(player.name),
    loosePlayerNameKey(player.name),
  ];
  for(const key of candidateKeys){
    if(logs[key]?.length) return logs[key];
  }
  const looseTarget = loosePlayerNameKey(player.name);
  const matchedKey = Object.keys(logs).find(key => loosePlayerNameKey(key) === looseTarget);
  return matchedKey ? logs[matchedKey] : [];
}

function playerTrendGames(team, player){
  const availableGames = playerLogsFor(team, player);
  if(state.playerTrendWindow === 'all') return availableGames;
  const count = Number(state.playerTrendWindow);
  return Number.isFinite(count) && count > 0 ? availableGames.slice(-count) : availableGames;
}

function playerTrendSeries(team, player, active, entries){
  const actualSeriesKey = {
    min: 'min',
    pts: 'pts',
    reb: 'reb',
    ast: 'ast',
    stl: 'stl',
    blk: 'blk',
    fgpct: 'fgPct',
    tppct: 'tpPct',
    ftpct: 'ftPct',
    pm: 'pm',
  }[active.key];
  if(actualSeriesKey && entries.length && entries[0][actualSeriesKey] !== undefined){
    return entries.map(entry => Number(entry[actualSeriesKey] || 0));
  }
  return [];
}

function playerTrendUnavailable(active){
  return `<div class="trend-empty">
    <strong>${active.trendLabel} game log unavailable</strong>
    <span>Season totals are shown on the stat tiles. Add player game logs to plot ${active.label} by game.</span>
  </div>`;
}

function playerGameStatDefs(gameLog){
  return [
    {key:'min', label:'MIN', trendLabel:'Minutes', val:gameLog.min, fmt:fmt1, decimals:1},
    {key:'pts', label:'PTS', trendLabel:'Points', val:gameLog.pts, fmt:v => `${v}`, decimals:0},
    {key:'reb', label:'REB', trendLabel:'Rebounds', val:gameLog.reb, fmt:v => `${v}`, decimals:0},
    {key:'ast', label:'AST', trendLabel:'Assists', val:gameLog.ast, fmt:v => `${v}`, decimals:0},
    {key:'stl', label:'STL', trendLabel:'Steals', val:gameLog.stl, fmt:v => `${v}`, decimals:0},
    {key:'blk', label:'BLK', trendLabel:'Blocks', val:gameLog.blk, fmt:v => `${v}`, decimals:0},
    {key:'fgpct', label:'FG', trendLabel:'FG%', val:`${gameLog.fgm}-${gameLog.fga}`, fmt:v => v, decimals:1, max:100},
    {key:'tppct', label:'3PT', trendLabel:'3P%', val:`${gameLog.tpm}-${gameLog.tpa}`, fmt:v => v, decimals:1, max:100},
    {key:'ftpct', label:'FT', trendLabel:'FT%', val:`${gameLog.ftm}-${gameLog.fta}`, fmt:v => v, decimals:1, max:100},
    {key:'pm', label:'+/-', trendLabel:'Plus/Minus', val:gameLog.pm, fmt:v => `${v>=0?'+':''}${v}`, decimals:0, min:-Infinity},
  ];
}

function formatTrendAxisValue(value){
  return Number.isInteger(value) ? `${value}` : value.toFixed(1).replace(/\.0$/, '');
}

function playerDetail(team, idx, stateKey = ''){
  if(team.rosterOnly && team.players[idx].statsUnavailable) return currentSeasonPlayerDetail(team, idx, stateKey);
  const p = team.players[idx], pg = playerPerGame(p);
  const contextTeam = stateKey && state[stateKey]?.team ? state[stateKey].team : state.team;
  const hasPlusMinus = playerLogsFor(team,p).some(game => Number.isFinite(game.pm));
  if(p.priorStatsSeason && state.playerStatKey === 'pm' && !hasPlusMinus) state.playerStatKey = 'pts';
  const hasTrendLogs = playerLogsFor(team, p).length > 0;
  const trendGames = playerTrendGames(team, p);
  const activeGame = state.playerGameFocus && state.playerGameFocus.team===contextTeam && state.playerGameFocus.idx===idx
    ? trendGames.find(game => game.gameId === state.playerGameFocus.gameId) || null
    : null;
  const defs = activeGame ? playerGameStatDefs(activeGame) : playerStatDefs(team, p, pg);
  const active = defs.find(d=>d.key===state.playerStatKey) || defs[0];
  const displayName = displayPlayerName(p.name);
  const headshot = playerHeadshot(contextTeam, p.name);
  const archetype = playerArchetype(contextTeam, team, p);
  const archetypeChipList = archetypeChips(archetype, 'pdetail-archetype-list');
  const series = playerTrendSeries(team, p, active, trendGames);
  const contextLabel = activeGame
    ? `${activeGame.date} ${activeGame.home ? 'vs' : '@'} ${activeGame.opp}`
    : `${p.priorStatsSeason ? '2025–26 · ' : ''}${state.playerTrendWindow === 'all' ? 'Season' : `Last ${state.playerTrendWindow}`} view${p.priorStatsSeason && hasTrendLogs ? ` · ${trendGames.length} saved games` : ''}`;

  return `<div class="card" id="player-detail">
    <div class="pdetail-head">
      <div class="pdetail-head-id">
        <div class="pdetail-avatar">${headshot ? `<img src="${headshot}" alt="${displayName} headshot">` : avatarContent(contextTeam, initials(p.name))}</div>
        <div>
          <h3 class="pdetail-name">${displayName} <span class="muted" style="font-weight:700;">#${p.num}</span></h3>
          <div class="pdetail-meta">${displayPlayerRole(contextTeam, team, p)} · ${displayClassYear(p)} · ${team.name} · ${p.gp} games</div>
          ${p.priorStatsSeason ? `<div class="prior-stats-label">Showing ${rosterText(priorStatsLabel(p))} stats</div>` : ''}
          ${archetype ? `<div class="pdetail-archetype">${archetypeLabel(archetype)}</div>${archetypeChipList}` : ''}
        </div>
      </div>
      ${stateKey ? `<div class="pdetail-head-controls">
        <label class="player-detail-picker">
          <span>Choose Player</span>
          <select data-player-picker="${stateKey}" aria-label="Choose player">
            ${playerModalOptions(team, idx)}
          </select>
        </label>
        ${hasTrendLogs ? `<label class="player-detail-picker player-detail-picker--compact">
          <span>Window</span>
          <select data-player-trend-window="${stateKey}" aria-label="Choose game window">
            ${playerTrendWindowOptions()}
          </select>
        </label>` : ''}
      </div>` : ''}
    </div>

    <div class="pdetail-body">
      <div class="pdetail-stats-col">
        <div class="pdetail-stats-head">
          <div class="eyebrow">${activeGame ? 'Game Stats' : 'Select a stat'}</div>
          <span class="pdetail-context-label">${contextLabel}</span>
          ${activeGame ? `<button type="button" class="btn link" data-clear-player-game>Back to season</button>` : ''}
        </div>
        <div class="stat-tile-grid">
          ${defs.map(d=>`
            <button class="tile stat-tile ${d.key===active.key?'active':''}" data-stat="${d.key}" ${p.priorStatsSeason && d.key === 'pm' && !hasPlusMinus ? 'disabled' : ''}>
              <div class="eyebrow">${d.label}</div><div class="val num">${p.priorStatsSeason && d.key === 'pm' && !playerLogsFor(team,p).some(game => Number.isFinite(game.pm)) ? '—' : d.fmt(d.val)}</div>
            </button>`).join('')}
        </div>
      </div>
      <div class="pdetail-chart-col">
        <div class="card-title">
          <h3>${hasTrendLogs ? `${active.trendLabel}, game by game` : 'Player profile'}</h3>
          <div class="player-detail-actions">
            <span class="hint">${hasTrendLogs ? 'Click a point for game stats' : 'Season totals and Bart shot profile'}</span>
          </div>
        </div>
        ${hasTrendLogs ? statTrendChart(series, active, trendGames, 640, 265, activeGame?.gameId || null) : p.priorStatsSeason ? '<div class="trend-empty"><strong>2025–26 game-by-game data unavailable</strong><span>Last season’s averages, shooting distribution, and role profile are shown. Individual game logs are not saved for this player’s prior school.</span></div>' : playerTrendUnavailable(active)}
        ${playerShotProfileCard(team, p, contextTeam)}
      </div>
    </div>
  </div>`;
}
function wireRoster(container){
  const team = analysisTeam(getTeamData(state.team, state.season));
  container.querySelectorAll('[data-roster-view]').forEach(btn=>btn.addEventListener('click', ()=>{
    state.rosterScrollLeft = 0;
    state.rosterTableView = btn.dataset.rosterView;
    render();
  }));
  container.querySelectorAll('[data-shooting-mode]').forEach(btn=>btn.addEventListener('click', ()=>{
    const wrap = container.querySelector('.roster-table-wrap');
    state.rosterScrollLeft = wrap ? wrap.scrollLeft : 0;
    state.shootingMode = btn.dataset.shootingMode;
    render();
  }));
  container.querySelectorAll('[data-roster-mode]').forEach(btn=>btn.addEventListener('click', ()=>{
    const wrap = container.querySelector('.roster-table-wrap');
    state.rosterScrollLeft = wrap ? wrap.scrollLeft : 0;
    state.rosterMode = btn.dataset.rosterMode;
    state.rosterSortMain = {
      key: state.rosterMode === 'per40' ? 'pts40' : 'ppg',
      dir: -1,
    };
    render();
  }));
  container.querySelectorAll('[data-roster-sort]').forEach(btn=>btn.addEventListener('click', e=>{
    e.stopPropagation();
    const wrap = container.querySelector('.roster-table-wrap');
    state.rosterScrollLeft = wrap ? wrap.scrollLeft : 0;
    const key = btn.dataset.rosterSort;
    const sortKey = btn.dataset.rosterTable;
    const stateKey = sortKey === 'shooting'
      ? 'rosterSortShooting'
      : sortKey === 'efficiency'
        ? 'rosterSortEfficiency'
        : 'rosterSortMain';
    const current = state[stateKey];
    state[stateKey] = { key, dir: current.key===key ? -current.dir : (key==='name' ? 1 : -1) };
    render();
  }));
  container.querySelectorAll('.roster-table tbody tr[data-idx]').forEach(row=>row.addEventListener('click',()=>{
    const idx = +row.dataset.idx;
    const isSame = state.selectedPlayer && state.selectedPlayer.team===state.team && state.selectedPlayer.idx===idx;
    state.selectedPlayer = isSame ? null : {team:state.team, idx};
    state.playerStatKey='pts';
    state.playerGameFocus = null;
    render();
  }));
  container.querySelectorAll('.stat-tile').forEach(btn=>btn.addEventListener('click',()=>{
    state.playerStatKey = btn.dataset.stat; render();
  }));

  if(state.selectedPlayer && state.selectedPlayer.team===state.team){
    wirePlayerModal(container, team, 'selectedPlayer', state.selectedPlayer.idx);
  }
}

function wireRosterCards(container){
  const team = analysisTeam(getTeamData(state.team, state.season));
  container.querySelectorAll('[data-roster-card]').forEach(card=>card.addEventListener('click', ()=>{
    state.rosterCardPlayer = { team: state.team, idx: Number(card.dataset.rosterCard) };
    state.playerStatKey = 'pts';
    state.playerGameFocus = null;
    render();
  }));

  if(state.rosterCardPlayer && state.rosterCardPlayer.team===state.team){
    wirePlayerModal(container, team, 'rosterCardPlayer', state.rosterCardPlayer.idx);
  }
}

function wirePlayerModal(container, team, stateKey, idx){
  const contextTeam = stateKey && state[stateKey]?.team ? state[stateKey].team : state.team;
  container.querySelectorAll(`[data-player-modal-close="${stateKey}"]`).forEach(backdrop=>backdrop.addEventListener('click', e=>{
    if(e.target.closest('[data-player-modal-shell]') && !e.target.matches(`[data-player-modal-button="${stateKey}"]`)) return;
    state[stateKey] = null;
    render();
  }));
  container.querySelector(`[data-player-modal-button="${stateKey}"]`)?.addEventListener('click', ()=>{
    state[stateKey] = null;
    state.playerGameFocus = null;
    render();
  });
  container.querySelector(`[data-player-picker="${stateKey}"]`)?.addEventListener('change', e=>{
    state[stateKey] = { team: contextTeam, idx: Number(e.target.value) };
    state.playerGameFocus = null;
    render();
  });
  container.querySelector(`[data-player-trend-window="${stateKey}"]`)?.addEventListener('change', e=>{
    state.playerTrendWindow = e.target.value;
    state.playerGameFocus = null;
    render();
  });
  container.querySelector('[data-clear-player-game]')?.addEventListener('click', ()=>{
    state.playerGameFocus = null;
    render();
  });
  container.querySelectorAll('.stat-tile').forEach(btn=>btn.addEventListener('click', ()=>{
    state.playerStatKey = btn.dataset.stat;
    render();
  }));

  const p = team.players[idx];
  const pg = playerPerGame(p);
  const trendGames = playerTrendGames(team, p);
  const activeGame = state.playerGameFocus && state.playerGameFocus.team===contextTeam && state.playerGameFocus.idx===idx
    ? trendGames.find(game => game.gameId === state.playerGameFocus.gameId) || null
    : null;
  const defs = activeGame ? playerGameStatDefs(activeGame) : playerStatDefs(team, p, pg);
  const active = defs.find(d=>d.key===state.playerStatKey) || defs[0];
  const series = playerTrendSeries(team, p, active, trendGames);
  if(trendGames.length){
    wireStatTrendChart(container, series, active, trendGames, game=>{
      const isSame = state.playerGameFocus && state.playerGameFocus.team===contextTeam && state.playerGameFocus.idx===idx && state.playerGameFocus.gameId===game.gameId;
      state.playerGameFocus = isSame ? null : { team: contextTeam, idx, gameId: game.gameId };
      render();
    });
  }
  wireShotDistributionChart(container);
  wirePlayerRadarChart(container);
}


/* ============================= VIEW: COMPARE PLAYERS ============================= */
/* Shared "compare and contrast" table for the Compare Players / Compare Teams pages:
   one row per stat, and in each row the better value is shaded in that side's color
   (the lower value wins when a stat is marked lowerBetter; ties shade neither). */
function compareTableHtml(stats, obj1, obj2, nameA, nameB){
  if(state.season === CURRENT_ROSTER_SEASON){
    /* Placeholder handling applies per side: a team with played games keeps its real numbers
       even when the team it is compared with is still roster-only. */
    const [key1, key2] = comparedTeamKeys();
    const pending1 = !!TEAMS[key1]?.rosterOnly, pending2 = !!TEAMS[key2]?.rosterOnly;
    if(!state.showLastSeasonStats){
      if(pending1) obj1 = {};
      if(pending2) obj2 = {};
    } else if(state.view === 'cplayers'){
      if(pending1){
        if(getTeamData(key1,state.season).players[state.p1.idx].statsUnavailable) obj1 = {};
        // Plus/minus requires actual game logs, which this source does not contain.
        obj1 = {...obj1, plusMinus:null};
      }
      if(pending2){
        if(getTeamData(key2,state.season).players[state.p2.idx].statsUnavailable) obj2 = {};
        obj2 = {...obj2, plusMinus:null};
      }
    } else if(state.view === 'cteams'){
      if(pending1 && !lastSeasonTeams?.[key1]) obj1 = {};
      if(pending2 && !lastSeasonTeams?.[key2]) obj2 = {};
    }
  }
  const has = v => v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v));
  const rows = stats.map(s=>{
    const has1 = has(obj1[s.key]), has2 = has(obj2[s.key]);
    const v1 = has1 ? Number(obj1[s.key]) : null, v2 = has2 ? Number(obj2[s.key]) : null;
    const diff = has1 && has2 ? v1 - v2 : 0;
    const decided = has1 && has2 && Math.abs(diff) >= 0.000001;
    const aBetter = decided && (s.lowerBetter ? diff < 0 : diff > 0);
    const bBetter = decided && !aBetter;
    const sub = obj => s.subKey && Number.isFinite(Number(obj[s.subKey])) ? `<span class="cmp-sub">${s.subFmt(Number(obj[s.subKey]))}</span>` : '';
    const cell = (side, valid, v, obj, better) => `<td class="cmp-cell ${side} ${better ? 'better' : ''}">${valid ? `${s.fmt(v)}${sub(obj)}` : '—'}</td>`;
    return `<tr>
      <th scope="row">${s.label}${s.subKey ? `<span class="stat-label-sub">${s.subLabel}</span>` : ''}</th>
      ${cell('a', has1, v1, obj1, aBetter)}${cell('b', has2, v2, obj2, bBetter)}
    </tr>`;
  }).join('');
  return `<table class="compare-table">
    <thead><tr><th>Stat</th><th class="a">${nameA}</th><th class="b">${nameB}</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function compareCardHtml({ title, subtitle = '', badge = '', toggle = '', table, note = '' }){
  const how = note || 'the shaded cell is the better number (lower is better for turnovers and other stats marked that way).';
  return `<div class="card compare-card">
    <div class="compare-card-head">
      <div><h3>${title}</h3>${subtitle ? `<p class="compare-card-sub">${subtitle}</p>` : ''}</div>
      ${badge ? `<span class="compare-badge">${badge}</span>` : ''}
    </div>
    ${toggle}
    <div class="compare-table-wrap">${table}</div>
    <p class="compare-note"><b>How to read:</b> ${how}</p>
  </div>`;
}

/* Counting stats re-expressed per 40 minutes so starters and bench players compare on equal footing. */
function perFortyMinutes(pg){
  const f = pg.mpg > 0 ? 40 / pg.mpg : 0;
  return { ...pg, ppg:pg.ppg*f, rpg:pg.rpg*f, apg:pg.apg*f, stlpg:pg.stlpg*f, blkpg:pg.blkpg*f, topg:pg.topg*f, mpg:40 };
}

const CP_STATS = [
  {key:'ppg', label:'Points', fmt:fmt1, max:30},
  {key:'rpg', label:'Rebounds', fmt:fmt1, max:14},
  {key:'apg', label:'Assists', fmt:fmt1, max:9},
  {key:'stlpg', label:'Steals', fmt:fmt1, max:3.5},
  {key:'blkpg', label:'Blocks', fmt:fmt1, max:2.5},
  {key:'topg', label:'Turnovers', fmt:fmt1, max:4.5, lowerBetter:true},
  {key:'efgPct', label:'eFG%', fmt:v=>v.toFixed(1), max:65},
  {key:'fgPct', label:'FG%', fmt:v=>v.toFixed(1), max:65},
  {key:'tpPct', label:'3P%', fmt:v=>v.toFixed(1), max:50},
  {key:'ftPct', label:'FT%', fmt:v=>v.toFixed(1), max:100},
  {key:'plusMinus', label:'+/-', fmt:v=>(v>=0?'+':'')+v.toFixed(1), min:-10, max:15},
  {key:'usg', label:'USG%', fmt:v=>v.toFixed(1), max:35},
];
const CP_ROLE_STATS = [
  {key:'mpg', label:'Minutes per game', fmt:fmt1, max:40},
  {key:'tsPct', label:'TS%', fmt:v=>v.toFixed(1), max:75},
  {key:'usg', label:'USG%', fmt:v=>v.toFixed(1), max:35},
  {key:'assistedFgPct', label:'Assisted FG%', fmt:v=>v.toFixed(1), max:100},
  {key:'astPct', label:'AST%', fmt:v=>v.toFixed(1), max:40},
  {key:'toPct', label:'TO%', fmt:v=>v.toFixed(1), max:35, lowerBetter:true},
  {key:'astTo', label:'AST/TO', fmt:v=>v.toFixed(1), max:4},
  {key:'orbPct', label:'ORB%', fmt:v=>v.toFixed(1), max:16},
  {key:'drbPct', label:'DRB%', fmt:v=>v.toFixed(1), max:30},
  {key:'stlPct', label:'STL%', fmt:v=>v.toFixed(1), max:6},
  {key:'blkPct', label:'BLK%', fmt:v=>v.toFixed(1), max:8},
];

function comparePlayerVisualMetrics(team, player, teamKey){
  const base = rosterPlayerMetrics(team, player, 0).metrics;
  const metrics = {...base, ...(bartRoleMetrics(team, player, teamKey) || {}), ...(bartShotProfileMetrics(team, player, teamKey) || {})};
  const assistedMakes = (metrics.rimMakes * (metrics.rimAssistPct / 100))
    + (metrics.midMakes * (metrics.midAssistPct / 100))
    + (metrics.threeMakes * (metrics.threeAssistPct / 100));
  const totalMakes = metrics.rimMakes + metrics.midMakes + metrics.threeMakes;
  metrics.assistedFgPct = totalMakes > 0 ? (assistedMakes / totalMakes) * 100 : metrics.totalAssistPct;
  return metrics;
}

function comparePlayerRadarAxes(metrics){
  return roleProfileAxes(metrics);
}

function comparePlayerRadarChart(m1, m2, p1, p2){
  if(comparePlaceholderActive()){
    if(!state.showLastSeasonStats) return pendingStatCard('Role profile');
    if(p1.statsUnavailable || p2.statsUnavailable){
      const missing = [p1,p2].filter(p => p.statsUnavailable).map(p => rosterText(p.name)).join(' and ');
      return `<div class="card"><div class="card-title"><h3>Role profile</h3><span class="hint">2025–26</span></div><div class="trend-empty"><strong>Comparison data unavailable</strong><span>No matched 2025–26 stats for ${missing}. Select two players with last-season stats to compare role profiles.</span></div></div>`;
    }
  }
  const cx = 170;
  const cy = 150;
  const radius = 104;
  const axes1 = comparePlayerRadarAxes(m1);
  const axes2 = comparePlayerRadarAxes(m2);
  const levels = [0.25, 0.5, 0.75, 1];
  const angleStep = (Math.PI * 2) / axes1.length;
  const pointAt = (axisIdx, scale) => {
    const angle = -Math.PI / 2 + (axisIdx * angleStep);
    return {
      x: cx + Math.cos(angle) * radius * scale,
      y: cy + Math.sin(angle) * radius * scale,
    };
  };
  const polygon = axes => axes.map((axis, idx) => {
    const pt = pointAt(idx, axis.value / 100);
    return `${idx===0?'M':'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`;
  }).join(' ') + ' Z';
  const rings = levels.map(level => {
    const path = axes1.map((_, idx) => {
      const pt = pointAt(idx, level);
      return `${idx===0?'M':'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`;
    }).join(' ') + ' Z';
    return `<path class="radar-grid-ring" d="${path}"></path>`;
  }).join('');
  const spokes = axes1.map((_, idx) => {
    const pt = pointAt(idx, 1);
    return `<line class="radar-grid-spoke" x1="${cx}" y1="${cy}" x2="${pt.x.toFixed(1)}" y2="${pt.y.toFixed(1)}"></line>`;
  }).join('');
  const labels = axes1.map((axis, idx) => {
    const pt = pointAt(idx, 1.18);
    return `<text class="radar-axis-label" x="${pt.x.toFixed(1)}" y="${pt.y.toFixed(1)}" text-anchor="middle" dominant-baseline="middle" data-radar-axis-label="${axis.label}">${axis.label}</text>`;
  }).join('');
  const points = (axes, className) => axes.map((axis, idx) => {
    const pt = pointAt(idx, axis.value / 100);
    return `<circle class="${className}" cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="3.8"></circle>`;
  }).join('');
  const hitTargets = axes1.map((axis, idx) => {
    const p1Pt = pointAt(idx, Math.max(axes1[idx].value / 100, 0.2));
    const p2Pt = pointAt(idx, Math.max(axes2[idx].value / 100, 0.2));
    const midX = (p1Pt.x + p2Pt.x) / 2;
    const midY = (p1Pt.y + p2Pt.y) / 2;
    const attrs = `tabindex="0" role="button"
      aria-label="${axis.label}: ${p1.name} ${axes1[idx].detail}; ${p2.name} ${axes2[idx].detail}"
      data-radar-label="${axis.label}"
      data-radar-detail="${p1.name}: ${axes1[idx].detail} · ${p2.name}: ${axes2[idx].detail}"
      data-radar-score="${displayPlayerName(p1.name).split(' ').slice(-1)} ${Math.round(axes1[idx].value)}/100 · ${displayPlayerName(p2.name).split(' ').slice(-1)} ${Math.round(axes2[idx].value)}/100"
      data-player-one-name="${displayPlayerName(p1.name)}"
      data-player-one-stat="${axes1[idx].detail}"
      data-player-one-grade="${Math.round(axes1[idx].value)}"
      data-player-two-name="${displayPlayerName(p2.name)}"
      data-player-two-stat="${axes2[idx].detail}"
      data-player-two-grade="${Math.round(axes2[idx].value)}"`;
    return `<g class="radar-hit-group">
      <path class="radar-hit radar-hit-ray" d="M ${p1Pt.x.toFixed(1)} ${p1Pt.y.toFixed(1)} L ${p2Pt.x.toFixed(1)} ${p2Pt.y.toFixed(1)}" stroke-width="46" ${attrs}></path>
      <circle class="radar-hit" cx="${midX.toFixed(1)}" cy="${midY.toFixed(1)}" r="28" ${attrs}></circle>
    </g>`;
  }).join('');
  return `<div class="card compare-player-radar-card">
    <div class="card-title"><h3>Role radar</h3>
      <div class="legend">
        <span class="legend-item"><span class="swatch" style="background:var(--series-a)"></span>${displayPlayerName(p1.name).split(' ').slice(-1)}</span>
        <span class="legend-item"><span class="swatch" style="background:var(--series-b)"></span>${displayPlayerName(p2.name).split(' ').slice(-1)}</span>
      </div>
    </div>
    <svg class="compare-player-radar player-radar" viewBox="0 0 340 300" aria-label="Overlapping player role radar chart" data-player-radar>
      ${rings}
      ${spokes}
      <path class="radar-area radar-area-a" d="${polygon(axes1)}"></path>
      <path class="radar-area radar-area-b" d="${polygon(axes2)}"></path>
      ${points(axes1, 'radar-point radar-point-a')}
      ${points(axes2, 'radar-point radar-point-b')}
      ${hitTargets}
      ${labels}
    </svg>
    <div class="radar-detail-panel" data-radar-detail-panel>Click a radar point to pin the comparison.</div>
  </div>`;
}

function comparePlayerShotRows(metrics){
  return [
    {label:'Rim', share:metrics.rimShare, fg:metrics.rimFgPct, assist:metrics.rimAssistPct, assistMakes:metrics.rimMakes * (metrics.rimAssistPct / 100)},
    {label:'Mid', share:metrics.midShare, fg:metrics.midFgPct, assist:metrics.midAssistPct, assistMakes:metrics.midMakes * (metrics.midAssistPct / 100)},
    {label:'3PT', share:metrics.threeShare, fg:metrics.tpPct, assist:metrics.threeAssistPct, assistMakes:metrics.threeMakes * (metrics.threeAssistPct / 100)},
  ];
}

function comparePlayerShotPanel(player, metrics, sideClass){
  const hasShotProfile = !player.statsUnavailable && (metrics.rimShare + metrics.midShare + metrics.threeShare) > 0;
  return `<div class="player-shot-panel compare-shot-panel ${sideClass}">
    <div class="card-title"><h3>${displayPlayerName(player.name)}</h3><span class="hint">Shot distribution</span></div>
    ${hasShotProfile ? shotDistributionChart(comparePlayerShotRows(metrics)) : player.statsUnavailable ? `<div class="trend-empty"><strong>No 2025–26 stats found</strong><span>Shooting data is unavailable for ${rosterText(player.name)}.</span></div>` : playerShotProfileUnavailable()}
  </div>`;
}

function comparePlayerShotCard(p1, p2, m1, m2){
  if(comparePlaceholderActive() && !state.showLastSeasonStats) return pendingStatCard('Shot distribution');
  return `<div class="card">
    <div class="card-title"><h3>Shot distribution</h3><span class="hint">Hover an area for share, FG%, and assisted%</span></div>
    <div class="compare-shot-grid">
      ${comparePlayerShotPanel(p1, m1, 'side-a')}
      ${comparePlayerShotPanel(p2, m2, 'side-b')}
    </div>
  </div>`;
}
function playerPickerOptions(){
  return TEAM_KEYS.map(tk=>{
    const team = getTeamData(tk, state.season);
    const options = team.players.map((p,i)=>
      `<option value="${tk}|${i}">#${p.num} ${p.name}</option>`
    ).join('');
    return `<optgroup label="${team.name}">${options}</optgroup>`;
  }).join('');
}
function viewComparePlayers(){
  const team1 = compareTeamFor(state.p1.team), team2 = compareTeamFor(state.p2.team);
  if((isDynamicTeam(state.p1.team) && !team1.players.length) || (isDynamicTeam(state.p2.team) && !team2.players.length)){
    if(isDynamicTeam(state.p1.team)) ensureTeamData(state.p1.team, state.season).then(()=>render());
    if(isDynamicTeam(state.p2.team)) ensureTeamData(state.p2.team, state.season).then(()=>render());
    return loadingCard(isDynamicTeam(state.p1.team) ? state.p1.team : state.p2.team, state.season);
  }
  // Roster sizes differ between seasons; keep each picker on an available player.
  if(!team1.players[state.p1.idx]) state.p1.idx = 0;
  if(!team2.players[state.p2.idx]) state.p2.idx = 0;
  const p1 = team1.players[state.p1.idx], pg1 = playerPerGame(p1);
  const p2 = team2.players[state.p2.idx], pg2 = playerPerGame(p2);
  const m1 = comparePlayerVisualMetrics(team1, p1, state.p1.team);
  const m2 = comparePlayerVisualMetrics(team2, p2, state.p2.team);
  const archetype1 = playerArchetype(state.p1.team, team1, p1);
  const archetype2 = playerArchetype(state.p2.team, team2, p2);
  Object.assign(pg1, {
    efgPct: efgPct(p1),
    plusMinus: seededVal(team1.short+p1.name+'pm', -8, 12),
    usg: m1.usg,
    assistedFgPct: m1.assistedFgPct,
    tsPct: m1.tsPct,
    astPct: m1.astPct,
    toPct: m1.toPct,
    astTo: m1.astTo,
    orbPct: m1.orbPct,
    drbPct: m1.drbPct,
    stlPct: m1.stlPct,
    blkPct: m1.blkPct,
  });
  Object.assign(pg2, {
    efgPct: efgPct(p2),
    plusMinus: seededVal(team2.short+p2.name+'pm', -8, 12),
    usg: m2.usg,
    assistedFgPct: m2.assistedFgPct,
    tsPct: m2.tsPct,
    astPct: m2.astPct,
    toPct: m2.toPct,
    astTo: m2.astTo,
    orbPct: m2.orbPct,
    drbPct: m2.drbPct,
    stlPct: m2.stlPct,
    blkPct: m2.blkPct,
  });
  const lastName = player => displayPlayerName(player.name).split(' ').slice(-1)[0].toUpperCase();
  const nameA = lastName(p1), nameB = lastName(p2);
  const badge = comparePriorBadge();
  const per40 = state.comparePerMode === 'per40';
  const perGameToggle = `<div class="compare-toggle" role="tablist" aria-label="Per game or per 40 minutes">
      <button type="button" class="${!per40 ? 'active' : ''}" data-cp-mode="game" role="tab" aria-selected="${!per40}">Per game</button>
      <button type="button" class="${per40 ? 'active' : ''}" data-cp-mode="per40" role="tab" aria-selected="${per40}">Per 40 minutes</button>
    </div>`;
  const perGameStats = per40 ? CP_STATS : [...CP_STATS, {key:'mpg', label:'Minutes', fmt:fmt1}];
  const panels = {
    radar: `${comparePlayerRadarChart(m1, m2, p1, p2)}${comparePlayerShotCard(p1, p2, m1, m2)}`,
    pergame: compareCardHtml({
      title: 'Per-game averages',
      subtitle: 'Who produces more for the time they play?',
      badge, toggle: perGameToggle,
      table: compareTableHtml(perGameStats, per40 ? perFortyMinutes(pg1) : pg1, per40 ? perFortyMinutes(pg2) : pg2, nameA, nameB),
      note: `the shaded cell is the better number (fewer is better for turnovers). Per 40 puts a starter and a bench player on equal footing.`,
    }),
    role: compareCardHtml({
      title: 'Role and efficiency',
      subtitle: 'How each player gets their production.',
      badge,
      table: compareTableHtml(CP_ROLE_STATS, pg1, pg2, nameA, nameB),
    }),
  };
  const tabs = [
    {id:'radar', label:'Role radar and shot distribution'},
    {id:'pergame', label:'Per-game averages'},
    {id:'role', label:'Role and efficiency'},
  ];
  const activeTab = panels[state.comparePlayersTab] ? state.comparePlayersTab : 'radar';
  return `
    <div class="compare-picker-row">
      <select id="p1-pick">${playerPickerOptions()}</select>
      <span></span>
      <select id="p2-pick" class="picker-right">${playerPickerOptions()}</select>
    </div>
    <div class="card">
      <div class="compare-heads">
        <div class="compare-side">
          <div class="compare-avatar" style="background:color-mix(in srgb, var(--series-a) 22%, var(--surface-3));color:var(--series-a)">${rotationPhotoHtml(state.p1.team, p1)}</div>
          <div>
            <div class="compare-name">${displayPlayerName(p1.name)}</div>
            <div class="compare-meta">#${p1.num} ${displayCompactPlayerRole(state.p1.team, team1, p1)} · ${team1.name}</div>${priorStatsLabel(p1) ? `<div class="prior-stats-label">${rosterText(priorStatsLabel(p1))}</div>` : ''}
            ${archetypeChips(archetype1, 'compare-archetype-list')}
          </div>
        </div>
        <div class="compare-vs">VS</div>
        <div class="compare-side right">
          <div class="compare-avatar" style="background:color-mix(in srgb, var(--series-b) 22%, var(--surface-3));color:var(--series-b)">${rotationPhotoHtml(state.p2.team, p2)}</div>
          <div>
            <div class="compare-name">${displayPlayerName(p2.name)}</div>
            <div class="compare-meta">#${p2.num} ${displayCompactPlayerRole(state.p2.team, team2, p2)} · ${team2.name}</div>${priorStatsLabel(p2) ? `<div class="prior-stats-label">${rosterText(priorStatsLabel(p2))}</div>` : ''}
            ${archetypeChips(archetype2, 'compare-archetype-list')}
          </div>
        </div>
      </div>
    </div>

    <div class="team-section-tabs compare-teams-tabs" role="tablist" aria-label="Compare players sections">
      ${tabs.map(tab=>`<button class="team-section-tab ${tab.id===activeTab?'active':''}" data-cp-tab="${tab.id}" role="tab" aria-selected="${tab.id===activeTab}">${tab.label}</button>`).join('')}
    </div>
    ${panels[activeTab]}
  `;
}
function wireComparePlayers(container){
  const p1 = container.querySelector('#p1-pick'), p2 = container.querySelector('#p2-pick');
  p1.value = state.p1.team+'|'+state.p1.idx; p2.value = state.p2.team+'|'+state.p2.idx;
  p1.addEventListener('change', e=>{ const [t,i]=e.target.value.split('|'); state.p1={team:t,idx:+i}; render(); });
  p2.addEventListener('change', e=>{ const [t,i]=e.target.value.split('|'); state.p2={team:t,idx:+i}; render(); });
  container.querySelectorAll('[data-cp-tab]').forEach(btn=>btn.addEventListener('click', ()=>{
    state.comparePlayersTab = btn.dataset.cpTab;
    render();
  }));
  container.querySelectorAll('[data-cp-mode]').forEach(btn=>btn.addEventListener('click', ()=>{
    state.comparePerMode = btn.dataset.cpMode;
    render();
  }));
  wirePlayerRadarChart(container);
  wireShotDistributionChart(container);
}

/* ============================= VIEW: COMPARE TEAMS ============================= */
const CT_SEASON_STATS = [
  {key:'ppg', label:'Points per game', fmt:fmt1, max:90},
  {key:'oppPpg', label:'Opponent points per game', fmt:fmt1, max:90, lowerBetter:true},
  {key:'rpg', label:'Rebounds per game', fmt:fmt1, max:50},
  {key:'apg', label:'Assists per game', fmt:fmt1, max:25},
  {key:'topg', label:'Turnovers per game', fmt:fmt1, max:20, lowerBetter:true},
  {key:'ppp', label:'Points per possession', fmt:v=>v.toFixed(2), max:1.3},
  {key:'tovPct', label:'Turnover %', fmt:v=>v.toFixed(1), max:30, lowerBetter:true},
  {key:'plusMinus', label:'Scoring margin', fmt:v=>(v>=0?'+':'')+v.toFixed(1), min:-20, max:20},
];
const fmtPctile = v => `${Math.round(v)}th`;
const CT_BART_STATS = [
  {key:'ortg', label:'Adjusted Offense', fmt:fmt1, max:130, subKey:'adjOffPct', subLabel:'Percentile', subFmt:fmtPctile},
  {key:'drtg', label:'Adjusted Defense', fmt:fmt1, max:130, lowerBetter:true, subKey:'adjDefPct', subLabel:'Percentile', subFmt:fmtPctile},
  {key:'poss', label:'Adjusted Tempo', fmt:fmt1, max:80, subKey:'adjTempoPct', subLabel:'Percentile', subFmt:fmtPctile},
];
const CT_BART_RESUME_STATS = [
  {key:'adjEm', label:'Adjusted Efficiency Margin', fmt:fmt1, min:-30, max:30},
  {key:'sos', label:'Strength of Schedule', fmt:fmt1, min:-15, max:15},
  {key:'wab', label:'Wins Above Bubble', fmt:fmt1, min:-20, max:20},
];
const CT_FOUR_FACTOR_STATS = [
  {key:'efgPct', label:'eFG%', fmt:v=>v.toFixed(1), max:70},
  {key:'oppEfgPct', label:'Opp eFG%', fmt:v=>v.toFixed(1), max:70, lowerBetter:true},
  {key:'assistedFgPct', label:'Assisted FG%', fmt:v=>v.toFixed(1), max:75},
  {key:'tovPct', label:'TOV%', fmt:v=>v.toFixed(1), max:30, lowerBetter:true},
  {key:'forcedTovPct', label:'Def TOV%', fmt:v=>v.toFixed(1), max:30},
  {key:'orebPct', label:'ORB%', fmt:v=>v.toFixed(1), max:45},
  {key:'drebPct', label:'DRB%', fmt:v=>v.toFixed(1), max:85},
  {key:'ftRate', label:'FT Rate', fmt:v=>v.toFixed(3), max:.6},
  {key:'twoPct', label:'2P%', fmt:v=>v.toFixed(1), max:70},
  {key:'tpPct', label:'3P%', fmt:v=>v.toFixed(1), max:50},
];
const CT_SHOOTING_STATS = [
  {key:'fgPct', label:'Field goal %', fmt:v=>v.toFixed(1), max:65},
  {key:'tpPct', label:'3-point %', fmt:v=>v.toFixed(1), max:50},
  {key:'ftPct', label:'Free throw %', fmt:v=>v.toFixed(1), max:100},
  {key:'tsPct', label:'True shooting %', fmt:v=>v.toFixed(1), max:70},
];
const CT_DEFENSE_STATS = [
  {key:'drebPct', label:'Defensive rebound %', fmt:v=>v.toFixed(1), max:100},
  {key:'orebPct', label:'Offensive rebound %', fmt:v=>v.toFixed(1), max:100},
  {key:'stlpg', label:'Steals per game', fmt:fmt1, max:12},
  {key:'blkpg', label:'Blocks per game', fmt:fmt1, max:8},
  {key:'oppFgPct', label:'Opponent field goal %', fmt:v=>v.toFixed(1), max:60, lowerBetter:true},
  {key:'forcedTovPct', label:'Forced turnover %', fmt:v=>v.toFixed(1), max:30},
];
function bartRecordLabel(stats, teamKey){
  if(state.season === CURRENT_ROSTER_SEASON && TEAMS[teamKey]?.rosterOnly && !state.showLastSeasonStats) return 'Record unavailable';
  return stats.bart?.record || `${stats.record.w}-${stats.record.l}`;
}

function percentileFromValues(values, value, higherBetter = true){
  const sorted = values.filter(Number.isFinite).sort((a,b)=>a-b);
  if(!Number.isFinite(value) || sorted.length <= 1) return 0;
  const below = sorted.filter(v => v < value).length;
  const equal = sorted.filter(v => v === value).length;
  const pct = ((below + Math.max(equal - 1, 0) / 2) / (sorted.length - 1)) * 100;
  return higherBetter ? pct : 100 - pct;
}

function comparePlayerPool(){
  return TEAM_KEYS.flatMap(teamKey => {
    const team = compareTeamFor(teamKey, true);
    return (team.players || [])
      .filter(player => player.gp > 0 && player.min >= 8)
      .map(player => ({ team, player, stats: comparePlayerStats(team, player) }));
  });
}

function bartPlayerFor(teamKey, team, player){
  if(player.priorStatsSeason){
    return BART_PLAYER_CACHE[bartSeasonYear(player.priorStatsSeason)]?.byKey?.[
      bartPlayerKey(player.priorStatsTeam, player.advanced.name)] || null;
  }
  // A roster-only team (no games imported) keeps "not yet imported" everywhere, so it
  // does not pick up current-season Bart numbers in some views but not others.
  if(team?.rosterOnly) return null;
  const playerData = BART_PLAYER_CACHE[bartSeasonYear(state.season)];
  const teamName = player.priorTeam || bartTeamName(teamKey, team);
  return playerData?.byKey?.[bartPlayerKey(teamName, displayPlayerName(player.name))]
    || playerData?.byKey?.[bartPlayerKey(teamName, player.name)]
    || (player.priorTeam ? null : bartPlayerByJersey(playerData, teamName, player))
    || null;
}

/* Fallback for nicknames ("Maddie" vs Bart's "Madison"): same team, same jersey, same
   last name and first names sharing their first three letters, and exactly one such row. */
function bartPlayerByJersey(playerData, teamName, player){
  if(!playerData?.rows?.length || player.num === undefined || player.num === null || player.num === '') return null;
  const parts = n => normalizePlayerName(displayPlayerName(n)).normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(' ').filter(Boolean);
  const mine = parts(player.name);
  if(mine.length < 2) return null;
  const team = normTeamName(teamName);
  const hits = playerData.rows.filter(row => {
    if(normTeamName(row.team) !== team || String(row.num) !== String(player.num)) return false;
    const theirs = parts(row.name);
    return theirs.length >= 2 && theirs[theirs.length-1] === mine[mine.length-1]
      && theirs[0].length >= 3 && mine[0].length >= 3 && theirs[0].slice(0,3) === mine[0].slice(0,3);
  });
  return hits.length === 1 ? hits[0] : null;
}

function bartTeamAssistedFgPct(teamKey, team, season = state.season){
  const playerData = BART_PLAYER_CACHE[bartSeasonYear(season)];
  const teamName = normTeamName(bartTeamName(teamKey, team));
  const rows = (playerData?.rows || []).filter(row => normTeamName(row.team) === teamName);
  const totals = rows.reduce((acc, row) => {
    const rimMakes = Number(row.rimmade || 0);
    const midMakes = Number(row.midmade || 0);
    const threeMakes = Number(row.tpm || 0);
    acc.makes += rimMakes + midMakes + threeMakes;
    acc.assisted += rimMakes * ((row.rimAssistPct || 0) / 100);
    acc.assisted += midMakes * ((row.midAssistPct || 0) / 100);
    acc.assisted += threeMakes * ((row.threeAssistPct || 0) / 100);
    return acc;
  }, { makes: 0, assisted: 0 });
  return totals.makes > 0 ? (totals.assisted / totals.makes) * 100 : 0;
}

function comparePlayerStats(team, player, teamKey){
  const pg = playerPerGame(player);
  const bart = teamKey ? bartPlayerFor(teamKey, team, player) : null;
  return {
    mpg: bart?.mpg || pg.mpg,
    ppg: bart?.ppg || pg.ppg,
    rpg: bart?.rpg || pg.rpg,
    apg: bart?.apg || pg.apg,
    fgPct: bart?.fgPct || pg.fgPct,
    tpPct: bart?.tpPct || pg.tpPct,
    efgPct: efgPct(player),
    astTo: astToRatio(player),
    usage: usageRate(team, player),
    topg: pg.topg,
    bart,
  };
}

function bartPlayerTraitTags(bart, season = state.season){
  const playerData = BART_PLAYER_CACHE[bartSeasonYear(season)];
  const pool = (playerData?.rows || []).filter(row => row.gp >= 5 && row.mpg >= 8);
  if(!bart || !pool.length) return [];
  const defs = [
    { key:'adjoe', label:'AdjOE', fmt:fmt1 },
    { key:'usage', label:'USG%', fmt:v=>`${v.toFixed(1)}%` },
    { key:'ts', label:'TS%', fmt:v=>`${v.toFixed(1)}%` },
    { key:'efg', label:'eFG%', fmt:v=>`${v.toFixed(1)}%` },
    { key:'astPct', label:'AST%', fmt:v=>`${v.toFixed(1)}%` },
    { key:'toPct', label:'TO%', fmt:v=>`${v.toFixed(1)}%`, lowerBetter:true },
    { key:'drbPct', label:'DRB%', fmt:v=>`${v.toFixed(1)}%` },
    { key:'stlPct', label:'STL%', fmt:v=>`${v.toFixed(1)}%` },
    { key:'blkPct', label:'BLK%', fmt:v=>`${v.toFixed(1)}%` },
  ];
  const scored = defs.map(def => {
    const values = pool.map(item => item[def.key]);
    return {
      ...def,
      pct: percentileFromValues(values, bart[def.key], !def.lowerBetter),
      value: bart[def.key],
    };
  });
  return scored
    .filter(item => item.pct >= 85 || item.pct <= 15)
    .sort((a,b)=>Math.abs(b.pct - 50) - Math.abs(a.pct - 50))
    .slice(0,3);
}

function playerTraitTags(stats, pool){
  const defs = [
    { key:'ppg', label:'PPG', fmt:fmt1 },
    { key:'rpg', label:'RPG', fmt:fmt1 },
    { key:'apg', label:'APG', fmt:fmt1 },
    { key:'efgPct', label:'eFG%', fmt:v=>`${v.toFixed(1)}%` },
    { key:'astTo', label:'AST/TO', fmt:v=>v.toFixed(1) },
    { key:'usage', label:'USG%', fmt:v=>`${v.toFixed(1)}%` },
    { key:'topg', label:'TO/G', fmt:fmt1, lowerBetter:true },
  ];
  const scored = defs.map(def => {
    const values = pool.map(item => item.stats[def.key]);
    return {
      ...def,
      pct: percentileFromValues(values, stats[def.key], !def.lowerBetter),
      value: stats[def.key],
    };
  });
  return scored
    .filter(item => item.pct >= 85 || item.pct <= 15)
    .sort((a,b)=>Math.abs(b.pct - 50) - Math.abs(a.pct - 50))
    .slice(0,3);
}

function topMinutesEntries(team){
  return [...team.players]
    .map((player, idx) => ({ player, idx }))
    .filter(({player}) => !team.rosterOnly || !player.statsUnavailable)
    .sort((a,b)=>b.player.min-a.player.min || b.player.pts-a.player.pts)
    .slice(0,5);
}

function topMinutesPlayerCard(team, teamKey, pool, entry){
  if(!entry) return '<div class="rotation-row rotation-row-empty" aria-hidden="true"></div>';
  const { player, idx } = entry;
  const stats = comparePlayerStats(team, player, teamKey);
  const tags = stats.bart ? bartPlayerTraitTags(stats.bart, player.priorStatsSeason || state.season) : playerTraitTags(stats, pool);
  const archetype = playerArchetype(teamKey, team, player);
  const pos = displayCompactPlayerRole(teamKey, team, player);
  const meta = [
    pos && pos !== 'Player' ? pos : '',
    `${fmt1(stats.mpg)} MPG`,
    `${fmt1(stats.ppg)} PPG`,
    `${fmt1(stats.rpg)} RPG`,
    `${fmt1(stats.apg)} APG`,
    `${stats.fgPct.toFixed(1)} FG%`,
    `${stats.tpPct.toFixed(1)} 3P%`,
  ].filter(Boolean).join(' · ');
  return `<button type="button" class="rotation-row" data-compare-player-team="${teamKey}" data-compare-player-idx="${idx}">
    <div class="rotation-main">
      <div class="rotation-photo">
        ${rotationPhotoHtml(teamKey, player)}
      </div>
      <div class="rotation-player">
        <b class="rotation-player-name">#${player.num} ${displayPlayerName(player.name)} ${archetypeChips(archetype, 'rotation-name-archetypes')}</b>
        <span>${meta}</span>
        ${player.priorStatsSeason ? `<span class="prior-stats-label">${rosterText(priorStatsLabel(player))}</span>` : ''}
      </div>
    </div>
    <div class="rotation-tags">
      ${tags.map(tag => `<span class="rotation-tag ${tag.pct < 35 ? 'weak' : ''}">
        ${tag.label}: ${tag.fmt(tag.value)} · ${Math.round(tag.pct)}th
      </span>`).join('')}
    </div>
  </button>`;
}

function topMinutesRows(t1, t2, pool){
  const left = topMinutesEntries(t1);
  const right = topMinutesEntries(t2);
  return Array.from({ length: 5 }, (_, idx) => `
    <div class="rotation-pair-row">
      <div>${topMinutesPlayerCard(t1, state.t1, pool, left[idx])}</div>
      <div>${topMinutesPlayerCard(t2, state.t2, pool, right[idx])}</div>
    </div>
  `).join('');
}

function topMinutesCard(t1, t2){
  const anyRosterOnly = t1.rosterOnly || t2.rosterOnly, allRosterOnly = t1.rosterOnly && t2.rosterOnly;
  if(anyRosterOnly && !state.showLastSeasonStats) return `<div class="card"><div class="card-title"><h3>Current rosters</h3><span class="hint">Minutes data not yet imported</span></div><div class="grid-2">${[t1,t2].map((team,side) => `<div><h3>${rosterText(team.name)}</h3>${team.players.map((p,idx) => `<button type="button" class="rotation-row" data-compare-player-team="${side ? state.t2 : state.t1}" data-compare-player-idx="${idx}"><div class="rotation-main"><div class="rotation-photo">${rotationPhotoHtml(side ? state.t2 : state.t1,p)}</div><div class="rotation-player"><b>#${p.num} ${rosterText(p.name)}</b><span>${rosterText([p.pos,p.classYear,p.height].filter(Boolean).join(' · '))}</span></div></div></button>`).join('')}</div>`).join('')}</div></div>`;
  const pool = comparePlayerPool();
  return `<div class="card">
    <div class="card-title"><h3>${allRosterOnly ? 'Top five by 2025–26 minutes' : 'Top five by minutes'}</h3><span class="hint">${allRosterOnly ? 'Current players ranked by prior-season MPG · players without data excluded' : anyRosterOnly ? 'Roster-only teams use 2025–26 MPG · teams with games use 2026–27 MPG' : "Rows pair each team's rank by minutes"}</span></div>
    <div class="rotation-grid">
      <div class="rotation-pair-head">
        <div class="rotation-team-title">${t1.name}</div>
        <div class="rotation-team-title">${t2.name}</div>
      </div>
      ${topMinutesRows(t1, t2, pool)}
    </div>
  </div>`;
}

function compareTeamTrendChart(games, colorVar){
  if(!games.length){
    return `<div class="trend-empty trend-empty--compact"><strong>No D1 games available</strong><span>This team does not have matching D1 game rows for the selected season.</span></div>`;
  }
  const w = 520, h = 170;
  const pad = { l:34, r:14, t:14, b:28 };
  const iw = w - pad.l - pad.r;
  const ih = h - pad.t - pad.b;
  const vals = games.map(game => Number(game.pf || 0));
  const max = Math.ceil(Math.max(...vals) / 10) * 10 + 5;
  const min = Math.max(0, Math.floor(Math.min(...vals) / 10) * 10 - 5);
  const spread = max - min || 1;
  const x = i => pad.l + (games.length === 1 ? iw / 2 : (i / (games.length - 1)) * iw);
  const y = v => pad.t + ih - ((v - min) / spread) * ih;
  const path = vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const gridY = [0, .5, 1].map(t => min + t * spread);
  const tickEvery = Math.max(1, Math.ceil(games.length / 5));
  return `<svg class="chart compare-team-trend" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
    ${gridY.map(v => `<line class="gridline" x1="${pad.l}" x2="${w - pad.r}" y1="${y(v)}" y2="${y(v)}"/><text class="axislabel" x="2" y="${y(v) + 3}">${Math.round(v)}</text>`).join('')}
    <path d="${path}" fill="none" stroke="${colorVar}" stroke-width="2.4"/>
    ${games.map((game, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(vals[i]).toFixed(1)}" r="3.2" fill="${colorVar}">
      <title>${game.win ? 'W' : 'L'} ${game.pf}-${game.pa} ${game.home ? 'vs' : '@'} ${game.opp}</title>
    </circle>`).join('')}
    ${games.map((game, i) => i % tickEvery === 0 || i === games.length - 1
      ? `<text class="axislabel" x="${x(i).toFixed(1)}" y="${h - 8}" text-anchor="middle">G${i + 1}</text>`
      : '').join('')}
  </svg>`;
}

function compareTeamPlayerModal(){
  if(!state.compareTeamPlayer) return '';
  const team = compareTeamFor(state.compareTeamPlayer.team, true);
  if(!team?.players?.[state.compareTeamPlayer.idx]) return '';
  return playerModal(team, state.compareTeamPlayer.idx, 'compareTeamPlayer');
}

function viewCompareTeams(){
  const t1 = getTeamData(state.t1, state.season), t2 = getTeamData(state.t2, state.season);
  if((isDynamicTeam(state.t1) && !t1.players.length) || (isDynamicTeam(state.t2) && !t2.players.length)){
    if(isDynamicTeam(state.t1)) ensureTeamData(state.t1, state.season).then(()=>render());
    if(isDynamicTeam(state.t2)) ensureTeamData(state.t2, state.season).then(()=>render());
    return loadingCard(isDynamicTeam(state.t1) ? state.t1 : state.t2, state.season);
  }
  const stats1 = compareStatsTeam(state.t1, t1), stats2 = compareStatsTeam(state.t2, t2);
  if(stats1.loading || stats2.loading) return loadingCard(stats1.loading ? state.t1 : state.t2, PRIOR_STATS_SEASON);
  const s1 = teamAdvancedStats(stats1.team, state.t1), s2 = teamAdvancedStats(stats2.team, state.t2);
  const rosterTeam1 = t1, rosterTeam2 = t2;
  const hasBartPair = s1.bart && s2.bart;
  const profileTitle = hasBartPair ? 'Adjusted stats' : 'Season averages';
  const profileStats = hasBartPair ? CT_BART_STATS : CT_SEASON_STATS;
  const badge = comparePriorBadge();
  const statsCard = (title, subtitle, stats, note) => compareCardHtml({
    title, subtitle, badge, note,
    table: compareTableHtml(stats, s1, s2, t1.short, t2.short),
  });
  const panels = {
    top5: topMinutesCard(rosterTeam1, rosterTeam2),
    boxscore: statsCard('Box-score context', 'How the two teams compare in D1 games.', CT_SEASON_STATS),
    shooting: statsCard('Shooting splits', 'Who shoots it better in D1 games?', CT_SHOOTING_STATS),
    defense: statsCard('Defensive breakdown', 'Who defends and rebounds better in D1 games?', CT_DEFENSE_STATS),
    adjusted: statsCard(profileTitle, hasBartPair ? 'Opponent-adjusted ratings, with national percentile.' : 'Season-long team averages.', profileStats),
    ...(hasBartPair ? { resume: statsCard('Game resume', 'Schedule strength and wins above the bubble.', CT_BART_RESUME_STATS) } : {}),
    factors: statsCard('Four factors', 'The shooting, turnover, rebounding and free-throw factors behind winning.', CT_FOUR_FACTOR_STATS),
  };
  const tabs = [
    {id:'top5', label:'Top five by minutes'},
    {id:'boxscore', label:'Box-score context'},
    {id:'shooting', label:'Shooting splits'},
    {id:'defense', label:'Defensive breakdown'},
    {id:'adjusted', label:profileTitle},
    ...(hasBartPair ? [{id:'resume', label:'Game resume'}] : []),
    {id:'factors', label:'Four factors'},
  ];
  const activeTab = panels[state.compareTeamsTab] ? state.compareTeamsTab : 'top5';
  return `
    <div class="compare-picker-row">
      ${teamSelect('t1-pick', state.t1, {mascot:true})}
      <span></span>
      ${teamSelect('t2-pick', state.t2, {mascot:true, attrs:'class="picker-right"'})}
    </div>
    <div class="card">
      <div class="compare-heads">
        <div class="compare-side">
          <div class="compare-avatar" style="background:color-mix(in srgb, var(--series-a) 22%, var(--surface-3));color:var(--series-a);font-size:11px;">${avatarContent(state.t1, t1.short)}</div>
          <div><div class="compare-name">${t1.name}</div><div class="compare-meta">${bartRecordLabel(s1, state.t1)} · ${t1.mascot}</div></div>
        </div>
        <div class="compare-vs">VS</div>
        <div class="compare-side right">
          <div class="compare-avatar" style="background:color-mix(in srgb, var(--series-b) 22%, var(--surface-3));color:var(--series-b);font-size:11px;">${avatarContent(state.t2, t2.short)}</div>
          <div><div class="compare-name">${t2.name}</div><div class="compare-meta">${bartRecordLabel(s2, state.t2)} · ${t2.mascot}</div></div>
        </div>
      </div>
    </div>

    <div class="team-section-tabs compare-teams-tabs" role="tablist" aria-label="Compare teams sections">
      ${tabs.map(tab=>`<button class="team-section-tab ${tab.id===activeTab?'active':''}" data-ct-tab="${tab.id}" role="tab" aria-selected="${tab.id===activeTab}">${tab.label}</button>`).join('')}
    </div>
    ${panels[activeTab]}
    ${compareTeamPlayerModal()}
  `;
}
function wireCompareTeams(container){
  if(!container.querySelector('#t1-pick')) return; // loading card: pickers aren't rendered yet
  container.querySelector('#t1-pick').addEventListener('change', e=>{ state.t1=e.target.value; state.season = preferredSeasonForTeam(state.t1, state.season); render(); });
  container.querySelector('#t2-pick').addEventListener('change', e=>{ state.t2=e.target.value; state.season = preferredSeasonForTeam(state.t2, state.season); render(); });
  container.querySelectorAll('[data-ct-tab]').forEach(btn=>btn.addEventListener('click', ()=>{
    state.compareTeamsTab = btn.dataset.ctTab;
    render();
  }));
  container.querySelectorAll('[data-compare-player-team]').forEach(row=>row.addEventListener('click', ()=>{
    state.compareTeamPlayer = { team: row.dataset.comparePlayerTeam, idx: Number(row.dataset.comparePlayerIdx) };
    state.playerStatKey = 'pts';
    state.playerGameFocus = null;
    render();
  }));
  if(state.compareTeamPlayer){
    const team = compareTeamFor(state.compareTeamPlayer.team, true);
    wirePlayerModal(container, team, 'compareTeamPlayer', state.compareTeamPlayer.idx);
  }
}

/* ============================= RENDER DISPATCH ============================= */
function rosterText(value){
  return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function pendingStatCard(title){
  return `<div class="card"><div class="card-title"><h3>${title}</h3></div><div class="trend-empty"><strong>Statistics not yet imported</strong><span>2026–27 data will appear here when added.</span></div></div>`;
}

function currentRosterLastSeasonShotCard(teamKey){
  const team = TEAMS[teamKey];
  const players = team.players.filter(player => !player.statsUnavailable && player.advanced)
    .map(player => player.advanced);
  const zones = [
    {label:'Rim', made:'rimmade', attempted:'rimatt', assisted:'pct_rim_made_assisted'},
    {label:'Mid', made:'midmade', attempted:'midatt', assisted:'pct_mid_made_assisted'},
    {label:'3PT', made:'tpm', attempted:'tpa', assisted:'pct_three_made_assisted'},
  ].map(zone => {
    const makes = players.reduce((sum,p) => sum + Number(p[zone.made] || 0),0);
    const attempts = players.reduce((sum,p) => sum + Number(p[zone.attempted] || 0),0);
    const assistedMakes = players.reduce((sum,p) => sum + Number(p[zone.made] || 0) * Number(p[zone.assisted] || 0),0);
    return {label:zone.label, makes, attempts, fg:pct(makes,attempts), assist:pct(assistedMakes,makes), assistMakes:assistedMakes};
  });
  const attempts = zones.reduce((sum,zone) => sum + zone.attempts,0);
  const rows = zones.map(zone => ({...zone, share:pct(zone.attempts,attempts)}));
  return `<div class="card stretch"><div class="card-title"><h3>Shot Chart</h3><span class="hint">Current roster · 2025–26 shooting</span></div>
    <p class="heat-caption">Combined 2025–26 shooting for ${players.length} of ${team.players.length} current players, including transfers at their previous schools. Players without data are excluded.</p>
    ${attempts ? `${shotDistributionChart(rows)}<div class="table-wrap"><table><thead><tr><th>Zone</th><th>Made / Att</th><th>FG%</th><th>Attempt share</th></tr></thead><tbody>${rows.map(zone => `<tr><td>${zone.label}</td><td>${zone.makes} / ${zone.attempts}</td><td>${fmt1(zone.fg)}%</td><td>${fmt1(zone.share)}%</td></tr>`).join('')}</tbody></table></div><p class="heat-caption">Source: saved 2025–26 national player dataset. Exact shot coordinates are not available.</p>` : '<div class="trend-empty"><strong>No 2025–26 shooting-zone data found for the current roster</strong></div>'}
  </div>`;
}

function currentSeasonOverview(team){
  const stats = teamStatsData(team);
  const hasPriorTeam = stats !== team;
  const priorCharts = hasPriorTeam ? `<div class="grid-3">
    <div class="card"><div class="card-title"><h3>Points Scored vs Allowed</h3><span class="hint">2025–26</span></div><div id="trend-holder">${lineChart(stats.games,400,200)}</div></div>
    <div class="card"><div class="card-title"><h3>Average Points per Quarter</h3><span class="hint">2025–26</span></div>${stats.games.every(g => Array.isArray(g.quarterPoints) && g.quarterPoints.length === 4) ? quarterBarChart(quarterAverages(stats),400,200) : '<div class="trend-empty"><strong>Quarter scoring unavailable</strong><span>Quarter scores are not included in the saved 2025–26 game data.</span></div>'}</div>
    <div class="card"><div class="card-title"><h3>Team Fouls per Game</h3><span class="hint">2025–26</span></div>${stats.games.every(g => typeof g.fouls === 'number') ? foulsChart(stats.games,400,200) : '<div class="trend-empty"><strong>Foul data unavailable</strong></div>'}</div>
  </div>` : `<div class="grid-3">${['Points Scored vs Allowed','Average Points per Quarter','Team Fouls per Game'].map(pendingStatCard).join('')}</div>`;
  return `${overviewTiles(team)}
    ${priorCharts}
    <div class="grid-2-even">${state.showLastSeasonStats ? currentRosterLastSeasonShotCard(state.team) : pendingStatCard('Shot Chart')}
      <div class="card stretch"><div class="card-title"><h3>Current Roster</h3><span class="hint">${team.players.length} players · season rankings pending</span></div>
        <div class="leaderboard-list">${team.players.map(p => `<div class="leader-row"><span class="leader-face">${rotationPhotoHtml(state.team,p)}</span><span class="jersey">${p.num}</span><span class="leader-name">${rosterText(p.name)}</span><span class="muted">${state.showLastSeasonStats ? `${p.statsUnavailable ? '—' : fmt1(playerPerGame(p).ppg)} PPG · ${rosterText(priorStatsLabel(p))}` : `${rosterText(p.pos)} · ${rosterText(p.classYear)}`}</span></div>`).join('')}</div>
      </div>
    </div>
    ${standingsCard(hasPriorTeam ? PRIOR_STATS_SEASON : state.season)}`;
}

function currentSeasonPlayerDetail(team, idx, stateKey){
  const p = team.players[idx], e = rosterText;
  const teamKey = stateKey && state[stateKey]?.team ? state[stateKey].team : state.team;
  const photo = playerHeadshot(teamKey,p.name);
  return `<div class="card" id="player-detail">
    <div class="pdetail-head"><div class="pdetail-avatar">${photo ? `<img src="${e(photo)}" alt="${e(p.name)} headshot" onerror="this.remove()">` : avatarContent(teamKey,initials(p.name))}</div><div>
      <h3 class="pdetail-name">${e(p.name)} <span class="muted">#${p.num}</span></h3>
      <div class="pdetail-meta">${e([p.pos,p.classYear,p.height,team.name].filter(Boolean).join(' · '))}</div>
      <div class="pdetail-meta">${e([p.hometown,p.highSchool,p.previousSchool].filter(Boolean).join(' · '))}</div>
      ${p.bioUrl ? `<a href="${e(p.bioUrl)}" target="_blank" rel="noopener noreferrer">Official player bio</a>` : ''}
    </div></div>
    <div class="pdetail-body"><div class="pdetail-stats-col"><div class="pdetail-stats-head"><div class="eyebrow">${state.showLastSeasonStats ? e(priorStatsLabel(p)) : 'Season stats'}</div></div>
      <div class="stat-tile-grid">${playerStatDefs(team,p,playerPerGame(p)).map(d=>`<div class="tile stat-tile"><div class="eyebrow">${d.label}</div><div class="val num">${p.statsUnavailable || d.key === 'pm' ? '—' : d.fmt(d.val)}</div></div>`).join('')}</div>
    </div><div class="pdetail-chart-col"><div class="card-title"><h3>Player profile</h3>${stateKey ? `<label class="player-detail-picker"><span>Choose Player</span><select data-player-picker="${stateKey}" aria-label="Choose player">${playerModalOptions(team,idx)}</select></label>` : ''}</div>
      <div class="trend-empty"><strong>Statistics not yet imported</strong><span>Season trends and role profiles will appear here when 2026–27 stats are added.</span></div>
    </div></div>
  </div>`;
}

function currentRosterNotice(){
  const team = TEAMS[state.team];
  const matched = team.players.filter(p => !p.statsUnavailable).length;
  return `<div class="card current-roster-notice">
    <div class="prior-stats-controls"><span>2026–27 rosters loaded · statistics not yet imported</span>
      <button type="button" role="switch" aria-checked="${state.showLastSeasonStats}" aria-label="Show last season's stats" class="prior-stats-toggle" ${lastSeasonStatsLoading ? 'disabled' : ''} id="last-season-stats-toggle">
        <span>Show last season's stats</span><span class="stats-switch-track" aria-hidden="true"><span class="stats-switch-thumb"></span></span><span class="stats-switch-state" aria-hidden="true">${state.showLastSeasonStats ? 'On' : 'Off'}</span>
      </button>
      ${lastSeasonStatsLoading ? '<span role="status">Loading 2025–26 stats…</span>' : ''}
      ${state.showLastSeasonStats ? `<span class="prior-stats-label">Showing 2025–26 team and player stats · ${matched}/${team.players.length} current players matched · team stats use each team's own 2025–26 season</span>` : ''}
      ${lastSeasonStatsError ? `<span role="alert">${rosterText(lastSeasonStatsError)}</span>` : ''}
    </div>${team.sourceUrl ? `<a href="${rosterText(team.sourceUrl)}" target="_blank" rel="noopener noreferrer">Official ${rosterText(team.short)} roster</a>` : ''}</div>`;
}

/* Banner shown above every 2026–27 view: the roster-only notice (with the last-season toggle)
   when a team without games is on screen, otherwise a note that stats cover games played so far. */
function currentSeasonNotice(){
  return comparePlaceholderActive() ? currentRosterNotice() : inProgressNotice();
}

function inProgressNotice(){
  const fmtDate = d => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', {month:'short', day:'numeric'});
  const summary = comparedTeamKeys().map(key => {
    const team = TEAMS[key], last = team.games[team.games.length - 1];
    return `${rosterText(team.short)}: ${team.games.length} ${team.games.length === 1 ? 'game' : 'games'} through ${fmtDate(last.date)}`;
  }).join(' · ');
  return `<div class="card current-roster-notice">
    <div class="prior-stats-controls"><span>2026–27 season in progress · stats cover games played so far · ${summary}</span></div>
  </div>`;
}

function wireLastSeasonStatsToggle(root){
  root.querySelector('#last-season-stats-toggle')?.addEventListener('click', async () => {
    if(lastSeasonStatsLoading) return;
    lastSeasonStatsError = '';
    if(state.showLastSeasonStats){
      state.showLastSeasonStats = false;
      applyLastSeasonPlayerStats(); render(); return;
    }
    lastSeasonStatsLoading = true;
    render();
    try {
      await Promise.all([loadLastSeasonPlayerStats(), loadLastSeasonTeamStats(), loadArchetypes()]);
      state.showLastSeasonStats = true;
      applyLastSeasonPlayerStats();
    } catch(error){
      lastSeasonStatsError = error.message;
    } finally {
      lastSeasonStatsLoading = false;
      render();
    }
  });
}

function render(){
  renderNav();
  renderTopbar();
  const root = document.getElementById('view');
  if(state.view==='overview'){
    root.innerHTML = viewOverview();
    const currentTeam = teamStatsData(analysisTeam(getTeamData(state.team, state.season)));
    if(currentTeam.games.length){
      wireTrendChart(root, currentTeam.games);
      if(!currentTeam.statsSeason || currentTeam.games.every(g => Array.isArray(g.quarterPoints) && g.quarterPoints.length === 4)) wireQuarterChart(root, quarterAverages(currentTeam));
      wireFoulsChart(root, currentTeam.games);
    }
    wireLeaderboardScroll(root);
    wireLeaderTabs(root);
    wireShotDistributionChart(root);
  }
  else if(state.view==='gamelog'){ root.innerHTML = viewGameLog(); wireGameLog(root); }
  else if(state.view==='roster'){
    root.innerHTML = viewRoster();
    wireRoster(root);
    const wrap = root.querySelector('.roster-table-wrap');
    if(wrap){
      requestAnimationFrame(()=>{ wrap.scrollLeft = state.rosterScrollLeft || 0; });
    }
  }
  else if(state.view==='rostercards'){
    root.innerHTML = viewRosterCards();
    wireTeamSectionTabs(root);
    wireRosterCards(root);
  }
  else if(state.view==='cplayers'){ root.innerHTML = viewComparePlayers(); wireComparePlayers(root); }
  else if(state.view==='cteams'){ root.innerHTML = viewCompareTeams(); wireCompareTeams(root); }
  if(state.season === CURRENT_ROSTER_SEASON){
    root.insertAdjacentHTML('afterbegin', currentSeasonNotice());
    wireLastSeasonStatsToggle(root);
  }
}

/* Sidebar collapse/expand — the sidebar shell itself is static markup
   (only #nav/#topbar/#view get rebuilt by render()), so this only needs
   to be wired up once. */
function wireSidebarToggle(){
  const app = document.querySelector('.app');
  const btn = document.getElementById('sidebar-toggle');
  btn.addEventListener('click', ()=>{
    const collapsed = app.classList.toggle('collapsed');
    const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
    btn.title = label; btn.setAttribute('aria-label', label);
  });
}
wireSidebarToggle();
loadSeason(state.season).then(render).catch(err=>{
  console.error(err);
  document.getElementById('view').innerHTML = `<div class="card">Couldn't load season data: ${err.message}</div>`;
});
