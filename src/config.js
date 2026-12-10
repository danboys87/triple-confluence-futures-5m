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

function assertLiveConfig(config) {
  if (!config.liveTrading) return true;
  const missing = [
    ['BITGET_API_KEY', config.bitgetApiKey],
    ['BITGET_API_SECRET', config.bitgetApiSecret],
    ['BITGET_API_PASSPHRASE', config.bitgetApiPassphrase],
  ].filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) {
    throw new Error(
      `LIVE_TRADING=true tetapi kredensial belum lengkap: ${missing.join(', ')} kosong. `
      + 'Isi ketiganya di Railway Variables, atau set LIVE_TRADING=false untuk paper.',
    );
  }
  return true;
}

function loadConfig(env = process.env) {
  const config = {
    liveTrading: bool(env.LIVE_TRADING, false),
    // Setting live untuk Railway Variables. Default kosong; live hanya
    // aktif bila LIVE_TRADING=true DAN ketiga kredensial terisi.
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
    killSwitch: bool(env.KILL_SWITCH, false),
    // Batas rugi terealisasi per hari (Asia/Jakarta); default konservatif
    // 5 USDT. Tercapai -> tidak membuka posisi live baru hari itu.
    maxDailyLossUsdt: num(env.MAX_DAILY_LOSS_USDT, 5),
    // Estimasi fee taker per sisi (% notional) yang dipotong dari PnL.
    feeRatePct: num(env.FEE_RATE_PCT, 0.06),
    strategy: { engineLag: 0 },
  };
  config.notionalUsdt = config.marginUsdt * config.leverage;
  if (!['mcap', 'watchlist'].includes(config.source)) {
    throw new Error(`SCAN_SOURCE tidak dikenal: ${config.source} (pakai mcap atau watchlist)`);
  }
  if (!(config.maxDailyLossUsdt > 0)) {
    throw new Error('MAX_DAILY_LOSS_USDT harus lebih besar dari 0');
  }
  assertLiveConfig(config);
  return config;
}

module.exports = { loadConfig, assertLiveConfig };
