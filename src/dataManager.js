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
  { code: 'ACB', name: 'Liga ACB (España)', source: 'tsdb', tsdbId: '4333', defaultHomePts: 84, defaultAwayPts: 80 },
  { code: 'ITA', name: 'Lega Basket Serie A (Italia)', source: 'tsdb', tsdbId: '4433', defaultHomePts: 83, defaultAwayPts: 79 },
  { code: 'FRA', name: 'LNB Pro A (Francia)', source: 'tsdb', tsdbId: '4423', defaultHomePts: 83, defaultAwayPts: 80 },
  { code: 'GER', name: 'BBL (Alemania)', source: 'tsdb', tsdbId: '4441', defaultHomePts: 84, defaultAwayPts: 81 },
  { code: 'TUR', name: 'BSL (Turquía)', source: 'tsdb', tsdbId: '4475', defaultHomePts: 84, defaultAwayPts: 80 },
  { code: 'AUS', name: 'NBL (Australia)', source: 'tsdb', tsdbId: '4434', defaultHomePts: 92, defaultAwayPts: 88 },
  { code: 'GRE', name: 'Basket League (Grecia)', source: 'tsdb', tsdbId: '4435', defaultHomePts: 81, defaultAwayPts: 76 },
  { code: 'BRA', name: 'NBB (Brasil)', source: 'tsdb', tsdbId: '4549', defaultHomePts: 82, defaultAwayPts: 78 },
  { code: 'ARG', name: 'Liga Nacional (Argentina)', source: 'tsdb', tsdbId: '4820', defaultHomePts: 81, defaultAwayPts: 77 },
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
    engines.set(meta.code, buildBasketballLeagueEngine(meta, matches));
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

  async function refreshRemoteDatasets() {
    fs.mkdirSync(dataDir, { recursive: true });
    let updatedCount = 0;

    // ESPN leagues first (NBA, WNBA, NCAA)
    for (const meta of LEAGUES.filter((l) => l.source === 'espn')) {
      if (await downloadEspnLeague(meta)) updatedCount += 1;
    }

    // Official Euroleague / EuroCup feeds
    for (const meta of LEAGUES.filter((l) => l.source === 'euroleague')) {
      if (await downloadEuroleagueFeed(meta)) updatedCount += 1;
    }

    // TheSportsDB international leagues sequentially with small pause to avoid 429
    for (const meta of LEAGUES.filter((l) => l.source === 'tsdb')) {
      if (await downloadTsdbLeague(meta)) updatedCount += 1;
      await new Promise((r) => setTimeout(r, 350));
    }

    loadAll();
    return { updatedCount, lastLoadedAt };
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

    // TheSportsDB upcoming matches for international leagues
    for (const meta of LEAGUES.filter((l) => l.source === 'tsdb').slice(0, 6)) {
      try {
        const res = await fetch(
          `https://www.thesportsdb.com/api/v1/json/3/eventsnextleague.php?id=${meta.tsdbId}`,
          { signal: AbortSignal.timeout(5000) }
        );
        if (!res.ok) continue;
        const json = await res.json();
        for (const ev of (json.events || []).slice(0, 8)) {
          out.push({
            leagueCode: meta.code,
            leagueName: meta.name,
            date: ev.dateEvent,
            status: ev.strTime || 'Próximo',
            rawHome: ev.strHomeTeam,
            rawAway: ev.strAwayTeam,
            matchedHome: findTeam(meta.code, ev.strHomeTeam),
            matchedAway: findTeam(meta.code, ev.strAwayTeam),
          });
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

  return {
    getEngines: () => engines,
    getLastLoadedAt: () => lastLoadedAt,
    loadAll,
    ensureDatasets,
    refreshRemoteDatasets,
    fetchLiveFixtures,
    readUserState,
    writeUserState,
  };
}
