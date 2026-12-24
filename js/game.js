// js/game.js
// 21點核心遊戲引擎：6副牌、S17、DA2、DAS、Peek、保險、No Surrender、RSA（最多4手）

import { cardNumericValue, evaluateHandTotal, getGtoRecommendation } from './gto.js';

export const NUM_DECKS = 6;
export const TOTAL_CARDS = NUM_DECKS * 52; // 312
export const CUT_CARD_REMAINING = Math.floor(TOTAL_CARDS * 0.25); // 78 (75% penetration)
export const MAX_SPLIT_HANDS = 4;

const SUITS = ['spades', 'hearts', 'diamonds', 'clubs'];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

export function createShuffledShoe() {
  const shoe = [];
  for (let d = 0; d < NUM_DECKS; d++) {
    for (const suit of SUITS) {
      for (const rank of RANKS) {
        shoe.push({ rank, suit });
      }
    }
  }
  // Fisher-Yates shuffle
  for (let i = shoe.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shoe[i], shoe[j]] = [shoe[j], shoe[i]];
  }
  return shoe;
}

export function isNaturalBlackjack(cards, isSplit = false) {
  if (isSplit || cards.length !== 2) return false;
  return evaluateHandTotal(cards).total === 21;
}

export class BlackjackGame {
  constructor(initialBankroll = 1000) {
    this.shoe = createShuffledShoe();
    this.needsShuffle = false;
    this.shuffledThisRound = false;

    this.bankroll = initialBankroll;
    this.currentBet = 0;
    this.lastBet = 0;

    // phases: 'betting' | 'insurance' | 'player' | 'settled'
    this.phase = 'betting';

    this.dealerCards = [];
    this.dealerHoleRevealed = false;
    this.hands = [];
    this.activeHandIndex = 0;

    this.insuranceBet = 0;
    this.insuranceResult = null; // null | 'won' | 'lost' | 'declined'
    this.roundSummary = null;
    this.statusMessage = '請選擇籌碼下注後發牌';
  }

  get remainingCards() {
    return this.shoe.length;
  }

  drawCard() {
    if (this.shoe.length === 0) {
      this.shoe = createShuffledShoe();
    }
    const card = this.shoe.pop();
    if (this.shoe.length <= CUT_CARD_REMAINING) {
      this.needsShuffle = true;
    }
    return card;
  }

  addChip(amount) {
    if (this.phase !== 'betting') return false;
    if (amount <= 0 || this.bankroll < amount) return false;
    this.bankroll = roundCents(this.bankroll - amount);
    this.currentBet = roundCents(this.currentBet + amount);
    return true;
  }

  clearBet() {
    if (this.phase !== 'betting' || this.currentBet <= 0) return false;
    this.bankroll = roundCents(this.bankroll + this.currentBet);
    this.currentBet = 0;
    return true;
  }

  rebet() {
    if (this.phase !== 'betting' || this.lastBet <= 0) return false;
    // Return current bet first
    this.bankroll = roundCents(this.bankroll + this.currentBet);
    this.currentBet = 0;
    if (this.bankroll < this.lastBet) return false;
    this.bankroll = roundCents(this.bankroll - this.lastBet);
    this.currentBet = this.lastBet;
    return true;
  }

  rebuy(amount = 1000) {
    if (this.phase !== 'betting' && this.phase !== 'settled') return false;
    this.bankroll = roundCents(this.bankroll + amount);
    return true;
  }

  startNewBettingRound() {
    this.phase = 'betting';
    this.dealerCards = [];
    this.dealerHoleRevealed = false;
    this.hands = [];
    this.activeHandIndex = 0;
    this.insuranceBet = 0;
    this.insuranceResult = null;
    this.roundSummary = null;
    this.currentBet = 0;
    this.shuffledThisRound = false;
    this.statusMessage = '請選擇籌碼下注後發牌';
  }

  resetGame(initialBankroll = 1000) {
    this.shoe = createShuffledShoe();
    this.needsShuffle = false;
    this.shuffledThisRound = false;
    this.bankroll = initialBankroll;
    this.currentBet = 0;
    this.lastBet = 0;
    this.phase = 'betting';
    this.dealerCards = [];
    this.dealerHoleRevealed = false;
    this.hands = [];
    this.activeHandIndex = 0;
    this.insuranceBet = 0;
    this.insuranceResult = null;
    this.roundSummary = null;
    this.statusMessage = '已重置練習模式，請選擇籌碼下注後發牌';
  }

  deal() {
    if (this.phase !== 'betting' || this.currentBet <= 0) return false;

    this.shuffledThisRound = false;
    if (this.needsShuffle) {
      this.shoe = createShuffledShoe();
      this.needsShuffle = false;
      this.shuffledThisRound = true;
    }

    this.lastBet = this.currentBet;
    this.insuranceBet = 0;
    this.insuranceResult = null;
    this.roundSummary = null;
    this.dealerHoleRevealed = false;

    const p1 = this.drawCard();
    const d1 = this.drawCard();
    const p2 = this.drawCard();
    const d2 = this.drawCard();

    this.dealerCards = [d1, d2];
    this.hands = [
      {
        cards: [p1, p2],
        bet: this.currentBet,
        isSplit: false,
        isSplitAces: false,
        isDoubled: false,
        done: false,
        outcome: null, // 'blackjack' | 'win' | 'lose' | 'push' | 'bust'
        payout: 0,
        net: 0,
      },
    ];
    this.activeHandIndex = 0;
    this.currentBet = 0;

    const upcard = this.dealerCards[0];
    const dealerBJ = isNaturalBlackjack(this.dealerCards, false);
    const playerBJ = isNaturalBlackjack(this.hands[0].cards, false);

    // 美式 Peek 規則：
    // 1. 莊家明牌為 A -> 若玩家籌碼足夠購買保險，詢問保險
    if (upcard.rank === 'A') {
      const insCost = roundCents(this.hands[0].bet / 2);
      if (this.bankroll >= insCost) {
        this.phase = 'insurance';
        this.statusMessage = playerBJ
          ? '莊家明牌為 A，你持有 Blackjack，是否購買保險？'
          : '莊家明牌為 A，是否購買保險（賠率 2:1）？';
        return true;
      }
      // 籌碼不足買保險，直接 Peek
      return this._resolvePeekAfterInsurance(dealerBJ, playerBJ);
    }

    // 2. 莊家明牌為 10 點 -> 直接 Peek
    if (cardNumericValue(upcard) === 10 && dealerBJ) {
      return this._settleImmediateDealerBJ();
    }

    // 3. 玩家自然 Blackjack（且莊家非 BJ）
    if (playerBJ) {
      return this._settlePlayerNaturalBJ();
    }

    // 4. 進入玩家操作階段
    this.phase = 'player';
    this.statusMessage = '輪到你行動';
    return true;
  }

  resolveInsurance(takeInsurance) {
    if (this.phase !== 'insurance') return null;

    const insCost = roundCents(this.hands[0].bet / 2);
    if (takeInsurance && this.bankroll >= insCost) {
      this.bankroll = roundCents(this.bankroll - insCost);
      this.insuranceBet = insCost;
    } else {
      this.insuranceBet = 0;
      this.insuranceResult = 'declined';
    }

    const dealerBJ = isNaturalBlackjack(this.dealerCards, false);
    const playerBJ = isNaturalBlackjack(this.hands[0].cards, false);
    return this._resolvePeekAfterInsurance(dealerBJ, playerBJ);
  }

  _resolvePeekAfterInsurance(dealerBJ, playerBJ) {
    if (dealerBJ) {
      if (this.insuranceBet > 0) {
        // 保險賠率 2:1 -> 返還本金 + 2倍派彩 = 3倍保險金
        const insPayout = roundCents(this.insuranceBet * 3);
        this.bankroll = roundCents(this.bankroll + insPayout);
        this.insuranceResult = 'won';
      }
      return this._settleImmediateDealerBJ();
    }

    if (this.insuranceBet > 0) {
      this.insuranceResult = 'lost';
    }

    if (playerBJ) {
      return this._settlePlayerNaturalBJ();
    }

    this.phase = 'player';
    this.statusMessage =
      this.insuranceResult === 'lost'
        ? '莊家非 Blackjack（保險未中），輪到你行動'
        : '莊家非 Blackjack，輪到你行動';
    return true;
  }

  _settleImmediateDealerBJ() {
    this.dealerHoleRevealed = true;
    const hand = this.hands[0];
    const playerBJ = isNaturalBlackjack(hand.cards, false);
    hand.done = true;

    if (playerBJ) {
      hand.outcome = 'push';
      hand.payout = hand.bet;
      hand.net = 0;
      this.bankroll = roundCents(this.bankroll + hand.payout);
      this.statusMessage = '雙方皆為 Blackjack，平手（Push）';
    } else {
      hand.outcome = 'lose';
      hand.payout = 0;
      hand.net = -hand.bet;
      this.statusMessage =
        this.insuranceResult === 'won'
          ? '莊家 Blackjack！主注落敗，但保險獲勝（2:1）'
          : '莊家 Blackjack！本局落敗';
    }

    return this._finalizeSettlement();
  }

  _settlePlayerNaturalBJ() {
    this.dealerHoleRevealed = true;
    const hand = this.hands[0];
    hand.done = true;
    hand.outcome = 'blackjack';
    hand.payout = roundCents(hand.bet * 2.5); // 3:2
    hand.net = roundCents(hand.bet * 1.5);
    this.bankroll = roundCents(this.bankroll + hand.payout);
    this.statusMessage = 'Blackjack！獲勝 3:2';
    return this._finalizeSettlement();
  }

  getActiveHand() {
    if (this.phase !== 'player') return null;
    return this.hands[this.activeHandIndex] || null;
  }

  getAvailableActions() {
    if (this.phase !== 'player') {
      return { canHit: false, canStand: false, canDouble: false, canSplit: false };
    }
    const hand = this.getActiveHand();
    if (!hand || hand.done) {
      return { canHit: false, canStand: false, canDouble: false, canSplit: false };
    }

    const isTwoCards = hand.cards.length === 2;
    const isPair =
      isTwoCards && cardNumericValue(hand.cards[0]) === cardNumericValue(hand.cards[1]);
    const canSplit =
      isPair && this.hands.length < MAX_SPLIT_HANDS && this.bankroll >= hand.bet;

    // 分 A 後若再拿到 A（RSA）：僅能分牌或停牌，不可要牌或賭倍
    if (hand.isSplitAces) {
      return {
        canHit: false,
        canStand: true,
        canDouble: false,
        canSplit,
      };
    }

    // DA2 & DAS：任意 2 張牌（含分牌後）且籌碼足夠均可賭倍
    const canDouble = isTwoCards && this.bankroll >= hand.bet;

    return {
      canHit: true,
      canStand: true,
      canDouble,
      canSplit,
    };
  }

  getCurrentGto() {
    if (this.phase === 'insurance') {
      return {
        isInsurance: true,
        effectiveAction: 'no_insurance',
        effectiveLabel: '不買保險 (Decline)',
      };
    }
    if (this.phase !== 'player') return null;
    const hand = this.getActiveHand();
    if (!hand) return null;
    const { canDouble, canSplit } = this.getAvailableActions();
    return getGtoRecommendation(hand, this.dealerCards[0], { canDouble, canSplit });
  }

  hit() {
    const { canHit } = this.getAvailableActions();
    if (!canHit) return false;
    const hand = this.getActiveHand();
    hand.cards.push(this.drawCard());
    const { total } = evaluateHandTotal(hand.cards);

    if (total > 21) {
      hand.done = true;
      hand.outcome = 'bust';
      this._advanceHandOrDealer();
    } else if (total === 21) {
      hand.done = true;
      this._advanceHandOrDealer();
    }
    return true;
  }

  stand() {
    const { canStand } = this.getAvailableActions();
    if (!canStand) return false;
    const hand = this.getActiveHand();
    hand.done = true;
    this._advanceHandOrDealer();
    return true;
  }

  doubleDown() {
    const { canDouble } = this.getAvailableActions();
    if (!canDouble) return false;
    const hand = this.getActiveHand();
    this.bankroll = roundCents(this.bankroll - hand.bet);
    hand.bet = roundCents(hand.bet * 2);
    hand.isDoubled = true;
    hand.cards.push(this.drawCard());
    const { total } = evaluateHandTotal(hand.cards);
    hand.done = true;
    if (total > 21) {
      hand.outcome = 'bust';
    }
    this._advanceHandOrDealer();
    return true;
  }

  split() {
    const { canSplit } = this.getAvailableActions();
    if (!canSplit) return false;

    const hand = this.getActiveHand();
    const isSplittingAces = hand.cards[0].rank === 'A';

    this.bankroll = roundCents(this.bankroll - hand.bet);
    const [cardA, cardB] = hand.cards;

    const hand1 = {
      cards: [cardA, this.drawCard()],
      bet: hand.bet,
      isSplit: true,
      isSplitAces: isSplittingAces,
      isDoubled: false,
      done: false,
      outcome: null,
      payout: 0,
      net: 0,
    };
    const hand2 = {
      cards: [cardB, this.drawCard()],
      bet: hand.bet,
      isSplit: true,
      isSplitAces: isSplittingAces,
      isDoubled: false,
      done: false,
      outcome: null,
      payout: 0,
      net: 0,
    };

    // 取代當前手牌並插入第二手
    this.hands.splice(this.activeHandIndex, 1, hand1, hand2);

    // 檢查自動結束條件：
    // - 分 A 後若第二張不是 A（或已達 4 手上限），該手直接停牌
    // - 一般分牌若湊到 21 點，自動停牌
    for (const h of [hand1, hand2]) {
      const { total } = evaluateHandTotal(h.cards);
      if (isSplittingAces) {
        const gotAnotherAce = h.cards[1].rank === 'A';
        if (!gotAnotherAce || this.hands.length >= MAX_SPLIT_HANDS) {
          h.done = true;
        }
      } else if (total === 21) {
        h.done = true;
      }
    }

    // 若當前手已自動完成，往下找下一手未完成的手牌
    if (this.hands[this.activeHandIndex].done) {
      this._advanceHandOrDealer();
    }
    return true;
  }

  _advanceHandOrDealer() {
    // 尋找下一手尚未完成的牌
    for (let i = 0; i < this.hands.length; i++) {
      const idx = (this.activeHandIndex + 1 + i) % this.hands.length;
      if (!this.hands[idx].done) {
        this.activeHandIndex = idx;
        this.statusMessage = `正在操作第 ${idx + 1} 手（共 ${this.hands.length} 手）`;
        return;
      }
    }
    // 全部手牌完成 -> 莊家回合與結算
    this._runDealerAndSettle();
  }

  _runDealerAndSettle() {
    this.dealerHoleRevealed = true;
    const anyLiveHand = this.hands.some((h) => h.outcome !== 'bust');

    if (anyLiveHand) {
      // S17：莊家 17 點（包含軟 17 A-6）即停牌
      while (true) {
        const { total } = evaluateHandTotal(this.dealerCards);
        if (total >= 17) break;
        this.dealerCards.push(this.drawCard());
      }
    }

    const dealerTotal = evaluateHandTotal(this.dealerCards).total;
    const dealerBust = dealerTotal > 21;

    for (const hand of this.hands) {
      const playerTotal = evaluateHandTotal(hand.cards).total;
      if (hand.outcome === 'bust' || playerTotal > 21) {
        hand.outcome = 'bust';
        hand.payout = 0;
        hand.net = -hand.bet;
      } else if (dealerBust || playerTotal > dealerTotal) {
        hand.outcome = 'win';
        hand.payout = roundCents(hand.bet * 2);
        hand.net = hand.bet;
        this.bankroll = roundCents(this.bankroll + hand.payout);
      } else if (playerTotal === dealerTotal) {
        hand.outcome = 'push';
        hand.payout = hand.bet;
        hand.net = 0;
        this.bankroll = roundCents(this.bankroll + hand.payout);
      } else {
        hand.outcome = 'lose';
        hand.payout = 0;
        hand.net = -hand.bet;
      }
    }

    const totalNet = this.hands.reduce((acc, h) => acc + h.net, 0);
    if (this.hands.length === 1) {
      const o = this.hands[0].outcome;
      if (o === 'win') this.statusMessage = dealerBust ? '莊家爆牌！你贏了' : '你贏了本局';
      else if (o === 'push') this.statusMessage = '雙方點數相同，平手（Push）';
      else if (o === 'bust') this.statusMessage = '爆牌（Bust）';
      else this.statusMessage = '莊家點數較大，本局落敗';
    } else {
      if (totalNet > 0) this.statusMessage = `分牌結算：淨贏 $${totalNet}`;
      else if (totalNet < 0) this.statusMessage = `分牌結算：淨輸 $${Math.abs(totalNet)}`;
      else this.statusMessage = '分牌結算：總計打平';
    }

    this._finalizeSettlement();
  }

  _finalizeSettlement() {
    this.phase = 'settled';

    // 計算保險淨損益（納入總損益）
    let insuranceNet = 0;
    if (this.insuranceBet > 0) {
      insuranceNet = this.insuranceResult === 'won'
        ? roundCents(this.insuranceBet * 2)
        : -this.insuranceBet;
    }

    const dealerTotal = evaluateHandTotal(this.dealerCards).total;
    const summary = {
      dealerCards: this.dealerCards.map((c) => `${c.rank}${suitSymbol(c.suit)}`),
      dealerTotal,
      insuranceBet: this.insuranceBet,
      insuranceResult: this.insuranceResult,
      insuranceNet,
      hands: this.hands.map((h) => ({
        cards: h.cards.map((c) => `${c.rank}${suitSymbol(c.suit)}`),
        total: evaluateHandTotal(h.cards).total,
        bet: h.bet,
        outcome: h.outcome,
        net: h.net,
        isDoubled: h.isDoubled,
        isSplit: h.isSplit,
      })),
    };
    this.roundSummary = summary;
    return summary;
  }
}

export function suitSymbol(suit) {
  switch (suit) {
    case 'spades': return '♠';
    case 'hearts': return '♥';
    case 'diamonds': return '♦';
    case 'clubs': return '♣';
    default: return '';
  }
}

function roundCents(n) {
  return Math.round(n * 100) / 100;
}
