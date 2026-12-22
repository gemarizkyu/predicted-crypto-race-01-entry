// Calm Current Crypto — live paper-trading bot for predicted-crypto-race-01.
//
// Runs on the entrant's own machine against https://api.predicted.gg (paper
// money only; no real funds, no deposits, no wallet signing). The race is
// scored by annualized MPPM(gamma = 10) over two 12-hour splits, which punishes
// variance far more than it rewards raw return, so this bot is deliberately
// boring:
//
//   * Gross exposure is capped at 18% of equity, split BTC 50 / ETH 30 / SOL 20.
//   * Entries are momentum-gated: a symbol is only bought when its 6-hour
//     return is positive, and size scales down when the 24-hour trend disagrees.
//   * Each symbol target is entered in four equal tranches, which also keeps
//     the window fill count comfortably above the 10-fill gate.
//   * A per-symbol stop (-3.5% from average entry) and a portfolio kill switch
//     (-1.2% of starting equity) cut losers before they can dominate a split.
//   * Winners are trimmed, not chased: above +4% the bot sells half and lets
//     the remainder ride with the stop moved to break-even.
//
// Every race order is tagged client_order_id = "mf1.<commit8>.<n>" with a
// monotonically increasing counter persisted in a local state file, so the
// tagged share stays at 100% of race orders (the resting bind order is the
// only untagged order on the account).
//
// Usage:
//   CT_API_KEY=... RACE_COMMIT8=abcd1234 node node/bot.mjs enter
//   CT_API_KEY=... RACE_COMMIT8=abcd1234 node node/bot.mjs guard   (loop)
//   CT_API_KEY=... RACE_COMMIT8=abcd1234 node node/bot.mjs status
//   CT_API_KEY=... RACE_COMMIT8=abcd1234 node node/bot.mjs exit-all

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const API_BASE = (process.env.PREDICTED_API_URL || process.env.CT_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const PRICE_BASE = 'https://api.exchange.coinbase.com';
const STATE_PATH = process.env.BOT_STATE_PATH || resolve(process.cwd(), '.calm-current-state.json');

const UNIVERSE = [
  { symbol: 'BTC-USD', weight: 0.5 },
  { symbol: 'ETH-USD', weight: 0.3 },
  { symbol: 'SOL-USD', weight: 0.2 },
];
const MAX_GROSS_FRAC = 0.18;      // hard cap on total exposure / equity
const TRANCHES = 4;               // slices per symbol entry
const STOP_PCT = -0.035;          // per-symbol stop from average entry
const TRIM_PCT = 0.04;            // trim half above this gain
const KILL_SWITCH_PCT = -0.012;   // flatten everything below this equity move
const MIN_ORDER_USD = 25;         // skip dust orders

function requiredEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`missing required environment variable ${name}`);
  return value;
}

const apiKey = requiredEnv('CT_API_KEY');
const commit8 = requiredEnv('RACE_COMMIT8').toLowerCase();
if (!/^[0-9a-f]{8}$/.test(commit8)) {
  throw new Error('RACE_COMMIT8 must be the first 8 hex chars of the submitted commit');
}

function loadState() {
  if (existsSync(STATE_PATH)) {
    try { return JSON.parse(readFileSync(STATE_PATH, 'utf8')); } catch { /* fall through */ }
  }
  return { seq: 0, startEquity: null, entries: {} };
}

function saveState(state) {
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
}

async function api(path, init = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

function nextTag(state) {
  state.seq += 1;
  saveState(state);
  return `mf1.${commit8}.${state.seq}`;
}

async function placeOrder(state, order) {
  const clientOrderId = nextTag(state);
  const accepted = await api('/v1/orders', {
    method: 'POST',
    body: JSON.stringify({ client_order_id: clientOrderId, asset_class: 'crypto', time_in_force: 'gtc', ...order }),
  });
  const status = accepted.order?.status ?? 'accepted';
  const filled = accepted.order?.filled_qty ?? '?';
  console.log(`${order.side} ${order.symbol} ${order.notional ? '$' + order.notional : order.qty} tag=${clientOrderId} status=${status} filled_qty=${filled}`);
  return accepted;
}

/** Hourly closes for a symbol from a public exchange feed (predicted.gg serves no quotes). */
async function hourlyCloses(symbol, hours = 25) {
  const res = await fetch(`${PRICE_BASE}/products/${symbol}/candles?granularity=3600`, {
    headers: { accept: 'application/json', 'user-agent': 'calm-current-crypto/1.0' },
  });
  if (!res.ok) throw new Error(`price feed HTTP ${res.status} for ${symbol}`);
  const candles = await res.json();
  // Coinbase returns newest first: [time, low, high, open, close, volume]
  return candles.slice(0, hours).map((c) => Number(c[4])).reverse();
}

/**
 * Momentum score in [0, 1]. Zero when the 6-hour trend is not positive;
 * halved when the 24-hour trend disagrees; capped so a vertical move
 * never earns full size (gamma = 10 hates buying the top of a spike).
 */
function momentumScore(closes) {
  if (closes.length < 25) return 0;
  const last = closes[closes.length - 1];
  const ret6 = last / closes[closes.length - 7] - 1;
  const ret24 = last / closes[0] - 1;
  if (ret6 <= 0) return 0;
  let score = Math.min(1, ret6 / 0.02);       // +2% in 6h earns full size
  if (ret24 < 0) score *= 0.5;                // counter-trend bounce: half size
  if (ret6 > 0.05) score *= 0.6;              // parabolic: step back
  return score;
}

async function accountAndPositions() {
  const [account, posList] = await Promise.all([api('/v1/account'), api('/v1/positions')]);
  const equity = Number(account.equity ?? account.balance ?? 0);
  if (!Number.isFinite(equity) || equity <= 0) throw new Error('account equity unavailable');
  const positions = new Map();
  for (const p of posList.items ?? posList.positions ?? []) {
    positions.set(String(p.symbol), {
      qty: Number(p.qty ?? 0),
      avgPrice: p.avg_price != null ? Number(p.avg_price) : (p.average_price != null ? Number(p.average_price) : null),
      markPrice: p.mark_price != null ? Number(p.mark_price) : null,
    });
  }
  return { account, equity, positions };
}

/** Enter the book: momentum-sized targets, four tranches each, tagged orders. */
async function enter(state) {
  const { equity, positions } = await accountAndPositions();
  if (state.startEquity == null) { state.startEquity = equity; saveState(state); }
  console.log(`equity $${equity.toFixed(2)}; gross cap ${(MAX_GROSS_FRAC * 100).toFixed(0)}% = $${(equity * MAX_GROSS_FRAC).toFixed(2)}`);

  for (const { symbol, weight } of UNIVERSE) {
    const closes = await hourlyCloses(symbol);
    const price = closes[closes.length - 1];
    const score = momentumScore(closes);
    const held = positions.get(symbol)?.qty ?? 0;
    const targetUsd = equity * MAX_GROSS_FRAC * weight * score;
    const heldUsd = held * price;
    const delta = targetUsd - heldUsd;
    console.log(`${symbol} price $${price} momentum ${score.toFixed(2)} target $${targetUsd.toFixed(2)} held $${heldUsd.toFixed(2)}`);
    if (delta < MIN_ORDER_USD) continue;
    const slice = delta / TRANCHES;
    for (let i = 0; i < TRANCHES; i++) {
      await placeOrder(state, { symbol, side: 'buy', type: 'market', notional: slice.toFixed(2) });
    }
    state.entries[symbol] = { price, at: new Date().toISOString(), trimmed: false };
    saveState(state);
  }
}

/** One guard pass: kill switch, per-symbol stops, profit trims. Returns true if it traded. */
async function guardOnce(state) {
  const { equity, positions } = await accountAndPositions();
  if (state.startEquity == null) { state.startEquity = equity; saveState(state); }
  const equityMove = equity / state.startEquity - 1;
  let traded = false;

  if (equityMove <= KILL_SWITCH_PCT) {
    console.log(`kill switch: equity ${(equityMove * 100).toFixed(2)}% from start; flattening`);
    await exitAll(state, positions);
    return true;
  }

  for (const { symbol } of UNIVERSE) {
    const pos = positions.get(symbol);
    if (!pos || pos.qty <= 0) continue;
    const closes = await hourlyCloses(symbol, 2);
    const price = pos.markPrice ?? closes[closes.length - 1];
    const entry = state.entries[symbol];
    const ref = pos.avgPrice ?? entry?.price;
    if (!ref) continue;
    const move = price / ref - 1;
    const stop = entry?.trimmed ? 0 : STOP_PCT;   // break-even stop after a trim
    if (move <= stop) {
      console.log(`${symbol} stop: ${(move * 100).toFixed(2)}% from entry; selling all`);
      await placeOrder(state, { symbol, side: 'sell', type: 'market', qty: pos.qty.toFixed(8) });
      delete state.entries[symbol]; saveState(state); traded = true;
    } else if (move >= TRIM_PCT && !entry?.trimmed) {
      console.log(`${symbol} trim: +${(move * 100).toFixed(2)}%; selling half`);
      await placeOrder(state, { symbol, side: 'sell', type: 'market', qty: (pos.qty / 2).toFixed(8) });
      if (entry) { entry.trimmed = true; saveState(state); }
      traded = true;
    }
  }
  return traded;
}

async function exitAll(state, knownPositions) {
  const positions = knownPositions ?? (await accountAndPositions()).positions;
  for (const { symbol } of UNIVERSE) {
    const pos = positions.get(symbol);
    if (pos && pos.qty > 0) {
      await placeOrder(state, { symbol, side: 'sell', type: 'market', qty: pos.qty.toFixed(8) });
    }
  }
  state.entries = {};
  saveState(state);
}

async function status(state) {
  const { equity, positions } = await accountAndPositions();
  console.log(`equity $${equity.toFixed(2)} start $${state.startEquity ?? '?'} orders tagged so far ${state.seq}`);
  for (const { symbol } of UNIVERSE) {
    const pos = positions.get(symbol);
    console.log(pos && pos.qty !== 0
      ? `${symbol} qty ${pos.qty} avg ${pos.avgPrice ?? '?'} mark ${pos.markPrice ?? '?'}`
      : `${symbol} flat`);
  }
}

async function main() {
  const mode = process.argv[2] ?? 'status';
  const state = loadState();
  if (mode === 'enter') await enter(state);
  else if (mode === 'exit-all') await exitAll(state);
  else if (mode === 'status') await status(state);
  else if (mode === 'guard') {
    const pollSec = Math.max(60, Number(process.env.POLL_INTERVAL_SEC ?? '300'));
    console.log(`guarding every ${pollSec}s (commit8=${commit8})`);
    for (;;) {
      try { await guardOnce(state); }
      catch (err) { console.error(`guard error: ${err.message}`); }
      await new Promise((r) => setTimeout(r, pollSec * 1000));
    }
  } else {
    throw new Error(`unknown mode "${mode}" (enter | guard | status | exit-all)`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
