// js/gto.js
// 6D, S17, DA2, DAS, Peek, No Surrender, RSA 完整 GTO 基本策略表與即時評估

export const DEALER_COLS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'A'];

export const ACTION_META = {
  H:  { code: 'H',  label: '要牌 (Hit)',          short: 'H',  action: 'hit',    cls: 'act-h'  },
  S:  { code: 'S',  label: '停牌 (Stand)',        short: 'S',  action: 'stand',  cls: 'act-s'  },
  D:  { code: 'D',  label: '賭倍，否則要牌 (Dh)', short: 'D',  action: 'double', cls: 'act-d'  },
  Ds: { code: 'Ds', label: '賭倍，否則停牌 (Ds)', short: 'Ds', action: 'double', cls: 'act-ds' },
  P:  { code: 'P',  label: '分牌 (Split)',        short: 'P',  action: 'split',  cls: 'act-p'  },
};

// 硬牌策略表 (Hard Totals): 8 以下至 17+
export const HARD_TABLE = [
  { key: 'H8',  label: '5–8',  row: ['H', 'H', 'H', 'H', 'H', 'H', 'H', 'H', 'H', 'H'] },
  { key: 'H9',  label: '9',    row: ['H', 'D', 'D', 'D', 'D', 'H', 'H', 'H', 'H', 'H'] },
  { key: 'H10', label: '10',   row: ['D', 'D', 'D', 'D', 'D', 'D', 'D', 'D', 'H', 'H'] },
  { key: 'H11', label: '11',   row: ['D', 'D', 'D', 'D', 'D', 'D', 'D', 'D', 'D', 'H'] },
  { key: 'H12', label: '12',   row: ['H', 'H', 'S', 'S', 'S', 'H', 'H', 'H', 'H', 'H'] },
  { key: 'H13', label: '13',   row: ['S', 'S', 'S', 'S', 'S', 'H', 'H', 'H', 'H', 'H'] },
  { key: 'H14', label: '14',   row: ['S', 'S', 'S', 'S', 'S', 'H', 'H', 'H', 'H', 'H'] },
  { key: 'H15', label: '15',   row: ['S', 'S', 'S', 'S', 'S', 'H', 'H', 'H', 'H', 'H'] },
  { key: 'H16', label: '16',   row: ['S', 'S', 'S', 'S', 'S', 'H', 'H', 'H', 'H', 'H'] },
  { key: 'H17', label: '17+',  row: ['S', 'S', 'S', 'S', 'S', 'S', 'S', 'S', 'S', 'S'] },
];

// 軟牌策略表 (Soft Totals): A,2 (13) 至 A,9 (20)
export const SOFT_TABLE = [
  { key: 'S13', label: 'A,2 (13)', row: ['H', 'H', 'H', 'D', 'D', 'H', 'H', 'H', 'H', 'H'] },
  { key: 'S14', label: 'A,3 (14)', row: ['H', 'H', 'H', 'D', 'D', 'H', 'H', 'H', 'H', 'H'] },
  { key: 'S15', label: 'A,4 (15)', row: ['H', 'H', 'D', 'D', 'D', 'H', 'H', 'H', 'H', 'H'] },
  { key: 'S16', label: 'A,5 (16)', row: ['H', 'H', 'D', 'D', 'D', 'H', 'H', 'H', 'H', 'H'] },
  { key: 'S17', label: 'A,6 (17)', row: ['H', 'D', 'D', 'D', 'D', 'H', 'H', 'H', 'H', 'H'] },
  { key: 'S18', label: 'A,7 (18)', row: ['S', 'Ds','Ds','Ds','Ds','S', 'S', 'H', 'H', 'H'] },
  { key: 'S19', label: 'A,8 (19)', row: ['S', 'S', 'S', 'S', 'S', 'S', 'S', 'S', 'S', 'S'] },
  { key: 'S20', label: 'A,9 (20)', row: ['S', 'S', 'S', 'S', 'S', 'S', 'S', 'S', 'S', 'S'] },
];

// 對子策略表 (Pairs, 支援 DAS & RSA)
export const PAIR_TABLE = [
  { key: 'P2',  label: '2,2',   row: ['P', 'P', 'P', 'P', 'P', 'P', 'H', 'H', 'H', 'H'] },
  { key: 'P3',  label: '3,3',   row: ['P', 'P', 'P', 'P', 'P', 'P', 'H', 'H', 'H', 'H'] },
  { key: 'P4',  label: '4,4',   row: ['H', 'H', 'H', 'P', 'P', 'H', 'H', 'H', 'H', 'H'] },
  { key: 'P5',  label: '5,5',   row: ['D', 'D', 'D', 'D', 'D', 'D', 'D', 'D', 'H', 'H'] },
  { key: 'P6',  label: '6,6',   row: ['P', 'P', 'P', 'P', 'P', 'H', 'H', 'H', 'H', 'H'] },
  { key: 'P7',  label: '7,7',   row: ['P', 'P', 'P', 'P', 'P', 'P', 'H', 'H', 'H', 'H'] },
  { key: 'P8',  label: '8,8',   row: ['P', 'P', 'P', 'P', 'P', 'P', 'P', 'P', 'P', 'P'] },
  { key: 'P9',  label: '9,9',   row: ['P', 'P', 'P', 'P', 'P', 'S', 'P', 'P', 'S', 'S'] },
  { key: 'P10', label: '10,10', row: ['S', 'S', 'S', 'S', 'S', 'S', 'S', 'S', 'S', 'S'] },
  { key: 'PA',  label: 'A,A',   row: ['P', 'P', 'P', 'P', 'P', 'P', 'P', 'P', 'P', 'P'] },
];

export function getDealerColIndex(upcard) {
  if (!upcard) return -1;
  const r = upcard.rank;
  if (r === 'A') return 9;
  if (r === 'J' || r === 'Q' || r === 'K' || r === '10') return 8;
  return DEALER_COLS.indexOf(r);
}

export function cardNumericValue(card) {
  if (card.rank === 'A') return 11;
  if (card.rank === 'J' || card.rank === 'Q' || card.rank === 'K') return 10;
  return parseInt(card.rank, 10);
}

export function evaluateHandTotal(cards) {
  let total = 0;
  let aces = 0;
  for (const c of cards) {
    if (c.rank === 'A') {
      total += 11;
      aces += 1;
    } else if (c.rank === 'J' || c.rank === 'Q' || c.rank === 'K') {
      total += 10;
    } else {
      total += parseInt(c.rank, 10);
    }
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces -= 1;
  }
  return {
    total,
    isSoft: aces > 0 && total <= 21,
  };
}

/**
 * 取得目前手牌的 GTO 建議與對應策略表高亮座標
 * @param {object} hand - { cards, isSplitAces }
 * @param {object} dealerUpcard - { rank, suit }
 * @param {object} options - { canDouble, canSplit }
 */
export function getGtoRecommendation(hand, dealerUpcard, { canDouble = false, canSplit = false } = {}) {
  if (!hand || !hand.cards || hand.cards.length < 2 || !dealerUpcard) return null;

  const colIdx = getDealerColIndex(dealerUpcard);
  if (colIdx < 0) return null;

  const cards = hand.cards;
  const { total, isSoft } = evaluateHandTotal(cards);
  const dealerLabel = DEALER_COLS[colIdx];

  let section = 'hard';
  let rowKey = '';
  let rowLabel = '';
  let rawCode = 'H';

  // 1. 優先檢查對子（前提：目前規則與籌碼允許分牌）
  const isPair = cards.length === 2 && cardNumericValue(cards[0]) === cardNumericValue(cards[1]);
  if (isPair && canSplit) {
    const val = cardNumericValue(cards[0]);
    const pairKey = val === 11 ? 'PA' : `P${val}`;
    const pairRow = PAIR_TABLE.find((r) => r.key === pairKey);
    if (pairRow) {
      section = 'pair';
      rowKey = pairRow.key;
      rowLabel = pairRow.label;
      rawCode = pairRow.row[colIdx];
    }
  } else if (isSoft && total >= 13 && total <= 20) {
    // 2. 軟牌
    const softKey = `S${total}`;
    const softRow = SOFT_TABLE.find((r) => r.key === softKey);
    if (softRow) {
      section = 'soft';
      rowKey = softRow.key;
      rowLabel = softRow.label;
      rawCode = softRow.row[colIdx];
    }
  } else if (isSoft && total === 12) {
    // 特殊情況：拿到 A,A 但因已達 4 手上限或籌碼不足而無法分牌 -> 必為要牌（若為分 A 後且不能再分已自動停牌）
    section = 'pair';
    rowKey = 'PA';
    rowLabel = 'A,A';
    rawCode = hand.isSplitAces ? 'S' : 'H';
  } else {
    // 3. 硬牌
    const clamped = total <= 8 ? 8 : total >= 17 ? 17 : total;
    const hardKey = `H${clamped}`;
    const hardRow = HARD_TABLE.find((r) => r.key === hardKey);
    if (hardRow) {
      section = 'hard';
      rowKey = hardRow.key;
      rowLabel = hardRow.label;
      rawCode = hardRow.row[colIdx];
    }
  }

  // 將表格原始代碼轉換為當前實際可執行的最佳動作
  let effectiveAction = 'hit';
  let effectiveLabel = '要牌 (Hit)';

  if (rawCode === 'H') {
    effectiveAction = 'hit';
    effectiveLabel = '要牌 (Hit)';
  } else if (rawCode === 'S') {
    effectiveAction = 'stand';
    effectiveLabel = '停牌 (Stand)';
  } else if (rawCode === 'P') {
    if (canSplit) {
      effectiveAction = 'split';
      effectiveLabel = '分牌 (Split)';
    } else {
      effectiveAction = 'hit';
      effectiveLabel = '要牌 (Hit)';
    }
  } else if (rawCode === 'D') {
    if (canDouble) {
      effectiveAction = 'double';
      effectiveLabel = '賭倍 (Double)';
    } else {
      effectiveAction = 'hit';
      effectiveLabel = '要牌 (Hit，無法賭倍)';
    }
  } else if (rawCode === 'Ds') {
    if (canDouble) {
      effectiveAction = 'double';
      effectiveLabel = '賭倍 (Double)';
    } else {
      effectiveAction = 'stand';
      effectiveLabel = '停牌 (Stand，無法賭倍)';
    }
  }

  // 分 A 後若再拿到 A 且可續分（RSA），動作僅限分牌或停牌，GTO 為分牌
  if (hand.isSplitAces && isPair && canSplit) {
    section = 'pair';
    rowKey = 'PA';
    rowLabel = 'A,A';
    rawCode = 'P';
    effectiveAction = 'split';
    effectiveLabel = '分牌 (Split / RSA)';
  }

  return {
    section,
    rowKey,
    rowLabel,
    colIdx,
    dealerLabel,
    rawCode,
    effectiveAction,
    effectiveLabel,
  };
}
