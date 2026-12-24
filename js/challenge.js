// blackjack-frontend/js/challenge.js
// 挑戰模式（Challenge Mode）前端主程式（對接後端 API，支援功能牌、每 5 手三選一與商店）

const STORAGE_TOKEN_KEY = 'bj_survival_jwt';
const API_BASE = 'https://andypi.tailcfc41e.ts.net:8443';
const JOKER_RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10'];
const DEAL_STEP_MS = 580;
const FLIP_STEP_MS = 600;
const SETTLE_DELAY_MS = 400;
const MILESTONE_TRANSITION_MS = 850;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const DEFAULT_CARD_CATALOG = {
  surrender: {
    id: 'surrender', name: '棄權牌', icon: '🏳️', basePrice: 60,
    desc: '起手 2 張牌且未要牌/分牌時使用，立即投降並退回一半下注',
  },
  probability: {
    id: 'probability', name: '機率牌', icon: '📊', basePrice: 60,
    desc: '顯示當下這一刻的精確勝率、期望值與 GTO 最佳建議（操作後消失）',
  },
  xray: {
    id: 'xray', name: '透視牌', icon: '👁️', basePrice: 100,
    desc: '立即翻開並看穿莊家的底牌（持續至本手結算）',
  },
  future: {
    id: 'future', name: '未來牌', icon: '🔮', basePrice: 100,
    desc: '預知牌靴最上方即將發出的下一張牌',
  },
  joker: {
    id: 'joker', name: '鬼牌', icon: '🃏', basePrice: 160,
    desc: '自選點數 (A, 2~10) 直接替換牌靴最上方那張牌（若不 Hit 則莊家抽到）',
  },
  swap: {
    id: 'swap', name: '換牌', icon: '🔄', basePrice: 100,
    desc: '補牌前使用，將手上起手 2 張牌棄掉並重抽 2 張新牌',
  },
  burn: {
    id: 'burn', name: '燒牌', icon: '🔥', basePrice: 60,
    desc: '燒掉牌靴最上方即將發出的牌，並顯示燒掉了哪一張',
  },
  force_draw: {
    id: 'force_draw', name: '補牌', icon: '⚡', basePrice: 120,
    desc: '要求莊家在原本停牌後強制再多補 1 張牌才進行結算',
  },
  midas: {
    id: 'midas', name: '點金牌', icon: '💎', basePrice: 100,
    desc: '發牌前使用，本局獲勝結算獎金直接兩倍（輸球不加倍）',
  },
  fund: {
    id: 'fund', name: '資金牌', icon: '🧧', basePrice: 100,
    desc: '立即獲得「當下階段最低底注 × 3」的現金（下注、行動或瀕臨破產續命時皆可用，越後期底注越高、補越多！）',
  },
  royal: {
    id: 'royal', name: '皇家牌', icon: '👑', basePrice: 140,
    desc: '本手上限放寬至 22 點（可贏過 21），使用後下一次要牌即為最後一次補牌',
  },
};

const state = {
  apiBase: API_BASE.replace(/\/+$/, ''),
  token: localStorage.getItem(STORAGE_TOKEN_KEY) || '',
  user: null,
  serverHealth: null,
  serverDate: '—',
  runData: null,
  cardCatalog: DEFAULT_CARD_CATALOG,
  pendingBet: 0,
  editingBet: false,   // 結算後按「調整下注」進入清空牌桌重新下注狀態
  showingBustedTable: false, // 遊玩中破產時停在牌桌顯示最後一手與「破產 遊戲結束」
  busy: false,
  isAnimating: false,
  animState: null,     // { dealerCount, playerCount, forceHideHole, hideOutcomes, isInitialDeal }
  seenCardKeys: new Set(),
  holeWasRevealed: false,
  pendingJokerBagIndex: null,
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
    case 'surrender': return `SURRENDER ${formatMoney(net)}`;
    case 'bust':      return `BUST ${formatMoney(net)}`;
    case 'dealer_bj': return `DEALER BJ ${formatMoney(net)}`;
    case 'lose':      return `LOSE ${formatMoney(net)}`;
    default:          return '';
  }
}

function showError(msg) {
  const el = $('ch-error-banner');
  if (!el) return;
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.textContent = msg;
  el.classList.remove('hidden');
}

function showMilestoneError(msg) {
  const el = $('ms-warning-banner');
  if (!el) return;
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
  if (body !== null) headers['Content-Type'] = 'application/json';
  if (auth && state.token) headers['Authorization'] = `Bearer ${state.token}`;

  let res;
  try {
    res = await fetch(`${state.apiBase}${path}`, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error(`無法連線至伺服器 (${state.apiBase})，請確認後端已啟動`);
  }

  let data = {};
  try {
    data = await res.json();
  } catch {
    // ignore
  }

  if (!res.ok) {
    if (res.status === 401 && auth) {
      clearSession();
    }
    throw new Error(data.error || `請求失敗 (HTTP ${res.status})`);
  }
  return data;
}

function saveSession(token, user) {
  state.token = token;
  state.user = user;
  localStorage.setItem(STORAGE_TOKEN_KEY, token);
}

function clearSession() {
  state.token = '';
  state.user = null;
  state.runData = null;
  state.pendingBet = 0;
  localStorage.removeItem(STORAGE_TOKEN_KEY);
}

// ============================================================
// 卡牌 DOM 建構與練習模式同款逐張發牌動畫
// ============================================================

function markExistingCardsAsSeen(table) {
  state.seenCardKeys.clear();
  state.animState = null;
  state.isAnimating = false;
  state.holeWasRevealed = Boolean(table?.dealerHoleRevealed);
  if (table) {
    (table.dealerCards || []).forEach((_, idx) => state.seenCardKeys.add(`d-${idx}`));
    (table.hands || []).forEach((h, hIdx) => {
      (h.cards || []).forEach((_, cIdx) => state.seenCardKeys.add(`p-${hIdx}-${cIdx}`));
    });
  }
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
    renderScreen();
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
    renderScreen();
    await sleep(FLIP_STEP_MS + SETTLE_DELAY_MS);
  }

  if (table.phase === 'milestone') {
    // 讓玩家先看清楚第 5 手的勝負結果，再切換到選牌商店
    state.animState = {
      dealerCount: table.dealerCards.length,
      playerCount: null,
      forceHideHole: false,
      hideOutcomes: false,
      isInitialDeal: false,
    };
    renderScreen();
    await sleep(MILESTONE_TRANSITION_MS);
  }

  state.animState = null;
  state.isAnimating = false;
  renderScreen();
}

async function animateDealerSequence(table, wasRevealedBefore = false) {
  state.isAnimating = true;
  if (!wasRevealedBefore) {
    state.animState = {
      dealerCount: Math.min(2, table.dealerCards.length),
      playerCount: null,
      forceHideHole: false,
      hideOutcomes: true,
      isInitialDeal: false,
    };
    renderScreen();
    await sleep(FLIP_STEP_MS);
  } else {
    state.animState = {
      dealerCount: Math.min(2, table.dealerCards.length),
      playerCount: null,
      forceHideHole: false,
      hideOutcomes: true,
      isInitialDeal: false,
    };
    renderScreen();
  }

  for (let count = 3; count <= table.dealerCards.length; count++) {
    state.animState.dealerCount = count;
    renderScreen();
    await sleep(DEAL_STEP_MS);
  }

  await sleep(SETTLE_DELAY_MS);

  if (table.phase === 'milestone') {
    state.animState = {
      dealerCount: table.dealerCards.length,
      playerCount: null,
      forceHideHole: false,
      hideOutcomes: false,
      isInitialDeal: false,
    };
    renderScreen();
    await sleep(MILESTONE_TRANSITION_MS);
  }

  state.animState = null;
  state.isAnimating = false;
  renderScreen();
}

function createCardElement(card, cardKey, hidden = false, flip = false) {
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

// ============================================================
// UI 渲染
// ============================================================

function renderUserBadge() {
  const badge = $('user-badge');
  const histBtn = $('btn-open-history');
  if (!state.user) {
    badge.classList.add('hidden');
    histBtn.classList.add('hidden');
    return;
  }
  badge.classList.remove('hidden');
  histBtn.classList.remove('hidden');
  $('user-name').textContent = state.user.displayName || '玩家';
  const avatar = $('user-avatar');
  if (state.user.avatarUrl) {
    avatar.src = state.user.avatarUrl;
    avatar.classList.remove('hidden');
  } else {
    avatar.classList.add('hidden');
  }
}

function renderKpis() {
  const run = state.runData?.run;
  const table = state.runData?.table;

  if (!run) {
    $('ch-balance').textContent = '$1,000';
    $('ch-peak').textContent = '$1,000';
    $('ch-hands').textContent = '0 手';
    $('ch-milestone-hint').textContent = '再 5 手進商店';
    $('ch-minbet').textContent = '$50';
    $('ch-stage-text').textContent = 'Stage 1 · 每 5 手 +$50';
    return;
  }

  const isBettingView = table && (table.phase === 'betting' || (table.phase === 'settled' && state.editingBet)) && !state.isAnimating;
  const rawBalance = table ? table.bankroll : run.balance;
  const displayBalance = isBettingView ? Math.max(0, rawBalance - state.pendingBet) : rawBalance;
  const handsPlayed = table ? table.handsPlayed : run.handsPlayed;
  const stage = table ? table.stage : Math.floor(handsPlayed / 5) + 1;
  const minBet = table ? table.minBet : stage * 50;
  const untilMs = table ? table.handsUntilMilestone : (5 - (handsPlayed % 5));

  $('ch-balance').textContent = formatMoney(displayBalance);
  $('ch-peak').textContent = formatMoney(Math.max(run.peakBalance || 0, rawBalance));
  $('ch-hands').textContent = `${handsPlayed} 手`;
  $('ch-milestone-hint').textContent = table?.phase === 'milestone'
    ? '🎁 商店開啟中！'
    : `再 ${untilMs} 手進商店`;
  $('ch-minbet').textContent = formatMoney(minBet);
  $('ch-stage-text').textContent = `Stage ${stage} · 每 5 手 +$50`;
}

function renderSkillEffects(table) {
  const wrap = $('skill-effects-wrap');
  const futureEl = $('future-card-pill');
  const burnEl = $('burn-card-pill');
  const buffsEl = $('active-buffs-pill');

  const hasFuture = Boolean(table.futureCard);
  const hasBurn = Boolean(table.lastBurnedCard);
  const buffs = [];
  if (table.midasActive) buffs.push('💎 雙倍獎金');
  if (table.forceDealerExtraDraw) buffs.push('⚡ 莊家強制多補 1 張');
  if ((table.hands || []).some((h) => h.isRoyal)) buffs.push('👑 22 點上限');
  const hasBuffs = buffs.length > 0;

  if (!hasFuture && !hasBurn && !hasBuffs) {
    wrap.classList.add('hidden');
    futureEl.classList.add('hidden');
    burnEl.classList.add('hidden');
    buffsEl.classList.add('hidden');
    return;
  }

  wrap.classList.remove('hidden');

  if (hasFuture) {
    const fc = table.futureCard;
    const sym = suitSymbol(fc.suit);
    const colorStyle = isRedSuit(fc.suit) ? 'color:#fb7185;' : 'color:#f8fafc;';
    futureEl.innerHTML = `🔮 下一張：<strong style="${colorStyle}font-size:15px;">${sym}${fc.rank}</strong>`;
    futureEl.classList.remove('hidden');
  } else {
    futureEl.classList.add('hidden');
  }

  if (hasBurn) {
    const bc = table.lastBurnedCard;
    const sym = suitSymbol(bc.suit);
    const colorStyle = isRedSuit(bc.suit) ? 'color:#fb7185;' : 'color:#f8fafc;';
    burnEl.innerHTML = `🔥 已燒掉：<strong style="${colorStyle}font-size:15px;">${sym}${bc.rank}</strong>`;
    burnEl.classList.remove('hidden');
  } else {
    burnEl.classList.add('hidden');
  }

  if (hasBuffs) {
    buffsEl.textContent = buffs.join(' · ');
    buffsEl.classList.remove('hidden');
  } else {
    buffsEl.classList.add('hidden');
  }
}

function createProbabilityOddsEl(ph) {
  const wrap = document.createElement('div');
  wrap.className = 'hand-odds-panel';

  const actions = ph.actions || [];
  const best = actions.find((a) => a.key === ph.bestAction) || actions[0];
  if (!best) return wrap;

  const evCls = best.ev > 0.05 ? 'val-pos' : best.ev < -0.05 ? 'val-neg' : '';
  const evSign = best.ev >= 0 ? '+' : '';

  const topRow = document.createElement('div');
  topRow.className = 'hand-odds-top';
  topRow.innerHTML = `
    <span class="odds-summary">
      勝 <strong>${best.win.toFixed(1)}%</strong> · 平 ${best.push.toFixed(1)}% · 敗 ${best.lose.toFixed(1)}%
      <span class="odds-ev ${evCls}">EV ${evSign}${best.ev.toFixed(1)}%</span>
    </span>
    <span class="odds-summary" style="color:#38bdf8;font-weight:700;">GTO：${ph.gtoLabel}</span>
  `;
  wrap.appendChild(topRow);

  if (actions.length > 1) {
    const grid = document.createElement('div');
    grid.className = 'hand-actions-odds';
    const shortLabels = { stand: '停牌', hit: '要牌', double: '賭倍', split: '分牌' };
    actions.forEach((act) => {
      const chip = document.createElement('div');
      const isBest = act.key === best.key;
      chip.className = `act-odds-chip${isBest ? ' is-best' : ''}`;
      const actEvCls = act.ev > 0.05 ? 'val-pos' : act.ev < -0.05 ? 'val-neg' : '';
      const actEvSign = act.ev >= 0 ? '+' : '';
      chip.innerHTML = `
        <span class="act-odds-name">${shortLabels[act.key] || act.label}</span>
        <span class="act-odds-win">${act.win.toFixed(1)}%</span>
        <span class="act-odds-ev ${actEvCls}">${actEvSign}${act.ev.toFixed(1)}%</span>
      `;
      grid.appendChild(chip);
    });
    wrap.appendChild(grid);
  }

  return wrap;
}

function getCardDisplayDesc(cardId, meta, minBetForFund = 50) {
  if (cardId === 'fund') {
    const gain = formatMoney((minBetForFund || 50) * 3);
    return `${meta.desc}（目前使用可拿 ${gain}）`;
  }
  return meta.desc;
}

function renderSkillBag(table) {
  const container = $('skill-bag-slots');
  const bag = table.bag || [];
  const max = table.bagMaxSize || 5;
  $('bag-count-label').textContent = `(${bag.length}/${max})`;

  const isBusted = state.runData?.run?.status === 'busted';
  const ca = table.canActions || {};
  const canUseSkillPhase = table.phase === 'player' || table.phase === 'ace_check';
  $('bag-usage-hint').textContent = isBusted
    ? '本局已結束'
    : table.phase === 'ace_check'
      ? '莊家明牌 A！可先用透視／棄權／換牌'
      : canUseSkillPhase
        ? '點擊亮起卡片即可發動'
        : '發牌前可使用點金牌／資金牌';

  container.innerHTML = '';
  for (let i = 0; i < max; i++) {
    const item = bag[i];
    const btn = document.createElement('button');
    btn.type = 'button';
    if (!item) {
      btn.className = 'skill-slot is-empty';
      btn.disabled = true;
      btn.textContent = '空槽';
      container.appendChild(btn);
      continue;
    }

    let canUse = !isBusted && !state.busy && !state.isAnimating;
    if (canUse) {
      if (item.cardId === 'surrender') canUse = Boolean(ca.useSurrenderCard);
      else if (item.cardId === 'swap') canUse = Boolean(ca.useSwapCard);
      else if (item.cardId === 'burn') canUse = Boolean(ca.useBurnCard);
      else if (item.cardId === 'force_draw') canUse = Boolean(ca.useForceDrawCard);
      else if (item.cardId === 'midas') canUse = Boolean(ca.useMidasCard);
      else if (item.cardId === 'fund') canUse = Boolean(ca.useFundCard);
      else if (item.cardId === 'royal') canUse = Boolean(ca.useRoyalCard);
      else if (item.cardId === 'xray') canUse = Boolean(ca.useXrayCard);
      else canUse = canUseSkillPhase;
    }

    btn.className = `skill-slot ${canUse ? 'is-usable' : ''}`;
    btn.disabled = !canUse;
    const minBetNow = table.minBet || 50;
    const displayDesc = getCardDisplayDesc(item.cardId, item, minBetNow);
    const displayName = item.cardId === 'fund'
      ? `${item.name} (+${formatMoney(minBetNow * 3)})`
      : item.name;
    btn.title = `${item.name}：${displayDesc}`;
    btn.innerHTML = `
      <span class="skill-slot-icon">${item.icon}</span>
      <span class="skill-slot-name">${displayName}</span>
    `;
    btn.addEventListener('click', () => onClickBagCard(item));
    container.appendChild(btn);
  }
}

function renderTable() {
  const table = state.runData?.table;
  if (!table) return;

  const anim = state.animState;
  const run = state.runData?.run;
  const isBusted = run?.status === 'busted';
  const showBetting = !isBusted && (table.phase === 'betting' || (table.phase === 'settled' && state.editingBet)) && !state.isAnimating;
  const effectiveHoleRevealed = anim ? !anim.forceHideHole : Boolean(table.dealerHoleRevealed);
  const hideOutcomes = Boolean(anim?.hideOutcomes);

  // 1. 莊家手牌（調整下注 / 下注階段清空牌桌，比照練習模式）
  const dealerRow = $('dealer-cards');
  const dealerBadge = $('dealer-total');
  dealerRow.innerHTML = '';
  const dealerCardsAll = showBetting ? [] : (table.dealerCards || []);
  const dealerLimit = anim && anim.dealerCount !== null
    ? Math.min(anim.dealerCount, dealerCardsAll.length)
    : dealerCardsAll.length;
  const visibleDealerCards = dealerCardsAll.slice(0, dealerLimit);

  if (visibleDealerCards.length === 0) {
    dealerRow.innerHTML = '<div class="card-placeholder">等待下注發牌</div>';
    dealerBadge.classList.add('hidden');
  } else {
    visibleDealerCards.forEach((c, idx) => {
      const isHidden = idx === 1 && !effectiveHoleRevealed;
      const flip = idx === 1 && effectiveHoleRevealed && !state.holeWasRevealed;
      dealerRow.appendChild(createCardElement(c, `d-${idx}`, isHidden, flip));
    });
    if (effectiveHoleRevealed && visibleDealerCards.length >= 2) {
      state.holeWasRevealed = true;
    }

    if (effectiveHoleRevealed) {
      const { total } = evaluateCardsTotal(visibleDealerCards);
      dealerBadge.textContent = `${total}`;
    } else {
      const upEval = evaluateCardsTotal([visibleDealerCards[0]]);
      dealerBadge.textContent = visibleDealerCards.length >= 2 ? `${upEval.total} + ?` : `${upEval.total}`;
    }
    dealerBadge.classList.remove('hidden');
  }

  // 2. 狀態訊息 & 功能牌提示區
  const statusEl = $('status-message');
  if (anim?.isInitialDeal) {
    statusEl.textContent = '發牌中…';
  } else if (anim && hideOutcomes) {
    statusEl.textContent = '莊家開牌補牌中…';
  } else if (isBusted) {
    statusEl.textContent = `💀 破產！遊戲結束（本次存活 ${table.handsPlayed} 手，剩餘 ${formatMoney(table.bankroll)} 不足底注 ${formatMoney(table.minBet)}）`;
  } else if (showBetting) {
    statusEl.textContent = state.pendingBet > 0
      ? `已下注 ${formatMoney(state.pendingBet)}（最低 ${formatMoney(table.minBet)}），按「發牌」開始`
      : `請選擇籌碼下注後發牌（最低 ${formatMoney(table.minBet)}）`;
  } else {
    statusEl.textContent = table.statusMessage || '';
  }
  renderSkillEffects(showBetting ? {
    futureCard: null,
    lastBurnedCard: null,
    midasActive: table.midasActive,
    forceDealerExtraDraw: false,
    hands: [],
  } : table);

  // 3. 玩家手牌（結構完全比照練習模式）
  const handsWrap = $('player-hands');
  const betBadge = $('current-bet-badge');
  const stackBadge = $('player-stack-badge');
  if (stackBadge) {
    const remainStack = showBetting ? Math.max(0, table.bankroll - state.pendingBet) : table.bankroll;
    stackBadge.textContent = `後手 ${formatMoney(remainStack)}`;
  }
  handsWrap.innerHTML = '';

  const handsToShow = showBetting ? [] : (table.hands || []);
  if (handsToShow.length === 0) {
    handsWrap.innerHTML = '<div class="card-placeholder">選擇下方籌碼開始</div>';
    if (state.pendingBet > 0) {
      betBadge.textContent = `下注 ${formatMoney(state.pendingBet)}`;
      betBadge.classList.remove('hidden');
    } else {
      betBadge.classList.add('hidden');
    }
  } else {
    const totalBet = handsToShow.reduce((s, h) => s + (h.bet || 0), 0);
    betBadge.textContent = `下注 ${formatMoney(totalBet)}`;
    betBadge.classList.remove('hidden');

    handsToShow.forEach((h, idx) => {
      const box = document.createElement('div');
      const isActive = !anim && (table.phase === 'player' || table.phase === 'ace_check') && idx === table.activeHandIndex;
      box.className = `player-hand-box${isActive ? ' active-hand' : ''}`;

      const cardsDiv = document.createElement('div');
      cardsDiv.className = 'cards-row';
      const pLimit = anim && anim.playerCount !== null && idx === 0
        ? Math.min(anim.playerCount, h.cards.length)
        : h.cards.length;
      const visibleCards = h.cards.slice(0, pLimit);
      visibleCards.forEach((c, cIdx) => {
        cardsDiv.appendChild(createCardElement(c, `p-${idx}-${cIdx}`, false, false));
      });
      box.appendChild(cardsDiv);

      const evalRes = visibleCards.length > 0 ? evaluateCardsTotal(visibleCards) : { total: 0, isSoft: false };
      const scoreText = evalRes.isSoft && evalRes.total < 21 ? `軟 ${evalRes.total}` : String(evalRes.total);
      const meta = document.createElement('div');
      meta.className = 'hand-meta';
      meta.innerHTML = `
        <span class="score-badge">${scoreText}${h.isRoyal ? ' 👑22' : ''}</span>
        <span class="hand-bet">${formatMoney(h.bet)}${h.isDoubled ? ' (2x)' : ''}</span>
      `;
      box.appendChild(meta);

      // 機率牌結果直接顯示於當前手牌下方（比照練習模式 .hand-odds-panel）
      if (isActive && table.probabilityHint) {
        box.appendChild(createProbabilityOddsEl(table.probabilityHint));
      }

      if (h.outcome && !hideOutcomes) {
        const pill = document.createElement('span');
        pill.className = `outcome-pill outcome-${h.outcome}`;
        pill.textContent = outcomeLabel(h.outcome, h.net);
        box.appendChild(pill);
      }

      handsWrap.appendChild(box);
    });
  }

  // 4. 背包列與操作面板
  renderSkillBag(table);
  renderControlPanels(table);
}

function renderControlPanels(table) {
  const pBet = $('panel-betting');
  const pAce = $('panel-ace-check');
  const pAct = $('panel-player');
  const pSet = $('panel-settled');
  const pRescue = $('panel-rescue');
  const pBust = $('panel-busted');

  const anim = state.animState;
  const isBusted = state.runData?.run?.status === 'busted';
  const showBusted = isBusted && !(anim && anim.hideOutcomes) && !state.isAnimating;
  const showRescue = !isBusted && table.phase === 'rescue' && !(anim && anim.hideOutcomes) && !state.isAnimating;
  const showBetting = !isBusted && (table.phase === 'betting' || (table.phase === 'settled' && state.editingBet)) && !state.isAnimating;
  const showAceCheck = !isBusted && table.phase === 'ace_check' && !(anim && anim.isInitialDeal);
  const showPlayer = !isBusted && table.phase === 'player' && !(anim && anim.isInitialDeal);
  const showSettled = !isBusted && table.phase === 'settled' && !state.editingBet && !(anim && anim.hideOutcomes);

  pBet.classList.toggle('hidden', !showBetting);
  pAce.classList.toggle('hidden', !showAceCheck);
  pAct.classList.toggle('hidden', !showPlayer);
  pSet.classList.toggle('hidden', !showSettled);
  pRescue.classList.toggle('hidden', !showRescue);
  pBust.classList.toggle('hidden', !showBusted);

  const locked = state.busy || state.isAnimating;
  if (showBusted) {
    $('btn-busted-restart').disabled = locked;
    $('btn-busted-leaderboard').disabled = locked;
    $('btn-busted-summary').disabled = locked;
    return;
  }

  if (showRescue) {
    const row = $('rescue-actions-row');
    row.innerHTML = '';
    const fundGain = (table.minBet || 50) * 3;
    (table.bag || []).forEach((item) => {
      if (item.cardId === 'fund') {
        const useBtn = document.createElement('button');
        useBtn.type = 'button';
        useBtn.className = 'btn btn-primary btn-sm';
        useBtn.disabled = locked;
        useBtn.textContent = `🧧 發動資金牌 (+${formatMoney(fundGain)})`;
        useBtn.addEventListener('click', () => handleRescueAction('use_fund', item.index));
        row.appendChild(useBtn);
      }
      const sellBtn = document.createElement('button');
      sellBtn.type = 'button';
      sellBtn.className = 'btn btn-secondary btn-sm';
      sellBtn.disabled = locked;
      sellBtn.textContent = `賣出 ${item.icon}${item.name} (+${formatMoney(item.sellPrice)})`;
      sellBtn.addEventListener('click', () => handleRescueAction('sell_card', item.index));
      row.appendChild(sellBtn);
    });
    const giveUpBtn = document.createElement('button');
    giveUpBtn.type = 'button';
    giveUpBtn.className = 'btn btn-ghost btn-sm';
    giveUpBtn.disabled = locked;
    giveUpBtn.textContent = '💀 放棄續命，結束遊戲';
    giveUpBtn.addEventListener('click', () => handleRescueAction('give_up'));
    row.appendChild(giveUpBtn);
    return;
  }

  if (showAceCheck) {
    $('btn-ace-continue').disabled = locked;
    return;
  }

  if (showBetting) {
    const minBet = table.minBet || 50;
    const avail = Math.max(0, table.bankroll - state.pendingBet);

    document.querySelectorAll('#panel-betting .chip[data-chip]').forEach((btn) => {
      const val = Number(btn.dataset.chip);
      btn.disabled = locked || avail < val;
    });
    $('btn-all-in').disabled = locked || table.bankroll <= 0 || state.pendingBet >= table.bankroll;
    $('btn-clear-bet').disabled = locked || state.pendingBet <= 0;
    $('btn-min-bet').textContent = `最低底注 (${formatMoney(minBet)})`;
    $('btn-min-bet').disabled = locked || table.bankroll < minBet;
    $('btn-rebet').disabled = locked || !table.lastBet || table.lastBet < minBet || table.bankroll < table.lastBet;
    $('btn-deal').disabled = locked || state.pendingBet < minBet || state.pendingBet > table.bankroll;
  } else if (showPlayer) {
    const ca = table.canActions || {};
    $('btn-hit').disabled = locked || !ca.hit;
    $('btn-stand').disabled = locked || !ca.stand;
    $('btn-double').disabled = locked || !ca.double;
    $('btn-split').disabled = locked || !ca.split;
  } else if (showSettled) {
    const minBet = table.minBet || 50;
    const canSameBet = table.lastBet >= minBet && table.bankroll >= table.lastBet;
    $('btn-next-same').disabled = locked || !canSameBet;
    $('btn-next-change').disabled = locked;
    $('btn-next-same').innerHTML = canSameBet
      ? `同額再來一局 (${formatMoney(table.lastBet)}) <kbd>Enter</kbd>`
      : '籌碼不足同額續玩';
  }
}

function renderMilestoneView(table) {
  const view = $('milestone-view');
  const ms = table?.milestone;
  if (!table || table.phase !== 'milestone' || !ms) {
    view.classList.add('hidden');
    return;
  }

  view.classList.remove('hidden');
  const isOpening = Boolean(ms.isOpeningDraft);
  $('ms-modal-title').textContent = isOpening
    ? '🎁 開局獎勵：免費三選一'
    : `🎁 第 ${ms.stageNumber} 階段獎勵與商店（已完成 ${table.handsPlayed} 手）`;
  $('ms-modal-subtitle').textContent = isOpening
    ? '挑選 1 張起始功能牌後，立即進入牌桌開始挑戰！'
    : '完成每 5 手里程碑！先挑 1 張免費功能牌，也可加購或賣出舊卡湊錢續命';
  $('ms-bankroll').textContent = formatMoney(table.bankroll);
  $('ms-next-minbet').textContent = formatMoney(ms.nextMinBet);
  $('ms-draft-status').textContent = ms.draftPicked ? '已領取 ✓' : '請選擇 1 張免費';
  $('ms-shop-scale').textContent = `價格倍率 ${ms.priceMultiplier}x`;
  $('ms-shop-section')?.classList.toggle('hidden', isOpening);
  $('ms-bag-section')?.classList.toggle('hidden', isOpening);
  $('btn-finish-milestone').textContent = isOpening ? '略過，直接開局 →' : '進入下一階段 →';

  const bag = table.bag || [];
  const bagFull = bag.length >= (table.bagMaxSize || 5);
  $('ms-bag-count').textContent = `(${bag.length}/${table.bagMaxSize || 5})`;

  // 1. 免費三選一
  const draftGrid = $('ms-draft-grid');
  draftGrid.innerHTML = '';
  const fundRefMinBet = ms.nextMinBet || table.minBet || 50;
  ms.draftOptions.forEach((cardId, idx) => {
    const meta = state.cardCatalog[cardId] || DEFAULT_CARD_CATALOG[cardId];
    const cardEl = document.createElement('div');
    cardEl.className = `ms-card ${ms.draftPicked ? 'is-done' : ''}`;
    const btnDisabled = state.busy || ms.draftPicked || bagFull;
    const btnText = ms.draftPicked ? '已領取' : bagFull ? '背包已滿（請先賣卡）' : '免費領取';
    cardEl.innerHTML = `
      <div>
        <div class="ms-card-top">
          <span class="ms-card-icon">${meta.icon}</span>
          <span class="ms-card-title">${meta.name}</span>
        </div>
        <p class="ms-card-desc">${getCardDisplayDesc(cardId, meta, fundRefMinBet)}</p>
      </div>
      <button class="btn btn-primary btn-sm" type="button" ${btnDisabled ? 'disabled' : ''}>${btnText}</button>
    `;
    cardEl.querySelector('button').addEventListener('click', () => handleMilestoneAction('pick_draft', idx));
    draftGrid.appendChild(cardEl);
  });

  // 2. 現金商店
  const shopGrid = $('ms-shop-grid');
  shopGrid.innerHTML = '';
  const nextMinBet = ms.nextMinBet || table.minBet;
  ms.shopItems.forEach((item, idx) => {
    const meta = state.cardCatalog[item.cardId] || DEFAULT_CARD_CATALOG[item.cardId];
    const canAfford = (table.bankroll - item.price) >= nextMinBet;
    const btnDisabled = state.busy || item.bought || bagFull || !canAfford;
    const btnClass = btnDisabled ? 'btn btn-secondary btn-sm' : 'btn btn-primary btn-sm';
    let btnText = `購買 (${formatMoney(item.price)})`;
    if (item.bought) btnText = '已購買 ✓';
    else if (bagFull) btnText = '背包已滿';
    else if (table.bankroll < item.price) btnText = `現金不足 (${formatMoney(item.price)})`;
    else if (!canAfford) btnText = `須保留底注 (${formatMoney(item.price)})`;

    const cardEl = document.createElement('div');
    cardEl.className = `ms-card ${item.bought ? 'is-done' : ''}`;
    cardEl.innerHTML = `
      <div>
        <div class="ms-card-top">
          <span class="ms-card-icon">${meta.icon}</span>
          <span class="ms-card-title">${meta.name}</span>
        </div>
        <p class="ms-card-desc">${getCardDisplayDesc(item.cardId, meta, nextMinBet)}</p>
      </div>
      <button class="${btnClass}" type="button" ${btnDisabled ? 'disabled' : ''}>${btnText}</button>
    `;
    cardEl.querySelector('button').addEventListener('click', () => handleMilestoneAction('buy_shop', idx));
    shopGrid.appendChild(cardEl);
  });

  // 3. 背包管理（賣出舊卡）
  const bagList = $('ms-bag-list');
  bagList.innerHTML = '';
  if (bag.length === 0) {
    bagList.innerHTML = '<span class="sv-muted">背包目前為空</span>';
  } else {
    bag.forEach((item) => {
      const el = document.createElement('div');
      el.className = 'ms-bag-item';
      el.innerHTML = `
        <span>${item.icon} <strong>${item.name}</strong></span>
        <button class="btn btn-ghost btn-sm" type="button" ${state.busy ? 'disabled' : ''}>賣出 +${formatMoney(item.sellPrice)}</button>
      `;
      el.querySelector('button').addEventListener('click', () => handleMilestoneAction('sell_card', item.index));
      bagList.appendChild(el);
    });
  }

  // 4. 破產警示
  const bustWarn = $('ms-bust-warning');
  if (table.bankroll < ms.nextMinBet) {
    bustWarn.classList.remove('hidden');
  } else {
    bustWarn.classList.add('hidden');
  }
  $('btn-finish-milestone').disabled = state.busy;
}

function renderScreen() {
  renderUserBadge();
  renderKpis();

  const authGate = $('auth-gate');
  const lobby = $('run-lobby');
  const stageEl = $('challenge-stage');
  const msView = $('milestone-view');

  if (!state.user) {
    authGate.classList.remove('hidden');
    lobby.classList.add('hidden');
    stageEl.classList.add('hidden');
    msView.classList.add('hidden');
    return;
  }

  authGate.classList.add('hidden');
  const run = state.runData?.run;
  const keepBustedOnTable = run?.status === 'busted' && (state.isAnimating || state.showingBustedTable);

  if (!run || (run.status !== 'active' && !keepBustedOnTable)) {
    lobby.classList.remove('hidden');
    stageEl.classList.add('hidden');
    msView.classList.add('hidden');

    const resGrid = $('lobby-result-grid');
    if (run && run.status === 'busted') {
      $('lobby-title').textContent = `挑戰結束！你成功存活了 ${run.handsPlayed} 手`;
      $('lobby-desc').textContent = '成績已自動登錄挑戰模式排行榜，隨時可以再開啟新一輪挑戰！';
      $('lobby-res-hands').textContent = `${run.handsPlayed} 手`;
      $('lobby-res-peak').textContent = formatMoney(run.peakBalance);
      $('lobby-res-cards').textContent = `${run.cardsUsed || 0} 張`;
      $('lobby-res-status').textContent = '破產結算';
      resGrid.classList.remove('hidden');
      $('btn-start-run').textContent = '🔥 再挑戰一次 ($1,000)';
    } else {
      $('lobby-title').textContent = '準備好挑戰生存極限了嗎？';
      $('lobby-desc').textContent =
        '起始 $1,000，第 1~5 手底注 $50，之後每 5 手底注 +$50 並進入「免費三選一＋現金商店」。善用 5 種功能牌，看你能活幾手！';
      resGrid.classList.add('hidden');
      $('btn-start-run').textContent = '🃏 開始新挑戰 ($1,000)';
    }
    return;
  }

  lobby.classList.add('hidden');
  const table = state.runData?.table;

  // 每 5 手選牌／商店直接取代牌桌（動畫播完後才切換）
  if (table?.phase === 'milestone' && !state.isAnimating) {
    stageEl.classList.add('hidden');
    renderMilestoneView(table);
    return;
  }

  msView.classList.add('hidden');
  stageEl.classList.remove('hidden');
  renderTable();
}

// ============================================================
// API 互動邏輯
// ============================================================

async function loadCurrentChallenge() {
  const data = await apiFetch('/api/challenge/current');
  state.serverDate = data.serverDate || state.serverDate;
  if (data.cardCatalog) state.cardCatalog = data.cardCatalog;
  state.runData = data;
  state.editingBet = false;
  state.showingBustedTable = false;
  state.pendingBet = 0;
  markExistingCardsAsSeen(data.table);
  renderScreen();
}

async function handleStartRun() {
  if (state.busy || state.isAnimating) return;
  showError('');
  state.busy = true;
  try {
    const data = await apiFetch('/api/challenge/start', { method: 'POST', body: {} });
    state.runData = data;
    if (data.cardCatalog) state.cardCatalog = data.cardCatalog;
    state.editingBet = false;
    state.showingBustedTable = false;
    state.pendingBet = 0;
    markExistingCardsAsSeen(data.table);
  } catch (err) {
    showError(err.message);
  } finally {
    state.busy = false;
    renderScreen();
  }
}

async function handleDeal(explicitAmount = null) {
  if (state.busy || state.isAnimating) return;
  const table = state.runData?.table;
  if (!table) return;
  const amount = explicitAmount !== null ? explicitAmount : state.pendingBet;
  if (amount < table.minBet) {
    showError(`目前最低底注為 ${formatMoney(table.minBet)}`);
    return;
  }
  showError('');
  state.busy = true;
  renderScreen();
  try {
    const data = await apiFetch('/api/challenge/bet', {
      method: 'POST',
      body: { amount },
    });
    state.runData = data;
    state.editingBet = false;
    if (data.run?.status === 'busted') state.showingBustedTable = true;
    state.seenCardKeys.clear();
    state.holeWasRevealed = false;
    state.pendingBet = 0;
    state.busy = false;
    if (data.table) {
      await animateInitialDeal(data.table);
    }
    return;
  } catch (err) {
    showError(err.message);
  } finally {
    state.busy = false;
    renderScreen();
  }
}

function handleSameBetNext() {
  if (state.busy || state.isAnimating) return;
  const table = state.runData?.table;
  if (!table || table.phase !== 'settled') return;
  if (!table.lastBet || table.lastBet < table.minBet || table.bankroll < table.lastBet) return;
  handleDeal(table.lastBet);
}

function handleChangeBet() {
  if (state.busy || state.isAnimating) return;
  state.editingBet = true;
  state.pendingBet = 0;
  showError('');
  renderScreen();
}

async function handleAction(action) {
  if (state.busy || state.isAnimating) return;
  const wasRevealedBefore = Boolean(state.runData?.table?.dealerHoleRevealed);
  showError('');
  state.busy = true;
  renderScreen();
  try {
    const data = await apiFetch('/api/challenge/action', {
      method: 'POST',
      body: { action },
    });
    state.runData = data;
    state.editingBet = false;
    if (data.run?.status === 'busted') state.showingBustedTable = true;
    state.busy = false;
    const tbl = data.table;
    const isRoundEnded = tbl && (tbl.phase === 'settled' || tbl.phase === 'milestone' || tbl.phase === 'rescue');
    if (isRoundEnded && tbl.dealerHoleRevealed) {
      if (action === 'hit' || action === 'double' || action === 'split') {
        state.isAnimating = true;
        state.animState = {
          dealerCount: Math.min(2, tbl.dealerCards.length),
          playerCount: null,
          forceHideHole: !wasRevealedBefore,
          hideOutcomes: true,
          isInitialDeal: false,
        };
        renderScreen();
        await sleep(DEAL_STEP_MS);
      }
      await animateDealerSequence(tbl, wasRevealedBefore);
      return;
    }
  } catch (err) {
    showError(err.message);
  } finally {
    state.busy = false;
    renderScreen();
  }
}

function onClickBagCard(item) {
  if (state.busy || state.isAnimating) return;
  if (item.cardId === 'joker') {
    state.pendingJokerBagIndex = item.index;
    $('modal-joker').classList.remove('hidden');
    return;
  }
  handleUseSkillCard(item.index, null);
}

async function handleUseSkillCard(bagIndex, rank = null) {
  if (state.busy || state.isAnimating) return;
  showError('');
  state.busy = true;
  renderScreen();
  try {
    const payload = { bagIndex };
    if (rank) payload.rank = rank;
    const data = await apiFetch('/api/challenge/use-card', {
      method: 'POST',
      body: payload,
    });
    state.runData = data;
    if (data.usedCard === 'swap') {
      state.seenCardKeys.delete('p-0-0');
      state.seenCardKeys.delete('p-0-1');
    }
    if (data.run?.status === 'busted') state.showingBustedTable = true;
    if (data.table?.phase === 'milestone') {
      // 棄權牌剛好結束第 5 手時，先讓玩家看到棄權結果再進入選牌畫面
      state.isAnimating = true;
      state.animState = {
        dealerCount: data.table.dealerCards.length,
        playerCount: null,
        forceHideHole: false,
        hideOutcomes: false,
        isInitialDeal: false,
      };
      renderScreen();
      await sleep(MILESTONE_TRANSITION_MS);
      state.animState = null;
      state.isAnimating = false;
    } else if (data.table?.phase === 'settled') {
      state.pendingBet = data.table.bankroll >= data.table.minBet ? data.table.minBet : 0;
    }
  } catch (err) {
    showError(err.message);
  } finally {
    state.busy = false;
    renderScreen();
  }
}

async function handleRescueAction(action, index = null) {
  if (state.busy || state.isAnimating) return;
  showError('');
  state.busy = true;
  renderScreen();
  try {
    const body = { action };
    if (index !== null) body.index = index;
    const data = await apiFetch('/api/challenge/rescue', {
      method: 'POST',
      body,
    });
    state.runData = data;
    if (data.run?.status === 'busted') {
      state.showingBustedTable = true;
    } else if (data.table?.phase === 'betting') {
      markExistingCardsAsSeen(data.table);
      state.editingBet = false;
      state.pendingBet = 0;
    }
  } catch (err) {
    showError(err.message);
  } finally {
    state.busy = false;
    renderScreen();
  }
}

async function handleMilestoneAction(action, index = null) {
  if (state.busy || state.isAnimating) return;
  showMilestoneError('');
  state.busy = true;
  renderScreen();
  try {
    const body = { action };
    if (index !== null) body.index = index;
    const data = await apiFetch('/api/challenge/milestone', {
      method: 'POST',
      body,
    });
    state.runData = data;
    if (data.usedCard === 'swap') {
      state.seenCardKeys.delete('p-0-0');
      state.seenCardKeys.delete('p-0-1');
    }
    if (data.run?.status === 'busted') state.showingBustedTable = true;
    if ((action === 'finish' || action === 'pick_draft') && data.table?.phase === 'betting') {
      markExistingCardsAsSeen(data.table);
      state.editingBet = false;
      state.pendingBet = 0;
    }
  } catch (err) {
    showMilestoneError(err.message);
  } finally {
    state.busy = false;
    renderScreen();
  }
}

// ============================================================
// 排行榜、個人戰績、功能牌圖鑑
// ============================================================

async function openLeaderboardModal() {
  $('modal-leaderboard').classList.remove('hidden');
  $('lb-tbody').innerHTML = '<tr><td colspan="6" class="empty-row">載入中…</td></tr>';
  try {
    const data = await apiFetch('/api/challenge/leaderboard', { auth: false });
    state.lbCache = data;
    renderLeaderboardTable();
  } catch (err) {
    $('lb-tbody').innerHTML = `<tr><td colspan="6" class="empty-row">${err.message}</td></tr>`;
  }
}

function renderLeaderboardTable() {
  if (!state.lbCache) return;
  const isToday = state.lbTab === 'today';
  $('tab-lb-today').classList.toggle('active', isToday);
  $('tab-lb-alltime').classList.toggle('active', !isToday);

  const list = isToday ? (state.lbCache.today || []) : (state.lbCache.allTime || []);
  $('lb-today-meta').textContent = isToday
    ? `挑戰日期：${state.lbCache.playDate}（僅列已破產結算之最佳存活紀錄）`
    : '歷史最高存活手數排行榜（每人取歷史最佳一筆）';

  const tbody = $('lb-tbody');
  if (list.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-row">目前尚無結算紀錄，快來成為第一位上榜玩家！</td></tr>';
    return;
  }

  tbody.innerHTML = list.map((row, i) => {
    const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `#${i + 1}`;
    const isMe = state.user && row.userId === state.user.id;
    return `
      <tr class="${isMe ? 'row-best-action' : ''}">
        <td><strong>${medal}</strong></td>
        <td>${row.displayName || '匿名玩家'}${isMe ? ' <span class="best-badge">你</span>' : ''}</td>
        <td><strong>${row.handsPlayed} 手</strong></td>
        <td>${formatMoney(row.peakBalance)}</td>
        <td>${row.cardsUsed || 0} 張</td>
        <td>${row.playDate || '—'}</td>
      </tr>
    `;
  }).join('');
}

async function openHistoryModal() {
  $('modal-history').classList.remove('hidden');
  $('hist-tbody').innerHTML = '<tr><td colspan="5" class="empty-row">載入中…</td></tr>';
  try {
    const data = await apiFetch('/api/challenge/history');
    const list = data.history || [];
    if (list.length === 0) {
      $('hist-tbody').innerHTML = '<tr><td colspan="5" class="empty-row">尚無挑戰紀錄</td></tr>';
      return;
    }
    $('hist-tbody').innerHTML = list.map((r) => `
      <tr>
        <td>${r.playDate}</td>
        <td>${r.status === 'active' ? '<span class="sv-tag sv-tag-active">進行中</span>' : '<span class="sv-tag sv-tag-lose">破產結算</span>'}</td>
        <td><strong>${r.handsPlayed} 手</strong></td>
        <td>${formatMoney(r.peakBalance)}</td>
        <td>${r.cardsUsed || 0} 張</td>
      </tr>
    `).join('');
  } catch (err) {
    $('hist-tbody').innerHTML = `<tr><td colspan="5" class="empty-row">${err.message}</td></tr>`;
  }
}

function openCardGuideModal() {
  const list = Object.values(state.cardCatalog || DEFAULT_CARD_CATALOG);
  const currentMinBet = state.runData?.table?.minBet || 50;
  $('card-guide-list').innerHTML = list.map((c) => `
    <div class="ms-card">
      <div>
        <div class="ms-card-top">
          <span class="ms-card-icon">${c.icon}</span>
          <span class="ms-card-title">${c.name}</span>
        </div>
        <p class="ms-card-desc">${getCardDisplayDesc(c.id, c, currentMinBet)}</p>
      </div>
      <div class="sv-muted">第 1 次商店基礎價：${formatMoney(c.basePrice)}（每階段 +25%）</div>
    </div>
  `).join('');
  $('modal-card-guide').classList.remove('hidden');
}

// ============================================================
// 登入與初始化
// ============================================================

function initGoogleSignIn(clientId) {
  const wrap = $('google-signin-wrap');
  if (!clientId) {
    wrap.classList.add('hidden');
    return;
  }
  wrap.classList.remove('hidden');

  const tryRender = () => {
    if (!window.google?.accounts?.id) {
      setTimeout(tryRender, 200);
      return;
    }
    window.google.accounts.id.initialize({
      client_id: clientId,
      callback: async (response) => {
        showError('');
        try {
          const data = await apiFetch('/api/auth/google', {
            method: 'POST',
            body: { idToken: response.credential },
            auth: false,
          });
          saveSession(data.token, data.user);
          await loadCurrentChallenge();
        } catch (err) {
          showError(err.message);
        }
      },
    });
    window.google.accounts.id.renderButton($('google-signin-btn'), {
      theme: 'filled_black',
      size: 'large',
      width: 280,
      text: 'signin_with',
    });
  };
  tryRender();
}

async function initAuthAndBoot() {
  const msgEl = $('auth-loading-msg');
  try {
    const health = await apiFetch('/api/health', { auth: false });
    state.serverHealth = health;
    state.serverDate = health.serverDate || '—';
    msgEl.textContent = '';

    if (health.googleClientId) {
      initGoogleSignIn(health.googleClientId);
    }

    if (state.token) {
      try {
        const me = await apiFetch('/api/auth/me');
        state.user = me.user;
        await loadCurrentChallenge();
        return;
      } catch {
        clearSession();
      }
    }
    renderScreen();
  } catch (err) {
    msgEl.textContent = err.message;
    renderScreen();
  }
}

function bindEvents() {
  $('btn-logout').addEventListener('click', () => {
    clearSession();
    renderScreen();
  });

  $('btn-start-run').addEventListener('click', handleStartRun);
  $('btn-lobby-leaderboard').addEventListener('click', openLeaderboardModal);
  $('btn-open-leaderboard').addEventListener('click', openLeaderboardModal);
  $('btn-open-history').addEventListener('click', openHistoryModal);
  $('btn-open-card-guide').addEventListener('click', openCardGuideModal);

  $('btn-close-leaderboard').addEventListener('click', () => $('modal-leaderboard').classList.add('hidden'));
  $('btn-close-history').addEventListener('click', () => $('modal-history').classList.add('hidden'));
  $('btn-close-card-guide').addEventListener('click', () => $('modal-card-guide').classList.add('hidden'));
  $('btn-close-joker').addEventListener('click', () => {
    state.pendingJokerBagIndex = null;
    $('modal-joker').classList.add('hidden');
  });

  $('tab-lb-today').addEventListener('click', () => {
    state.lbTab = 'today';
    renderLeaderboardTable();
  });
  $('tab-lb-alltime').addEventListener('click', () => {
    state.lbTab = 'alltime';
    renderLeaderboardTable();
  });

  // 籌碼與下注
  document.querySelectorAll('#panel-betting .chip[data-chip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const table = state.runData?.table;
      if (!table) return;
      const add = Number(btn.dataset.chip);
      if (state.pendingBet + add <= table.bankroll) {
        state.pendingBet += add;
        renderTable();
      }
    });
  });

  $('btn-all-in').addEventListener('click', () => {
    const table = state.runData?.table;
    if (!table) return;
    state.pendingBet = table.bankroll;
    renderTable();
  });

  $('btn-clear-bet').addEventListener('click', () => {
    state.pendingBet = 0;
    renderTable();
  });

  $('btn-min-bet').addEventListener('click', () => {
    const table = state.runData?.table;
    if (!table) return;
    if (table.bankroll >= table.minBet) {
      state.pendingBet = table.minBet;
      renderTable();
    }
  });

  $('btn-rebet').addEventListener('click', () => {
    const table = state.runData?.table;
    if (!table || !table.lastBet) return;
    if (table.lastBet >= table.minBet && table.bankroll >= table.lastBet) {
      state.pendingBet = table.lastBet;
      renderTable();
    }
  });

  $('btn-deal').addEventListener('click', () => handleDeal());
  $('btn-ace-continue').addEventListener('click', () => handleAction('continue_ace_check'));
  $('btn-hit').addEventListener('click', () => handleAction('hit'));
  $('btn-stand').addEventListener('click', () => handleAction('stand'));
  $('btn-double').addEventListener('click', () => handleAction('double'));
  $('btn-split').addEventListener('click', () => handleAction('split'));
  $('btn-next-same').addEventListener('click', handleSameBetNext);
  $('btn-next-change').addEventListener('click', handleChangeBet);
  $('btn-busted-restart').addEventListener('click', handleStartRun);
  $('btn-busted-leaderboard').addEventListener('click', openLeaderboardModal);
  $('btn-busted-summary').addEventListener('click', () => {
    state.showingBustedTable = false;
    renderScreen();
  });

  $('btn-finish-milestone').addEventListener('click', () => handleMilestoneAction('finish'));

  // 建立鬼牌點數按鈕（A, 2~10）
  const jokerGrid = $('joker-rank-grid');
  JOKER_RANKS.forEach((rank) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'joker-rank-btn';
    btn.textContent = rank;
    btn.addEventListener('click', () => {
      const bagIdx = state.pendingJokerBagIndex;
      state.pendingJokerBagIndex = null;
      $('modal-joker').classList.add('hidden');
      if (bagIdx !== null) {
        handleUseSkillCard(bagIdx, rank);
      }
    });
    jokerGrid.appendChild(btn);
  });

  // 鍵盤快捷鍵
  document.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    const anyModalOpen =
      !$('modal-joker').classList.contains('hidden') ||
      !$('modal-leaderboard').classList.contains('hidden') ||
      !$('modal-history').classList.contains('hidden') ||
      !$('modal-card-guide').classList.contains('hidden');
    if (anyModalOpen || state.busy || state.isAnimating) return;

    const table = state.runData?.table;
    if (!table) return;

    const key = e.key.toLowerCase();
    const isBettingView = table.phase === 'betting' || (table.phase === 'settled' && state.editingBet);
    if (key === 'enter' && isBettingView) {
      if (!$('btn-deal').disabled) handleDeal();
    } else if (key === 'enter' && table.phase === 'ace_check') {
      if (!$('btn-ace-continue').disabled) handleAction('continue_ace_check');
    } else if (key === 'enter' && table.phase === 'settled' && !state.editingBet) {
      if (!$('btn-next-same').disabled) handleSameBetNext();
    } else if (table.phase === 'player') {
      if (key === 'h' && !$('btn-hit').disabled) handleAction('hit');
      else if (key === 's' && !$('btn-stand').disabled) handleAction('stand');
      else if (key === 'd' && !$('btn-double').disabled) handleAction('double');
      else if (key === 'p' && !$('btn-split').disabled) handleAction('split');
    }
  });
}

bindEvents();
initAuthAndBoot();
