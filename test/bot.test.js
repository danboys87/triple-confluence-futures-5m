'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkPosition, bufferStop, openPosition } = require('../src/positions');
const { scoreSignal, selectForSlots } = require('../src/ranking');
const { loadConfig, assertLiveConfig } = require('../src/config');
const { mapUniverse } = require('../src/universe');

function pos(side) {
  const sign = side === 'LONG' ? 1 : -1;
  return {
    id: 'x', symbol: 'BTCUSDT', side, entry: 100, riskDistance: 2,
    stopLoss: 100 - sign * 2, currentStop: 100 - sign * 2,
    tp1: 100 + sign * 2, tp2: 100 + sign * 4, tp3: 100 + sign * 6,
    tpHit: 0, notionalUsdt: 50, status: 'OPEN',
  };
}

for (const side of ['LONG', 'SHORT']) {
  const sign = side === 'LONG' ? 1 : -1;
  test(`${side}: SL tepat -1R di level, walau harga overshoot`, () => {
    const { closed } = checkPosition(pos(side), 100 - sign * 10);
    assert.equal(closed.exitReason, 'SL');
    assert.equal(closed.exitPrice, 100 - sign * 2);
    assert.equal(closed.resultR, -1);
    assert.equal(closed.grossPnlUsdt, -1);
    assert.equal(closed.pnlUsdt, -1.06); // setelah estimasi fee 0,06
  });

  test(`${side}: TP1 menggeser stop ke +0,25R lalu exit +0,25R`, () => {
    const hit = checkPosition(pos(side), 100 + sign * 2.5);
    assert.equal(hit.closed, null);
    assert.equal(hit.position.tpHit, 1);
    assert.equal(hit.position.currentStop, bufferStop(pos(side)));
    assert.equal(hit.position.currentStop, 100 + sign * 0.5);
    const back = checkPosition(hit.position, 100 - sign * 5);
    assert.equal(back.closed.exitReason, 'BUFFER_0.25R');
    assert.equal(back.closed.exitPrice, 100 + sign * 0.5);
    assert.equal(back.closed.resultR, 0.25);
    assert.equal(back.closed.grossPnlUsdt, 0.25);
    assert.equal(back.closed.pnlUsdt, 0.19);
  });

  test(`${side}: TP2 hanya penanda, TP3 tepat +3R walau overshoot`, () => {
    const tp2 = checkPosition(pos(side), 100 + sign * 4.5);
    assert.equal(tp2.closed, null);
    assert.equal(tp2.position.tpHit, 2);
    const { closed } = checkPosition(tp2.position, 100 + sign * 20);
    assert.equal(closed.exitReason, 'TP3');
    assert.equal(closed.exitPrice, 100 + sign * 6);
    assert.equal(closed.resultR, 3);
    assert.equal(closed.grossPnlUsdt, 3);
    assert.equal(closed.pnlUsdt, 2.94);
  });
}

test('ranking: skor 0-100 dan cap 3 posisi, satu per pair', () => {
  const { score } = scoreSignal({
    ages: [0, 1, 0], riskPct: 0.5, rsi: 62, direction: 'BUY', liveR: 0.4, volumeUsdt: 5e7,
  });
  assert.ok(score > 80 && score <= 100);
  const candidates = [95, 90, 85, 80, 75].map((rankScore, i) => ({ symbol: `S${i}USDT`, rankScore }));
  const decisions = selectForSlots(candidates, new Set(['S0USDT']), 3);
  // 1 slot sudah terisi S0, jadi hanya 2 dari 4 kandidat lain yang dibuka.
  assert.equal(decisions.filter((d) => d.decision === 'OPEN').length, 2);
  assert.equal(decisions.filter((d) => d.decision === 'SKIPPED_CAP').length, 2);
  assert.ok(!decisions.some((d) => d.symbol === 'S0USDT'));
});

test('guard: LIVE_TRADING=true tanpa key lengkap gagal start', () => {
  assert.equal(loadConfig({}).liveTrading, false);
  assert.throws(() => loadConfig({ LIVE_TRADING: 'true' }), /BITGET_API_KEY/);
  assert.throws(
    () => loadConfig({ LIVE_TRADING: 'true', BITGET_API_KEY: 'x' }),
    /BITGET_API_SECRET.*BITGET_API_PASSPHRASE/,
  );
  const live = loadConfig({
    LIVE_TRADING: 'true', BITGET_API_KEY: 'x',
    BITGET_API_SECRET: 'y', BITGET_API_PASSPHRASE: 'z',
  });
  assert.equal(live.liveTrading, true);
  assert.equal(assertLiveConfig(live), true);
});

test('universe: filter stable/wrapped/gold dan map ke futures', () => {
  const coins = [
    { symbol: 'btc', name: 'Bitcoin' }, { symbol: 'usdt', name: 'Tether' },
    { symbol: 'wbtc', name: 'Wrapped Bitcoin' }, { symbol: 'xaut', name: 'Tether Gold' },
    { symbol: 'aapl', name: 'Apple Tokenized Stock' }, { symbol: 'near', name: 'NEAR Protocol' },
  ];
  const contracts = ['BTC', 'USDT', 'WBTC', 'XAUT', 'NEAR'].map((baseCoin) => ({
    symbol: `${baseCoin}USDT`, baseCoin, quoteCoin: 'USDT', symbolStatus: 'normal',
  })).concat([{ symbol: 'AAPLUSDT', baseCoin: 'aapl', quoteCoin: 'USDT', symbolStatus: 'normal' }]);
  assert.deepEqual(mapUniverse(coins, contracts), ['BTCUSDT', 'NEARUSDT']);
});

const { dashboardHtml } = require('../src/dashboard');
test('dashboard sederhana memuat ringkasan dan posisi', () => {
  const html = dashboardHtml();
  assert.match(html, /Posisi Terbuka/);
  assert.match(html, /\/api\/summary/);
});

const { isAuthorized } = require('../src/dashboard');
test('password dashboard: tanpa password terbuka, dengan password dicek', () => {
  assert.equal(isAuthorized({ headers: {} }, ''), true);
  assert.equal(isAuthorized({ headers: {} }, 'rahasia'), false);
  const ok = 'Basic ' + Buffer.from('admin:rahasia').toString('base64');
  const bad = 'Basic ' + Buffer.from('admin:salah').toString('base64');
  assert.equal(isAuthorized({ headers: { authorization: ok } }, 'rahasia'), true);
  assert.equal(isAuthorized({ headers: { authorization: bad } }, 'rahasia'), false);
});

test('setting live placeholder: default false dan API key kosong', () => {
  const c = loadConfig({});
  assert.equal(c.liveTrading, false);
  assert.equal(c.bitgetApiKey, '');
  assert.equal(c.bitgetApiSecret, '');
  assert.equal(c.bitgetApiPassphrase, '');
  assert.throws(() => loadConfig({ LIVE_TRADING: 'true' }), /kredensial belum lengkap/);
});

test('dashboard memakai formatter harga untuk posisi terbuka', () => {
  assert.match(dashboardHtml(), /price\(p\.entry\)/);
  assert.match(dashboardHtml(), /price\(p\.currentStop\)/);
});

const { pnlUsdt, feeUsdt, netTradePnlUsdt } = require('../src/positions');
test('PnL dipotong estimasi fee bolak-balik 0,06% per sisi', () => {
  const pos = { side: 'LONG', entry: 100, notionalUsdt: 50, feeRatePct: 0.06 };
  assert.equal(Math.round(feeUsdt(pos) * 10000) / 10000, 0.06);
  assert.equal(Math.round(pnlUsdt(pos, 100) * 10000) / 10000, -0.06);
  // trade lama tanpa feeUsdt tetap dipotong estimasi di ringkasan
  assert.equal(Math.round(netTradePnlUsdt({ pnlUsdt: 0.0278, notionalUsdt: 50 }) * 10000) / 10000, -0.0322);
});


test('entry paper memakai marketPrice, level digeser dengan jarak R sama', () => {
  const config = { marginUsdt: 10, leverage: 5, notionalUsdt: 50, feeRatePct: 0.06 };
  const long = openPosition({
    symbol: 'BTCUSDT', direction: 'BUY', signalBarTime: 1,
    entry: 100, marketPrice: 101, riskDistance: 2,
    stopLoss: 98, tp1: 102, tp2: 104, tp3: 106,
  }, config, 0);
  assert.equal(long.entry, 101);
  assert.equal(long.referenceEntry, 100);
  assert.equal(long.stopLoss, 99);
  assert.equal(long.tp1, 103);
  assert.equal(long.tp3, 107);
  const short = openPosition({
    symbol: 'BTCUSDT', direction: 'SELL', signalBarTime: 2,
    entry: 100, marketPrice: 99, riskDistance: 2,
    stopLoss: 102, tp1: 98, tp2: 96, tp3: 94,
  }, config, 0);
  assert.equal(short.entry, 99);
  assert.equal(short.stopLoss, 101);
  assert.equal(short.tp1, 97);
  assert.equal(short.tp3, 93);
});
