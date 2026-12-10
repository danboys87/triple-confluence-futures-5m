'use strict';

const path = require('path');

function bool(value, fallback = false) {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function assertLiveDisabled(config) {
  if (config.liveTrading) {
    throw new Error(
      'LIVE_TRADING=true ditolak: repo ini paper/dry-run only dan modul eksekusi live belum diaktifkan.',
    );
  }
  return true;
}

function loadConfig(env = process.env) {
  const config = {
    liveTrading: bool(env.LIVE_TRADING, false),
    // Placeholder setting live untuk Railway Variables. Default kosong dan
    // belum dipakai: modul eksekusi live belum aktif, LIVE_TRADING=true
    // tetap ditolak walau ketiganya terisi.
    bitgetApiKey: env.BITGET_API_KEY || '',
    bitgetApiSecret: env.BITGET_API_SECRET || '',
    bitgetApiPassphrase: env.BITGET_API_PASSPHRASE || '',
    port: num(env.PORT, 3000),
    dashboardPassword: env.DASHBOARD_PASSWORD || '',
    dataDir: env.DATA_DIR || path.join(__dirname, '..', 'data'),
    source: (env.SCAN_SOURCE || 'mcap').toLowerCase(), // mcap | watchlist
    watchlist: (env.WATCHLIST || 'NEAR,HYPE,INJ,LINK,PUMP,AERO,ONDO,UNI')
      .split(',').map((s) => s.trim().toUpperCase()).filter(Boolean)
      .map((s) => (s.endsWith('USDT') ? s : `${s}USDT`)),
    timeframe: '5m',
    historyBars: num(env.HISTORY_BARS, 600),
    scanLimit: num(env.SCAN_LIMIT, 0), // 0 = semua pair universe
    marginUsdt: num(env.MARGIN_USDT, 10),
    leverage: num(env.LEVERAGE, 5),
    maxOpenPositions: num(env.MAX_OPEN_POSITIONS, 3),
    strategy: { engineLag: 0 },
  };
  config.notionalUsdt = config.marginUsdt * config.leverage;
  if (!['mcap', 'watchlist'].includes(config.source)) {
    throw new Error(`SCAN_SOURCE tidak dikenal: ${config.source} (pakai mcap atau watchlist)`);
  }
  assertLiveDisabled(config);
  return config;
}

module.exports = { loadConfig, assertLiveDisabled };
