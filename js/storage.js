// js/storage.js
// 管理 localStorage 中的籌碼、勝率統計、GTO 正確率、偏好設定與近期牌局紀錄

const STORAGE_KEY = 'blackjack_gto_trainer_v1';

export const DEFAULT_BANKROLL = 1000;
const MAX_HISTORY = 50;

export function createDefaultState() {
  return {
    bankroll: DEFAULT_BANKROLL,
    lastBet: 0,
    stats: {
      hands: 0,
      wins: 0,
      losses: 0,
      pushes: 0,
      blackjacks: 0,
      netProfit: 0,
      gtoCorrect: 0,
      gtoTotal: 0,
      insuranceBought: 0,
      insuranceWon: 0,
      insuranceNet: 0,
    },
    settings: {
      showGtoHint: true,
      showGtoAlert: true,
      showCount: true,
      showOdds: true,
    },
    history: [],
  };
}

export function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createDefaultState();
    const parsed = JSON.parse(raw);
    const def = createDefaultState();
    return {
      bankroll: typeof parsed.bankroll === 'number' && !Number.isNaN(parsed.bankroll)
        ? parsed.bankroll
        : def.bankroll,
      lastBet: typeof parsed.lastBet === 'number' ? parsed.lastBet : 0,
      stats: { ...def.stats, ...(parsed.stats || {}) },
      settings: {
        ...def.settings,
        ...(parsed.settings || {}),
        ...(parsed.settings && parsed.settings.showCount === undefined && typeof parsed.settings.showCountAndOdds === 'boolean'
          ? { showCount: parsed.settings.showCountAndOdds }
          : {}),
        ...(parsed.settings && parsed.settings.showOdds === undefined && typeof parsed.settings.showCountAndOdds === 'boolean'
          ? { showOdds: parsed.settings.showCountAndOdds }
          : {}),
      },
      history: Array.isArray(parsed.history) ? parsed.history.slice(0, MAX_HISTORY) : [],
    };
  } catch {
    return createDefaultState();
  }
}

export function saveState(state) {
  try {
    const trimmed = {
      ...state,
      history: (state.history || []).slice(0, MAX_HISTORY),
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota or private mode errors
  }
}

export function resetStatsInState(state) {
  const def = createDefaultState();
  state.stats = { ...def.stats };
  state.history = [];
  saveState(state);
  return state;
}

export function resetAllInState(state) {
  const def = createDefaultState();
  state.bankroll = def.bankroll;
  state.lastBet = 0;
  state.stats = { ...def.stats };
  state.history = [];
  saveState(state);
  return state;
}

export function formatMoney(amount) {
  const isNeg = amount < 0;
  const abs = Math.abs(amount);
  const hasCents = Math.abs(abs - Math.round(abs)) > 0.001;
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: hasCents ? 2 : 0,
  });
  return `${isNeg ? '-' : ''}$${formatted}`;
}
