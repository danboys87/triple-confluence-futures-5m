'use strict';

/** Public Bitget USDT-M futures market data. No API key needed here. */

const BASE = 'https://api.bitget.com';
const PRODUCT = 'USDT-FUTURES';
const CANDLE_MS = 300_000; // 5m
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function get(path) {
  for (let attempt = 0; ; attempt++) {
    let json;
    try {
      const response = await fetch(BASE + path, { headers: { accept: 'application/json' } });
      json = await response.json();
    } catch (error) {
      if (attempt >= 2) throw error;
      await sleep(700 * (attempt + 1));
      continue;
    }
    if (json.code === '00000') return json.data;
    const error = new Error(json.msg || `Bitget error ${json.code}`);
    error.code = String(json.code);
    const retryable = error.code === '429' || /^5/.test(error.code) || /too many/i.test(json.msg || '');
    if (!retryable || attempt >= 2) throw error;
    await sleep(700 * (attempt + 1));
  }
}

async function contracts() {
  const data = await get(`/api/v2/mix/market/contracts?productType=${PRODUCT}`);
  return (data || []).map((row) => ({
    symbol: row.symbol,
    baseCoin: row.baseCoin,
    quoteCoin: row.quoteCoin,
    symbolStatus: row.symbolStatus,
    volumePlace: row.volumePlace,
    pricePlace: row.pricePlace,
    priceEndStep: row.priceEndStep,
    sizeMultiplier: row.sizeMultiplier,
    minTradeNum: row.minTradeNum,
    minTradeUSDT: row.minTradeUSDT,
  }));
}

async function tickers() {
  const data = await get(`/api/v2/mix/market/tickers?productType=${PRODUCT}`);
  const out = new Map();
  for (const row of data || []) {
    out.set(row.symbol, {
      symbol: row.symbol,
      last: Number(row.lastPr),
      ask: Number(row.askPr),
      bid: Number(row.bidPr),
      volumeUsdt: Number(row.usdtVolume || row.quoteVolume || 0),
      change24h: Number(row.change24h || 0),
      time: Number(row.ts || Date.now()),
    });
  }
  return out;
}

function cleanCandles(rows) {
  const byTime = new Map();
  for (const row of rows || []) {
    const candle = {
      time: Number(row[0]), open: Number(row[1]), high: Number(row[2]),
      low: Number(row[3]), close: Number(row[4]), volume: Number(row[5] || 0),
    };
    if ([candle.time, candle.open, candle.high, candle.low, candle.close].every(Number.isFinite)) {
      byTime.set(candle.time, candle);
    }
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

/** Closed 5m candles only, oldest -> newest. */
async function candles5m(symbol, limit = 600, now = Date.now()) {
  const wanted = Math.max(1, Math.min(1000, Math.floor(limit)));
  const query = new URLSearchParams({
    symbol, productType: PRODUCT, granularity: '5m', limit: String(Math.min(1000, wanted + 1)),
  });
  const rows = await get(`/api/v2/mix/market/candles?${query}`);
  return cleanCandles(rows).filter((c) => c.time + CANDLE_MS <= now).slice(-wanted);
}

module.exports = { contracts, tickers, candles5m, sleep, CANDLE_MS };
