const state = {
  leagueCode: 'NBA',
  homePick: null,
  awayPick: null,
  overview: null,
  lastAnalysis: null,
};

function fmtPct(p) {
  return `${(Number(p || 0) * 100).toFixed(1)}%`;
}

function fmtMoney(v) {
  return `$${Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => el.classList.add('hidden'), 3200);
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || `Error HTTP ${res.status}`);
  return json;
}

function switchTab(tabName) {
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabName}`));
}

function setTeamPick(side, teamObj) {
  if (side === 'home') {
    state.homePick = teamObj;
    document.getElementById('searchHome').value = teamObj.name;
    document.getElementById('pillHome').innerHTML =
      `<strong>${teamObj.name}</strong> · <small>${teamObj.leagueName || teamObj.leagueCode}</small>`;
  } else {
    state.awayPick = teamObj;
    document.getElementById('searchAway').value = teamObj.name;
    document.getElementById('pillAway').innerHTML =
      `<strong>${teamObj.name}</strong> · <small>${teamObj.leagueName || teamObj.leagueCode}</small>`;
  }
}

function setupTeamAutocomplete(inputId, listId, side) {
  const input = document.getElementById(inputId);
  const list = document.getElementById(listId);
  let timer = null;

  async function doSearch(q) {
    try {
      const res = await api(`/api/teams/search?q=${encodeURIComponent(q)}&limit=20`);
      const teams = res.teams || [];
      if (!teams.length) {
        list.innerHTML = '<div class="autocomplete-item"><span>Sin coincidencias</span></div>';
      } else {
        list.innerHTML = teams
          .map(
            (t, idx) => `<div class="autocomplete-item" data-idx="${idx}">
              <span><strong>${t.name}</strong></span>
              <span class="muted">${t.leagueName} (${t.matches} PJ)</span>
            </div>`
          )
          .join('');
        list.querySelectorAll('.autocomplete-item[data-idx]').forEach((el) => {
          el.addEventListener('mousedown', () => {
            const picked = teams[Number(el.dataset.idx)];
            if (picked) {
              setTeamPick(side, picked);
              list.classList.add('hidden');
              runAnalysis();
            }
          });
        });
      }
      list.classList.remove('hidden');
    } catch (err) {
      showToast(err.message);
    }
  }

  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => doSearch(input.value), 160);
  });
  input.addEventListener('focus', () => doSearch(input.value));
  input.addEventListener('blur', () => setTimeout(() => list.classList.add('hidden'), 180));
}

function renderRecent(list) {
  if (!list || !list.length) return '<div class="muted">Sin partidos recientes.</div>';
  return list
    .slice(0, 5)
    .map((m) => `<div class="stat-row">
      <span><strong class="${m.won ? 'text-pos' : 'text-neg'}">${m.won ? 'G' : 'P'}</strong> ${m.isHome ? 'vs' : '@'} ${m.opponent}</span>
      <span><strong>${m.pf}-${m.pa}</strong> <small class="muted">(Total ${m.total})</small></span>
    </div>`)
    .join('');
}

function renderPlayerPropsRows(players) {
  if (!players || !players.length) {
    return '<div class="muted">Sin estadísticas individuales disponibles para esta liga.</div>';
  }
  return players
    .map(
      (p) => `<div class="stat-row">
        <div>
          <strong>${p.name}</strong>
          <div class="muted">Prom: ${p.avgPts} pts · ${p.avg3PM} triples</div>
        </div>
        <div style="text-align:right;">
          <span class="prob-pill ${p.pOverSafePts >= 0.68 ? 'high' : ''}">+${p.safePtsLine} pts (${fmtPct(p.pOverSafePts)})</span>
          <div class="muted" style="margin-top:3px;">+${p.safe3Line} triples (${fmtPct(p.pOverSafe3)})</div>
        </div>
      </div>`
    )
    .join('');
}

function renderAnalysis(data) {
  state.lastAnalysis = data;
  const { homeTeam, awayTeam, prediction, playerProps, betting } = data;
  const rec = betting.recommendation;
  const pH = (prediction.winner.home * 100).toFixed(1);
  const pA = (prediction.winner.away * 100).toFixed(1);
  const favName = prediction.winner.home >= prediction.winner.away ? homeTeam.name : awayTeam.name;
  const favProb = Math.max(prediction.winner.home, prediction.winner.away);

  const safeOver = [...prediction.totals.ladder]
    .filter((l) => l.pOver >= 0.68)
    .sort((a, b) => b.line - a.line)[0] || prediction.totals.ladder[1];
  const safeUnder = [...prediction.totals.ladder]
    .filter((l) => l.pUnder >= 0.68)
    .sort((a, b) => a.line - b.line)[0] || prediction.totals.ladder[5];

  document.getElementById('analysisOutput').innerHTML = `
    <div class="card">
      <div class="verdict-box">
        <div style="max-width:650px;">
          <span class="badge-tag">Pronóstico Automático Completo</span>
          <div style="font-size:1.08rem;font-weight:700;">
            Ganador: <span class="text-pos">${favName} (${fmtPct(favProb)})</span> · Total Esperado: <span style="color:#fdba74;">${prediction.expTotal} pts</span>
          </div>
          <p class="muted" style="margin-top:6px;color:var(--text);">
            <strong>Opción Más de:</strong> Más de ${safeOver.line} pts (${fmtPct(safeOver.pOver)}) &nbsp;|&nbsp;
            <strong>Opción Menos de:</strong> Menos de ${safeUnder.line} pts (${fmtPct(safeUnder.pUnder)})
          </p>
        </div>
        <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap;">
          <div><div class="muted">${homeTeam.name}</div><strong style="font-size:1.15rem;">${prediction.expHome} pts</strong></div>
          <div><div class="muted">${awayTeam.name}</div><strong style="font-size:1.15rem;">${prediction.expAway} pts</strong></div>
          <div><div class="muted">Confianza</div><strong style="font-size:1.15rem;">${prediction.confidence}/100</strong></div>
          ${rec.stakeAmount > 0 ? `<div><div class="muted">Monto</div><strong style="font-size:1.15rem;">${fmtMoney(rec.stakeAmount)}</strong></div>` : ''}
          <button type="button" class="btn btn-primary btn-sm" id="btnSaveBet">Registrar Apuesta</button>
        </div>
      </div>
    </div>

    <div class="markets-grid">
      <div class="card">
        <h3>Probabilidad de Ganador y Hándicap</h3>
        <div style="display:flex;justify-content:space-between;font-weight:700;">
          <span class="text-pos">${homeTeam.name} ${pH}%</span>
          <span style="color:var(--info);">${awayTeam.name} ${pA}%</span>
        </div>
        <div class="bar-win">
          <div class="bar-h" style="width:${pH}%"></div>
          <div class="bar-a" style="width:${pA}%"></div>
        </div>
        <div class="stat-row"><span>Diferencia esperada (Hándicap)</span><span><strong>${prediction.expMargin >= 0 ? `+${prediction.expMargin}` : prediction.expMargin} pts</strong> para ${homeTeam.name}</span></div>
        <div class="stat-row"><span>Más de ${prediction.totals.line} puntos (línea central)</span><span class="prob-pill">${fmtPct(prediction.totals.pOver)}</span></div>
        <div class="stat-row"><span>Menos de ${prediction.totals.line} puntos (línea central)</span><span class="prob-pill">${fmtPct(prediction.totals.pUnder)}</span></div>
        <div class="stat-row"><span>Promedio Total ${homeTeam.name}</span><span><strong>${homeTeam.avgMatchTotal} pts/partido</strong></span></div>
        <div class="stat-row"><span>Promedio Total ${awayTeam.name}</span><span><strong>${awayTeam.avgMatchTotal} pts/partido</strong></span></div>
      </div>

      <div class="card">
        <h3>Escalera Automática de Total de Puntos (Más / Menos)</h3>
        <div class="muted" style="margin-bottom:8px;">Proyección: <strong>${homeTeam.name} ${prediction.expHome}</strong> vs <strong>${awayTeam.name} ${prediction.expAway}</strong> (Total: <strong>${prediction.expTotal}</strong>)</div>
        ${prediction.totals.ladder
          .map(
            (l) => `<div class="stat-row">
              <span>${l.bestSide} <strong>${l.line} pts</strong></span>
              <span class="prob-pill ${l.isHighProb ? 'high' : ''}">${fmtPct(l.bestProb)}</span>
            </div>`
          )
          .join('')}
      </div>
    </div>

    <div class="markets-grid" style="margin-top:14px;">
      <div class="card">
        <h3>Probabilidad de Triples del Partido</h3>
        <div class="muted" style="margin-bottom:8px;">
          Triples esperados: <strong>${homeTeam.name} ${playerProps?.homeAvg3PM ?? '—'}</strong> vs <strong>${awayTeam.name} ${playerProps?.awayAvg3PM ?? '—'}</strong> (Total: <strong>${playerProps?.expTotal3PM ?? '—'}</strong>)
        </div>
        ${(playerProps?.triplesLadder || [])
          .map(
            (t) => `<div class="stat-row">
              <span>${t.bestSide} <strong>${t.line} triples</strong></span>
              <span class="prob-pill ${t.isHighProb ? 'high' : ''}">${fmtPct(t.bestProb)}</span>
            </div>`
          )
          .join('')}
      </div>
      <div class="card">
        <h3>Puntos y Triples · ${homeTeam.name}</h3>
        ${renderPlayerPropsRows(playerProps?.homePlayers)}
      </div>
      <div class="card">
        <h3>Puntos y Triples · ${awayTeam.name}</h3>
        ${renderPlayerPropsRows(playerProps?.awayPlayers)}
      </div>
    </div>

    <div class="markets-grid" style="margin-top:14px;">
      <div class="card">
        <h3>Últimos 5 de ${homeTeam.name}</h3>
        ${renderRecent(homeTeam.recentForm)}
      </div>
      <div class="card">
        <h3>Últimos 5 de ${awayTeam.name}</h3>
        ${renderRecent(awayTeam.recentForm)}
      </div>
    </div>
  `;

  document.getElementById('btnSaveBet').addEventListener('click', recordCurrentBet);
}

async function runAnalysis() {
  if (!state.homePick || !state.awayPick) return;
  if (state.homePick.name === state.awayPick.name && state.homePick.leagueCode === state.awayPick.leagueCode) {
    showToast('Elige dos equipos diferentes.');
    return;
  }
  try {
    const res = await api('/api/predict', {
      method: 'POST',
      body: JSON.stringify({
        leagueCode: state.homePick.leagueCode,
        homeLeagueCode: state.homePick.leagueCode,
        awayLeagueCode: state.awayPick.leagueCode,
        homeTeam: state.homePick.name,
        awayTeam: state.awayPick.name,
        totalLine: document.getElementById('totalLine').value,
        oddsOver: document.getElementById('oddsOver').value,
        oddsUnder: document.getElementById('oddsUnder').value,
        oddsHome: document.getElementById('oddsHome').value,
        oddsAway: document.getElementById('oddsAway').value,
      }),
    });
    renderAnalysis(res);
  } catch (err) {
    showToast(err.message);
  }
}

async function recordCurrentBet() {
  if (!state.lastAnalysis) return;
  const rec = state.lastAnalysis.betting.recommendation;
  const odds = rec.odds || rec.fairOdds;
  const stake = rec.stakeAmount > 0 ? rec.stakeAmount : Math.max(10, Math.round(state.overview.settings.bankroll * 0.01));
  await api('/api/bets', {
    method: 'POST',
    body: JSON.stringify({
      leagueName: state.lastAnalysis.leagueName,
      matchLabel: `${state.lastAnalysis.homeTeam.name} vs ${state.lastAnalysis.awayTeam.name}`,
      market: rec.market,
      pick: rec.pick,
      probPct: Number((rec.prob * 100).toFixed(1)),
      odds,
      stake,
    }),
  });
  showToast(`Apuesta registrada: ${rec.pick}`);
  await loadOverview();
  await loadBets();
}

async function loadRadar() {
  const box = document.getElementById('radarContainer');
  const res = await api(`/api/radar?league=${state.leagueCode}`);
  const list = res.matchups || [];
  if (!list.length) {
    box.innerHTML = '<div class="empty-state">No hay suficientes equipos con historial en esta liga aún.</div>';
    return;
  }
  box.innerHTML = list
    .map((m, i) => {
      const safe = m.prediction.totals.ladder.find((l) => l.isHighProb) || m.prediction.totals.ladder[0];
      return `<div class="radar-card">
        <span class="badge-tag">Total Esp: ${m.prediction.expTotal} pts</span>
        <strong>${m.homeTeam} vs ${m.awayTeam}</strong>
        <div class="muted">${safe.bestSide} ${safe.line} pts: <strong>${fmtPct(safe.bestProb)}</strong></div>
        <button type="button" class="btn btn-secondary btn-sm" data-radar-i="${i}">Abrir en Analizador</button>
      </div>`;
    })
    .join('');

  box.querySelectorAll('[data-radar-i]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = list[Number(btn.dataset.radarI)];
      setTeamPick('home', { name: m.homeTeam, leagueCode: m.leagueCode, leagueName: m.leagueCode });
      setTeamPick('away', { name: m.awayTeam, leagueCode: m.leagueCode, leagueName: m.leagueCode });
      switchTab('analyzer');
      runAnalysis();
    });
  });
}

async function loadLive() {
  const box = document.getElementById('liveContainer');
  box.innerHTML = '<div class="empty-state">Consultando partidos de NBA y ligas mundiales...</div>';
  try {
    const res = await api('/api/live');
    const events = res.events || [];
    if (!events.length) {
      box.innerHTML = '<div class="empty-state">No hay partidos activos en el calendario en este momento.</div>';
      return;
    }
    box.innerHTML = events
      .map((ev, i) => `<div class="radar-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
          <div>
            <strong>${ev.rawHome} vs ${ev.rawAway}</strong>
            <div class="muted">${ev.leagueName} · ${ev.status}</div>
          </div>
          ${ev.matchedHome && ev.matchedAway ? `<button type="button" class="btn btn-primary btn-sm" data-live-i="${i}">Analizar</button>` : '<span class="muted">Sin historial cruzado</span>'}
        </div>
      </div>`)
      .join('');

    box.querySelectorAll('[data-live-i]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ev = events[Number(btn.dataset.liveI)];
        setTeamPick('home', { name: ev.matchedHome, leagueCode: ev.leagueCode, leagueName: ev.leagueName });
        setTeamPick('away', { name: ev.matchedAway, leagueCode: ev.leagueCode, leagueName: ev.leagueName });
        switchTab('analyzer');
        runAnalysis();
      });
    });
  } catch (err) {
    box.innerHTML = `<div class="empty-state">Error consultando partidos: ${err.message}</div>`;
  }
}

function renderBacktestAndTeams(overview) {
  const bt = overview.backtest;
  document.getElementById('backtestCard').innerHTML = `
    <h2>Validación Real Histórica</h2>
    <p class="muted">Predicción paso a paso antes de conocer el resultado final.</p>
    <div class="bucket-grid">
      <div class="bucket-item"><div class="muted">Partidos Evaluados</div><strong>${bt?.totalEvaluated || 0}</strong></div>
      <div class="bucket-item"><div class="muted">Precisión Ganador</div><strong class="text-pos">${bt?.winnerAccPct || 0}%</strong></div>
      <div class="bucket-item"><div class="muted">Línea Segura Puntos (≥65%)</div><strong class="text-pos">${bt?.highProbTotalPct || 0}%</strong></div>
    </div>
  `;

  const tbody = document.querySelector('#teamsTable tbody');
  tbody.innerHTML = overview.teams
    .map((t) => `<tr>
      <td><strong>${t.name}</strong></td>
      <td>${t.matches}</td>
      <td>${t.wins}-${t.losses}</td>
      <td>${t.avgPtsFor}</td>
      <td>${t.avgPtsAgainst}</td>
      <td><strong>${t.avgMatchTotal}</strong></td>
      <td><button type="button" class="btn btn-secondary btn-sm" data-pick-team="${t.name}">Analizar</button></td>
    </tr>`)
    .join('');

  tbody.querySelectorAll('[data-pick-team]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setTeamPick('home', { name: btn.dataset.pickTeam, leagueCode: state.leagueCode, leagueName: state.leagueCode });
      switchTab('analyzer');
      runAnalysis();
    });
  });
}

async function loadBets() {
  const res = await api('/api/bets');
  document.getElementById('inputBankroll').value = res.settings.bankroll;
  document.getElementById('inputKelly').value = String(res.settings.kellyFraction);
  const st = res.stats;
  document.getElementById('betSummaryText').textContent =
    `${st.totalBets} apuestas · ${st.wins}G / ${st.losses}P · Ganancia neta: ${fmtMoney(st.netProfit)}`;

  const tbody = document.querySelector('#betsTable tbody');
  if (!res.bets.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="muted">Aún no hay apuestas registradas.</td></tr>';
    return;
  }
  const labels = { pending: 'Pendiente', won: 'Ganada', lost: 'Perdida', void: 'Anulada' };
  tbody.innerHTML = res.bets
    .map((b) => `<tr>
      <td>${new Date(b.createdAt).toLocaleDateString('es-ES')}</td>
      <td>${b.matchLabel}</td>
      <td>${b.pick}</td>
      <td>${b.probPct ? `${b.probPct}%` : '—'}</td>
      <td>${b.odds}</td>
      <td>${fmtMoney(b.stake)}</td>
      <td>${labels[b.status] || b.status}</td>
      <td>
        <button type="button" class="btn btn-secondary btn-sm" data-s="${b.id}:won">G</button>
        <button type="button" class="btn btn-secondary btn-sm" data-s="${b.id}:lost">P</button>
        <button type="button" class="btn btn-ghost btn-sm" data-d="${b.id}">✕</button>
      </td>
    </tr>`)
    .join('');

  tbody.querySelectorAll('[data-s]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const [id, status] = btn.dataset.s.split(':');
      await api('/api/bets', { method: 'PATCH', body: JSON.stringify({ id, status }) });
      await loadOverview();
      await loadBets();
    });
  });
  tbody.querySelectorAll('[data-d]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/bets?id=${encodeURIComponent(btn.dataset.d)}`, { method: 'DELETE' });
      await loadOverview();
      await loadBets();
    });
  });
}

async function loadOverview() {
  const ov = await api(`/api/overview?league=${state.leagueCode}`);
  state.overview = ov;

  const leagueSelect = document.getElementById('leagueSelect');
  if (!leagueSelect.options.length) {
    leagueSelect.innerHTML = ov.leagues
      .map((l) => `<option value="${l.code}">${l.name} (${l.matches})</option>`)
      .join('');
  }
  leagueSelect.value = ov.leagueCode;

  document.getElementById('kpiBankroll').textContent = fmtMoney(ov.betStats.effectiveBankroll);
  document.getElementById('kpiHighTotal').textContent = `${ov.backtest?.highProbTotalPct || 0}%`;
  document.getElementById('kpiWinnerAcc').textContent = `${ov.backtest?.winnerAccPct || 0}%`;
  document.getElementById('kpiRoi').textContent = `${ov.betStats.roiPct >= 0 ? '+' : ''}${ov.betStats.roiPct}%`;
  document.getElementById('kpiDataset').textContent =
    ov.totals.matches > 0
      ? `${ov.totals.matches.toLocaleString('en-US')} partidos`
      : 'Descargando ligas...';

  if (ov.totals.matches === 0) {
    setTimeout(() => {
      loadOverview();
      loadRadar();
    }, 4000);
  }

  if (!state.homePick && !state.awayPick && ov.teams.length >= 2) {
    const lName = ov.leagues.find((l) => l.code === ov.leagueCode)?.name || ov.leagueCode;
    setTeamPick('home', { name: ov.teams[0].name, leagueCode: ov.leagueCode, leagueName: lName });
    setTeamPick('away', { name: ov.teams[1].name, leagueCode: ov.leagueCode, leagueName: lName });
    await runAnalysis();
  }

  renderBacktestAndTeams(ov);
}

function wireEvents() {
  document.querySelectorAll('.tab-btn').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));

  document.getElementById('leagueSelect').addEventListener('change', async (e) => {
    state.leagueCode = e.target.value;
    await loadOverview();
    await loadRadar();
  });

  document.getElementById('analyzeBtn').addEventListener('click', runAnalysis);
  document.getElementById('swapBtn').addEventListener('click', () => {
    if (!state.homePick || !state.awayPick) return;
    const tmp = state.homePick;
    setTeamPick('home', state.awayPick);
    setTeamPick('away', tmp);
    runAnalysis();
  });

  document.getElementById('loadLiveBtn').addEventListener('click', loadLive);

  document.getElementById('saveSettingsBtn').addEventListener('click', async () => {
    await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        bankroll: Number(document.getElementById('inputBankroll').value),
        kellyFraction: Number(document.getElementById('inputKelly').value),
      }),
    });
    showToast('Configuración guardada.');
    await loadOverview();
    await runAnalysis();
  });

  document.getElementById('refreshDataBtn').addEventListener('click', async () => {
    const btn = document.getElementById('refreshDataBtn');
    btn.disabled = true;
    btn.textContent = 'Actualizando...';
    try {
      const r = await api('/api/refresh', { method: 'POST' });
      showToast(`Datos actualizados (${r.updatedCount} ligas).`);
      await loadOverview();
      await loadRadar();
    } catch (err) {
      showToast(`Error: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '↻ Actualizar Datos';
    }
  });

  setupTeamAutocomplete('searchHome', 'listHome', 'home');
  setupTeamAutocomplete('searchAway', 'listAway', 'away');
}

async function init() {
  wireEvents();
  await Promise.all([loadOverview(), loadRadar(), loadBets()]);
}

init();
