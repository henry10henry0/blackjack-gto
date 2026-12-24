// blackjack-frontend/js/survival.js
// 每日生存模式前端主程式（完全對接獨立後端 API，支援 Google 一鍵登入）

const STORAGE_TOKEN_KEY = 'bj_survival_jwt';

// 固定指向樹莓派外網 API
const API_BASE = 'https://andypi.tailcfc41e.ts.net:8443';
const DEAL_STEP_MS = 580;
const FLIP_STEP_MS = 600;
const SETTLE_DELAY_MS = 400;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const state = {
  apiBase: API_BASE.replace(/\/+$/, ''),
  token: localStorage.getItem(STORAGE_TOKEN_KEY) || '',
  user: null,
  serverHealth: null,
  serverDate: '—',
  runData: null,       // GET /api/survival/today 回傳完整物件
  pendingBet: 0,       // 下注階段尚未送出發牌的暫存籌碼
  editingBet: false,   // 結算後按「調整下注」進入清空牌桌重新下注狀態
  busy: false,
  isAnimating: false,
  animState: null,     // { dealerCount, playerCount, forceHideHole, hideOutcomes, isInitialDeal }
  seenCardKeys: new Set(),
  holeWasRevealed: false,
  lbTab: 'today',
  lbCache: null,
};

const $ = (id) => document.getElementById(id);

function formatMoney(n) {
  const num = Number(n || 0);
  return '$' + num.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function suitSymbol(suit) {
  switch (suit) {
    case 'spades': return '♠';
    case 'hearts': return '♥';
    case 'diamonds': return '♦';
    case 'clubs': return '♣';
    default: return '';
  }
}

function isRedSuit(suit) {
  return suit === 'hearts' || suit === 'diamonds';
}

function statusLabel(status) {
  switch (status) {
    case 'active': return '<span class="sv-tag sv-tag-active">挑戰中</span>';
    case 'cashed_out': return '<span class="sv-tag sv-tag-win">見好就收</span>';
    case 'busted': return '<span class="sv-tag sv-tag-lose">破產歸零</span>';
    case 'expired': return '<span class="sv-tag sv-tag-muted">跨日未結算</span>';
    default: return status || '—';
  }
}

function evaluateCardsTotal(cards) {
  let total = 0;
  let aces = 0;
  for (const c of cards) {
    if (!c || c.hidden) continue;
    if (c.rank === 'A') {
      total += 11;
      aces += 1;
    } else if (['K', 'Q', 'J', '10'].includes(c.rank)) {
      total += 10;
    } else {
      total += Number(c.rank);
    }
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces -= 1;
  }
  return { total, isSoft: aces > 0 };
}

function outcomeLabel(outcome, net) {
  switch (outcome) {
    case 'blackjack': return `BJ +${formatMoney(net)}`;
    case 'win':       return `WIN +${formatMoney(net)}`;
    case 'push':      return 'PUSH';
    case 'bust':      return `BUST ${formatMoney(net)}`;
    case 'lose':      return `LOSE ${formatMoney(net)}`;
    default:          return '';
  }
}

function showError(msg) {
  const el = $('sv-error-banner');
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.textContent = msg;
  el.classList.remove('hidden');
}

async function apiFetch(path, { method = 'GET', body = null, auth = true } = {}) {
  const headers = {};
  if (auth && state.token) {
    headers.Authorization = `Bearer ${state.token}`;
  }
  if (body !== null) {
    headers['Content-Type'] = 'application/json';
  }
  let res;
  try {
    res = await fetch(`${state.apiBase}${path}`, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('伺服器暫時無法連線，請稍後再試。');
  }

  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && auth) {
    clearAuth();
    renderAll();
    throw new Error(data.error || '登入已過期，請重新登入');
  }
  if (!res.ok) {
    throw new Error(data.error || `請求失敗 (${res.status})`);
  }
  return data;
}

function saveAuth(token, user) {
  state.token = token;
  state.user = user;
  localStorage.setItem(STORAGE_TOKEN_KEY, token);
}

function clearAuth() {
  state.token = '';
  state.user = null;
  state.runData = null;
  state.pendingBet = 0;
  localStorage.removeItem(STORAGE_TOKEN_KEY);
}

// ============================================================
// Google Identity Services 動態載入
// ============================================================
let gsiLoaded = false;
function loadGoogleSignIn(clientId) {
  if (!clientId) return;
  const wrap = $('google-signin-wrap');
  wrap.classList.remove('hidden');

  const initBtn = () => {
    if (!window.google?.accounts?.id) return;
    window.google.accounts.id.initialize({
      client_id: clientId,
      callback: async (response) => {
        if (!response?.credential) return;
        await handleGoogleCredential(response.credential);
      },
    });
    const container = $('google-signin-btn');
    container.innerHTML = '';
    window.google.accounts.id.renderButton(container, {
      theme: 'filled_blue',
      size: 'large',
      text: 'signin_with',
      shape: 'rectangular',
      width: 280,
    });
  };

  if (gsiLoaded && window.google?.accounts?.id) {
    initBtn();
    return;
  }

  const script = document.createElement('script');
  script.src = 'https://accounts.google.com/gsi/client';
  script.async = true;
  script.defer = true;
  script.onload = () => {
    gsiLoaded = true;
    initBtn();
  };
  document.head.appendChild(script);
}

async function handleGoogleCredential(idToken) {
  if (state.busy) return;
  state.busy = true;
  showError('');
  try {
    const res = await apiFetch('/api/auth/google', {
      method: 'POST',
      body: { idToken },
      auth: false,
    });
    saveAuth(res.token, res.user);
    await loadTodayRun();
  } catch (err) {
    showError(err.message);
  } finally {
    state.busy = false;
    renderAll();
  }
}

// ============================================================
// 初始化與狀態載入
// ============================================================
async function bootstrap() {
  $('auth-loading-msg').textContent = '正在連線至生存模式伺服器…';
  $('auth-loading-msg').classList.remove('hidden');
  showError('');

  try {
    const health = await apiFetch('/api/health', { auth: false });
    state.serverHealth = health;
    state.serverDate = health.serverDate || '—';
    $('auth-loading-msg').classList.add('hidden');

    if (health.googleClientId) {
      loadGoogleSignIn(health.googleClientId);
    } else {
      $('google-signin-wrap').classList.add('hidden');
    }

    if (state.token) {
      try {
        const me = await apiFetch('/api/auth/me');
        state.user = me.user;
        await loadTodayRun();
      } catch {
        clearAuth();
      }
    }
  } catch (err) {
    $('auth-loading-msg').textContent = '伺服器未連線';
    showError(err.message);
  }

  renderAll();
}

async function loadTodayRun() {
  const data = await apiFetch('/api/survival/today');
  state.runData = data;
  state.serverDate = data.serverDate || state.serverDate;
  state.pendingBet = 0;
  state.editingBet = false;
  state.seenCardKeys.clear();
  state.animState = null;
  state.isAnimating = false;
  state.holeWasRevealed = Boolean(data?.table?.dealerHoleRevealed);
  // 續玩時將目前已公開的牌先標記為已看過，避免剛進頁面整桌重播飛入動畫
  if (data?.table) {
    data.table.dealerCards.forEach((_, idx) => state.seenCardKeys.add(`d-${idx}`));
    data.table.hands.forEach((h, hIdx) => {
      h.cards.forEach((_, cIdx) => state.seenCardKeys.add(`p-${hIdx}-${cIdx}`));
    });
  }
}

async function animateDealerSequence(table) {
  state.isAnimating = true;
  state.animState = {
    dealerCount: Math.min(2, table.dealerCards.length),
    playerCount: null,
    forceHideHole: false,
    hideOutcomes: true,
    isInitialDeal: false,
  };
  renderAll();
  await sleep(FLIP_STEP_MS);

  for (let count = 3; count <= table.dealerCards.length; count++) {
    state.animState.dealerCount = count;
    renderAll();
    await sleep(DEAL_STEP_MS);
  }

  await sleep(SETTLE_DELAY_MS);
  state.animState = null;
  state.isAnimating = false;
  renderAll();
}

async function animateInitialDeal(table) {
  state.isAnimating = true;
  const steps = [
    { playerCount: 1, dealerCount: 0 },
    { playerCount: 1, dealerCount: 1 },
    { playerCount: 2, dealerCount: 1 },
    { playerCount: 2, dealerCount: 2 },
  ];
  for (const st of steps) {
    state.animState = {
      ...st,
      forceHideHole: true,
      hideOutcomes: true,
      isInitialDeal: true,
    };
    renderAll();
    await sleep(DEAL_STEP_MS);
  }

  if (table.dealerHoleRevealed) {
    state.animState = {
      dealerCount: 2,
      playerCount: 2,
      forceHideHole: false,
      hideOutcomes: true,
      isInitialDeal: false,
    };
    renderAll();
    await sleep(FLIP_STEP_MS + SETTLE_DELAY_MS);
  }

  state.animState = null;
  state.isAnimating = false;
  renderAll();
}

// ============================================================
// 遊戲操作 API 呼叫
// ============================================================
async function startTodayRun() {
  if (state.busy || state.isAnimating) return;
  state.busy = true;
  showError('');
  try {
    const data = await apiFetch('/api/survival/start', { method: 'POST' });
    state.runData = data;
    state.pendingBet = 0;
    state.seenCardKeys.clear();
    state.holeWasRevealed = false;
  } catch (err) {
    showError(err.message);
    await loadTodayRun().catch(() => {});
  } finally {
    state.busy = false;
    renderAll();
  }
}

async function submitBetAndDeal(explicitAmount = null) {
  if (state.busy || state.isAnimating || !state.runData?.run) return;
  const minBet = state.runData.rules?.effectiveMinBet ?? 50;
  const amount = explicitAmount !== null ? explicitAmount : state.pendingBet;
  if (amount < minBet) {
    showError(`最低下注金額為 ${formatMoney(minBet)}`);
    return;
  }
  state.busy = true;
  showError('');
  try {
    const data = await apiFetch('/api/survival/bet', {
      method: 'POST',
      body: { amount },
    });
    state.runData = data;
    state.pendingBet = 0;
    state.editingBet = false;
    state.seenCardKeys.clear();
    state.holeWasRevealed = false;
    state.busy = false;
    await animateInitialDeal(data.table);
    return;
  } catch (err) {
    showError(err.message);
  } finally {
    state.busy = false;
    renderAll();
  }
}

function handleSameBetNext() {
  if (state.busy || state.isAnimating) return;
  const table = state.runData?.table;
  const minBet = state.runData?.rules?.effectiveMinBet ?? 50;
  if (!table || table.phase !== 'settled') return;
  if (!table.lastBet || table.lastBet < minBet || table.bankroll < table.lastBet) return;
  submitBetAndDeal(table.lastBet);
}

function handleChangeBet() {
  if (state.busy || state.isAnimating) return;
  state.editingBet = true;
  state.pendingBet = 0;
  showError('');
  renderAll();
}

async function sendAction(action) {
  if (state.busy || state.isAnimating) return;
  const wasRevealedBefore = Boolean(state.runData?.table?.dealerHoleRevealed);
  state.busy = true;
  showError('');
  try {
    const data = await apiFetch('/api/survival/action', {
      method: 'POST',
      body: { action },
    });
    state.runData = data;
    state.busy = false;

    if (!wasRevealedBefore && data.table?.dealerHoleRevealed) {
      if (action === 'hit' || action === 'double' || action === 'split') {
        state.isAnimating = true;
        state.animState = {
          dealerCount: 2,
          playerCount: null,
          forceHideHole: true,
          hideOutcomes: true,
          isInitialDeal: false,
        };
        renderAll();
        await sleep(DEAL_STEP_MS);
      }
      await animateDealerSequence(data.table);
      return;
    }
  } catch (err) {
    showError(err.message);
  } finally {
    state.busy = false;
    renderAll();
  }
}

async function submitCashout() {
  if (state.busy || !state.runData?.run?.canCashout) return;
  const bal = state.runData.run.balance;
  const hands = state.runData.run.handsPlayed;
  const ok = window.confirm(
    `確定要「見好就收」鎖定今日成績嗎？\n\n目前餘額：${formatMoney(bal)}\n已完成手數：${hands} 手\n\n鎖定後即正式登錄今日排行榜，今天將無法再繼續下注。`
  );
  if (!ok) return;

  state.busy = true;
  showError('');
  try {
    const data = await apiFetch('/api/survival/cashout', { method: 'POST' });
    state.runData = data;
    state.pendingBet = 0;
  } catch (err) {
    showError(err.message);
  } finally {
    state.busy = false;
    renderAll();
  }
}

// ============================================================
// 畫面渲染
// ============================================================
function createCardEl(card, cardKey, hidden = false, flip = false) {
  const isNew = !state.seenCardKeys.has(cardKey);
  if (isNew) state.seenCardKeys.add(cardKey);

  const div = document.createElement('div');
  if (hidden || card.hidden) {
    div.className = `playing-card card-back${isNew ? ' card-enter' : ''}`;
    div.setAttribute('aria-label', '蓋牌');
    return div;
  }
  const sym = suitSymbol(card.suit);
  const animCls = flip ? ' card-flip' : isNew ? ' card-enter' : '';
  div.className = `playing-card${isRedSuit(card.suit) ? ' red' : ''}${animCls}`;
  div.innerHTML = `
    <div class="card-corner">
      <span class="card-rank">${card.rank}</span>
      <span class="card-suit-sm">${sym}</span>
    </div>
    <div class="card-center">${sym}</div>
  `;
  return div;
}

function renderAll() {
  $('sv-date').textContent = state.serverDate;

  // 頂部使用者徽章
  if (state.user) {
    $('user-badge').classList.remove('hidden');
    $('btn-open-history').classList.remove('hidden');
    $('user-name').textContent = state.user.displayName;
    if (state.user.avatarUrl) {
      $('user-avatar').src = state.user.avatarUrl;
      $('user-avatar').classList.remove('hidden');
    } else {
      $('user-avatar').classList.add('hidden');
    }
  } else {
    $('user-badge').classList.add('hidden');
    $('btn-open-history').classList.add('hidden');
  }

  // 未登入 -> 顯示登入牆
  if (!state.user) {
    $('auth-gate').classList.remove('hidden');
    $('run-lobby').classList.add('hidden');
    $('survival-table').classList.add('hidden');
    $('survival-dock').classList.add('hidden');
    $('sv-balance').textContent = '$1,000';
    $('sv-peak').textContent = '$1,000';
    $('sv-hands').textContent = '0 手';
    $('sv-cashout-hint').textContent = '滿 5 手解鎖結算';
    $('sv-status-text').textContent = '請先登入';
    return;
  }

  $('auth-gate').classList.add('hidden');

  const rd = state.runData;
  const run = rd?.run;
  const table = rd?.table;

  // 今日尚未開局 OR 今日已結束（動畫結束後才切回大廳）
  if (!run || (run.status !== 'active' && !state.isAnimating)) {
    $('run-lobby').classList.remove('hidden');
    $('survival-table').classList.add('hidden');
    $('survival-dock').classList.add('hidden');

    const maxRuns = rd?.dailyMaxRuns ?? 3;
    const usedRuns = rd?.runsUsedToday ?? (run ? 1 : 0);
    const remainingRuns = rd?.runsRemainingToday ?? (rd?.canStartToday ? Math.max(0, maxRuns - usedRuns) : 0);
    const canStart = Boolean(rd?.canStartToday);

    if (!run) {
      $('sv-balance').textContent = '$1,000';
      $('sv-peak').textContent = '$1,000';
      $('sv-hands').textContent = '0 手';
      $('sv-cashout-hint').textContent = '滿 5 手解鎖結算';
      $('sv-status-text').textContent = `今日剩餘 ${remainingRuns} / ${maxRuns} 次`;

      $('lobby-title').textContent = '準備好挑戰今天的生存模式了嗎？';
      $('lobby-desc').textContent =
        `起始籌碼 $1,000，最低下注 $50，不設上限（可 All-in）。每天最多挑戰 ${maxRuns} 次，打滿 5 手後按下「見好就收」即鎖定最終金額上榜並結束今日挑戰；破產未滿 ${maxRuns} 次可再挑戰。`;
      $('lobby-result-grid').classList.add('hidden');
      $('btn-start-run').textContent = `🔥 開始今日生存挑戰 ($1,000 · 剩餘 ${remainingRuns} 次)`;
      $('btn-start-run').classList.remove('hidden');
      $('btn-start-run').disabled = state.busy;
    } else {
      const finalVal = run.finalBalance ?? 0;
      $('sv-balance').textContent = formatMoney(finalVal);
      $('sv-peak').textContent = formatMoney(run.peakBalance);
      $('sv-hands').textContent = `${run.handsPlayed} 手`;
      $('sv-cashout-hint').textContent = run.status === 'cashed_out' ? '已鎖定上榜' : '已結束';
      $('lobby-result-grid').classList.remove('hidden');
      $('lobby-res-status').innerHTML = statusLabel(run.status);
      $('lobby-res-final').textContent = formatMoney(finalVal);
      $('lobby-res-peak').textContent = formatMoney(run.peakBalance);
      $('lobby-res-hands').textContent = `${run.handsPlayed} 手`;

      if (run.status === 'cashed_out') {
        $('sv-status-text').textContent = '已見好就收（明日重置）';
        $('lobby-title').textContent = '🎉 今日挑戰已完成並鎖定上榜！';
        $('lobby-desc').textContent =
          '您已選擇「見好就收」並鎖定今日成績，明天台灣時間 00:00 後即可再次挑戰。';
        $('btn-start-run').classList.add('hidden');
      } else if (canStart) {
        $('sv-status-text').textContent = `今日剩餘 ${remainingRuns} / ${maxRuns} 次`;
        $('lobby-title').textContent = `💀 第 ${usedRuns} 次挑戰破產歸零`;
        $('lobby-desc').textContent =
          `今日還剩 ${remainingRuns} 次挑戰機會（共 ${maxRuns} 次）；若選擇「見好就收」則今日挑戰即刻結束。`;
        $('btn-start-run').textContent = `🔥 再挑戰一次 ($1,000 · 剩餘 ${remainingRuns} 次)`;
        $('btn-start-run').classList.remove('hidden');
        $('btn-start-run').disabled = state.busy;
      } else {
        $('sv-status-text').textContent = '明日 00:00 重置';
        $('lobby-title').textContent = `💀 今日生存挑戰已結束（${maxRuns} 次機會已用完）`;
        $('lobby-desc').textContent =
          `今日 ${maxRuns} 次挑戰機會已用完，明天台灣時間 00:00 後即可再次開局。`;
        $('btn-start-run').classList.add('hidden');
      }
    }
    return;
  }

  // 今日局進行中 -> 顯示主牌桌與操作列
  $('run-lobby').classList.add('hidden');
  $('survival-table').classList.remove('hidden');
  $('survival-dock').classList.remove('hidden');

  const availableForBet = Math.max(0, Math.round((table.bankroll - state.pendingBet) * 100) / 100);
  $('sv-balance').textContent = formatMoney(
    table.phase === 'betting' || table.phase === 'settled' ? availableForBet : table.bankroll
  );
  $('sv-peak').textContent = formatMoney(run.peakBalance);
  $('sv-hands').textContent = `${run.handsPlayed} 手`;
  $('sv-cashout-hint').textContent = run.canCashout
    ? '已解鎖「見好就收」'
    : run.handsRemainingForCashout > 0
      ? `再打 ${run.handsRemainingForCashout} 手可結算`
      : '打完本手可結算';
  $('sv-status-text').textContent = '挑戰進行中';

  // 狀態訊息（動畫中避免提前劇透勝負）
  const anim = state.animState;
  const showBetting =
    (table.phase === 'betting' || (table.phase === 'settled' && state.editingBet)) &&
    !state.isAnimating;
  const showSettled =
    table.phase === 'settled' && !state.editingBet && !(anim && anim.hideOutcomes);

  if (anim && anim.hideOutcomes) {
    if (anim.isInitialDeal || anim.forceHideHole) {
      $('status-message').textContent = '發牌中…';
    } else if (anim.dealerCount > 2) {
      $('status-message').textContent = '莊家補牌中…';
    } else {
      $('status-message').textContent = '莊家開底牌…';
    }
  } else if (showBetting) {
    const minBet = rd.rules?.effectiveMinBet ?? 50;
    $('status-message').textContent = state.pendingBet > 0
      ? `已下注 ${formatMoney(state.pendingBet)}（最低 ${formatMoney(minBet)}），按「發牌」開始`
      : `請選擇籌碼下注後發牌（最低 ${formatMoney(minBet)}）`;
  } else {
    $('status-message').textContent = table.statusMessage || '請下注開始新的一手';
  }

  // 莊家牌面（與練習模式 app.js 相同逐張與 3D 翻牌邏輯；調整下注時清空牌桌）
  const dealerWrap = $('dealer-cards');
  dealerWrap.innerHTML = '';
  const dealerCardsToShow = showBetting
    ? []
    : anim
      ? table.dealerCards.slice(0, anim.dealerCount)
      : table.dealerCards;
  const effectiveHoleRevealed =
    table.dealerHoleRevealed && !(anim && anim.forceHideHole);

  if (dealerCardsToShow.length === 0) {
    dealerWrap.innerHTML = '<div class="card-placeholder">等待下注發牌</div>';
    $('dealer-total').classList.add('hidden');
  } else {
    dealerCardsToShow.forEach((c, idx) => {
      const hidden = idx === 1 && !effectiveHoleRevealed;
      const flip = idx === 1 && effectiveHoleRevealed && !state.holeWasRevealed;
      dealerWrap.appendChild(createCardEl(c, `d-${idx}`, hidden, flip));
    });
    if (effectiveHoleRevealed) state.holeWasRevealed = true;

    const visibleDealer = effectiveHoleRevealed
      ? dealerCardsToShow
      : dealerCardsToShow.slice(0, 1);
    const dEval = evaluateCardsTotal(visibleDealer);
    $('dealer-total').classList.remove('hidden');
    $('dealer-total').textContent = effectiveHoleRevealed
      ? String(dEval.total)
      : `${dEval.total} + ?`;
  }

  // 玩家牌面（與練習模式 app.js 完全一致的樣式與逐張動畫）
  const playerWrap = $('player-hands');
  playerWrap.innerHTML = '';
  const handsToShow = showBetting ? [] : table.hands;

  const stackBadge = $('player-stack-badge');
  if (stackBadge) {
    stackBadge.textContent = `後手 ${formatMoney(showBetting ? availableForBet : table.bankroll)}`;
  }

  if (showBetting) {
    if (state.pendingBet > 0) {
      $('current-bet-badge').classList.remove('hidden');
      $('current-bet-badge').textContent = `下注 ${formatMoney(state.pendingBet)}`;
    } else {
      $('current-bet-badge').classList.add('hidden');
    }
  } else if (handsToShow.length > 0) {
    const totalBet = handsToShow.reduce((acc, h) => acc + h.bet, 0);
    $('current-bet-badge').classList.remove('hidden');
    $('current-bet-badge').textContent = `下注 ${formatMoney(totalBet)}`;
  } else {
    $('current-bet-badge').classList.add('hidden');
  }

  if (handsToShow.length === 0) {
    playerWrap.innerHTML = '<div class="card-placeholder">選擇下方籌碼開始</div>';
  } else {
    handsToShow.forEach((h, idx) => {
      const cardsToShow =
        anim && anim.playerCount != null && idx === 0
          ? h.cards.slice(0, anim.playerCount)
          : h.cards;

      const box = document.createElement('div');
      const isActive = !state.isAnimating && table.phase === 'player' && idx === table.activeHandIndex;
      box.className = `player-hand-box${isActive ? ' active-hand' : ''}`;

      const cardsRow = document.createElement('div');
      cardsRow.className = 'cards-row';
      cardsToShow.forEach((c, cIdx) => {
        cardsRow.appendChild(createCardEl(c, `p-${idx}-${cIdx}`, false, false));
      });
      box.appendChild(cardsRow);

      const hEval = cardsToShow.length > 0 ? evaluateCardsTotal(cardsToShow) : { total: 0, isSoft: false };
      const scoreText = hEval.isSoft && hEval.total < 21 ? `軟 ${hEval.total}` : String(hEval.total);

      const meta = document.createElement('div');
      meta.className = 'hand-meta';
      meta.innerHTML = `
        <span class="score-badge">${scoreText}</span>
        <span class="hand-bet">${formatMoney(h.bet)}${h.isDoubled ? ' (2x)' : ''}</span>
      `;
      box.appendChild(meta);

      if (h.outcome && !(anim && anim.hideOutcomes)) {
        const pill = document.createElement('span');
        pill.className = `outcome-pill outcome-${h.outcome}`;
        pill.textContent = outcomeLabel(h.outcome, h.net);
        box.appendChild(pill);
      }
      playerWrap.appendChild(box);
    });
  }

  // 控制面板切換（完全比照練習模式：動畫期間隱藏操作列，結算顯示 #panel-settled）
  $('panel-betting').classList.toggle('hidden', !showBetting);
  $('panel-insurance').classList.toggle('hidden', table.phase !== 'insurance' || state.isAnimating);
  $('panel-player').classList.toggle('hidden', table.phase !== 'player' || (anim && anim.isInitialDeal));
  $('panel-settled').classList.toggle('hidden', !showSettled);

  const cashoutText = run.canCashout
    ? `🔒 見好就收（鎖定 ${formatMoney(run.balance)} 上榜）`
    : `🔒 見好就收（還差 ${run.handsRemainingForCashout} 手）`;

  if (showBetting) {
    const minBet = rd.rules?.effectiveMinBet ?? 50;
    document.querySelectorAll('[data-chip]').forEach((btn) => {
      const val = Number(btn.dataset.chip);
      btn.disabled = state.busy || availableForBet < val;
    });
    $('btn-all-in').disabled = state.busy || availableForBet <= 0;
    $('btn-clear-bet').disabled = state.busy || state.pendingBet <= 0;
    $('btn-rebet').disabled = state.busy || !table.lastBet || table.bankroll < table.lastBet;
    $('btn-deal').disabled = state.busy || state.pendingBet < minBet;

    const cashBtn = $('btn-cashout');
    cashBtn.disabled = state.busy || !run.canCashout;
    cashBtn.textContent = cashoutText;
  } else if (table.phase === 'insurance') {
    $('btn-ins-yes').disabled = state.busy || state.isAnimating;
    $('btn-ins-no').disabled = state.busy || state.isAnimating;
  } else if (table.phase === 'player') {
    const a = table.availableActions || {};
    $('btn-hit').disabled = state.busy || state.isAnimating || !a.canHit;
    $('btn-stand').disabled = state.busy || state.isAnimating || !a.canStand;
    $('btn-double').disabled = state.busy || state.isAnimating || !a.canDouble;
    $('btn-split').disabled = state.busy || state.isAnimating || !a.canSplit;
  } else if (showSettled) {
    const minBet = rd.rules?.effectiveMinBet ?? 50;
    const canSameBet = table.lastBet >= minBet && table.bankroll >= table.lastBet;
    $('btn-next-same').disabled = state.busy || state.isAnimating || !canSameBet;
    $('btn-next-change').disabled = state.busy || state.isAnimating;
    $('btn-next-same').innerHTML = canSameBet
      ? `同額再來一局 (${formatMoney(table.lastBet)}) <kbd>Enter</kbd>`
      : '籌碼不足同額續玩';
    const cashSettledBtn = $('btn-cashout-settled');
    cashSettledBtn.disabled = state.busy || state.isAnimating || !run.canCashout;
    cashSettledBtn.textContent = cashoutText;
  }
}

// ============================================================
// 排行榜與個人戰績 Modal
// ============================================================
async function openLeaderboard() {
  $('modal-leaderboard').classList.remove('hidden');
  $('lb-tbody').innerHTML = '<tr><td colspan="6" class="empty-row">載入排行榜中…</td></tr>';
  try {
    const data = await apiFetch('/api/leaderboard', { auth: false });
    state.lbCache = data;
    renderLeaderboardTable();
  } catch (err) {
    $('lb-tbody').innerHTML = `<tr><td colspan="6" class="empty-row">${err.message}</td></tr>`;
  }
}

function renderLeaderboardTable() {
  const data = state.lbCache;
  if (!data) return;
  const isToday = state.lbTab === 'today';
  $('tab-lb-today').classList.toggle('active', isToday);
  $('tab-lb-alltime').classList.toggle('active', !isToday);

  const list = isToday ? data.today : data.allTime;
  $('lb-today-meta').textContent = isToday
    ? `日期：${data.playDate} (UTC+8) · 目前仍有 ${data.activePlayersToday} 位玩家正在挑戰中`
    : '歷年所有已完成生存局單日最高結算排行（前 50 名）';

  const tbody = $('lb-tbody');
  if (!list || list.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-row">目前尚無上榜紀錄，搶先成為第一名吧！</td></tr>';
    return;
  }

  tbody.innerHTML = list.map((row, idx) => {
    const rank = idx + 1;
    const medal = rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : `#${rank}`;
    const isMe = state.user && row.user_id === state.user.id;
    return `
      <tr class="${isMe ? 'row-best-action' : ''}">
        <td><strong>${medal}</strong></td>
        <td>${escapeHtml(row.display_name)}${isMe ? ' <span class="best-badge">你</span>' : ''}</td>
        <td><strong>${formatMoney(row.final_balance)}</strong></td>
        <td>${formatMoney(row.peak_balance)}</td>
        <td>${row.hands_played} 手</td>
        <td>${statusLabel(row.status)} <span class="algo-td-note">${row.play_date}</span></td>
      </tr>
    `;
  }).join('');
}

async function openHistory() {
  if (!state.user) return;
  $('modal-history').classList.remove('hidden');
  $('hist-tbody').innerHTML = '<tr><td colspan="5" class="empty-row">載入中…</td></tr>';
  try {
    const data = await apiFetch('/api/survival/history');
    const rows = data.history || [];
    if (rows.length === 0) {
      $('hist-tbody').innerHTML = '<tr><td colspan="5" class="empty-row">尚無出賽紀錄</td></tr>';
      return;
    }
    $('hist-tbody').innerHTML = rows.map((r) => `
      <tr>
        <td>${r.play_date}</td>
        <td>${statusLabel(r.status)}</td>
        <td><strong>${r.final_balance !== null ? formatMoney(r.final_balance) : '進行中'}</strong></td>
        <td>${formatMoney(r.peak_balance)}</td>
        <td>${r.hands_played} 手</td>
      </tr>
    `).join('');
  } catch (err) {
    $('hist-tbody').innerHTML = `<tr><td colspan="5" class="empty-row">${err.message}</td></tr>`;
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ============================================================
// 事件綁定
// ============================================================
function bindEvents() {
  $('btn-logout').addEventListener('click', () => {
    clearAuth();
    renderAll();
  });

  $('btn-start-run').addEventListener('click', startTodayRun);
  $('btn-lobby-leaderboard').addEventListener('click', openLeaderboard);
  $('btn-open-leaderboard').addEventListener('click', openLeaderboard);
  $('btn-close-leaderboard').addEventListener('click', () => $('modal-leaderboard').classList.add('hidden'));
  $('modal-leaderboard').addEventListener('click', (e) => {
    if (e.target === $('modal-leaderboard')) $('modal-leaderboard').classList.add('hidden');
  });

  $('tab-lb-today').addEventListener('click', () => {
    state.lbTab = 'today';
    renderLeaderboardTable();
  });
  $('tab-lb-alltime').addEventListener('click', () => {
    state.lbTab = 'alltime';
    renderLeaderboardTable();
  });

  $('btn-open-history').addEventListener('click', openHistory);
  $('btn-close-history').addEventListener('click', () => $('modal-history').classList.add('hidden'));
  $('modal-history').addEventListener('click', (e) => {
    if (e.target === $('modal-history')) $('modal-history').classList.add('hidden');
  });

  // 籌碼與下注
  document.querySelectorAll('[data-chip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const bankroll = state.runData?.table?.bankroll ?? 0;
      const val = Number(btn.dataset.chip);
      if (state.pendingBet + val <= bankroll) {
        state.pendingBet = Math.round((state.pendingBet + val) * 100) / 100;
        showError('');
        renderAll();
      }
    });
  });

  $('btn-all-in').addEventListener('click', () => {
    const bankroll = state.runData?.table?.bankroll ?? 0;
    if (bankroll > 0) {
      state.pendingBet = bankroll;
      showError('');
      renderAll();
    }
  });

  $('btn-clear-bet').addEventListener('click', () => {
    state.pendingBet = 0;
    renderAll();
  });

  $('btn-rebet').addEventListener('click', () => {
    const table = state.runData?.table;
    if (table?.lastBet && table.bankroll >= table.lastBet) {
      state.pendingBet = table.lastBet;
      showError('');
      renderAll();
    }
  });

  $('btn-deal').addEventListener('click', () => submitBetAndDeal());
  $('btn-cashout').addEventListener('click', submitCashout);
  $('btn-cashout-settled').addEventListener('click', submitCashout);
  $('btn-next-same').addEventListener('click', handleSameBetNext);
  $('btn-next-change').addEventListener('click', handleChangeBet);

  $('btn-ins-yes').addEventListener('click', () => sendAction('insurance'));
  $('btn-ins-no').addEventListener('click', () => sendAction('no_insurance'));

  $('btn-hit').addEventListener('click', () => sendAction('hit'));
  $('btn-stand').addEventListener('click', () => sendAction('stand'));
  $('btn-double').addEventListener('click', () => sendAction('double'));
  $('btn-split').addEventListener('click', () => sendAction('split'));

  // 鍵盤快捷鍵
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    if (!$('modal-leaderboard').classList.contains('hidden') || !$('modal-history').classList.contains('hidden')) {
      if (e.key === 'Escape') {
        $('modal-leaderboard').classList.add('hidden');
        $('modal-history').classList.add('hidden');
      }
      return;
    }
    const table = state.runData?.table;
    if (!table || state.runData?.run?.status !== 'active') return;

    const k = e.key.toLowerCase();
    const isBettingView = table.phase === 'betting' || (table.phase === 'settled' && state.editingBet);
    if (k === 'enter' && isBettingView) {
      if (!$('btn-deal').disabled) submitBetAndDeal();
    } else if (k === 'enter' && table.phase === 'settled' && !state.editingBet) {
      if (!$('btn-next-same').disabled) handleSameBetNext();
    } else if (table.phase === 'player') {
      if (k === 'h' && !$('btn-hit').disabled) sendAction('hit');
      else if (k === 's' && !$('btn-stand').disabled) sendAction('stand');
      else if (k === 'd' && !$('btn-double').disabled) sendAction('double');
      else if (k === 'p' && !$('btn-split').disabled) sendAction('split');
    }
  });
}

bindEvents();
bootstrap();
