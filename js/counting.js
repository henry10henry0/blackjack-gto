// js/counting.js
// Hi-Lo 算牌引擎 + 依剩餘牌靴精確組成計算莊家落點與各手牌/各動作勝率與 EV

import { NUM_DECKS, TOTAL_CARDS } from './game.js';
import { cardNumericValue, evaluateHandTotal } from './gto.js';

export const RANKS_ORDER = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const INITIAL_PER_RANK = NUM_DECKS * 4; // 6 副牌 = 每種點數 24 張

// 6D · S17 · DA2 · DAS · RSA · Peek · 3:2 · No Surrender 基準玩家優勢（約 -0.43%）
export const BASE_PLAYER_EDGE_PCT = -0.43;
export const EDGE_PER_TRUE_COUNT_PCT = 0.5;

export function hiLoValueOfRank(rank) {
  if (rank === '2' || rank === '3' || rank === '4' || rank === '5' || rank === '6') return 1;
  if (rank === '7' || rank === '8' || rank === '9') return 0;
  return -1; // 10, J, Q, K, A
}

function rankToVal10(rank) {
  if (rank === 'A') return 1;
  if (rank === 'J' || rank === 'Q' || rank === 'K') return 10;
  return Number(rank);
}

/**
 * 根據目前遊戲狀態與動畫狀態，計算嚴格「不偷看暗牌」的未見牌池與 Hi-Lo 算牌指標。
 * - 未翻開的莊家暗牌、以及動畫尚未顯示的牌，均納入未見牌池。
 * - 換牌靴洗牌時自動歸零，不會產生累計誤差。
 */
export function computeShoeCountState(game, animState = null) {
  const unseenByRank = {};
  for (const r of RANKS_ORDER) unseenByRank[r] = 0;

  // 1. 牌靴中尚未發出的牌
  for (const card of game.shoe) {
    unseenByRank[card.rank] = (unseenByRank[card.rank] || 0) + 1;
  }

  // 2. 莊家未翻開的暗牌或動畫尚未顯示的牌
  const hideHole =
    game.dealerCards.length >= 2 &&
    (!game.dealerHoleRevealed || (animState && animState.forceHideHole));
  const visibleDealerCount = animState ? animState.dealerCount : game.dealerCards.length;

  for (let i = 0; i < game.dealerCards.length; i++) {
    const isHiddenHole = i === 1 && hideHole;
    const isHiddenByAnim = i >= visibleDealerCount;
    if (isHiddenHole || isHiddenByAnim) {
      const r = game.dealerCards[i].rank;
      unseenByRank[r] = (unseenByRank[r] || 0) + 1;
    }
  }

  // 3. 玩家動畫尚未顯示的牌（僅初始發牌第一手）
  if (animState && animState.playerCount != null && game.hands[0]) {
    const cards = game.hands[0].cards;
    for (let i = animState.playerCount; i < cards.length; i++) {
      const r = cards[i].rank;
      unseenByRank[r] = (unseenByRank[r] || 0) + 1;
    }
  }

  // 彙整為 1..10 點數未見張數（1=A, 2..9=2..9, 10=10/J/Q/K）
  const unseenCounts10 = new Array(11).fill(0);
  unseenCounts10[1] = unseenByRank.A;
  for (let v = 2; v <= 9; v++) {
    unseenCounts10[v] = unseenByRank[String(v)];
  }
  unseenCounts10[10] =
    unseenByRank['10'] + unseenByRank.J + unseenByRank.Q + unseenByRank.K;

  let unseenTotal = 0;
  for (let v = 1; v <= 10; v++) unseenTotal += unseenCounts10[v];
  const seenTotal = Math.max(0, TOTAL_CARDS - unseenTotal);

  const seenByRank = {};
  let runningCount = 0;
  for (const r of RANKS_ORDER) {
    const seen = Math.max(0, INITIAL_PER_RANK - unseenByRank[r]);
    seenByRank[r] = seen;
    runningCount += seen * hiLoValueOfRank(r);
  }

  const exactRemainingDecks = unseenTotal / 52;
  const divisorDecks = Math.max(exactRemainingDecks, 0.25);
  const trueCount = runningCount / divisorDecks;

  const playerEdgePct = BASE_PLAYER_EDGE_PCT + trueCount * EDGE_PER_TRUE_COUNT_PCT;
  const betUnits = suggestedBetUnits(trueCount);

  // 產生 10 列點數明細（2..9, 10/J/Q/K, A）
  const rankRows = [];
  for (let v = 2; v <= 9; v++) {
    const r = String(v);
    const rem = unseenCounts10[v];
    rankRows.push({
      label: r,
      val10: v,
      hiLo: hiLoValueOfRank(r),
      initial: INITIAL_PER_RANK,
      seen: INITIAL_PER_RANK - rem,
      remaining: rem,
      drawProb: unseenTotal > 0 ? rem / unseenTotal : 0,
    });
  }
  const tenInitial = INITIAL_PER_RANK * 4;
  const tenRem = unseenCounts10[10];
  rankRows.push({
    label: '10/J/Q/K',
    val10: 10,
    hiLo: -1,
    initial: tenInitial,
    seen: tenInitial - tenRem,
    remaining: tenRem,
    drawProb: unseenTotal > 0 ? tenRem / unseenTotal : 0,
  });
  const aceRem = unseenCounts10[1];
  rankRows.push({
    label: 'A',
    val10: 1,
    hiLo: -1,
    initial: INITIAL_PER_RANK,
    seen: INITIAL_PER_RANK - aceRem,
    remaining: aceRem,
    drawProb: unseenTotal > 0 ? aceRem / unseenTotal : 0,
  });

  return {
    unseenByRank,
    seenByRank,
    unseenCounts10,
    unseenTotal,
    seenTotal,
    runningCount,
    remainingDecks: exactRemainingDecks,
    divisorDecks,
    trueCount,
    playerEdgePct,
    betUnits,
    rankRows,
  };
}

export function suggestedBetUnits(trueCount) {
  if (trueCount >= 4) return 8;
  if (trueCount >= 3) return 6;
  if (trueCount >= 2) return 4;
  if (trueCount >= 1) return 2;
  return 1;
}

/**
 * 將一張新牌（1=A, 2..10）加入目前點數狀態 (total, isSoft)
 */
function addCardValue(total, isSoft, val) {
  let nextTotal = total;
  let nextSoft = isSoft;

  if (val === 1) {
    if (nextTotal + 11 <= 21) {
      nextTotal += 11;
      nextSoft = true;
    } else {
      nextTotal += 1;
    }
  } else {
    nextTotal += val;
  }

  if (nextTotal > 21 && nextSoft) {
    nextTotal -= 10;
    nextSoft = false;
  }

  return { total: nextTotal, isSoft: nextSoft };
}

function buildDrawProbs(counts10) {
  let total = 0;
  for (let v = 1; v <= 10; v++) total += counts10[v];
  const probs = new Array(11).fill(0);
  if (total <= 0) {
    // 極端防禦：退回標準 52 張牌比例
    for (let v = 1; v <= 9; v++) probs[v] = 1 / 13;
    probs[10] = 4 / 13;
    return probs;
  }
  for (let v = 1; v <= 10; v++) probs[v] = counts10[v] / total;
  return probs;
}

/**
 * 計算莊家在 S17 規則下的精確落點機率分佈（17, 18, 19, 20, 21, bust, blackjack）。
 * @param {number} upcardVal 莊家明牌點數（1=A, 2..10）
 * @param {number[]} counts10 未見牌池張數陣列（索引 1..10）
 * @param {{ peekNoBj?: boolean }} options
 */
export function computeDealerDistribution(upcardVal, counts10, { peekNoBj = true } = {}) {
  const probs = buildDrawProbs(counts10);

  // 莊家在 2 張牌（非自然 BJ）之後的遞迴 DP（S17：所有 17 點含軟 17 皆停牌）
  const memo = new Map();
  function solveDealer(total, isSoft) {
    if (total > 21) {
      return { 17: 0, 18: 0, 19: 0, 20: 0, 21: 0, bust: 1, blackjack: 0 };
    }
    if (total >= 17) {
      const res = { 17: 0, 18: 0, 19: 0, 20: 0, 21: 0, bust: 0, blackjack: 0 };
      res[total] = 1;
      return res;
    }

    const key = total * 2 + (isSoft ? 1 : 0);
    if (memo.has(key)) return memo.get(key);

    const acc = { 17: 0, 18: 0, 19: 0, 20: 0, 21: 0, bust: 0, blackjack: 0 };
    for (let v = 1; v <= 10; v++) {
      const p = probs[v];
      if (p <= 0) continue;
      const next = addCardValue(total, isSoft, v);
      const sub = solveDealer(next.total, next.isSoft);
      acc[17] += p * sub[17];
      acc[18] += p * sub[18];
      acc[19] += p * sub[19];
      acc[20] += p * sub[20];
      acc[21] += p * sub[21];
      acc.bust += p * sub.bust;
    }

    memo.set(key, acc);
    return acc;
  }

  // 計算莊家暗牌的條件機率分佈（納入 Peek 已知非 BJ 條件）
  let holeTotalCount = 0;
  for (let v = 1; v <= 10; v++) {
    if (peekNoBj && upcardVal === 1 && v === 10) continue;
    if (peekNoBj && upcardVal === 10 && v === 1) continue;
    holeTotalCount += counts10[v];
  }

  const dist = { 17: 0, 18: 0, 19: 0, 20: 0, 21: 0, bust: 0, blackjack: 0 };
  const startTotal = upcardVal === 1 ? 11 : upcardVal;
  const startSoft = upcardVal === 1;

  for (let hole = 1; hole <= 10; hole++) {
    if (peekNoBj && upcardVal === 1 && hole === 10) continue;
    if (peekNoBj && upcardVal === 10 && hole === 1) continue;

    const pHole = holeTotalCount > 0 ? counts10[hole] / holeTotalCount : probs[hole];
    if (pHole <= 0) continue;

    const isNaturalBj =
      (upcardVal === 1 && hole === 10) || (upcardVal === 10 && hole === 1);
    if (isNaturalBj) {
      dist.blackjack += pHole;
      continue;
    }

    const afterTwo = addCardValue(startTotal, startSoft, hole);
    const sub = solveDealer(afterTwo.total, afterTwo.isSoft);
    dist[17] += pHole * sub[17];
    dist[18] += pHole * sub[18];
    dist[19] += pHole * sub[19];
    dist[20] += pHole * sub[20];
    dist[21] += pHole * sub[21];
    dist.bust += pHole * sub.bust;
  }

  return dist;
}

/**
 * 評估玩家停牌（Stand）對抗莊家落點分佈的勝/平/敗率與 EV（以原始 1x 注碼計）
 */
function evalStand(playerTotal, dealerDist, isPlayerBJ = false) {
  if (playerTotal > 21) {
    return { win: 0, push: 0, lose: 1, ev: -1 };
  }
  if (isPlayerBJ) {
    const push = dealerDist.blackjack;
    const win = Math.max(0, 1 - push);
    return { win, push, lose: 0, ev: 1.5 * win };
  }

  let win = dealerDist.bust;
  for (let d = 17; d <= 21; d++) {
    if (playerTotal > d) win += dealerDist[d];
  }
  const push = playerTotal >= 17 && playerTotal <= 21 ? dealerDist[playerTotal] : 0;
  const lose = Math.max(0, 1 - win - push);
  return { win, push, lose, ev: win - lose };
}

/**
 * 計算單一手牌在當下剩餘牌靴下，所有可用動作的精確勝/平/敗率與期望值 EV。
 * @param {object} hand game.hands[i]
 * @param {object} dealerUpcard game.dealerCards[0]
 * @param {number[]} unseenCounts10 未見牌池張數陣列（1..10）
 * @param {{ canHit?: boolean, canStand?: boolean, canDouble?: boolean, canSplit?: boolean, peekNoBj?: boolean, gtoAction?: string|null }} options
 */
export function analyzeHandOdds(hand, dealerUpcard, unseenCounts10, options = {}) {
  const {
    canHit = true,
    canStand = true,
    canDouble = false,
    canSplit = false,
    peekNoBj = true,
    gtoAction = null,
  } = options;

  const upcardVal = rankToVal10(dealerUpcard.rank);
  const dealerDist = computeDealerDistribution(upcardVal, unseenCounts10, { peekNoBj });
  const probs = buildDrawProbs(unseenCounts10);
  const { total, isSoft } = evaluateHandTotal(hand.cards);

  // 若手牌已爆牌或已結束（尚未結算時的已完成分牌手），直接以 Stand 評估
  const isFinished = hand.done || total > 21;

  // 遞迴 DP：要牌後只能選 Stand 或繼續 Hit（不可再 Double/Split）
  const hitMemo = new Map();
  function solveBestAfterHit(t, soft) {
    if (t > 21) return { win: 0, push: 0, lose: 1, ev: -1 };
    if (t === 21) return evalStand(21, dealerDist);

    const key = t * 2 + (soft ? 1 : 0);
    if (hitMemo.has(key)) return hitMemo.get(key);

    const standRes = evalStand(t, dealerDist);
    const hitRes = evalHitOnce(t, soft);
    const best = hitRes.ev > standRes.ev ? hitRes : standRes;
    hitMemo.set(key, best);
    return best;
  }

  function evalHitOnce(t, soft) {
    let win = 0;
    let push = 0;
    let lose = 0;
    let ev = 0;
    for (let v = 1; v <= 10; v++) {
      const p = probs[v];
      if (p <= 0) continue;
      const next = addCardValue(t, soft, v);
      const sub = solveBestAfterHit(next.total, next.isSoft);
      win += p * sub.win;
      push += p * sub.push;
      lose += p * sub.lose;
      ev += p * sub.ev;
    }
    return { win, push, lose, ev };
  }

  function evalDoubleOnce(t, soft) {
    let win = 0;
    let push = 0;
    let lose = 0;
    for (let v = 1; v <= 10; v++) {
      const p = probs[v];
      if (p <= 0) continue;
      const next = addCardValue(t, soft, v);
      const sub = evalStand(next.total, dealerDist);
      win += p * sub.win;
      push += p * sub.push;
      lose += p * sub.lose;
    }
    return { win, push, lose, ev: 2 * (win - lose) };
  }

  function evalSplitPair(pairVal) {
    const isAces = pairVal === 1;
    const baseTotal = isAces ? 11 : pairVal;
    const baseSoft = isAces;

    let win = 0;
    let push = 0;
    let lose = 0;
    let singleEv = 0;

    for (let v = 1; v <= 10; v++) {
      const p = probs[v];
      if (p <= 0) continue;
      const twoCard = addCardValue(baseTotal, baseSoft, v);

      let best;
      if (isAces) {
        // 分 A 每手僅補一張即停牌（不可再要牌或賭倍）
        best = evalStand(twoCard.total, dealerDist);
      } else {
        // 非 A 分牌：允許 DAS（分牌後可賭倍）
        const sRes = evalStand(twoCard.total, dealerDist);
        const hRes = twoCard.total < 21 ? evalHitOnce(twoCard.total, twoCard.isSoft) : sRes;
        const dRes = twoCard.total < 21 ? evalDoubleOnce(twoCard.total, twoCard.isSoft) : sRes;
        best = sRes;
        if (hRes.ev > best.ev) best = hRes;
        if (dRes.ev > best.ev) best = dRes;
      }

      win += p * best.win;
      push += p * best.push;
      lose += p * best.lose;
      singleEv += p * best.ev;
    }

    // 分牌會額外押 1x 注碼形成 2 手：勝/平/敗率顯示每手平均，總 EV 為 2 手合計（以原始 1x 注碼為基準）
    return {
      win,
      push,
      lose,
      ev: 2 * singleEv,
      perHandEv: singleEv,
      isSplitApprox: true,
    };
  }

  const actions = [];

  if (isFinished) {
    const st = evalStand(total, dealerDist);
    actions.push({ key: 'stand', label: '停牌 Stand', ...st });
  } else {
    if (canHit && total < 21) {
      actions.push({ key: 'hit', label: '要牌 Hit', ...evalHitOnce(total, isSoft) });
    }
    if (canStand) {
      actions.push({ key: 'stand', label: '停牌 Stand', ...evalStand(total, dealerDist) });
    }
    if (canDouble && total < 21) {
      actions.push({ key: 'double', label: '賭倍 Double', ...evalDoubleOnce(total, isSoft) });
    }
    if (canSplit && hand.cards.length === 2) {
      const pairVal = cardNumericValue(hand.cards[0]) === 11 ? 1 : cardNumericValue(hand.cards[0]);
      actions.push({ key: 'split', label: '分牌 Split', ...evalSplitPair(pairVal) });
    }
  }

  // 找出最高 EV 動作
  let bestAction = actions[0] || null;
  for (const act of actions) {
    if (!bestAction || act.ev > bestAction.ev) {
      bestAction = act;
    }
  }

  // 檢查是否與標準基本策略 GTO 產生「牌靴偏離」
  let gtoDeviation = null;
  if (!isFinished && gtoAction && bestAction && bestAction.key !== gtoAction) {
    const gtoEntry = actions.find((a) => a.key === gtoAction);
    const evDiff = gtoEntry ? bestAction.ev - gtoEntry.ev : 0;
    // 僅在 EV 差距具實質意義（>= 0.002 即 0.2%）時標記偏離
    if (evDiff >= 0.002) {
      gtoDeviation = {
        gtoAction,
        bestAction: bestAction.key,
        bestLabel: bestAction.label,
        evDiff,
      };
    }
  }

  return {
    total,
    isSoft,
    upcardRank: dealerUpcard.rank,
    upcardVal,
    peekNoBj,
    isFinished,
    dealerDist,
    actions,
    bestAction,
    gtoDeviation,
  };
}

/**
 * 計算保險階段（莊家明牌為 A）的精確暗牌 10 點機率與保險 EV。
 * 買保險押注 0.5x 原注碼，若莊家暗牌為 10 點贏得 2:1（淨賺 +1.0x 原注碼），否則損失 -0.5x。
 */
export function analyzeInsuranceOdds(unseenCounts10, trueCount) {
  let unseenTotal = 0;
  for (let v = 1; v <= 10; v++) unseenTotal += unseenCounts10[v];
  const remainingTens = unseenCounts10[10];
  const tenProb = unseenTotal > 0 ? remainingTens / unseenTotal : 4 / 13;

  // 以保險本身 1 單位計：EV_ins = 2 * p - 1 * (1 - p) = 3 * p - 1
  // 以原下注 1x 計（保險押 0.5x）：EV_orig = 0.5 * (3 * p - 1)
  const evPerInsUnit = 3 * tenProb - 1;
  const evPerOrigBet = 0.5 * evPerInsUnit;
  const isPositiveEv = tenProb > 1 / 3;

  return {
    remainingTens,
    unseenTotal,
    tenProb,
    breakevenProb: 1 / 3,
    evPerInsUnit,
    evPerOrigBet,
    isPositiveEv,
    trueCount,
    hiLoSuggestsBuy: trueCount >= 3,
  };
}
