// js/app.js
// 主程式：UI 渲染、事件處理、GTO 策略表高亮、戰績統計與鍵盤快捷鍵

import { BlackjackGame, TOTAL_CARDS, suitSymbol } from './game.js';
import {
  ACTION_META,
  DEALER_COLS,
  HARD_TABLE,
  PAIR_TABLE,
  SOFT_TABLE,
  evaluateHandTotal,
} from './gto.js';
import {
  formatMoney,
  loadState,
  resetStatsInState,
  saveState,
} from './storage.js';

// 初始化狀態與遊戲引擎
const persisted = loadState();
const game = new BlackjackGame(persisted.bankroll);
game.lastBet = persisted.lastBet || 0;

let roundRecorded = false;
let lastFeedback = null; // { ok: boolean, text: string }
let isAnimating = false;
const seenCards = new WeakSet();
let holeWasRevealed = false;
// 動畫進行中用於控制逐張顯示與遮蔽結算標籤
let animState = null; // { dealerCount, playerCount, forceHideHole, hideOutcomes, isInitialDeal }

const DEAL_STEP_MS = 580;
const FLIP_STEP_MS = 600;
const SETTLE_DELAY_MS = 400;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// DOM 元素參考
const el = {
  kpiBankroll: document.getElementById('kpi-bankroll'),
  kpiWinrate: document.getElementById('kpi-winrate'),
  kpiWlp: document.getElementById('kpi-wlp'),
  kpiNet: document.getElementById('kpi-net'),
  kpiGtoAcc: document.getElementById('kpi-gto-acc'),
  kpiGtoCount: document.getElementById('kpi-gto-count'),
  kpiShoe: document.getElementById('kpi-shoe'),
  shoeBarFill: document.getElementById('shoe-bar-fill'),

  dealerScore: document.getElementById('dealer-score'),
  dealerCards: document.getElementById('dealer-cards'),
  statusMessage: document.getElementById('status-message'),
  gtoHintPill: document.getElementById('gto-hint-pill'),
  gtoHintText: document.getElementById('gto-hint-text'),
  btnPeekGtoCell: document.getElementById('btn-peek-gto-cell'),
  gtoFeedback: document.getElementById('gto-feedback'),

  currentBetBadge: document.getElementById('current-bet-badge'),
  playerHands: document.getElementById('player-hands'),

  panelBetting: document.getElementById('panel-betting'),
  panelInsurance: document.getElementById('panel-insurance'),
  panelPlayer: document.getElementById('panel-player'),
  panelSettled: document.getElementById('panel-settled'),

  chipButtons: Array.from(document.querySelectorAll('.chip')),
  btnClearBet: document.getElementById('btn-clear-bet'),
  btnRebet: document.getElementById('btn-rebet'),
  btnDeal: document.getElementById('btn-deal'),
  btnRebuyBet: document.getElementById('btn-rebuy-bet'),

  btnInsYes: document.getElementById('btn-ins-yes'),
  btnInsNo: document.getElementById('btn-ins-no'),

  btnHit: document.getElementById('btn-hit'),
  btnStand: document.getElementById('btn-stand'),
  btnDouble: document.getElementById('btn-double'),
  btnSplit: document.getElementById('btn-split'),

  btnNextSame: document.getElementById('btn-next-same'),
  btnNextChange: document.getElementById('btn-next-change'),
  btnRebuySettled: document.getElementById('btn-rebuy-settled'),

  toggleGtoHint: document.getElementById('toggle-gto-hint'),
  toggleGtoAlert: document.getElementById('toggle-gto-alert'),

  btnOpenGto: document.getElementById('btn-open-gto'),
  btnCloseGto: document.getElementById('btn-close-gto'),
  modalGto: document.getElementById('modal-gto'),
  gtoTablesContainer: document.getElementById('gto-tables-container'),

  btnOpenStats: document.getElementById('btn-open-stats'),
  btnCloseStats: document.getElementById('btn-close-stats'),
  modalStats: document.getElementById('modal-stats'),
  btnResetStats: document.getElementById('btn-reset-stats'),
  stHands: document.getElementById('st-hands'),
  stWinrate: document.getElementById('st-winrate'),
  stWlp: document.getElementById('st-wlp'),
  stBj: document.getElementById('st-bj'),
  stNet: document.getElementById('st-net'),
  stGto: document.getElementById('st-gto'),
  historyTbody: document.getElementById('history-tbody'),
};

// 同步設定開關
el.toggleGtoHint.checked = persisted.settings.showGtoHint;
el.toggleGtoAlert.checked = persisted.settings.showGtoAlert;

function syncPersist() {
  persisted.bankroll = game.bankroll;
  persisted.lastBet = game.lastBet;
  saveState(persisted);
}

// 評估玩家決策是否符合 GTO
function evaluateGtoDecision(chosenAction) {
  const gto = game.getCurrentGto();
  if (!gto) return;

  const isCorrect = chosenAction === gto.effectiveAction;
  persisted.stats.gtoTotal += 1;
  if (isCorrect) {
    persisted.stats.gtoCorrect += 1;
    lastFeedback = {
      ok: true,
      text: `✓ GTO 正確（${gto.effectiveLabel}）`,
    };
  } else {
    lastFeedback = {
      ok: false,
      text: `✗ 偏離 GTO — 最佳解：${gto.effectiveLabel}`,
    };
  }
  syncPersist();
}

// 記錄結算後的戰績與歷史牌局
function recordSettledRoundIfNeeded() {
  if (game.phase !== 'settled' || roundRecorded || !game.roundSummary) return;
  if (animState && animState.hideOutcomes) return;
  roundRecorded = true;

  const summary = game.roundSummary;
  const s = persisted.stats;

  // 加入保險損益
  s.netProfit = Math.round((s.netProfit + summary.insuranceNet) * 100) / 100;

  for (const h of summary.hands) {
    s.hands += 1;
    s.netProfit = Math.round((s.netProfit + h.net) * 100) / 100;
    if (h.outcome === 'blackjack') {
      s.wins += 1;
      s.blackjacks += 1;
    } else if (h.outcome === 'win') {
      s.wins += 1;
    } else if (h.outcome === 'push') {
      s.pushes += 1;
    } else {
      s.losses += 1;
    }

    persisted.history.unshift({
      cards: h.cards.join(' '),
      total: h.total,
      dealer: `${summary.dealerCards.join(' ')} (${summary.dealerTotal})`,
      bet: h.bet,
      outcome: h.outcome,
      net: h.net,
    });
  }

  syncPersist();
}

// 建構撲克牌 DOM（僅首次出現的牌套用飛入動畫，翻開底牌套用 3D 翻轉動畫）
function createCardEl(card, hidden = false, flip = false) {
  const isNew = !seenCards.has(card);
  if (isNew) seenCards.add(card);

  const div = document.createElement('div');
  if (hidden) {
    div.className = `playing-card card-back${isNew ? ' card-enter' : ''}`;
    div.setAttribute('aria-label', '蓋牌');
    return div;
  }
  const isRed = card.suit === 'hearts' || card.suit === 'diamonds';
  const sym = suitSymbol(card.suit);
  const animCls = flip ? ' card-flip' : isNew ? ' card-enter' : '';
  div.className = `playing-card${isRed ? ' red' : ''}${animCls}`;
  div.innerHTML = `
    <div class="card-corner">
      <span class="card-rank">${card.rank}</span>
      <span class="card-suit-sm">${sym}</span>
    </div>
    <div class="card-center">${sym}</div>
  `;
  return div;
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

// 渲染完整 GTO 策略表（並標記目前手牌位置）
function renderGtoTables() {
  const gto = game.getCurrentGto();
  const activeKey = gto && !gto.isInsurance ? gto.rowKey : null;
  const activeCol = gto && !gto.isInsurance ? gto.colIdx : -1;

  const sections = [
    { title: '硬牌（Hard Totals）', rows: HARD_TABLE },
    { title: '軟牌（Soft Totals）', rows: SOFT_TABLE },
    { title: '對子（Pairs — 支援 DAS & RSA）', rows: PAIR_TABLE },
  ];

  el.gtoTablesContainer.innerHTML = sections
    .map((sec) => {
      const thead = `
        <thead>
          <tr>
            <th>玩家 \\ 莊家</th>
            ${DEALER_COLS.map((c) => `<th>${c}</th>`).join('')}
          </tr>
        </thead>
      `;
      const tbody = sec.rows
        .map((r) => {
          const cells = r.row
            .map((code, idx) => {
              const meta = ACTION_META[code];
              const isActive = r.key === activeKey && idx === activeCol;
              return `<td class="${meta.cls}${isActive ? ' gto-cell-active' : ''}">${meta.short}</td>`;
            })
            .join('');
          return `<tr><td class="row-label">${r.label}</td>${cells}</tr>`;
        })
        .join('');
      return `
        <div class="gto-section">
          <h3>${sec.title}</h3>
          <div class="gto-table-scroll">
            <table class="gto-table">${thead}<tbody>${tbody}</tbody></table>
          </div>
        </div>
      `;
    })
    .join('');
}

// 渲染勝率與歷史紀錄 Modal
function renderStatsModal() {
  const s = persisted.stats;
  const decided = s.wins + s.losses;
  const winrate = decided > 0 ? `${((s.wins / decided) * 100).toFixed(1)}%` : '0.0%';
  const gtoAcc = s.gtoTotal > 0
    ? `${((s.gtoCorrect / s.gtoTotal) * 100).toFixed(1)}% (${s.gtoCorrect}/${s.gtoTotal})`
    : '—';

  el.stHands.textContent = String(s.hands);
  el.stWinrate.textContent = winrate;
  el.stWlp.textContent = `${s.wins} / ${s.losses} / ${s.pushes}`;
  el.stBj.textContent = String(s.blackjacks);
  el.stNet.textContent = (s.netProfit > 0 ? '+' : '') + formatMoney(s.netProfit);
  el.stNet.className = `stat-num ${s.netProfit > 0 ? 'val-pos' : s.netProfit < 0 ? 'val-neg' : ''}`;
  el.stGto.textContent = gtoAcc;

  if (persisted.history.length === 0) {
    el.historyTbody.innerHTML = '<tr><td colspan="5" class="empty-row">尚無牌局紀錄</td></tr>';
    return;
  }

  el.historyTbody.innerHTML = persisted.history
    .map((item) => {
      const netStr = (item.net > 0 ? '+' : '') + formatMoney(item.net);
      const netCls = item.net > 0 ? 'val-pos' : item.net < 0 ? 'val-neg' : '';
      return `
        <tr>
          <td>${item.cards} (${item.total})</td>
          <td>${item.dealer}</td>
          <td>${formatMoney(item.bet)}</td>
          <td><span class="outcome-pill outcome-${item.outcome}">${item.outcome.toUpperCase()}</span></td>
          <td class="${netCls}">${netStr}</td>
        </tr>
      `;
    })
    .join('');
}

// 主渲染函式
function render() {
  recordSettledRoundIfNeeded();

  // 1. KPI 列
  const s = persisted.stats;
  const decided = s.wins + s.losses;
  const winrate = decided > 0 ? `${((s.wins / decided) * 100).toFixed(1)}%` : '0.0%';

  let displayBankroll = game.bankroll;
  if (animState && animState.hideOutcomes && game.phase === 'settled') {
    const pendingPayout =
      game.hands.reduce((acc, h) => acc + (h.payout || 0), 0) +
      (game.insuranceResult === 'won' ? game.insuranceBet * 3 : 0);
    displayBankroll = Math.round((game.bankroll - pendingPayout) * 100) / 100;
  }
  el.kpiBankroll.textContent = formatMoney(displayBankroll);
  el.kpiWinrate.textContent = winrate;
  el.kpiWlp.textContent = `${s.wins} 勝 · ${s.losses} 敗 · ${s.pushes} 平`;

  el.kpiNet.textContent = (s.netProfit > 0 ? '+' : '') + formatMoney(s.netProfit);
  el.kpiNet.className = `kpi-value ${s.netProfit > 0 ? 'val-pos' : s.netProfit < 0 ? 'val-neg' : ''}`;

  el.kpiGtoAcc.textContent = s.gtoTotal > 0 ? `${((s.gtoCorrect / s.gtoTotal) * 100).toFixed(1)}%` : '—';
  el.kpiGtoCount.textContent = `${s.gtoCorrect} / ${s.gtoTotal} 決策`;

  let hiddenCardCount = 0;
  if (animState) {
    hiddenCardCount += Math.max(0, game.dealerCards.length - animState.dealerCount);
    if (animState.playerCount != null && game.hands[0]) {
      hiddenCardCount += Math.max(0, game.hands[0].cards.length - animState.playerCount);
    }
  }
  const displayRemaining = Math.min(TOTAL_CARDS, game.remainingCards + hiddenCardCount);
  el.kpiShoe.textContent = `${displayRemaining} / ${TOTAL_CARDS}`;
  el.shoeBarFill.style.width = `${Math.max(0, (displayRemaining / TOTAL_CARDS) * 100)}%`;

  // 2. 莊家區
  el.dealerCards.innerHTML = '';
  const dealerCardsToShow = animState
    ? game.dealerCards.slice(0, animState.dealerCount)
    : game.dealerCards;
  const dealerRevealed =
    game.dealerHoleRevealed && !(animState && animState.forceHideHole);
  const triggerHoleFlip =
    dealerRevealed && !holeWasRevealed && dealerCardsToShow.length >= 2;
  if (triggerHoleFlip) holeWasRevealed = true;

  if (dealerCardsToShow.length === 0) {
    el.dealerCards.innerHTML = '<div class="card-placeholder">等待發牌</div>';
    el.dealerScore.classList.add('hidden');
  } else {
    dealerCardsToShow.forEach((card, idx) => {
      const hidden = idx === 1 && !dealerRevealed;
      const flip = idx === 1 && triggerHoleFlip;
      el.dealerCards.appendChild(createCardEl(card, hidden, flip));
    });
    const visibleCards = dealerRevealed ? dealerCardsToShow : [dealerCardsToShow[0]];
    const dEval = evaluateHandTotal(visibleCards);
    el.dealerScore.textContent = dealerRevealed
      ? (dEval.isSoft && dEval.total < 21 ? `軟 ${dEval.total}` : String(dEval.total))
      : `${dEval.total} + ?`;
    el.dealerScore.classList.remove('hidden');
  }

  // 3. 中央狀態與 GTO 建議 / 回饋
  const shufflePrefix = game.shuffledThisRound ? '【已重新洗牌】' : '';
  let statusText = shufflePrefix + game.statusMessage;
  if (animState && animState.hideOutcomes) {
    if (animState.isInitialDeal || animState.forceHideHole) {
      statusText = `${shufflePrefix}發牌中...`;
    } else if (animState.dealerCount > 2) {
      statusText = '莊家補牌中...';
    } else {
      statusText = '莊家開牌中...';
    }
  }
  el.statusMessage.textContent = statusText;

  const gto = game.getCurrentGto();
  if (gto && persisted.settings.showGtoHint && !isAnimating) {
    el.gtoHintText.textContent = gto.effectiveLabel;
    el.btnPeekGtoCell.classList.toggle('hidden', Boolean(gto.isInsurance));
    el.gtoHintPill.classList.remove('hidden');
  } else {
    el.gtoHintPill.classList.add('hidden');
  }

  if (lastFeedback && persisted.settings.showGtoAlert) {
    el.gtoFeedback.textContent = lastFeedback.text;
    el.gtoFeedback.className = `gto-feedback ${lastFeedback.ok ? 'fb-ok' : 'fb-warn'}`;
  } else {
    el.gtoFeedback.classList.add('hidden');
  }

  // 4. 玩家手牌區
  el.playerHands.innerHTML = '';
  if (game.phase === 'betting') {
    el.currentBetBadge.textContent = `目前下注 ${formatMoney(game.currentBet)}`;
    el.currentBetBadge.classList.toggle('hidden', game.currentBet <= 0);
    el.playerHands.innerHTML = `<div class="card-placeholder">${
      game.currentBet > 0 ? `已下注 ${formatMoney(game.currentBet)}，點擊「發牌」開始` : '選擇下方籌碼開始'
    }</div>`;
  } else {
    el.currentBetBadge.classList.add('hidden');
    game.hands.forEach((hand, idx) => {
      const cardsToShow =
        animState && animState.playerCount != null && idx === 0
          ? hand.cards.slice(0, animState.playerCount)
          : hand.cards;

      const box = document.createElement('div');
      const isActive = !isAnimating && game.phase === 'player' && idx === game.activeHandIndex;
      box.className = `player-hand-box${isActive ? ' active-hand' : ''}`;

      const cardsRow = document.createElement('div');
      cardsRow.className = 'cards-row';
      cardsToShow.forEach((c) => cardsRow.appendChild(createCardEl(c, false, false)));

      const hEval = cardsToShow.length > 0 ? evaluateHandTotal(cardsToShow) : { total: 0, isSoft: false };
      const scoreText = hEval.isSoft && hEval.total < 21
        ? `軟 ${hEval.total}`
        : String(hEval.total);

      const meta = document.createElement('div');
      meta.className = 'hand-meta';
      meta.innerHTML = `
        <span class="score-badge">${scoreText}</span>
        <span class="hand-bet">${formatMoney(hand.bet)}${hand.isDoubled ? ' (2x)' : ''}</span>
      `;

      box.appendChild(cardsRow);
      box.appendChild(meta);

      if (hand.outcome && !(animState && animState.hideOutcomes)) {
        const pill = document.createElement('span');
        pill.className = `outcome-pill outcome-${hand.outcome}`;
        pill.textContent = outcomeLabel(hand.outcome, hand.net);
        box.appendChild(pill);
      }

      el.playerHands.appendChild(box);
    });
  }

  // 5. 底部控制面板切換
  el.panelBetting.classList.toggle('hidden', game.phase !== 'betting');
  el.panelInsurance.classList.toggle('hidden', game.phase !== 'insurance' || isAnimating);
  el.panelPlayer.classList.toggle('hidden', game.phase !== 'player' || (animState && animState.isInitialDeal));
  el.panelSettled.classList.toggle('hidden', game.phase !== 'settled' || (animState && animState.hideOutcomes));

  if (game.phase === 'betting') {
    el.chipButtons.forEach((btn) => {
      const val = Number(btn.dataset.chip);
      btn.disabled = isAnimating || game.bankroll < val;
    });
    el.btnClearBet.disabled = isAnimating || game.currentBet <= 0;
    el.btnRebet.disabled = isAnimating || game.lastBet <= 0 || (game.bankroll + game.currentBet) < game.lastBet;
    el.btnDeal.disabled = isAnimating || game.currentBet <= 0;
    const isBroke = game.bankroll < 5 && game.currentBet === 0;
    el.btnRebuyBet.classList.toggle('hidden', !isBroke);
  } else if (game.phase === 'insurance') {
    const insCost = Math.round((game.hands[0].bet / 2) * 100) / 100;
    el.btnInsYes.textContent = `買保險 (${formatMoney(insCost)})`;
    el.btnInsYes.disabled = isAnimating;
    el.btnInsNo.disabled = isAnimating;
  } else if (game.phase === 'player') {
    const acts = game.getAvailableActions();
    el.btnHit.disabled = isAnimating || !acts.canHit;
    el.btnStand.disabled = isAnimating || !acts.canStand;
    el.btnDouble.disabled = isAnimating || !acts.canDouble;
    el.btnSplit.disabled = isAnimating || !acts.canSplit;
  } else if (game.phase === 'settled') {
    const canSameBet = game.lastBet > 0 && game.bankroll >= game.lastBet;
    el.btnNextSame.disabled = isAnimating || !canSameBet;
    el.btnNextChange.disabled = isAnimating;
    el.btnNextSame.innerHTML = canSameBet
      ? `同額再來一局 (${formatMoney(game.lastBet)}) <kbd>Enter</kbd>`
      : '籌碼不足同額續玩';
    el.btnRebuySettled.classList.toggle('hidden', game.bankroll >= 5);
  }

  // 若 GTO Modal 開啟中則同步刷新高亮
  if (!el.modalGto.classList.contains('hidden')) {
    renderGtoTables();
  }
}

// 莊家開底牌與逐張補牌動畫（120ms 節奏）
async function animateDealerSequence() {
  isAnimating = true;
  animState = {
    dealerCount: Math.min(2, game.dealerCards.length),
    playerCount: null,
    forceHideHole: false,
    hideOutcomes: true,
    isInitialDeal: false,
  };
  render();
  await sleep(FLIP_STEP_MS);

  for (let count = 3; count <= game.dealerCards.length; count++) {
    animState.dealerCount = count;
    render();
    await sleep(DEAL_STEP_MS);
  }

  await sleep(SETTLE_DELAY_MS);
  animState = null;
  isAnimating = false;
  syncPersist();
  render();
}

// 動作函式
async function handleDeal() {
  if (isAnimating || game.phase !== 'betting' || game.currentBet <= 0) return;
  roundRecorded = false;
  lastFeedback = null;
  holeWasRevealed = false;

  game.deal();
  isAnimating = true;

  // 依序由牌靴飛入：玩家1 → 莊家1 → 玩家2 → 莊家2
  const steps = [
    { playerCount: 1, dealerCount: 0 },
    { playerCount: 1, dealerCount: 1 },
    { playerCount: 2, dealerCount: 1 },
    { playerCount: 2, dealerCount: 2 },
  ];
  for (const st of steps) {
    animState = {
      ...st,
      forceHideHole: true,
      hideOutcomes: true,
      isInitialDeal: true,
    };
    render();
    await sleep(DEAL_STEP_MS);
  }

  // 若開局即為 Blackjack 結算，接著播放底牌 3D 翻開
  if (game.dealerHoleRevealed) {
    animState = {
      dealerCount: 2,
      playerCount: 2,
      forceHideHole: false,
      hideOutcomes: true,
      isInitialDeal: false,
    };
    render();
    await sleep(FLIP_STEP_MS + SETTLE_DELAY_MS);
  }

  animState = null;
  isAnimating = false;
  syncPersist();
  render();
}

function handleSameBetNext() {
  if (isAnimating || game.phase !== 'settled') return;
  if (game.lastBet <= 0 || game.bankroll < game.lastBet) return;
  game.startNewBettingRound();
  game.addChip(game.lastBet);
  handleDeal();
}

async function handleAction(action) {
  if (isAnimating || game.phase !== 'player') return;
  const acts = game.getAvailableActions();
  if (action === 'hit' && !acts.canHit) return;
  if (action === 'stand' && !acts.canStand) return;
  if (action === 'double' && !acts.canDouble) return;
  if (action === 'split' && !acts.canSplit) return;

  evaluateGtoDecision(action);
  const wasRevealedBefore = game.dealerHoleRevealed;

  if (action === 'hit') game.hit();
  else if (action === 'stand') game.stand();
  else if (action === 'double') game.doubleDown();
  else if (action === 'split') game.split();

  // 若觸發莊家回合（底牌揭曉／補牌），逐張播放莊家動畫
  if (!wasRevealedBefore && game.dealerHoleRevealed) {
    // 若玩家剛要牌／賭倍／分牌，先讓玩家新牌飛入再翻莊家底牌
    if (action === 'hit' || action === 'double' || action === 'split') {
      isAnimating = true;
      animState = {
        dealerCount: 2,
        playerCount: null,
        forceHideHole: true,
        hideOutcomes: true,
        isInitialDeal: false,
      };
      render();
      await sleep(DEAL_STEP_MS);
    }
    await animateDealerSequence();
    return;
  }

  syncPersist();
  render();
}

async function handleInsurance(take) {
  if (isAnimating || game.phase !== 'insurance') return;
  evaluateGtoDecision(take ? 'buy_insurance' : 'no_insurance');
  const wasRevealedBefore = game.dealerHoleRevealed;
  game.resolveInsurance(take);

  if (!wasRevealedBefore && game.dealerHoleRevealed) {
    await animateDealerSequence();
    return;
  }

  syncPersist();
  render();
}

function openGtoModal(scrollToActive = false) {
  renderGtoTables();
  el.modalGto.classList.remove('hidden');
  if (scrollToActive) {
    const activeCell = el.gtoTablesContainer.querySelector('.gto-cell-active');
    if (activeCell) {
      activeCell.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }
}

// 事件綁定
el.chipButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const val = Number(btn.dataset.chip);
    if (game.addChip(val)) {
      syncPersist();
      render();
    }
  });
});

el.btnClearBet.addEventListener('click', () => {
  if (game.clearBet()) {
    syncPersist();
    render();
  }
});

el.btnRebet.addEventListener('click', () => {
  if (game.rebet()) {
    syncPersist();
    render();
  }
});

el.btnDeal.addEventListener('click', handleDeal);

el.btnRebuyBet.addEventListener('click', () => {
  game.rebuy(1000);
  syncPersist();
  render();
});

el.btnRebuySettled.addEventListener('click', () => {
  game.rebuy(1000);
  syncPersist();
  render();
});

el.btnInsYes.addEventListener('click', () => handleInsurance(true));
el.btnInsNo.addEventListener('click', () => handleInsurance(false));

el.btnHit.addEventListener('click', () => handleAction('hit'));
el.btnStand.addEventListener('click', () => handleAction('stand'));
el.btnDouble.addEventListener('click', () => handleAction('double'));
el.btnSplit.addEventListener('click', () => handleAction('split'));

el.btnNextSame.addEventListener('click', handleSameBetNext);
el.btnNextChange.addEventListener('click', () => {
  if (isAnimating) return;
  lastFeedback = null;
  holeWasRevealed = false;
  game.startNewBettingRound();
  render();
});

// GTO 開關
el.toggleGtoHint.addEventListener('change', (e) => {
  persisted.settings.showGtoHint = e.target.checked;
  saveState(persisted);
  render();
});

el.toggleGtoAlert.addEventListener('change', (e) => {
  persisted.settings.showGtoAlert = e.target.checked;
  saveState(persisted);
  render();
});

// Modals
el.btnOpenGto.addEventListener('click', () => openGtoModal(true));
el.btnPeekGtoCell.addEventListener('click', () => openGtoModal(true));
el.btnCloseGto.addEventListener('click', () => el.modalGto.classList.add('hidden'));
el.modalGto.addEventListener('click', (e) => {
  if (e.target === el.modalGto) el.modalGto.classList.add('hidden');
});

el.btnOpenStats.addEventListener('click', () => {
  renderStatsModal();
  el.modalStats.classList.remove('hidden');
});
el.btnCloseStats.addEventListener('click', () => el.modalStats.classList.add('hidden'));
el.modalStats.addEventListener('click', (e) => {
  if (e.target === el.modalStats) el.modalStats.classList.add('hidden');
});

el.btnResetStats.addEventListener('click', () => {
  if (window.confirm('確定要清除所有勝率統計、GTO 正確率與牌局紀錄嗎？（籌碼餘額將保留）')) {
    resetStatsInState(persisted);
    lastFeedback = null;
    renderStatsModal();
    render();
  }
});

// 鍵盤快捷鍵
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    el.modalGto.classList.add('hidden');
    el.modalStats.classList.add('hidden');
    return;
  }

  // Modal 開啟或動畫進行中不觸發遊戲操作熱鍵
  const modalOpen =
    !el.modalGto.classList.contains('hidden') ||
    !el.modalStats.classList.contains('hidden');
  if (modalOpen || isAnimating) return;

  const key = e.key.toLowerCase();
  if (key === 'enter') {
    if (game.phase === 'betting' && game.currentBet > 0) {
      e.preventDefault();
      handleDeal();
    } else if (game.phase === 'settled') {
      e.preventDefault();
      handleSameBetNext();
    }
  } else if (game.phase === 'player') {
    if (key === 'h') handleAction('hit');
    else if (key === 's') handleAction('stand');
    else if (key === 'd') handleAction('double');
    else if (key === 'p') handleAction('split');
  }
});

// 初次渲染
render();
