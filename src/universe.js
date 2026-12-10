'use strict';

const fs = require('fs');
const path = require('path');

const STABLE = new Set(['USDT', 'USDC', 'DAI', 'FDUSD', 'TUSD', 'USDE', 'USDS', 'PYUSD', 'USD1', 'USDD', 'FRAX', 'LUSD', 'GUSD', 'BUSD', 'USTC']);
const EXCLUDED = new Set(['XAUT', 'PAXG', 'WBTC', 'WETH', 'STETH', 'WSTETH', 'RETH', 'CBETH', 'WBETH', 'WEETH', 'EZETH', 'RSETH']);
const EXCLUDE_NAME = /\b(wrapped|staked|staking|tokenized|tokenised|stock|etf|treasury|money market)\b/i;

function isExcludedCoin(coin) {
  const symbol = String(coin.symbol || '').toUpperCase();
  const name = String(coin.name || '');
  return STABLE.has(symbol) || EXCLUDED.has(symbol) || EXCLUDE_NAME.test(name)
    || /^W[A-Z]{2,}$/.test(symbol) && /wrapped/i.test(name);
}

/**
 * Map CoinGecko top-150 rows to Bitget USDT-M futures symbols.
 * No backfill below rank 150. Tokenized stocks are rejected heuristically by
 * name and by requiring an uppercase baseCoin contract (Bitget marks
 * tokenized-stock base coins in lowercase on spot metadata).
 */
function mapUniverse(coins, contracts) {
  const bySymbol = new Map();
  for (const c of contracts || []) {
    if (c.quoteCoin !== 'USDT') continue;
    if (c.symbolStatus && c.symbolStatus !== 'normal') continue;
    if (!c.baseCoin || c.baseCoin !== c.baseCoin.toUpperCase()) continue;
    bySymbol.set(c.symbol, c);
  }
  const out = [];
  for (const coin of (coins || []).slice(0, 150)) {
    if (isExcludedCoin(coin)) continue;
    const symbol = `${String(coin.symbol).toUpperCase()}USDT`;
    if (bySymbol.has(symbol) && !out.includes(symbol)) out.push(symbol);
  }
  return out;
}

function jakartaDate(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

async function fetchTop150() {
  const url = 'https://api.coingecko.com/api/v3/coins/markets'
    + '?vs_currency=usd&order=market_cap_desc&per_page=150&page=1&sparkline=false';
  const response = await fetch(url, { headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(`CoinGecko HTTP ${response.status}`);
  return response.json();
}

/**
 * Universe with a once-per-Jakarta-day CoinGecko cache in DATA_DIR.
 * On fetch failure the stale cache is used and no same-day retry is made.
 */
async function getUniverse({ dataDir, contracts, fetchCoins = fetchTop150, now = new Date() }) {
  const cacheFile = path.join(dataDir, 'universe-cache.json');
  let cache = null;
  try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { /* no cache */ }
  const today = jakartaDate(now);
  if (cache && cache.date === today && Array.isArray(cache.symbols)) {
    return { symbols: cache.symbols, source: 'cache', date: today };
  }
  if (cache && cache.failedDate === today && Array.isArray(cache.symbols)) {
    return { symbols: cache.symbols, source: 'stale-cache-no-retry', date: cache.date };
  }
  try {
    const coins = await fetchCoins();
    const symbols = mapUniverse(coins, contracts);
    if (!symbols.length) throw new Error('Universe kosong setelah filter');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify({ date: today, symbols, fetchedAt: now.toISOString() }, null, 2));
    return { symbols, source: 'coingecko', date: today };
  } catch (error) {
    if (cache && Array.isArray(cache.symbols) && cache.symbols.length) {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(cacheFile, JSON.stringify({ ...cache, failedDate: today }, null, 2));
      return { symbols: cache.symbols, source: 'stale-cache', date: cache.date, error: error.message };
    }
    throw error;
  }
}

module.exports = { mapUniverse, isExcludedCoin, getUniverse, jakartaDate };
