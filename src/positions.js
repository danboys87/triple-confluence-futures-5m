'use strict';

/**
 * Manajemen posisi paper.
 * Exit: SL -1R, stop +0,25R setelah TP1, TP3 +3R. TP2 hanya penanda.
 * Fill paper tepat di level yang dilewati (bukan harga ticker overshoot),
 * sama seperti Space setelah perbaikan exit live.
 */

function signOf(position) { return position.side === 'LONG' ? 1 : -1; }

function bufferStop(position) {
  return position.entry + signOf(position) * 0.25 * position.riskDistance;
}

function liveR(position, price) {
  return signOf(position) * (price - position.entry) / position.riskDistance;
}

const DEFAULT_FEE_RATE_PCT = 0.06; // estimasi fee taker per sisi, % notional

function feeUsdt(position) {
  const rate = position.feeRatePct ?? DEFAULT_FEE_RATE_PCT;
  return position.notionalUsdt * 2 * rate / 100; // bolak-balik entry+exit
}

function grossPnlUsdt(position, exitPrice) {
  return position.notionalUsdt * signOf(position) * (exitPrice - position.entry) / position.entry;
}

/** PnL bersih setelah estimasi fee bolak-balik (funding/slippage belum). */
function pnlUsdt(position, exitPrice) {
  return grossPnlUsdt(position, exitPrice) - feeUsdt(position);
}

/** PnL bersih trade tersimpan; trade lama tanpa feeUsdt dipotong estimasi. */
function netTradePnlUsdt(trade) {
  return trade.feeUsdt != null ? trade.pnlUsdt : trade.pnlUsdt - feeUsdt(trade);
}

function openPosition(candidate, config, now = Date.now()) {
  // Entry paper = harga pasar saat sinyal terkonfirmasi (setelah candle
  // tutup), bukan referensi close[1] yang sudah lewat. Level SL/TP digeser
  // mengikuti entry dengan jarak risiko (R) yang sama, persis jalur live.
  const sign = candidate.direction === 'BUY' ? 1 : -1;
  const entry = candidate.marketPrice ?? candidate.entry;
  const stopLoss = entry - sign * candidate.riskDistance;
  return {
    id: `${candidate.symbol}-${candidate.signalBarTime}`,
    mode: 'paper',
    symbol: candidate.symbol,
    side: candidate.direction === 'BUY' ? 'LONG' : 'SHORT',
    signalBarTime: candidate.signalBarTime,
    entry,
    referenceEntry: candidate.entry, // close[1] trade plan, hanya catatan
    marketPriceAtOpen: candidate.marketPrice ?? null,
    stopLoss,
    currentStop: stopLoss,
    tp1: entry + sign * candidate.riskDistance,
    tp2: entry + sign * candidate.riskDistance * 2,
    tp3: entry + sign * candidate.riskDistance * 3,
    tpHit: 0,
    riskDistance: candidate.riskDistance,
    marginUsdt: config.marginUsdt,
    leverage: config.leverage,
    marginMode: 'isolated',
    notionalUsdt: config.notionalUsdt,
    feeRatePct: config.feeRatePct ?? DEFAULT_FEE_RATE_PCT,
    rankScore: candidate.rankScore,
    rank: candidate.rank,
    openedAt: now,
    lastPrice: candidate.marketPrice ?? candidate.entry,
    lastCheckedAt: now,
    status: 'OPEN',
  };
}

/**
 * Periksa satu posisi terhadap harga ticker.
 * Mengembalikan { position, closed } — closed berisi trade bila exit.
 */
function checkPosition(position, price, now = Date.now()) {
  const p = { ...position, lastPrice: price, lastCheckedAt: now };
  const sign = signOf(p);
  const beyond = (level) => sign * (price - level) >= 0;

  if (beyond(p.tp3)) {
    p.tpHit = 3;
    return { position: p, closed: close(p, p.tp3, 'TP3', 3, now) };
  }
  if (p.tpHit < 1 && beyond(p.tp1)) {
    p.tpHit = 1;
    p.currentStop = bufferStop(p);
  }
  if (p.tpHit < 2 && beyond(p.tp2)) p.tpHit = 2;

  const stopHit = sign * (p.currentStop - price) >= 0;
  if (stopHit) {
    const isBuffer = p.tpHit >= 1;
    return {
      position: p,
      closed: close(p, p.currentStop, isBuffer ? 'BUFFER_0.25R' : 'SL', isBuffer ? 0.25 : -1, now),
    };
  }
  return { position: p, closed: null };
}

function close(position, exitPrice, reason, resultR, now) {
  return {
    ...position,
    status: 'CLOSED',
    exitPrice,
    exitReason: reason,
    resultR,
    grossPnlUsdt: Math.round(grossPnlUsdt(position, exitPrice) * 10000) / 10000,
    feeUsdt: Math.round(feeUsdt(position) * 10000) / 10000,
    pnlUsdt: Math.round(pnlUsdt(position, exitPrice) * 10000) / 10000,
    closedAt: now,
  };
}

module.exports = { openPosition, checkPosition, bufferStop, liveR, pnlUsdt, grossPnlUsdt, feeUsdt, netTradePnlUsdt, DEFAULT_FEE_RATE_PCT };
