'use strict';

const fs = require('fs');
const path = require('path');
const bg = require('./bitget');
const { analyzeCandles } = require('./strategy');
const { getUniverse } = require('./universe');
const { scoreSignal, selectForSlots } = require('./ranking');
const { openPosition, checkPosition, liveR, pnlUsdt, netTradePnlUsdt } = require('./positions');
const { createLiveExecutor } = require('./live');

function fmtPrice(n) { return Number(n).toPrecision(8).replace(/\.?0+$/, ''); }

function loadState(dataDir) {
  const file = path.join(dataDir, 'state.json');
  try {
    return { positions: [], trades: [], doneSignals: {}, lastScan: null, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch {
    return { positions: [], trades: [], doneSignals: {}, lastScan: null };
  }
}

function saveState(dataDir, state) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'state.json');
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2));
  fs.renameSync(`${file}.tmp`, file);
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

function createBot(config, deps = {}) {
  const bitget = deps.bitget || bg;
  const state = deps.state || loadState(config.dataDir);
  if (!state.liveStatus) state.liveStatus = { unknown: [], blockedReason: null };
  const log = deps.log || ((m) => console.log(`${new Date().toISOString()} ${m}`));
  const executor = config.liveTrading
    ? (deps.executor || createLiveExecutor(config, {
      contractsProvider: () => bitget.contracts(), log,
    }))
    : null;

  async function init() {
    if (!executor) return { mode: 'paper' };
    const paperOpen = state.positions.filter((p) => p.mode !== 'live');
    if (paperOpen.length) {
      log(`PERINGATAN: ${paperOpen.length} posisi paper lama tidak dikelola mode LIVE`);
    }
    const rec = await executor.reconcileNow(state.positions);
    state.liveStatus = {
      unknown: rec.unknown.map((p) => `${p.symbol} ${p.side}`),
      blockedReason: rec.unknown.length
        ? 'posisi exchange tak dikenal, open baru diblokir' : null,
    };
    if (rec.unknown.length) {
      log(`REKONSILIASI: posisi exchange tak dikenal ${state.liveStatus.unknown.join(', ')}; open baru diblokir`);
    } else {
      log(`REKONSILIASI LIVE ok: ${rec.exchange.length} posisi exchange, ${rec.missing.length} lokal hilang`);
    }
    saveState(config.dataDir, state);
    return { mode: 'live', unknown: state.liveStatus.unknown };
  }

  async function resolveSymbols() {
    if (config.source === 'watchlist') return { symbols: config.watchlist, source: 'watchlist' };
    const contracts = await bitget.contracts();
    return getUniverse({ dataDir: config.dataDir, contracts });
  }

  async function scanOnce(now = Date.now()) {
    const universe = await resolveSymbols();
    let symbols = universe.symbols;
    if (config.scanLimit > 0) symbols = symbols.slice(0, config.scanLimit);
    const tickers = await bitget.tickers();

    const rows = await mapLimit(symbols, 5, async (symbol) => {
      try {
        const candles = await bitget.candles5m(symbol, config.historyBars, now);
        if (candles.length < 80) return { symbol, error: 'candle kurang' };
        const result = analyzeCandles(candles, config.strategy);
        const latest = result.latest;
        const signal = result.latestSignal;
        const ticker = tickers.get(symbol);
        const fresh = Boolean(signal && latest && signal.barTime === latest.time);
        const row = {
          symbol,
          price: ticker ? ticker.last : latest.candle.close,
          rsi: latest.rsi,
          signal: signal ? signal.direction : null,
          fresh,
          signalBarTime: signal ? signal.barTime : null,
        };
        if (fresh && signal) {
          const ages = signal.direction === 'BUY' ? signal.bullAges : signal.bearAges;
          const riskPct = (signal.riskDistance / signal.entry) * 100;
          const live = (signal.direction === 'BUY' ? 1 : -1)
            * (row.price - signal.entry) / signal.riskDistance;
          const { score, factors } = scoreSignal({
            ages, riskPct, rsi: latest.rsi, direction: signal.direction,
            liveR: live, volumeUsdt: ticker ? ticker.volumeUsdt : 0,
          });
          Object.assign(row, {
            entry: signal.entry, stopLoss: signal.stopLoss,
            tp1: signal.tp1, tp2: signal.tp2, tp3: signal.tp3,
            riskDistance: signal.riskDistance, rankScore: score, rankFactors: factors,
            marketPrice: row.price, direction: signal.direction,
          });
        }
        return row;
      } catch (error) {
        return { symbol, error: error.message };
      }
    });

    let openSymbols = new Set(state.positions.map((p) => p.symbol));
    let liveBlocked = null;
    if (executor) {
      const rec = await executor.reconcileNow(state.positions);
      openSymbols = new Set(rec.exchange.map((p) => p.symbol));
      state.liveStatus = {
        unknown: rec.unknown.map((p) => `${p.symbol} ${p.side}`),
        blockedReason: rec.unknown.length
          ? 'posisi exchange tak dikenal, open baru diblokir' : null,
      };
      if (rec.unknown.length) liveBlocked = state.liveStatus.blockedReason;
      if (config.killSwitch) liveBlocked = 'KILL_SWITCH aktif';
    }
    const candidates = rows.filter((r) => r.fresh && !r.error
      && !state.doneSignals[`${r.symbol}:${r.direction}:${r.signalBarTime}`]);
    const decisions = selectForSlots(candidates, openSymbols, config.maxOpenPositions);

    const opened = [];
    const liveSkipped = [];
    for (const d of decisions) {
      if (d.decision !== 'OPEN') continue;
      if (executor) {
        if (liveBlocked) { liveSkipped.push(`${d.symbol}: ${liveBlocked}`); continue; }
        try {
          const result = await executor.openLive(d, state.positions, state.trades, now);
          if (result.skipped) {
            liveSkipped.push(`${d.symbol}: ${result.skipped}`);
            log(`SKIP LIVE ${d.symbol}: ${result.skipped}`);
            continue;
          }
          state.positions.push(result);
          state.doneSignals[`${d.symbol}:${d.direction}:${d.signalBarTime}`] = now;
          opened.push(result);
          log(`OPEN LIVE ${result.symbol} ${result.side} entry=${fmtPrice(result.entry)} size=${result.size} SL=${fmtPrice(result.stopLoss)} TP3=${fmtPrice(result.tp3)} skor=${d.rankScore}`);
        } catch (error) {
          liveSkipped.push(`${d.symbol}: ${error.message}`);
          log(`GAGAL OPEN LIVE ${d.symbol}: ${error.message}`);
        }
        continue;
      }
      const position = openPosition(d, config, now);
      state.positions.push(position);
      state.doneSignals[`${d.symbol}:${d.direction}:${d.signalBarTime}`] = now;
      opened.push(position);
      log(`OPEN PAPER ${position.symbol} ${position.side} entry=${fmtPrice(position.entry)} SL=${fmtPrice(position.stopLoss)} TP3=${fmtPrice(position.tp3)} skor=${d.rankScore}`);
    }

    state.lastScan = {
      at: now, source: config.source, universeSource: universe.source,
      scanned: rows.length,
      buy: rows.filter((r) => r.signal === 'BUY').length,
      sell: rows.filter((r) => r.signal === 'SELL').length,
      fresh: candidates.length,
      opened: opened.map((p) => p.symbol),
      skippedCap: decisions.filter((d) => d.decision === 'SKIPPED_CAP').map((d) => d.symbol),
      liveSkipped,
      errors: rows.filter((r) => r.error).length,
    };
    saveState(config.dataDir, state);
    log(`SCAN ${JSON.stringify(state.lastScan)}`);
    return { rows, decisions, opened, summary: state.lastScan };
  }

  async function checkPositions(now = Date.now()) {
    if (executor) {
      const tickers = await bitget.tickers();
      const result = await executor.checkLive(state.positions, tickers, now);
      state.positions = result.positions;
      for (const trade of result.closed) {
        state.trades.unshift(trade);
        log(`CLOSE LIVE ${trade.symbol} ${trade.exitReason} @ ${fmtPrice(trade.exitPrice)} (${trade.resultR}R, ${trade.pnlUsdt} USDT)`);
      }
      state.trades = state.trades.slice(0, 1000);
      state.liveStatus = {
        unknown: result.unknown.map((p) => `${p.symbol} ${p.side}`),
        blockedReason: result.unknown.length
          ? 'posisi exchange tak dikenal, open baru diblokir' : null,
      };
      saveState(config.dataDir, state);
      return { checked: result.positions.length + result.closed.length, closed: result.closed };
    }
    if (!state.positions.length) return { checked: 0, closed: [] };
    const tickers = await bitget.tickers();
    const closed = [];
    const stillOpen = [];
    for (const position of state.positions) {
      const ticker = tickers.get(position.symbol);
      if (!ticker || !(ticker.last > 0)) { stillOpen.push(position); continue; }
      const result = checkPosition(position, ticker.last, now);
      if (result.closed) {
        closed.push(result.closed);
        state.trades.unshift(result.closed);
        log(`CLOSE PAPER ${result.closed.symbol} ${result.closed.exitReason} @ ${fmtPrice(result.closed.exitPrice)} (${result.closed.resultR}R, ${result.closed.pnlUsdt} USDT)`);
      } else {
        stillOpen.push(result.position);
      }
    }
    state.positions = stillOpen;
    state.trades = state.trades.slice(0, 1000);
    saveState(config.dataDir, state);
    return { checked: stillOpen.length + closed.length, closed };
  }

  function summary() {
    const wins = state.trades.filter((t) => netTradePnlUsdt(t) > 0).length;
    const losses = state.trades.filter((t) => netTradePnlUsdt(t) < 0).length;
    const impas = state.trades.length - wins - losses;
    const realized = Math.round(state.trades.reduce((a, t) => a + netTradePnlUsdt(t), 0) * 10000) / 10000;
    const floating = Math.round(state.positions.reduce((a, p) => a + pnlUsdt(p, p.lastPrice), 0) * 10000) / 10000;
    return {
      mode: config.liveTrading ? 'LIVE' : 'PAPER',
      liveTrading: Boolean(config.liveTrading),
      killSwitch: Boolean(config.killSwitch),
      liveStatus: state.liveStatus || { unknown: [], blockedReason: null },
      source: config.source,
      config: {
        marginUsdt: config.marginUsdt, leverage: config.leverage,
        maxOpenPositions: config.maxOpenPositions,
      },
      open: state.positions.map((p) => ({
        symbol: p.symbol, side: p.side, entry: p.entry, currentStop: p.currentStop,
        tp1: p.tp1, tp2: p.tp2, tp3: p.tp3, tpHit: p.tpHit,
        liveR: Math.round(liveR(p, p.lastPrice) * 100) / 100,
        pnlUsdt: Math.round(pnlUsdt(p, p.lastPrice) * 10000) / 10000,
      })),
      closedCount: state.trades.length,
      wins, losses, impas,
      winrate: wins + losses ? Math.round((wins / (wins + losses)) * 10000) / 100 : 0,
      floatingPnlUsdt: floating,
      realizedPnlUsdt: realized,
      totalPnlUsdt: Math.round((floating + realized) * 10000) / 10000,
      recentTrades: state.trades.slice(0, 10).map((t) => ({
        symbol: t.symbol, side: t.side, exitReason: t.exitReason,
        resultR: t.resultR, pnlUsdt: Math.round(netTradePnlUsdt(t) * 10000) / 10000, closedAt: t.closedAt,
      })),
      lastScan: state.lastScan,
    };
  }

  return { init, scanOnce, checkPositions, summary, state };
}

module.exports = { createBot, loadState, saveState };
