/**
 * Manages NBA, WNBA, NCAA (ESPN) and worldwide basketball leagues (TheSportsDB)
 * with gzip compression for Render Free 512MB tier, live/upcoming fixtures, and bet tracking.
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { buildBasketballLeagueEngine } from './engine.js';

export const LEAGUES = [
  { code: 'NBA', name: 'NBA (Estados Unidos)', source: 'espn', espn: 'nba', defaultHomePts: 114, defaultAwayPts: 111 },
  { code: 'EUR', name: 'Euroliga (Europa)', source: 'euroleague', comp: 'E', tsdbId: '4546', defaultHomePts: 83, defaultAwayPts: 79 },
  { code: 'EUC', name: 'EuroCup (Europa)', source: 'euroleague', comp: 'U', defaultHomePts: 83, defaultAwayPts: 79 },
  { code: 'ACB', name: 'Liga ACB (España)', source: 'apibask', apiId: 117, defaultHomePts: 84, defaultAwayPts: 80 },
  { code: 'ITA', name: 'Lega Basket Serie A (Italia)', source: 'apibask', apiId: 52, defaultHomePts: 83, defaultAwayPts: 79 },
  { code: 'FRA', name: 'LNB Pro A (Francia)', source: 'apibask', apiId: 2, defaultHomePts: 83, defaultAwayPts: 80 },
  { code: 'GER', name: 'BBL (Alemania)', source: 'apibask', apiId: 40, defaultHomePts: 84, defaultAwayPts: 81 },
  { code: 'TUR', name: 'BSL (Turquía)', source: 'apibask', apiId: 104, defaultHomePts: 84, defaultAwayPts: 80 },
  { code: 'AUS', name: 'NBL (Australia)', source: 'apibask', apiId: 1, defaultHomePts: 92, defaultAwayPts: 88 },
  { code: 'GRE', name: 'Basket League (Grecia)', source: 'apibask', apiId: 45, defaultHomePts: 81, defaultAwayPts: 76 },
  { code: 'BRA', name: 'NBB (Brasil)', source: 'apibask', apiId: 26, defaultHomePts: 82, defaultAwayPts: 78 },
  { code: 'ARG', name: 'Liga Nacional (Argentina)', source: 'apibask', apiId: 14, defaultHomePts: 81, defaultAwayPts: 77 },
  { code: 'CHN', name: 'CBA (China)', source: 'apibask', apiId: 30, defaultHomePts: 102, defaultAwayPts: 98 },
  { code: 'JPN', name: 'B.League (Japón)', source: 'apibask', apiId: 57, defaultHomePts: 82, defaultAwayPts: 79 },
  { code: 'KOR', name: 'KBL (Corea del Sur)', source: 'apibask', apiId: 61, defaultHomePts: 82, defaultAwayPts: 79 },
  { code: 'MEX', name: 'LNBP (México)', source: 'apibask', apiId: 71, defaultHomePts: 88, defaultAwayPts: 84 },
  { code: 'ABA', name: 'ABA League (Adriática)', source: 'apibask', apiId: 198, defaultHomePts: 84, defaultAwayPts: 79 },
  { code: 'BCL', name: 'Basketball Champions League (FIBA)', source: 'apibask', apiId: 202, defaultHomePts: 82, defaultAwayPts: 78 },
  { code: 'WNBA', name: 'WNBA (Estados Unidos)', source: 'espn', espn: 'wnba', defaultHomePts: 83, defaultAwayPts: 80 },
  { code: 'NCAA', name: 'NCAA Division I (EE.UU.)', source: 'espn', espn: 'mens-college-basketball', defaultHomePts: 76, defaultAwayPts: 71 },
  { code: 'NCAAW', name: 'NCAA Femenina (EE.UU.)', source: 'espn', espn: 'womens-college-basketball', defaultHomePts: 70, defaultAwayPts: 64 },
  { code: 'GLEAGUE', name: 'NBA G League (EE.UU.)', source: 'espn', espn: 'nba-g-league', defaultHomePts: 112, defaultAwayPts: 109 },
];

const FETCH_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (compatible; HoopEdgeAnalytics/1.0)',
  Accept: 'application/json',
};

const DEFAULT_USER_STATE = {
  bankroll: 1000,
  kellyFraction: 0.25,
  bets: [],
};

function readGzJson(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(zlib.gunzipSync(fs.readFileSync(filePath)).toString('utf8'));
  } catch {
    return null;
  }
}

function writeGzJson(filePath, data) {
  fs.writeFileSync(filePath, zlib.gzipSync(Buffer.from(JSON.stringify(data), 'utf8')));
}

export function createDataManager(rootDir) {
  const dataDir = path.join(rootDir, 'data');
  const stateFile = path.join(dataDir, 'user_state.json');
  const engines = new Map();
  let lastLoadedAt = null;

  function loadLeagueFromDisk(meta) {
    const filePath = path.join(dataDir, `${meta.code}.json.gz`);
    const matches = readGzJson(filePath) || [];
    matches.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    const eng = buildBasketballLeagueEngine(meta, matches);
    // Track recent ESPN event IDs per team for on-demand player & 3PT boxscores
    const teamEventIds = new Map();
    for (const m of matches) {
      if (!m.id) continue;
      if (!teamEventIds.has(m.homeTeam)) teamEventIds.set(m.homeTeam, []);
      if (!teamEventIds.has(m.awayTeam)) teamEventIds.set(m.awayTeam, []);
      teamEventIds.get(m.homeTeam).push(m.id);
      teamEventIds.get(m.awayTeam).push(m.id);
    }
    eng.teamEventIds = teamEventIds;
    engines.set(meta.code, eng);
  }

  function loadAll() {
    fs.mkdirSync(dataDir, { recursive: true });
    for (const meta of LEAGUES) {
      loadLeagueFromDisk(meta);
    }
    lastLoadedAt = new Date().toISOString();
    return engines;
  }

  async function downloadEspnLeague(meta) {
    const now = Date.now();
    const fmt = (ms) => new Date(ms).toISOString().slice(0, 10).replaceAll('-', '');
    const seenIds = new Set();
    const matches = [];

    // Fetch last 25 days day-by-day in batches of 5 (ESPN single-day ?dates=YYYYMMDD is always reliable)
    const days = [];
    for (let d = 0; d < 25; d += 1) {
      days.push(fmt(now - d * 86400000));
    }

    for (let i = 0; i < days.length; i += 5) {
      const batch = days.slice(i, i + 5);
      await Promise.all(
        batch.map(async (dayStr) => {
          const url = `https://site.api.espn.com/apis/site/v2/sports/basketball/${meta.espn}/scoreboard?dates=${dayStr}&limit=200`;
          try {
            const res = await fetch(url, { signal: AbortSignal.timeout(7000) });
            if (!res.ok) return;
            const json = await res.json();
            for (const ev of json.events || []) {
              if (ev.id && seenIds.has(ev.id)) continue;
              const comp = ev.competitions?.[0];
              const statusType = comp?.status?.type || ev.status?.type;
              const isDone = Boolean(statusType?.completed) || statusType?.state === 'post';
              if (!isDone) continue;
              const comps = comp?.competitors || [];
              const h = comps.find((c) => c.homeAway === 'home');
              const a = comps.find((c) => c.homeAway === 'away');
              if (!h || !a) continue;
              const homeTeam = h.team?.displayName || h.team?.shortDisplayName;
              const awayTeam = a.team?.displayName || a.team?.shortDisplayName;
              const homePts = Number(h.score);
              const awayPts = Number(a.score);
              if (!homeTeam || !awayTeam || !Number.isFinite(homePts) || !Number.isFinite(awayPts)) continue;
              if (ev.id) seenIds.add(ev.id);
              matches.push({
                id: ev.id || null,
                date: (ev.date || '').slice(0, 10),
                homeTeam,
                awayTeam,
                homePts,
                awayPts,
              });
            }
          } catch {
            // Skip failed day
          }
        })
      );
    }

    if (matches.length > 0) {
      writeGzJson(path.join(dataDir, `${meta.code}.json.gz`), matches);
      return true;
    }
    return false;
  }

  async function downloadTsdbLeague(meta) {
    try {
      const url = `https://www.thesportsdb.com/api/v1/json/3/eventspastleague.php?id=${meta.tsdbId}`;
      const res = await fetch(url, { headers: FETCH_HEADERS, signal: AbortSignal.timeout(9000) });
      if (!res.ok) return false;
      const json = await res.json();
      const events = json.events || [];
      const matches = [];
      for (const ev of events) {
        const homePts = Number(ev.intHomeScore);
        const awayPts = Number(ev.intAwayScore);
        if (!ev.strHomeTeam || !ev.strAwayTeam || !Number.isFinite(homePts) || !Number.isFinite(awayPts)) continue;
        matches.push({
          date: ev.dateEvent || '',
          homeTeam: ev.strHomeTeam,
          awayTeam: ev.strAwayTeam,
          homePts,
          awayPts,
        });
      }
      if (matches.length > 0) {
        writeGzJson(path.join(dataDir, `${meta.code}.json.gz`), matches);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  async function downloadEuroleagueFeed(meta) {
    try {
      const sRes = await fetch(
        `https://feeds.incrowdsports.com/provider/euroleague-feeds/v2/competitions/${meta.comp}/seasons`,
        { headers: FETCH_HEADERS, signal: AbortSignal.timeout(8000) }
      );
      const seasonsToTry = [];
      if (sRes.ok) {
        const sJson = await sRes.json();
        const list = (sJson.data || []).slice(0, 3);
        for (const s of list) {
          if (s.code || s.seasonCode) seasonsToTry.push(s.code || s.seasonCode);
        }
      }
      if (!seasonsToTry.length) {
        const y = new Date().getFullYear();
        seasonsToTry.push(`${meta.comp}${y}`, `${meta.comp}${y - 1}`);
      }

      for (const seasonCode of seasonsToTry) {
        const url = `https://feeds.incrowdsports.com/provider/euroleague-feeds/v2/competitions/${meta.comp}/seasons/${seasonCode}/games`;
        const res = await fetch(url, { headers: FETCH_HEADERS, signal: AbortSignal.timeout(9000) });
        if (!res.ok) continue;
        const json = await res.json();
        const items = json.data || json.games || [];
        const matches = [];
        for (const g of items) {
          const isPlayed = g.played === true || g.status === 'result';
          if (!isPlayed) continue;
          const hName = g.local?.club?.name || g.home?.name || g.local?.club?.abbreviatedName;
          const aName = g.road?.club?.name || g.away?.name || g.road?.club?.abbreviatedName;
          const hp = Number(g.local?.score ?? g.home?.score);
          const ap = Number(g.road?.score ?? g.away?.score);
          if (!hName || !aName || !Number.isFinite(hp) || !Number.isFinite(ap) || (hp === 0 && ap === 0)) continue;
          matches.push({
            date: (g.date || '').slice(0, 10),
            homeTeam: hName,
            awayTeam: aName,
            homePts: hp,
            awayPts: ap,
          });
        }
        if (matches.length > 0) {
          writeGzJson(path.join(dataDir, `${meta.code}.json.gz`), matches);
          return true;
        }
      }
    } catch {
      // Fallback to TheSportsDB if needed
    }
    return meta.tsdbId ? downloadTsdbLeague(meta) : false;
  }

  let lastApiNote = null;

  async function downloadApiBasketballWorldwide() {
    const apiKey = process.env.API_BASKETBALL_KEY;
    if (!apiKey) return 0;

    const grouped = new Map(); // code -> { meta, matches }
    const now = Date.now();
    let savedLeagues = 0;

    // Fetch last 8 days (1 request/day = 8 requests total, stays under 10 req/min free limit!)
    for (let d = 0; d < 8; d += 1) {
      const dateStr = new Date(now - d * 86400000).toISOString().slice(0, 10);
      try {
        const url = `https://v1.basketball.api-sports.io/games?date=${dateStr}`;
        const res = await fetch(url, {
          headers: { 'x-apisports-key': apiKey },
          signal: AbortSignal.timeout(9000),
        });
        if (!res.ok) continue;
        const json = await res.json();
        if (json.errors && Object.keys(json.errors).length > 0) {
          lastApiNote = Object.values(json.errors).join(' | ');
          break;
        }
        for (const g of json.response || []) {
          if (g.status?.short !== 'FT' && g.status?.short !== 'AOT') continue;
          const homeTeam = g.teams?.home?.name;
          const awayTeam = g.teams?.away?.name;
          const homePts = Number(g.scores?.home?.total);
          const awayPts = Number(g.scores?.away?.total);
          if (!homeTeam || !awayTeam || !Number.isFinite(homePts) || !Number.isFinite(awayPts)) continue;

          const known = LEAGUES.find((l) => l.apiId === g.league?.id);
          const code = known ? known.code : `W_${g.league?.id}`;
          const name = known
            ? known.name
            : `${g.league?.name || 'Liga'} (${g.country?.name || 'Mundial'})`;

          if (!grouped.has(code)) {
            grouped.set(code, {
              meta: known || { code, name, source: 'apibask', defaultHomePts: 82, defaultAwayPts: 78 },
              matches: [],
            });
          }
          grouped.get(code).matches.push({
            date: (g.date || dateStr).slice(0, 10),
            homeTeam,
            awayTeam,
            homePts,
            awayPts,
          });
        }
      } catch {
        // Ignore single day timeout
      }
    }

    for (const [code, bucket] of grouped.entries()) {
      if (bucket.matches.length > 0) {
        if (!LEAGUES.some((l) => l.code === code)) {
          LEAGUES.push(bucket.meta);
        }
        writeGzJson(path.join(dataDir, `${code}.json.gz`), bucket.matches);
        savedLeagues += 1;
      }
    }
    return savedLeagues;
  }

  async function refreshRemoteDatasets() {
    fs.mkdirSync(dataDir, { recursive: true });
    let updatedCount = 0;

    // ESPN leagues first (NBA, WNBA, NCAA, G League)
    for (const meta of LEAGUES.filter((l) => l.source === 'espn')) {
      if (await downloadEspnLeague(meta)) updatedCount += 1;
    }

    // Official Euroleague / EuroCup feeds
    for (const meta of LEAGUES.filter((l) => l.source === 'euroleague')) {
      if (await downloadEuroleagueFeed(meta)) updatedCount += 1;
    }

    // Worldwide leagues in 8 calls total via API_BASKETBALL_KEY
    if (process.env.API_BASKETBALL_KEY) {
      updatedCount += await downloadApiBasketballWorldwide();
    }

    loadAll();
    return { updatedCount, lastLoadedAt, lastApiNote };
  }

  async function ensureDatasets() {
    fs.mkdirSync(dataDir, { recursive: true });
    const hasAny = fs.readdirSync(dataDir).some((f) => f.endsWith('.json.gz'));
    if (!hasAny) {
      console.log('Descargando ligas de básquet NBA y mundiales...');
      await refreshRemoteDatasets();
    } else {
      loadAll();
    }
    return engines;
  }

  function findTeam(leagueCode, rawName) {
    const eng = engines.get(leagueCode);
    if (!eng || !rawName) return null;
    const norm = rawName.toLowerCase().trim();
    for (const t of eng.teams.values()) {
      const tLow = t.name.toLowerCase();
      if (tLow === norm || tLow.includes(norm) || norm.includes(tLow)) return t.name;
    }
    return null;
  }

  async function fetchLiveFixtures() {
    const out = [];
    // ESPN live/today for NBA, WNBA, NCAA
    for (const meta of LEAGUES.filter((l) => l.source === 'espn')) {
      try {
        const res = await fetch(
          `https://site.api.espn.com/apis/site/v2/sports/basketball/${meta.espn}/scoreboard`,
          { signal: AbortSignal.timeout(5000) }
        );
        if (!res.ok) continue;
        const json = await res.json();
        for (const ev of (json.events || []).slice(0, 20)) {
          const comp = ev.competitions?.[0];
          const comps = comp?.competitors || [];
          const h = comps.find((c) => c.homeAway === 'home');
          const a = comps.find((c) => c.homeAway === 'away');
          if (!h || !a) continue;
          const rawHome = h.team?.displayName || h.team?.shortDisplayName || '';
          const rawAway = a.team?.displayName || a.team?.shortDisplayName || '';
          out.push({
            leagueCode: meta.code,
            leagueName: meta.name,
            date: ev.date,
            status: ev.status?.type?.shortDetail || 'Programado',
            rawHome,
            rawAway,
            matchedHome: findTeam(meta.code, rawHome),
            matchedAway: findTeam(meta.code, rawAway),
          });
        }
      } catch {
        // Ignore timeout
      }
    }

    // Worldwide today's games in 1 single API call when API_BASKETBALL_KEY is configured
    const apiKey = process.env.API_BASKETBALL_KEY;
    if (apiKey) {
      try {
        const todayStr = new Date().toISOString().slice(0, 10);
        const res = await fetch(
          `https://v1.basketball.api-sports.io/games?date=${todayStr}`,
          { headers: { 'x-apisports-key': apiKey }, signal: AbortSignal.timeout(8000) }
        );
        if (res.ok) {
          const json = await res.json();
          for (const g of (json.response || []).slice(0, 60)) {
            const rawHome = g.teams?.home?.name;
            const rawAway = g.teams?.away?.name;
            if (!rawHome || !rawAway) continue;
            const leagueObj = LEAGUES.find((l) => l.apiId === g.league?.id);
            const lCode = leagueObj?.code || 'NBA';
            out.push({
              leagueCode: lCode,
              leagueName: leagueObj?.name || `${g.league?.name || 'Mundial'} (${g.country?.name || ''})`,
              date: g.date,
              status: g.status?.short || 'Programado',
              rawHome,
              rawAway,
              matchedHome: findTeam(lCode, rawHome),
              matchedAway: findTeam(lCode, rawAway),
            });
          }
        }
      } catch {
        // Ignore timeout
      }
    }

    return out;
  }

  function readUserState() {
    if (!fs.existsSync(stateFile)) return structuredClone(DEFAULT_USER_STATE);
    try {
      const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      return {
        bankroll: Number(parsed.bankroll) > 0 ? Number(parsed.bankroll) : 1000,
        kellyFraction: Number(parsed.kellyFraction) > 0 ? Number(parsed.kellyFraction) : 0.25,
        bets: Array.isArray(parsed.bets) ? parsed.bets : [],
      };
    } catch {
      return structuredClone(DEFAULT_USER_STATE);
    }
  }

  function writeUserState(next) {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(next, null, 2), 'utf8');
    return next;
  }

  const boxscoreCache = new Map(); // key: `${leagueCode}|${teamName}` -> { ts, data }

  async function fetchTeamRecentBoxscoreStats(leagueCode, teamName) {
    const cacheKey = `${leagueCode}|${teamName}`;
    const cached = boxscoreCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < 6 * 3600 * 1000) {
      return cached.data;
    }

    const meta = LEAGUES.find((l) => l.code === leagueCode);
    const eng = engines.get(leagueCode);
    const eventIds = eng?.teamEventIds?.get(teamName)?.slice(-4) || [];
    if (!meta?.espn || eventIds.length === 0) return null;

    const playerAgg = new Map();
    let team3Sum = 0;
    let teamGames = 0;

    await Promise.all(
      eventIds.map(async (evId) => {
        try {
          const url = `https://site.api.espn.com/apis/site/v2/sports/basketball/${meta.espn}/summary?event=${evId}`;
          const res = await fetch(url, { headers: FETCH_HEADERS, signal: AbortSignal.timeout(6000) });
          if (!res.ok) return;
          const json = await res.json();
          const boxTeam = (json.boxscore?.players || []).find(
            (b) => (b.team?.displayName || '').toLowerCase() === teamName.toLowerCase()
          );
          const statBlock = boxTeam?.statistics?.[0];
          if (!statBlock?.names || !statBlock?.athletes) return;

          const ptsIdx = statBlock.names.indexOf('PTS');
          const threeIdx = statBlock.names.indexOf('3PT');
          if (ptsIdx === -1) return;

          let game3PM = 0;
          teamGames += 1;

          for (const ath of statBlock.athletes) {
            if (ath.didNotPlay || !ath.stats?.length) continue;
            const pName = ath.athlete?.displayName || ath.athlete?.shortName;
            const pts = Number(ath.stats[ptsIdx]);
            if (!pName || !Number.isFinite(pts)) continue;

            let made3 = 0;
            if (threeIdx !== -1 && ath.stats[threeIdx]) {
              made3 = Number(String(ath.stats[threeIdx]).split('-')[0]) || 0;
            }
            game3PM += made3;

            const cur = playerAgg.get(pName) || { name: pName, games: 0, pts: 0, threes: 0 };
            cur.games += 1;
            cur.pts += pts;
            cur.threes += made3;
            playerAgg.set(pName, cur);
          }
          team3Sum += game3PM;
        } catch {
          // Skip failed boxscore
        }
      })
    );

    if (teamGames === 0) return null;

    const players = [...playerAgg.values()]
      .map((p) => ({
        name: p.name,
        games: p.games,
        avgPts: p.pts / p.games,
        avg3PM: p.threes / p.games,
      }))
      .sort((a, b) => b.avgPts - a.avgPts);

    const data = {
      teamAvg3PM: team3Sum / teamGames,
      players,
    };
    boxscoreCache.set(cacheKey, { ts: Date.now(), data });
    return data;
  }

  return {
    getEngines: () => engines,
    getLastLoadedAt: () => lastLoadedAt,
    loadAll,
    ensureDatasets,
    refreshRemoteDatasets,
    fetchLiveFixtures,
    fetchTeamRecentBoxscoreStats,
    readUserState,
    writeUserState,
  };
}
