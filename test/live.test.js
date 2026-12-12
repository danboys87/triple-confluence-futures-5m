'use strict';

/** Semua test live memakai mock transport/client. Tidak ada request asli. */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const {
  sign, clientOidFor, computeSize, roundPrice,
  createLiveClient, createLiveExecutor, reconcile, dailyRealizedPnl,
} = require('../src/live');
const { loadConfig } = require('../src/config');

const CONTRACT = {
  symbol: 'BTCUSDT', volumePlace: '4', pricePlace: '1', priceEndStep: '1',
  sizeMultiplier: '0.0001', minTradeNum: '0.0001', minTradeUSDT: '5',
};

function liveConfig(extra = {}) {
  return {
    ...loadConfig({
      LIVE_TRADING: 'true', BITGET_API_KEY: 'key-uji',
      BITGET_API_SECRET: 'secret-uji', BITGET_API_PASSPHRASE: 'pass-uji',
    }),
    ...extra,
  };
}

function candidate(direction = 'BUY') {
  const signDir = direction === 'BUY' ? 1 : -1;
  return {
    symbol: 'BTCUSDT', direction, signalBarTime: 1700000000000,
    entry: 100, marketPrice: 100, riskDistance: 2,
    stopLoss: 100 - signDir * 2, tp1: 100 + signDir * 2,
    tp2: 100 + signDir * 4, tp3: 100 + signDir * 6,
    rankScore: 90, rank: 1,
  };
}

/** Fake client Bitget: mencatat panggilan, state posisi/plan di memori. */
function fakeClient({ protection = true, posMode = 'hedge_mode' } = {}) {
  const calls = [];
  const state = { positions: [], plans: [], order: null };
  const client = {
    calls, state,
    async account() { calls.push(['account']); return { posMode }; },
    async setMarginMode(symbol) { calls.push(['setMarginMode', symbol]); return {}; },
    async setLeverage(symbol, leverage, holdSide) {
      calls.push(['setLeverage', symbol, leverage, holdSide]); return {};
    },
    async positions() { calls.push(['positions']); return state.positions; },
    async orderDetail(symbol, clientOid) {
      calls.push(['orderDetail', symbol, clientOid]);
      if (state.order && state.order.clientOid === clientOid) return state.order;
      const e = new Error('order not exist'); e.code = '43001'; throw e;
    },
    async placeOrder(body) {
      calls.push(['placeOrder', body]);
      state.order = { orderId: 'oid-1', clientOid: body.clientOid, state: 'filled' };
      const long = body.side === 'buy';
      state.positions = [{
        symbol: body.symbol, holdSide: long ? 'long' : 'short',
        total: body.size, openPriceAvg: '100', markPrice: '100',
        marginMode: 'isolated', posMode, leverage: '5', unrealizedPL: '0',
      }];
      if (protection) {
        state.plans = [
          {
            planType: 'profit_plan', orderId: 'tp-1', symbol: body.symbol,
            triggerPrice: body.presetStopSurplusPrice, size: body.size,
          },
          {
            planType: 'loss_plan', orderId: 'sl-1', symbol: body.symbol,
            triggerPrice: body.presetStopLossPrice, size: body.size,
          },
        ];
      }
      return state.order;
    },
    async planOrders(symbol) {
      calls.push(['planOrders', symbol]);
      return { entrustedList: state.plans };
    },
    async modifyTpsl(body) {
      calls.push(['modifyTpsl', body]);
      const plan = state.plans.find((p) => p.orderId === body.orderId);
      if (plan) plan.triggerPrice = body.triggerPrice;
      return { orderId: body.orderId };
    },
    async flashClose(symbol, holdSide) {
      calls.push(['flashClose', symbol, holdSide]);
      state.positions = [];
      state.plans = [];
      return {};
    },
  };
  return client;
}

function executorWith(client, config = liveConfig()) {
  return createLiveExecutor(config, {
    client,
    contractsProvider: async () => [CONTRACT],
    sleep: async () => {},
    verifyAttempts: 2,
    verifyDelayMs: 0,
  });
}

test('signing HMAC sesuai rumus Bitget', () => {
  const expected = crypto.createHmac('sha256', 'secret-uji')
    .update('1700000000000GET/api/v2/mix/position/all-position?marginCoin=USDT&productType=USDT-FUTURES')
    .digest('base64');
  assert.equal(
    sign('secret-uji', '1700000000000', 'GET', '/api/v2/mix/position/all-position',
      'marginCoin=USDT&productType=USDT-FUTURES', ''),
    expected,
  );
  const postExpected = crypto.createHmac('sha256', 'secret-uji')
    .update('1700000000000POST/api/v2/mix/order/place-order{"a":1}')
    .digest('base64');
  assert.equal(
    sign('secret-uji', '1700000000000', 'POST', '/api/v2/mix/order/place-order', '', '{"a":1}'),
    postExpected,
  );
});

test('client mengirim header ACCESS-* dan query terurut', async () => {
  const seen = [];
  const client = createLiveClient(liveConfig(), {
    now: () => 1700000000000,
    transport: async (req) => {
      seen.push(req);
      return { status: 200, json: { code: '00000', data: [] } };
    },
  });
  await client.positions();
  assert.equal(seen[0].queryString, 'marginCoin=USDT&productType=USDT-FUTURES');
  assert.equal(seen[0].headers['ACCESS-KEY'], 'key-uji');
  assert.equal(seen[0].headers['ACCESS-TIMESTAMP'], '1700000000000');
  assert.ok(seen[0].headers['ACCESS-SIGN']);
});

test('sizing floor ke volumePlace/sizeMultiplier dan tolak di bawah minimum', () => {
  assert.equal(computeSize(50, 100, CONTRACT), '0.5');
  assert.equal(computeSize(50, 33333, CONTRACT), '0.0015');
  assert.throws(() => computeSize(4, 100, CONTRACT), /minTradeUSDT/);
  assert.throws(
    () => computeSize(50, 1000000, CONTRACT), /minTradeNum|minTradeUSDT/,
  );
});

test('presisi harga mengikuti pricePlace dan priceEndStep', () => {
  assert.equal(roundPrice(100.04, CONTRACT), '100');
  assert.equal(roundPrice(100.06, CONTRACT), '100.1');
  const step5 = { ...CONTRACT, pricePlace: '2', priceEndStep: '5' };
  assert.equal(roundPrice(100.13, step5), '100.15');
});

test('clientOid deterministik per sinyal dan <= 32 char', () => {
  const a = clientOidFor(candidate());
  assert.equal(a, clientOidFor(candidate()));
  assert.ok(a.length <= 32);
  assert.notEqual(a, clientOidFor(candidate('SELL')));
});

for (const direction of ['BUY', 'SELL']) {
  test(`open live ${direction}: payload market + preset TP/SL benar`, async () => {
    const client = fakeClient();
    const executor = executorWith(client);
    const position = await executor.openLive(candidate(direction), [], []);
    const body = client.calls.find((c) => c[0] === 'placeOrder')[1];
    assert.equal(body.side, direction === 'BUY' ? 'buy' : 'sell');
    assert.equal(body.tradeSide, 'open');
    assert.equal(body.orderType, 'market');
    assert.equal(body.marginMode, 'isolated');
    assert.equal(body.marginCoin, 'USDT');
    assert.equal(body.productType, 'USDT-FUTURES');
    assert.equal(body.size, '0.5');
    assert.equal(body.presetStopLossPrice, direction === 'BUY' ? '98' : '102');
    assert.equal(body.presetStopSurplusPrice, direction === 'BUY' ? '106' : '94');
    assert.equal(body.clientOid, clientOidFor(candidate(direction)));
    assert.equal(position.mode, 'live');
    assert.equal(position.side, direction === 'BUY' ? 'LONG' : 'SHORT');
    assert.ok(client.calls.some((c) => c[0] === 'setMarginMode'));
    assert.ok(client.calls.some((c) => c[0] === 'setLeverage'));
  });
}

test('fail-safe: TP/SL tidak terverifikasi -> flash close', async () => {
  const client = fakeClient({ protection: false });
  const executor = executorWith(client);
  await assert.rejects(
    () => executor.openLive(candidate(), [], []),
    /TP\/SL BTCUSDT gagal terpasang; posisi sudah ditutup fail-safe/,
  );
  assert.ok(client.calls.some((c) => c[0] === 'flashClose'));
  assert.equal(client.state.positions.length, 0);
});

test('kill switch dan batas rugi harian memblokir open', async () => {
  const client = fakeClient();
  const killed = executorWith(client, liveConfig({ killSwitch: true }));
  assert.match((await killed.openLive(candidate(), [], [])).skipped, /KILL_SWITCH/);
  assert.ok(!client.calls.some((c) => c[0] === 'placeOrder'));

  const now = Date.now();
  const trades = [{ pnlUsdt: -6, closedAt: now }];
  assert.equal(dailyRealizedPnl(trades, now), -6);
  const limited = executorWith(client, liveConfig({ maxDailyLossUsdt: 5 }));
  assert.match(
    (await limited.openLive(candidate(), [], trades, now)).skipped,
    /batas rugi harian/,
  );
});

test('rekonsiliasi: posisi exchange tak dikenal memblokir open', async () => {
  const rec = reconcile(
    [{ mode: 'live', symbol: 'BTCUSDT', side: 'LONG' }],
    [
      { symbol: 'BTCUSDT', holdSide: 'long', total: '0.5' },
      { symbol: 'ETHUSDT', holdSide: 'short', total: '1' },
    ],
  );
  assert.equal(rec.known.length, 1);
  assert.equal(rec.unknown.length, 1);
  assert.equal(rec.unknown[0].symbol, 'ETHUSDT');

  const client = fakeClient();
  client.state.positions = [{ symbol: 'ETHUSDT', holdSide: 'short', total: '1' }];
  const executor = executorWith(client);
  const result = await executor.openLive(candidate(), [], []);
  assert.match(result.skipped, /tak dikenal/);
  assert.ok(!client.calls.some((c) => c[0] === 'placeOrder'));
});

test('TP1 kena -> modify SL ke +0,25R', async () => {
  const client = fakeClient();
  const executor = executorWith(client);
  const position = await executor.openLive(candidate(), [], []);
  client.state.positions[0].markPrice = '102.5';
  const tickers = new Map([['BTCUSDT', { last: 102.5 }]]);
  const result = await executor.checkLive([position], tickers);
  assert.equal(result.closed.length, 0);
  assert.equal(result.positions[0].tpHit, 1);
  assert.equal(result.positions[0].currentStop, 100.5);
  const modify = client.calls.find((c) => c[0] === 'modifyTpsl')[1];
  assert.equal(modify.orderId, 'sl-1');
  assert.equal(modify.triggerPrice, '100.5');
  assert.equal(modify.executePrice, '0');
});

test('harga loncat melewati TP1 dan TP2 sekaligus -> SL tetap digeser ke +0,25R', async () => {
  const client = fakeClient();
  const executor = executorWith(client);
  const position = await executor.openLive(candidate(), [], []);
  client.state.positions[0].markPrice = '104.5'; // di atas TP2 (104), belum TP3 (106)
  const tickers = new Map([['BTCUSDT', { last: 104.5 }]]);
  const result = await executor.checkLive([position], tickers);
  assert.equal(result.closed.length, 0);
  assert.equal(result.positions[0].tpHit, 2);
  assert.equal(result.positions[0].currentStop, 100.5);
  const modify = client.calls.find((c) => c[0] === 'modifyTpsl')[1];
  assert.equal(modify.triggerPrice, '100.5');
});

test('posisi hilang di exchange dicatat sebagai trade tertutup', async () => {
  const client = fakeClient();
  const executor = executorWith(client);
  const position = await executor.openLive(candidate(), [], []);
  client.state.positions = [];
  const tickers = new Map([['BTCUSDT', { last: 106 }]]);
  const result = await executor.checkLive([position], tickers);
  assert.equal(result.positions.length, 0);
  assert.equal(result.closed.length, 1);
  assert.equal(result.closed[0].exitReason, 'EXCHANGE_CLOSED');
  assert.equal(result.closed[0].resultR, 3);
});
