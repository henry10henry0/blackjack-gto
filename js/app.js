// js/app.js
// 主程式：UI 渲染、事件處理、GTO 策略表高亮、戰績統計與鍵盤快捷鍵

import { BlackjackGame, TOTAL_CARDS, suitSymbol } from './game.js';
import {
  BASE_PLAYER_EDGE_PCT,
  EDGE_PER_TRUE_COUNT_PCT,
  analyzeHandOdds,
  analyzeInsuranceOdds,
  computeShoeCountState,
} from './counting.js';
import {
  ACTION_META,
  DEALER_COLS,
  HARD_TABLE,
  PAIR_TABLE,
  SOFT_TABLE,
  evaluateHandTotal,
  getGtoRecommendation,
} from './gto.js';
import {
  DEFAULT_BANKROLL,
  formatMoney,
  loadState,
  resetAllInState,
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
let algoTab = 'count'; // 'count' | 'hand'
let algoHandIndex = 0;
let latestCountState = null;
let latestHandAnalyses = [];
let latestInsuranceAnalysis = null;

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
  kpiCardCount: document.getElementById('kpi-card-count'),
  kpiCount: document.getElementById('kpi-count'),
  kpiCountSub: document.getElementById('kpi-count-sub'),

  dealerScore: document.getElementById('dealer-score'),
  dealerCards: document.getElementById('dealer-cards'),
  statusMessage: document.getElementById('status-message'),
  gtoHintPill: document.getElementById('gto-hint-pill'),
  gtoHintText: document.getElementById('gto-hint-text'),
  btnPeekGtoCell: document.getElementById('btn-peek-gto-cell'),
  gtoFeedback: document.getElementById('gto-feedback'),

  currentBetBadge: document.getElementById('current-bet-badge'),
  playerStackBadge: document.getElementById('player-stack-badge'),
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
  btnOpenTopup: document.getElementById('btn-open-topup'),
  btnResetPractice: document.getElementById('btn-reset-practice'),
  modalTopup: document.getElementById('modal-topup'),
  btnCloseTopup: document.getElementById('btn-close-topup'),
  inputTopupAmount: document.getElementById('input-topup-amount'),
  btnConfirmTopup: document.getElementById('btn-confirm-topup'),
  topupError: document.getElementById('topup-error'),

  toggleGtoHint: document.getElementById('toggle-gto-hint'),
  toggleGtoAlert: document.getElementById('toggle-gto-alert'),
  toggleShowCount: document.getElementById('toggle-show-count'),
  toggleShowOdds: document.getElementById('toggle-show-odds'),

  btnOpenCount: document.getElementById('btn-open-count'),
  btnOpenOdds: document.getElementById('btn-open-odds'),
  btnCloseAlgo: document.getElementById('btn-close-algo'),
  modalAlgo: document.getElementById('modal-algo'),
  tabAlgoCount: document.getElementById('tab-algo-count'),
  tabAlgoHand: document.getElementById('tab-algo-hand'),
  algoPanelCount: document.getElementById('algo-panel-count'),
  algoPanelHand: document.getElementById('algo-panel-hand'),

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
  stIns: document.getElementById('st-ins'),
  historyTbody: document.getElementById('history-tbody'),
};

// 同步設定開關
el.toggleGtoHint.checked = persisted.settings.showGtoHint;
el.toggleGtoAlert.checked = persisted.settings.showGtoAlert;
el.toggleShowCount.checked = persisted.settings.showCount !== false;
el.toggleShowOdds.checked = persisted.settings.showOdds !== false;

function fmtSigned(num, digits = 1) {
  const fixed = Math.abs(num).toFixed(digits);
  if (Math.abs(num) < 1e-9) return digits === 0 ? '0' : `+0.${'0'.repeat(digits)}`;
  return `${num > 0 ? '+' : '-'}${fixed}`;
}

function fmtPct(prob, digits = 1) {
  return `${(prob * 100).toFixed(digits)}%`;
}

function fmtEvPct(ev) {
  const pct = ev * 100;
  const sign = pct > 0.005 ? '+' : pct < -0.005 ? '-' : '';
  return `${sign}${Math.abs(pct).toFixed(1)}%`;
}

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

  // 加入保險損益與保險紀錄
  s.netProfit = Math.round((s.netProfit + summary.insuranceNet) * 100) / 100;
  if (summary.insuranceBet > 0) {
    s.insuranceBought += 1;
    if (summary.insuranceResult === 'won') s.insuranceWon += 1;
    s.insuranceNet = Math.round((s.insuranceNet + summary.insuranceNet) * 100) / 100;
    persisted.history.unshift({
      isInsurance: true,
      cards: '🛡 保險 (2:1)',
      total: null,
      dealer: `${summary.dealerCards.join(' ')} (${summary.dealerTotal})`,
      bet: summary.insuranceBet,
      outcome: summary.insuranceResult === 'won' ? 'win' : 'lose',
      outcomeText: summary.insuranceResult === 'won' ? '保險中' : '保險未中',
      net: summary.insuranceNet,
    });
  }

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
  const insBought = s.insuranceBought || 0;
  const insWon = s.insuranceWon || 0;
  const insNet = s.insuranceNet || 0;
  const insNetStr = (insNet > 0 ? '+' : '') + formatMoney(insNet);
  el.stIns.textContent = `${insWon} / ${insBought} (${insNetStr})`;
  el.stIns.className = `stat-num ${insNet > 0 ? 'val-pos' : insNet < 0 ? 'val-neg' : ''}`;

  if (persisted.history.length === 0) {
    el.historyTbody.innerHTML = '<tr><td colspan="5" class="empty-row">尚無牌局紀錄</td></tr>';
    return;
  }

  el.historyTbody.innerHTML = persisted.history
    .map((item) => {
      const netStr = (item.net > 0 ? '+' : '') + formatMoney(item.net);
      const netCls = item.net > 0 ? 'val-pos' : item.net < 0 ? 'val-neg' : '';
      const handCol = item.isInsurance || item.total == null
        ? item.cards
        : `${item.cards} (${item.total})`;
      const badgeText = item.outcomeText || item.outcome.toUpperCase();
      return `
        <tr>
          <td>${handCol}</td>
          <td>${item.dealer}</td>
          <td>${formatMoney(item.bet)}</td>
          <td><span class="outcome-pill outcome-${item.outcome}">${badgeText}</span></td>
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

  // Hi-Lo 即時算牌（嚴格依已公開可見牌計算）
  latestCountState = computeShoeCountState(game, animState);
  const showCount = persisted.settings.showCount !== false;
  const showOdds = persisted.settings.showOdds !== false;
  if (showCount) {
    const rcStr = latestCountState.runningCount > 0
      ? `+${latestCountState.runningCount}`
      : String(latestCountState.runningCount);
    const tcStr = fmtSigned(latestCountState.trueCount, 1);
    el.kpiCount.textContent = `${rcStr} / ${tcStr}`;
    el.kpiCount.className = `kpi-value ${
      latestCountState.trueCount >= 1
        ? 'val-pos'
        : latestCountState.trueCount <= -1
          ? 'val-neg'
          : ''
    }`;
    const edgeStr = fmtSigned(latestCountState.playerEdgePct, 2);
    el.kpiCountSub.textContent = `優勢 ${edgeStr}% · 建議 ${latestCountState.betUnits}x`;
  } else {
    el.kpiCount.textContent = '已隱藏';
    el.kpiCount.className = 'kpi-value';
    el.kpiCountSub.textContent = '心算練習中（底部開關可顯示）';
  }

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
  latestHandAnalyses = [];
  latestInsuranceAnalysis = null;
  const canAnalyzeLive =
    !isAnimating &&
    (game.phase === 'player' || game.phase === 'insurance') &&
    game.dealerCards.length > 0;

  if (canAnalyzeLive && game.phase === 'insurance') {
    latestInsuranceAnalysis = analyzeInsuranceOdds(
      latestCountState.unseenCounts10,
      latestCountState.trueCount
    );
  }

  if (el.playerStackBadge) {
    el.playerStackBadge.textContent = `後手 ${formatMoney(game.bankroll)}`;
  }
  el.playerHands.innerHTML = '';
  if (game.phase === 'betting') {
    el.currentBetBadge.textContent = `下注 ${formatMoney(game.currentBet)}`;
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

      // 計算該手牌的即時精確勝率與各動作 EV
      let analysis = null;
      if (canAnalyzeLive && hand.cards.length > 0) {
        let canHit = !hand.done;
        let canStand = true;
        let canDouble = false;
        let canSplit = false;

        if (game.phase === 'player' && idx === game.activeHandIndex) {
          const acts = game.getAvailableActions();
          canHit = acts.canHit;
          canStand = acts.canStand;
          canDouble = acts.canDouble;
          canSplit = acts.canSplit;
        } else if (!hand.done && hand.cards.length === 2 && !hand.isSplitAces) {
          canDouble = game.bankroll >= hand.bet;
          const v0 = hand.cards[0].rank === 'A' ? 11 : ['10', 'J', 'Q', 'K'].includes(hand.cards[0].rank) ? 10 : Number(hand.cards[0].rank);
          const v1 = hand.cards[1].rank === 'A' ? 11 : ['10', 'J', 'Q', 'K'].includes(hand.cards[1].rank) ? 10 : Number(hand.cards[1].rank);
          canSplit = v0 === v1 && game.hands.length < 4 && game.bankroll >= hand.bet;
        }

        const gtoForHand = !hand.done
          ? getGtoRecommendation(hand, game.dealerCards[0], { canDouble, canSplit })
          : null;

        analysis = analyzeHandOdds(hand, game.dealerCards[0], latestCountState.unseenCounts10, {
          canHit,
          canStand,
          canDouble,
          canSplit,
          peekNoBj: game.phase === 'player',
          gtoAction: gtoForHand ? gtoForHand.effectiveAction : null,
        });
      }
      latestHandAnalyses[idx] = analysis;

      if (showOdds && analysis && analysis.bestAction) {
        box.appendChild(createHandOddsEl(analysis, idx, idx === 0 ? latestInsuranceAnalysis : null));
      }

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
  if (el.btnOpenTopup) {
    el.btnOpenTopup.disabled = isAnimating || (game.phase !== 'betting' && game.phase !== 'settled');
  }
  if (el.btnResetPractice) {
    el.btnResetPractice.disabled = isAnimating;
  }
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

  // 若 GTO Modal 或算法 Modal 開啟中則同步刷新
  if (!el.modalGto.classList.contains('hidden')) {
    renderGtoTables();
  }
  if (!el.modalAlgo.classList.contains('hidden')) {
    renderAlgoModal();
  }
}

function createHandOddsEl(analysis, handIdx, insAnalysis = null) {
  const wrap = document.createElement('div');
  wrap.className = 'hand-odds-panel';

  const best = analysis.bestAction;
  const evCls = best.ev > 0.0005 ? 'val-pos' : best.ev < -0.0005 ? 'val-neg' : '';

  const topRow = document.createElement('div');
  topRow.className = 'hand-odds-top';
  topRow.innerHTML = `
    <span class="odds-summary">
      勝 <strong>${fmtPct(best.win)}</strong> · 平 ${fmtPct(best.push)} · 敗 ${fmtPct(best.lose)}
      <span class="odds-ev ${evCls}">EV ${fmtEvPct(best.ev)}</span>
    </span>
  `;

  const btnAlgo = document.createElement('button');
  btnAlgo.type = 'button';
  btnAlgo.className = 'link-btn odds-algo-link';
  btnAlgo.textContent = '查看算法';
  btnAlgo.addEventListener('click', () => openAlgoModal('hand', handIdx));
  topRow.appendChild(btnAlgo);
  wrap.appendChild(topRow);

  if (analysis.gtoDeviation) {
    const dev = document.createElement('div');
    dev.className = 'deviation-tag';
    dev.textContent = `⚡ 牌靴偏離 GTO：最佳改為 ${analysis.gtoDeviation.bestLabel} (EV +${fmtPct(analysis.gtoDeviation.evDiff)})`;
    wrap.appendChild(dev);
  }

  if (insAnalysis) {
    const insRow = document.createElement('div');
    insRow.className = `ins-odds-note ${insAnalysis.isPositiveEv ? 'ins-pos' : ''}`;
    insRow.textContent = `保險：暗牌 10 點機率 ${fmtPct(insAnalysis.tenProb)}（損益兩平 33.3%）· EV ${fmtEvPct(insAnalysis.evPerInsUnit)}`;
    wrap.appendChild(insRow);
  }

  if (analysis.actions.length > 1) {
    const grid = document.createElement('div');
    grid.className = 'hand-actions-odds';
    const shortLabels = { stand: '停牌', hit: '要牌', double: '賭倍', split: '分牌' };
    analysis.actions.forEach((act) => {
      const chip = document.createElement('div');
      const isBest = act.key === best.key;
      chip.className = `act-odds-chip${isBest ? ' is-best' : ''}`;
      const actEvCls = act.ev > 0.0005 ? 'val-pos' : act.ev < -0.0005 ? 'val-neg' : '';
      chip.innerHTML = `
        <span class="act-odds-name">${shortLabels[act.key] || act.label}</span>
        <span class="act-odds-win">${fmtPct(act.win)}</span>
        <span class="act-odds-ev ${actEvCls}">${fmtEvPct(act.ev)}</span>
      `;
      grid.appendChild(chip);
    });
    wrap.appendChild(grid);
  }

  return wrap;
}

function openAlgoModal(tab = 'count', handIdx = null) {
  algoTab = tab;
  if (handIdx != null) {
    algoHandIndex = handIdx;
  } else if (game.hands.length > 0) {
    algoHandIndex = Math.min(game.activeHandIndex, game.hands.length - 1);
  }
  renderAlgoModal();
  el.modalAlgo.classList.remove('hidden');
}

function renderAlgoModal() {
  const isCountTab = algoTab === 'count';
  el.tabAlgoCount.classList.toggle('active', isCountTab);
  el.tabAlgoCount.setAttribute('aria-selected', String(isCountTab));
  el.tabAlgoHand.classList.toggle('active', !isCountTab);
  el.tabAlgoHand.setAttribute('aria-selected', String(!isCountTab));
  el.algoPanelCount.classList.toggle('hidden', !isCountTab);
  el.algoPanelHand.classList.toggle('hidden', isCountTab);

  renderAlgoCountPanel();
  renderAlgoHandPanel();
}

function renderAlgoCountPanel() {
  const c = latestCountState || computeShoeCountState(game, animState);
  const seenLow = ['2', '3', '4', '5', '6'].reduce((acc, r) => acc + (c.seenByRank[r] || 0), 0);
  const seenHigh = ['10', 'J', 'Q', 'K', 'A'].reduce((acc, r) => acc + (c.seenByRank[r] || 0), 0);
  const rcStr = c.runningCount > 0 ? `+${c.runningCount}` : String(c.runningCount);
  const tcStr = fmtSigned(c.trueCount, 2);
  const edgeStr = fmtSigned(c.playerEdgePct, 2);
  const tcCls = c.trueCount >= 1 ? 'val-pos' : c.trueCount <= -1 ? 'val-neg' : '';
  const edgeCls = c.playerEdgePct >= 0 ? 'val-pos' : 'val-neg';

  const rowsHtml = c.rankRows
    .map((row) => {
      const tagCls = row.hiLo > 0 ? 'hilo-pos' : row.hiLo < 0 ? 'hilo-neg' : 'hilo-zero';
      const hiLoText = row.hiLo > 0 ? '+1' : row.hiLo < 0 ? '-1' : '0';
      const barWidth = Math.min(100, (row.drawProb / 0.4) * 100).toFixed(1);
      return `
        <tr>
          <td><strong>${row.label}</strong></td>
          <td><span class="hilo-badge ${tagCls}">${hiLoText}</span></td>
          <td>${row.seen} / ${row.initial}</td>
          <td><strong>${row.remaining}</strong></td>
          <td>
            <div class="prob-bar-cell">
              <span>${fmtPct(row.drawProb, 2)}</span>
              <div class="prob-bar-track"><div class="prob-bar-fill" style="width:${barWidth}%"></div></div>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');

  el.algoPanelCount.innerHTML = `
    <div class="algo-summary-grid">
      <div class="algo-card">
        <span class="algo-card-label">流水數 Running Count (RC)</span>
        <strong class="algo-card-val">${rcStr}</strong>
        <code class="algo-formula">已見小牌(2~6) ${seenLow} − 已見大牌(10~A) ${seenHigh} = ${rcStr}</code>
      </div>
      <div class="algo-card">
        <span class="algo-card-label">剩餘副數 Remaining Decks</span>
        <strong class="algo-card-val">${c.remainingDecks.toFixed(2)} 副</strong>
        <code class="algo-formula">未見張數 ${c.unseenTotal} ÷ 52 = ${c.remainingDecks.toFixed(2)}（已見 ${c.seenTotal} 張）</code>
      </div>
      <div class="algo-card">
        <span class="algo-card-label">真數 True Count (TC)</span>
        <strong class="algo-card-val ${tcCls}">${tcStr}</strong>
        <code class="algo-formula">RC (${rcStr}) ÷ 剩餘副數 (${c.divisorDecks.toFixed(2)}) = ${tcStr}</code>
      </div>
      <div class="algo-card">
        <span class="algo-card-label">預估玩家優勢 &amp; 建議注碼</span>
        <strong class="algo-card-val ${edgeCls}">${edgeStr}% · ${c.betUnits}x 單位</strong>
        <code class="algo-formula">${BASE_PLAYER_EDGE_PCT}% + (${tcStr} × ${EDGE_PER_TRUE_COUNT_PCT}%) = ${edgeStr}%</code>
      </div>
    </div>

    <div class="algo-section-head">
      <h3>剩餘牌靴點數分佈（下張抽牌精確機率）</h3>
      <span class="algo-note">Hi-Lo 權重：2~6 (+1) · 7~9 (0) · 10~A (-1)；未翻開的莊家暗牌不計入已見</span>
    </div>
    <div class="algo-table-wrap">
      <table class="algo-table">
        <thead>
          <tr>
            <th>點數</th>
            <th>Hi-Lo</th>
            <th>已出現 / 初始</th>
            <th>未見剩餘</th>
            <th>下張抽中機率</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
  `;
}

function renderAlgoHandPanel() {
  const validHands = game.hands
    .map((h, i) => ({ hand: h, idx: i, analysis: latestHandAnalyses[i] }))
    .filter((item) => Boolean(item.analysis));

  if (validHands.length === 0) {
    el.algoPanelHand.innerHTML = `
      <div class="algo-empty">
        <p>目前不在玩家決策或保險階段，發牌後即可在此查看每一手牌的即時勝率與 EV 推導明細。</p>
      </div>
      ${renderAlgoFormulaBox()}
    `;
    return;
  }

  if (!validHands.some((item) => item.idx === algoHandIndex)) {
    algoHandIndex = validHands[0].idx;
  }
  const current = validHands.find((item) => item.idx === algoHandIndex) || validHands[0];
  const { hand, analysis } = current;

  const switcherHtml =
    validHands.length > 1
      ? `<div class="algo-hand-switcher">${validHands
          .map(
            (item) =>
              `<button type="button" class="algo-hand-btn${
                item.idx === current.idx ? ' active' : ''
              }" data-hand-idx="${item.idx}">第 ${item.idx + 1} 手（${item.hand.cards
                .map((c) => `${c.rank}${suitSymbol(c.suit)}`)
                .join(' ')}）</button>`
          )
          .join('')}</div>`
      : '';

  const cardsText = hand.cards.map((c) => `${c.rank}${suitSymbol(c.suit)}`).join(' ');
  const scoreText = analysis.isSoft && analysis.total < 21 ? `軟 ${analysis.total}` : `${analysis.total} 點`;
  const peekNote = analysis.peekNoBj
    ? '已納入 Peek 條件（若莊家明牌為 A / 10，暗牌已排除構成自然 BJ 之點數）'
    : '保險階段尚未檢查暗牌，莊家仍有機率持有自然 Blackjack';

  const dealerKeys = [
    { key: '17', label: '17 點' },
    { key: '18', label: '18 點' },
    { key: '19', label: '19 點' },
    { key: '20', label: '20 點' },
    { key: '21', label: '21 點' },
    { key: 'bust', label: '爆牌 Bust', cls: 'bar-bust' },
  ];
  if (analysis.dealerDist.blackjack > 0.0001) {
    dealerKeys.unshift({ key: 'blackjack', label: '自然 BJ', cls: 'bar-bj' });
  }

  const dealerBarsHtml = dealerKeys
    .map((item) => {
      const p = analysis.dealerDist[item.key] || 0;
      const w = Math.min(100, (p / 0.45) * 100).toFixed(1);
      return `
        <div class="dealer-prob-row">
          <span class="dealer-prob-label">${item.label}</span>
          <div class="prob-bar-track"><div class="prob-bar-fill ${item.cls || ''}" style="width:${w}%"></div></div>
          <strong class="dealer-prob-val">${fmtPct(p, 2)}</strong>
        </div>
      `;
    })
    .join('');

  const actionNotes = {
    stand: '直接對照莊家落點分佈：EV = Win − Lose',
    hit: '依剩餘牌靴抽一張後，遞迴取 max(停牌, 繼續要牌)',
    double: '抽一張強制停牌且注碼 ×2：EV = 2 × (Win − Lose)',
    split: '拆成兩手各補一張（含 DAS；分 A 限補一張），總 EV = 2 × 單手 EV',
  };

  const actionsRowsHtml = analysis.actions
    .map((act) => {
      const isBest = analysis.bestAction && act.key === analysis.bestAction.key;
      const evCls = act.ev > 0.0005 ? 'val-pos' : act.ev < -0.0005 ? 'val-neg' : '';
      return `
        <tr class="${isBest ? 'row-best-action' : ''}">
          <td><strong>${act.label}</strong>${isBest ? ' <span class="best-badge">最佳 EV</span>' : ''}</td>
          <td>${fmtPct(act.win, 2)}</td>
          <td>${fmtPct(act.push, 2)}</td>
          <td>${fmtPct(act.lose, 2)}</td>
          <td class="${evCls}"><strong>${fmtEvPct(act.ev)}</strong></td>
          <td class="algo-td-note">${actionNotes[act.key] || ''}</td>
        </tr>
      `;
    })
    .join('');

  const insHtml =
    latestInsuranceAnalysis && game.phase === 'insurance'
      ? `
        <div class="algo-ins-box">
          <h4>保險精確評估（莊家明牌 A）</h4>
          <p>
            暗牌為 10 點機率 = <code>${latestInsuranceAnalysis.remainingTens} ÷ ${latestInsuranceAnalysis.unseenTotal}</code> =
            <strong>${fmtPct(latestInsuranceAnalysis.tenProb, 2)}</strong>（損益兩平點 33.33%）；
            每 1 單位保險 EV = <code>3 × P − 1</code> =
            <strong class="${latestInsuranceAnalysis.isPositiveEv ? 'val-pos' : 'val-neg'}">${fmtEvPct(
              latestInsuranceAnalysis.evPerInsUnit
            )}</strong>
            （${latestInsuranceAnalysis.isPositiveEv ? '目前 +EV，可考慮買保險' : '目前 -EV，建議不買保險'}）。
          </p>
        </div>
      `
      : '';

  const devHtml = analysis.gtoDeviation
    ? `<div class="deviation-tag algo-dev-banner">⚡ 牌靴偏離提醒：標準 6D 基本策略建議「${
        ACTION_META[analysis.gtoDeviation.gtoAction]?.label || analysis.gtoDeviation.gtoAction
      }」，但依目前剩餘牌靴精確計算，改選「${analysis.gtoDeviation.bestLabel}」可提升 EV +${fmtPct(
        analysis.gtoDeviation.evDiff,
        2
      )}。</div>`
    : '';

  el.algoPanelHand.innerHTML = `
    ${switcherHtml}
    <div class="algo-hand-context">
      <div>
        <strong>玩家手牌：</strong>${cardsText}（${scoreText}）
        <span class="ctx-sep">vs</span>
        <strong>莊家明牌：</strong>${analysis.upcardRank}
      </div>
      <span class="algo-note">${peekNote}</span>
    </div>
    ${devHtml}
    ${insHtml}
    <div class="algo-section-head">
      <h3>1. 各可選動作勝率與期望值 EV（以原注碼 1x 為基準）</h3>
    </div>
    <div class="algo-table-wrap">
      <table class="algo-table">
        <thead>
          <tr>
            <th>動作</th>
            <th>勝率 Win</th>
            <th>平手 Push</th>
            <th>敗率 Lose</th>
            <th>期望值 EV</th>
            <th>計算邏輯</th>
          </tr>
        </thead>
        <tbody>${actionsRowsHtml}</tbody>
      </table>
    </div>

    <div class="algo-section-head">
      <h3>2. 莊家最終落點機率分佈（S17 遞迴動態規劃）</h3>
    </div>
    <div class="dealer-dist-box">${dealerBarsHtml}</div>

    ${renderAlgoFormulaBox()}
  `;

  el.algoPanelHand.querySelectorAll('.algo-hand-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      algoHandIndex = Number(btn.dataset.handIdx);
      renderAlgoHandPanel();
    });
  });
}

function renderAlgoFormulaBox() {
  return `
    <div class="algo-formula-box">
      <h4>演算法說明（精確剩餘牌靴動態規劃 DP）</h4>
      <ul>
        <li><strong>抽牌機率</strong>：由目前未見牌池張數計算每種點數（A、2～9、10 點群組）的精確抽中機率 <code>P(v) = count(v) / N</code>。</li>
        <li><strong>莊家 S17 分佈</strong>：從明牌出發，依 Peek 條件先計算暗牌分佈，凡小於 17 點即遞迴抽牌，達 17～21 點（含軟 17）即停牌。</li>
        <li><strong>停牌 Stand</strong>：<code>Win = P(莊爆) + Σ P(莊 &lt; 玩家)</code>，<code>Push = P(莊 = 玩家)</code>，<code>EV = Win − Lose</code>。</li>
        <li><strong>要牌 Hit</strong>：對每一種可能抽到的點數 <code>v</code> 加權平均，抽完後遞迴取 <code>max(EV_Stand, EV_Hit)</code>。</li>
        <li><strong>賭倍 Double</strong>：僅抽一張即強制停牌，注碼加倍，故 <code>EV = 2 × (Win − Lose)</code>。</li>
        <li><strong>分牌 Split</strong>：拆成兩手各補一張（非 A 允許 DAS 選 <code>max(Stand, Hit, Double)</code>；分 A 限補一張停牌），總 <code>EV = 2 × 單手 EV</code>。</li>
      </ul>
    </div>
  `;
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

const MAX_TOPUP_AMOUNT = 10000;

function openTopupModal() {
  if (isAnimating || (game.phase !== 'betting' && game.phase !== 'settled')) return;
  if (el.topupError) {
    el.topupError.textContent = '';
    el.topupError.classList.add('hidden');
  }
  if (el.inputTopupAmount) {
    el.inputTopupAmount.value = '1000';
  }
  el.modalTopup?.classList.remove('hidden');
  el.inputTopupAmount?.focus();
  el.inputTopupAmount?.select();
}

function handleConfirmTopup() {
  const raw = Number(el.inputTopupAmount?.value);
  if (!Number.isFinite(raw) || raw < 1 || !Number.isInteger(raw)) {
    el.topupError.textContent = '請輸入 1 ~ 10,000 之間的正整數金額';
    el.topupError.classList.remove('hidden');
    return;
  }
  if (raw > MAX_TOPUP_AMOUNT) {
    el.topupError.textContent = `單次補錢上限為 $${MAX_TOPUP_AMOUNT.toLocaleString('en-US')}`;
    el.topupError.classList.remove('hidden');
    return;
  }
  if (!game.rebuy(raw)) {
    el.topupError.textContent = '請等本手牌結算後再補充籌碼';
    el.topupError.classList.remove('hidden');
    return;
  }
  syncPersist();
  el.modalTopup.classList.add('hidden');
  render();
}

el.btnOpenTopup?.addEventListener('click', openTopupModal);
el.btnResetPractice?.addEventListener('click', () => {
  if (isAnimating) return;
  if (!window.confirm('確定要完整重置練習模式嗎？\n將重設籌碼為 $1,000、重洗 6 副新牌靴、清空牌桌並清除所有勝率／GTO／歷史紀錄（顯示開關設定會保留）。')) {
    return;
  }
  resetAllInState(persisted);
  game.resetGame(DEFAULT_BANKROLL);
  roundRecorded = false;
  lastFeedback = null;
  holeWasRevealed = false;
  animState = null;
  algoHandIndex = 0;
  el.modalTopup?.classList.add('hidden');
  renderStatsModal();
  render();
});
el.btnRebuyBet.addEventListener('click', openTopupModal);
el.btnRebuySettled.addEventListener('click', openTopupModal);
el.btnCloseTopup?.addEventListener('click', () => el.modalTopup.classList.add('hidden'));
el.modalTopup?.addEventListener('click', (e) => {
  if (e.target === el.modalTopup) el.modalTopup.classList.add('hidden');
});
el.btnConfirmTopup?.addEventListener('click', handleConfirmTopup);
el.inputTopupAmount?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    handleConfirmTopup();
  }
});
document.querySelectorAll('[data-topup]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (el.inputTopupAmount) {
      el.inputTopupAmount.value = btn.dataset.topup;
      el.topupError?.classList.add('hidden');
    }
  });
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

el.toggleShowCount.addEventListener('change', (e) => {
  persisted.settings.showCount = e.target.checked;
  saveState(persisted);
  render();
});

el.toggleShowOdds.addEventListener('change', (e) => {
  persisted.settings.showOdds = e.target.checked;
  saveState(persisted);
  render();
});

// Modals
el.btnOpenCount.addEventListener('click', () => openAlgoModal('count'));
el.btnOpenOdds.addEventListener('click', () => openAlgoModal('hand'));
el.btnCloseAlgo.addEventListener('click', () => el.modalAlgo.classList.add('hidden'));
el.modalAlgo.addEventListener('click', (e) => {
  if (e.target === el.modalAlgo) el.modalAlgo.classList.add('hidden');
});
el.tabAlgoCount.addEventListener('click', () => {
  algoTab = 'count';
  renderAlgoModal();
});
el.tabAlgoHand.addEventListener('click', () => {
  algoTab = 'hand';
  renderAlgoModal();
});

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
    el.modalAlgo.classList.add('hidden');
    el.modalTopup?.classList.add('hidden');
    return;
  }

  // Modal 開啟或動畫進行中不觸發遊戲操作熱鍵
  const modalOpen =
    !el.modalGto.classList.contains('hidden') ||
    !el.modalStats.classList.contains('hidden') ||
    !el.modalAlgo.classList.contains('hidden') ||
    (el.modalTopup && !el.modalTopup.classList.contains('hidden'));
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
