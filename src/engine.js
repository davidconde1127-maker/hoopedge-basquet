/**
 * Basketball statistical engine:
 * - Exponentially weighted Home/Away offensive & defensive ratings
 * - Total points Normal distribution model (Over/Under probabilities for custom & ladder lines)
 * - Moneyline (Winner) and Spread (Handicap) probabilities
 * - Zero-leakage out-of-sample backtest (Winner & High-Prob Total lines)
 * - Odds EV & fractional Kelly stake sizing
 */

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function numOrNull(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Standard Normal CDF approximation (Abramowitz & Stegun).
 */
export function normalCdf(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989422804014327 * Math.exp((-z * z) / 2);
  const p =
    d *
    t *
    (0.31938153 +
      t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1 - p : p;
}

function poissonCdf(maxK, lambda) {
  if (lambda <= 0) return 1;
  let sum = 0;
  let term = Math.exp(-lambda);
  for (let k = 0; k <= maxK; k += 1) {
    sum += term;
    term *= lambda / (k + 1);
  }
  return clamp(sum, 0, 1);
}

/**
 * Estimates match 3-pointers (team + total ladder) and per-player points & 3PT probabilities
 * from recent real boxscores.
 */
export function predictThreePointersAndPlayers(homeBox, awayBox) {
  const homeAvg3 = homeBox?.teamAvg3PM ?? 12.2;
  const awayAvg3 = awayBox?.teamAvg3PM ?? 11.8;
  const expTotal3 = Number((homeAvg3 + awayAvg3).toFixed(1));

  const center3 = Math.floor(expTotal3) + 0.5;
  const triplesLadder = [-4, -2, 0, 2, 4].map((off) => {
    const line = Math.max(8.5, center3 + off);
    const pOver = clamp(1 - poissonCdf(Math.floor(line), expTotal3), 0.02, 0.98);
    const pUnder = 1 - pOver;
    const bestSide = pOver >= pUnder ? 'Más de' : 'Menos de';
    const bestProb = Math.max(pOver, pUnder);
    return { line, pOver, pUnder, bestSide, bestProb, isHighProb: bestProb >= 0.68 };
  });

  function buildPlayerProps(players = []) {
    return players.slice(0, 8).map((p) => {
      const avgPts = Number(p.avgPts.toFixed(1));
      const avg3 = Number(p.avg3PM.toFixed(1));
      const ptsStd = clamp(avgPts * 0.28, 3.5, 9.5);
      // Safe points line (roughly 3-4 pts below average for ~68-75% hit rate)
      const safePtsLine = Math.max(4.5, Math.floor(avgPts - ptsStd * 0.55) + 0.5);
      const pOverSafePts = clamp(1 - normalCdf((safePtsLine - avgPts) / ptsStd), 0.05, 0.95);

      const safe3Line = avg3 >= 2.2 ? 1.5 : 0.5;
      const pOverSafe3 = clamp(1 - poissonCdf(Math.floor(safe3Line), Math.max(0.2, avg3)), 0.05, 0.95);

      return {
        name: p.name,
        games: p.games,
        avgPts,
        avg3PM: avg3,
        safePtsLine,
        pOverSafePts,
        safe3Line,
        pOverSafe3,
      };
    });
  }

  return {
    hasRealBoxscore: Boolean(homeBox?.players?.length || awayBox?.players?.length),
    homeAvg3PM: Number(homeAvg3.toFixed(1)),
    awayAvg3PM: Number(awayAvg3.toFixed(1)),
    expTotal3PM: expTotal3,
    triplesLadder,
    homePlayers: buildPlayerProps(homeBox?.players),
    awayPlayers: buildPlayerProps(awayBox?.players),
  };
}

function createTeam(name, leagueCode) {
  return {
    name,
    leagueCode,
    matches: 0,
    wins: 0,
    losses: 0,
    pfSum: 0,
    paSum: 0,
    recent: [], // { date, isHome, opponent, pf, pa, total, won }
  };
}

function getOrCreateTeam(map, name, leagueCode) {
  let t = map.get(name);
  if (!t) {
    t = createTeam(name, leagueCode);
    map.set(name, t);
  }
  return t;
}

function weightedRecentStats(team, isHomeSide, leagueStats) {
  const list = team.recent;
  const defHome = leagueStats.avgHomePts || 112;
  const defAway = leagueStats.avgAwayPts || 109;
  if (!list.length) {
    return {
      pf: isHomeSide ? defHome : defAway,
      pa: isHomeSide ? defAway : defHome,
      winRate: 0.5,
      totalStd: leagueStats.avgTotalStd || 16.5,
    };
  }

  let wSum = 0;
  let pfSum = 0;
  let paSum = 0;
  let winSum = 0;
  const totals = [];

  for (let i = list.length - 1; i >= 0; i -= 1) {
    const idx = list.length - 1 - i;
    if (idx >= 16) break;
    const m = list[i];
    const recency = Math.exp(-idx * 0.12);
    const venueW = m.isHome === isHomeSide ? 1.3 : 0.88;
    const w = recency * venueW;
    wSum += w;
    pfSum += w * m.pf;
    paSum += w * m.pa;
    if (m.won) winSum += w;
    totals.push(m.total);
  }

  let std = leagueStats.avgTotalStd || 16.5;
  if (totals.length >= 4) {
    const mean = totals.reduce((a, b) => a + b, 0) / totals.length;
    const variance = totals.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / totals.length;
    std = clamp(Math.sqrt(variance), 10, 26);
  }

  return {
    pf: wSum > 0 ? pfSum / wSum : (isHomeSide ? defHome : defAway),
    pa: wSum > 0 ? paSum / wSum : (isHomeSide ? defAway : defHome),
    winRate: wSum > 0 ? winSum / wSum : 0.5,
    totalStd: std,
  };
}

/**
 * Predicts expected points for Home & Away, Total Points distribution (Over/Under),
 * Winner (Moneyline), and Handicap (Spread).
 */
export function predictBasketballMatch(homeTeam, awayTeam, leagueStats, options = {}) {
  const avgHomePts = leagueStats.avgHomePts || 112;
  const avgAwayPts = leagueStats.avgAwayPts || 109;
  const baseTotal = avgHomePts + avgAwayPts;

  const hStats = weightedRecentStats(homeTeam, true, leagueStats);
  const aStats = weightedRecentStats(awayTeam, false, leagueStats);

  const shrinkH = clamp(homeTeam.matches / 10, 0.25, 1);
  const shrinkA = clamp(awayTeam.matches / 10, 0.25, 1);

  // Additive + multiplicative blend works cleanly across both NBA (~225 pts) and Europe (~160 pts)
  const hOffRatio = 1 + shrinkH * (hStats.pf / avgHomePts - 1);
  const hDefRatio = 1 + shrinkH * (hStats.pa / avgAwayPts - 1);
  const aOffRatio = 1 + shrinkA * (aStats.pf / avgAwayPts - 1);
  const aDefRatio = 1 + shrinkA * (aStats.pa / avgHomePts - 1);

  const expHome = clamp(avgHomePts * hOffRatio * aDefRatio, 50, 165);
  const expAway = clamp(avgAwayPts * aOffRatio * hDefRatio, 50, 160);
  const expTotal = expHome + expAway;
  const expMargin = expHome - expAway; // positive = home favored

  // Standard deviations scaled gently with league scoring level
  const defaultTotalStd = clamp(baseTotal * 0.078, 12, 22);
  const totalStd = clamp((hStats.totalStd + aStats.totalStd + defaultTotalStd) / 3, 11.5, 23);
  const marginStd = clamp(baseTotal * 0.06, 9.5, 16);

  const pHomeWin = clamp(1 - normalCdf((0 - expMargin) / marginStd), 0.03, 0.97);
  const pAwayWin = 1 - pHomeWin;

  // Custom Over/Under line or nearest .5 to expected total
  const customTotalLine = numOrNull(options.totalLine) ?? Math.floor(expTotal) + 0.5;
  const pOverCustom = clamp(1 - normalCdf((customTotalLine - expTotal) / totalStd), 0.02, 0.98);
  const pUnderCustom = 1 - pOverCustom;

  // Custom Spread (applied to home team, e.g. -4.5 or +3.5)
  const customSpread = numOrNull(options.spreadLine) ?? -(Math.round(expMargin * 2) / 2);
  const pHomeCover = clamp(1 - normalCdf((-customSpread - expMargin) / marginStd), 0.02, 0.98);

  // Ladder of Over/Under lines around expected total for High-Probability picks
  const centerHalf = Math.floor(expTotal) + 0.5;
  const offsets = [-12, -8, -4, 0, 4, 8, 12];
  const ladder = offsets.map((off) => {
    const line = centerHalf + off;
    const pOver = clamp(1 - normalCdf((line - expTotal) / totalStd), 0.02, 0.98);
    const pUnder = 1 - pOver;
    const bestSide = pOver >= pUnder ? 'Más de' : 'Menos de';
    const bestProb = Math.max(pOver, pUnder);
    return {
      line,
      pOver,
      pUnder,
      bestSide,
      bestProb,
      isHighProb: bestProb >= 0.68,
    };
  });

  // Confidence Index (0-100)
  const sampleScore = clamp(Math.min(homeTeam.matches, awayTeam.matches) / 14, 0, 1) * 60;
  const clarityScore = clamp(Math.abs(pHomeWin - 0.5) * 60, 0, 25);
  const stabilityScore = clamp(25 - totalStd, 0, 15);
  const confidence = Math.round(clamp(sampleScore + clarityScore + stabilityScore, 20, 96));

  return {
    expHome: Number(expHome.toFixed(1)),
    expAway: Number(expAway.toFixed(1)),
    expTotal: Number(expTotal.toFixed(1)),
    expMargin: Number(expMargin.toFixed(1)),
    totalStd: Number(totalStd.toFixed(1)),
    winner: {
      home: pHomeWin,
      away: pAwayWin,
    },
    totals: {
      line: customTotalLine,
      pOver: pOverCustom,
      pUnder: pUnderCustom,
      ladder,
    },
    spread: {
      line: customSpread,
      pHomeCover,
      pAwayCover: 1 - pHomeCover,
    },
    confidence,
  };
}

/**
 * Evaluates bookmaker odds for Total Points (Over/Under) & Moneyline,
 * returning EV, recommended pick, and fractional Kelly stake.
 */
export function evaluateBasketballMarkets(prediction, homeName, awayName, options = {}) {
  const bankroll = Math.max(1, numOrNull(options.bankroll) || 1000);
  const kellyFraction = clamp(numOrNull(options.kellyFraction) ?? 0.25, 0.05, 1.0);

  const candidates = [
    {
      market: 'Total de Puntos',
      pick: `Más de ${prediction.totals.line} pts`,
      prob: prediction.totals.pOver,
      odds: numOrNull(options.oddsOver),
    },
    {
      market: 'Total de Puntos',
      pick: `Menos de ${prediction.totals.line} pts`,
      prob: prediction.totals.pUnder,
      odds: numOrNull(options.oddsUnder),
    },
    {
      market: 'Ganador',
      pick: `${homeName} (Local)`,
      prob: prediction.winner.home,
      odds: numOrNull(options.oddsHome),
    },
    {
      market: 'Ganador',
      pick: `${awayName} (Visita)`,
      prob: prediction.winner.away,
      odds: numOrNull(options.oddsAway),
    },
  ];

  // Also include the strongest high-probability ladder line (>= 70%)
  const bestHighTotal = [...prediction.totals.ladder]
    .filter((l) => l.bestProb >= 0.70)
    .sort((a, b) => Math.abs(b.bestProb - 0.76) - Math.abs(a.bestProb - 0.76))[0];

  const evaluated = candidates.map((c) => {
    const validOdds = c.odds && c.odds > 1.01 ? c.odds : null;
    const fairOdds = Number((1 / clamp(c.prob, 0.02, 0.98)).toFixed(2));
    if (!validOdds) {
      return { ...c, fairOdds, odds: null, ev: null, stakePct: 0, stakeAmount: 0 };
    }
    const ev = c.prob * validOdds - 1;
    const kellyFull = ev > 0 ? clamp(ev / (validOdds - 1), 0, 0.25) : 0;
    const stakePct = ev > 0 ? clamp(kellyFull * kellyFraction, 0, 0.05) : 0;
    return {
      ...c,
      fairOdds,
      odds: validOdds,
      ev,
      stakePct: Number((stakePct * 100).toFixed(2)),
      stakeAmount: Number((bankroll * stakePct).toFixed(2)),
    };
  });

  const valuePicks = [...evaluated].filter((x) => x.ev !== null && x.ev > 0.015).sort((a, b) => b.ev - a.ev);
  const highProbPicks = [...evaluated].filter((x) => x.prob >= 0.65).sort((a, b) => b.prob - a.prob);

  const primary = valuePicks[0] || highProbPicks[0] || evaluated.sort((a, b) => b.prob - a.prob)[0];
  let label = 'Análisis de Puntos';
  let summary = `Total esperado: ${prediction.expTotal} pts. Opción destacada: ${primary.pick} (${(primary.prob * 100).toFixed(1)}%, cuota justa ${primary.fairOdds}).`;

  if (valuePicks.length > 0 && valuePicks[0].prob >= 0.62) {
    label = 'Alta Probabilidad + Valor';
    summary = `${valuePicks[0].pick} tiene ${(valuePicks[0].prob * 100).toFixed(1)}% de probabilidad y EV +${(valuePicks[0].ev * 100).toFixed(1)}% a cuota ${valuePicks[0].odds}.`;
  } else if (valuePicks.length > 0) {
    label = 'Apuesta de Valor (EV+)';
    summary = `${valuePicks[0].pick} ofrece EV +${(valuePicks[0].ev * 100).toFixed(1)}% frente a la cuota ${valuePicks[0].odds}.`;
  } else if (bestHighTotal) {
    label = 'Línea Segura de Puntos';
    summary = `Línea de alta probabilidad: ${bestHighTotal.bestSide} ${bestHighTotal.line} pts (${(bestHighTotal.bestProb * 100).toFixed(1)}%).`;
  }

  return {
    bankroll,
    kellyFraction,
    evaluated,
    recommendation: {
      label,
      summary,
      pick: primary.pick,
      market: primary.market,
      prob: primary.prob,
      fairOdds: primary.fairOdds,
      odds: primary.odds,
      ev: primary.ev,
      stakePct: primary.stakePct,
      stakeAmount: primary.stakeAmount,
    },
  };
}

/**
 * Builds a league engine chronologically from completed matches and computes
 * out-of-sample backtest accuracy for Winner and High-Probability Total Points.
 */
export function buildBasketballLeagueEngine(leagueMeta, sortedMatches) {
  const teams = new Map();
  let totalMatches = 0;
  let sumHomePts = 0;
  let sumAwayPts = 0;
  const recentTotals = [];

  const backtest = {
    total: 0,
    winnerCorrect: 0,
    totalHighSample: 0,
    totalHighCorrect: 0,
  };

  for (const m of sortedMatches) {
    const homeName = m.homeTeam;
    const awayName = m.awayTeam;
    const hp = numOrNull(m.homePts);
    const ap = numOrNull(m.awayPts);
    if (!homeName || !awayName || hp === null || ap === null) continue;

    const home = getOrCreateTeam(teams, homeName, leagueMeta.code);
    const away = getOrCreateTeam(teams, awayName, leagueMeta.code);

    const curStats = {
      avgHomePts: totalMatches >= 15 ? sumHomePts / totalMatches : (leagueMeta.defaultHomePts || 110),
      avgAwayPts: totalMatches >= 15 ? sumAwayPts / totalMatches : (leagueMeta.defaultAwayPts || 107),
      avgTotalStd: 16.5,
    };

    if (home.matches >= 5 && away.matches >= 5) {
      const pred = predictBasketballMatch(home, away, curStats);
      backtest.total += 1;
      if ((pred.winner.home >= 0.5) === (hp > ap)) {
        backtest.winnerCorrect += 1;
      }
      // Check +/- 6.5 pts high-probability total line (~66-70% expected)
      const safeLine = Math.floor(pred.expTotal - 6.5) + 0.5;
      const pOverSafe = 1 - normalCdf((safeLine - pred.expTotal) / pred.totalStd);
      if (pOverSafe >= 0.65) {
        backtest.totalHighSample += 1;
        if (hp + ap > safeLine) backtest.totalHighCorrect += 1;
      }
    }

    totalMatches += 1;
    sumHomePts += hp;
    sumAwayPts += ap;
    recentTotals.push(hp + ap);
    if (recentTotals.length > 60) recentTotals.shift();

    home.matches += 1;
    home.pfSum += hp;
    home.paSum += ap;
    away.matches += 1;
    away.pfSum += ap;
    away.paSum += hp;

    if (hp > ap) {
      home.wins += 1;
      away.losses += 1;
    } else {
      away.wins += 1;
      home.losses += 1;
    }

    home.recent.push({
      date: m.date || '',
      isHome: true,
      opponent: awayName,
      pf: hp,
      pa: ap,
      total: hp + ap,
      won: hp > ap,
    });
    if (home.recent.length > 18) home.recent.shift();

    away.recent.push({
      date: m.date || '',
      isHome: false,
      opponent: homeName,
      pf: ap,
      pa: hp,
      total: hp + ap,
      won: ap > hp,
    });
    if (away.recent.length > 18) away.recent.shift();
  }

  let avgTotalStd = 16.5;
  if (recentTotals.length >= 10) {
    const mean = recentTotals.reduce((a, b) => a + b, 0) / recentTotals.length;
    const varSum = recentTotals.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / recentTotals.length;
    avgTotalStd = Number(clamp(Math.sqrt(varSum), 11, 24).toFixed(1));
  }

  const leagueStats = {
    avgHomePts: totalMatches > 0 ? Number((sumHomePts / totalMatches).toFixed(1)) : (leagueMeta.defaultHomePts || 110),
    avgAwayPts: totalMatches > 0 ? Number((sumAwayPts / totalMatches).toFixed(1)) : (leagueMeta.defaultAwayPts || 107),
    avgTotalStd,
  };

  return {
    meta: leagueMeta,
    teams,
    totalMatches,
    leagueStats,
    backtest: {
      totalEvaluated: backtest.total,
      winnerAccPct: backtest.total > 0 ? Number(((backtest.winnerCorrect / backtest.total) * 100).toFixed(1)) : 0,
      highProbTotalPct: backtest.totalHighSample > 0 ? Number(((backtest.totalHighCorrect / backtest.totalHighSample) * 100).toFixed(1)) : 0,
      highProbTotalSample: backtest.totalHighSample,
    },
  };
}

export function serializeTeamSummary(t) {
  return {
    name: t.name,
    leagueCode: t.leagueCode,
    matches: t.matches,
    wins: t.wins,
    losses: t.losses,
    avgPtsFor: t.matches > 0 ? Number((t.pfSum / t.matches).toFixed(1)) : 0,
    avgPtsAgainst: t.matches > 0 ? Number((t.paSum / t.matches).toFixed(1)) : 0,
    avgMatchTotal: t.matches > 0 ? Number(((t.pfSum + t.paSum) / t.matches).toFixed(1)) : 0,
    recentForm: [...t.recent].reverse().slice(0, 8),
  };
}
