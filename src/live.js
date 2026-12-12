'use strict';

/**
 * Modul eksekusi LIVE Bitget USDT-M futures (Classic Contract API v2).
 *
 * Endpoint & parameter mengikuti dokumentasi resmi Bitget:
 * - POST /api/v2/mix/order/place-order (market, presetStopLossPrice,
 *   presetStopSurplusPrice, clientOid, tradeSide=open khusus hedge-mode)
 * - GET  /api/v2/mix/order/detail, GET /api/v2/mix/order/orders-pending
 * - GET  /api/v2/mix/order/orders-plan-pending (planType=profit_loss)
 * - POST /api/v2/mix/order/modify-tpsl-order (triggerPrice, size,
 *   triggerType=fill_price, executePrice=0 = market)
 * - POST /api/v2/mix/order/close-positions (flash close)
 * - GET  /api/v2/mix/position/all-position
 * - GET  /api/v2/mix/account/account (posMode/marginMode/leverage)
 * - POST /api/v2/mix/account/set-margin-mode, .../set-leverage
 * Signing: base64(HMAC-SHA256(secret,
 *   timestamp + METHOD + requestPath + ("?"+queryString) + body)).
 *
 * Modul ini TIDAK pernah dijalankan tanpa LIVE_TRADING=true + ketiga
 * kredensial terisi. Semua test memakai transport/client mock.
 */

const crypto = require('crypto');

const BASE = 'https://api.bitget.com';
const PRODUCT = 'USDT-FUTURES';
const MARGIN_COIN = 'USDT';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sign(secret, timestamp, method, requestPath, queryString, body) {
  const prehash = `${timestamp}${String(method).toUpperCase()}${requestPath}`
    + (queryString ? `?${queryString}` : '') + (body || '');
  return crypto.createHmac('sha256', secret).update(prehash).digest('base64');
}

function clientOidFor(candidate) {
  const hash = crypto.createHash('sha256')
    .update(`${candidate.symbol}:${candidate.direction}:${candidate.signalBarTime}`)
    .digest('hex').slice(0, 20);
  return `tc5m-${hash}`; // <= 32 char, deterministik per sinyal
}

/* ---------- desimal presisi (hindari float untuk size/harga) ---------- */

function decimalsOf(value) {
  const s = String(value);
  const dot = s.indexOf('.');
  return dot === -1 ? 0 : s.length - dot - 1;
}

/** Bulatkan ke bawah ke kelipatan step, kembalikan string desimal rapi. */
function floorToStep(value, step) {
  const places = Math.max(decimalsOf(step), 0);
  const scale = 10 ** places;
  const stepUnits = Math.round(Number(step) * scale);
  if (!(stepUnits > 0)) throw new Error(`step tidak valid: ${step}`);
  const units = Math.floor((Number(value) * scale) / stepUnits) * stepUnits;
  return formatUnits(units, places);
}

function formatUnits(units, places) {
  const sign = units < 0 ? '-' : '';
  const abs = Math.abs(Math.round(units));
  if (places === 0) return `${sign}${abs}`;
  const whole = Math.floor(abs / 10 ** places);
  const frac = String(abs % 10 ** places).padStart(places, '0').replace(/0+$/, '');
  return frac ? `${sign}${whole}.${frac}` : `${sign}${whole}`;
}

/**
 * Ukuran order dari notional: floor ke volumePlace DAN kelipatan
 * sizeMultiplier; tolak bila di bawah minTradeNum / minTradeUSDT.
 */
function computeSize(notionalUsdt, price, contract) {
  if (!(price > 0)) throw new Error('harga untuk sizing tidak valid');
  const volumePlace = Number(contract.volumePlace);
  const step = Number(contract.sizeMultiplier) > 0
    ? String(contract.sizeMultiplier)
    : String(10 ** -volumePlace);
  const raw = notionalUsdt / price;
  let size = floorToStep(raw, step);
  // Pastikan juga tidak melebihi volumePlace desimal.
  if (decimalsOf(size) > volumePlace) {
    size = floorToStep(Number(size), String(10 ** -volumePlace));
  }
  const sizeNum = Number(size);
  if (!(sizeNum > 0) || sizeNum < Number(contract.minTradeNum || 0)) {
    throw new Error(
      `ukuran ${size} di bawah minTradeNum ${contract.minTradeNum} untuk ${contract.symbol}`,
    );
  }
  if (contract.minTradeUSDT && sizeNum * price < Number(contract.minTradeUSDT)) {
    throw new Error(
      `notional ${sizeNum * price} di bawah minTradeUSDT ${contract.minTradeUSDT} untuk ${contract.symbol}`,
    );
  }
  return size;
}

/** Harga ke tick kontrak: tick = priceEndStep * 10^-pricePlace. */
function roundPrice(price, contract) {
  const place = Number(contract.pricePlace);
  const endStep = Number(contract.priceEndStep || 1);
  const tick = endStep * 10 ** -place;
  const ticks = Math.round(Number(price) / tick);
  return formatUnits(ticks * endStep, place);
}

function priceMatches(a, b, contract) {
  if (!(Number(a) > 0) || !(Number(b) > 0)) return false;
  const place = Number(contract && contract.pricePlace);
  const tick = Number((contract && contract.priceEndStep) || 1)
    * 10 ** -(Number.isFinite(place) ? place : 8);
  return Math.abs(Number(a) - Number(b)) <= tick * 1.01;
}

/* ------------------------------ client ------------------------------ */

function createLiveClient(config, deps = {}) {
  const transport = deps.transport || (async ({ method, url, body, headers }) => {
    const response = await fetch(url, { method, headers, body: body || undefined });
    let json = null;
    try { json = await response.json(); } catch { /* non-JSON */ }
    return { status: response.status, json };
  });
  const now = deps.now || (() => Date.now());
  const sleepFn = deps.sleep || sleep;

  async function request(method, requestPath, params = {}, bodyObj = null) {
    const queryString = method === 'GET'
      ? Object.keys(params).sort()
        .filter((k) => params[k] !== undefined && params[k] !== '')
        .map((k) => `${k}=${params[k]}`).join('&')
      : '';
    const body = bodyObj ? JSON.stringify(bodyObj) : '';
    // Retry terbatas hanya untuk GET (read) saat error jaringan/5xx/429.
    // POST order tidak pernah diulang otomatis di sini; pemanggil wajib
    // cek clientOid/posisi dulu sebelum memutuskan apa pun.
    const maxAttempts = method === 'GET' ? 3 : 1;
    let lastError;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const timestamp = String(now());
      const headers = {
        'ACCESS-KEY': config.bitgetApiKey,
        'ACCESS-SIGN': sign(config.bitgetApiSecret, timestamp, method, requestPath, queryString, body),
        'ACCESS-TIMESTAMP': timestamp,
        'ACCESS-PASSPHRASE': config.bitgetApiPassphrase,
        'Content-Type': 'application/json',
        locale: 'en-US',
      };
      let result;
      try {
        result = await transport({
          method,
          url: BASE + requestPath + (queryString ? `?${queryString}` : ''),
          path: requestPath, queryString, body, headers,
        });
      } catch (error) {
        error.network = true;
        lastError = error;
        if (attempt + 1 < maxAttempts) { await sleepFn(500 * (attempt + 1)); continue; }
        throw error;
      }
      const json = result.json || {};
      if (json.code === '00000') return json.data;
      const error = new Error(json.msg || `Bitget error ${json.code || result.status}`);
      error.code = String(json.code || result.status);
      error.status = result.status;
      lastError = error;
      const retryable = result.status === 429 || result.status >= 500
        || error.code === '429' || /^5/.test(error.code);
      if (!retryable || attempt + 1 >= maxAttempts) throw error;
      await sleepFn(500 * (attempt + 1));
    }
    throw lastError;
  }

  return {
    request,
    account: (symbol) => request('GET', '/api/v2/mix/account/account', {
      symbol, productType: PRODUCT, marginCoin: MARGIN_COIN,
    }),
    setMarginMode: (symbol) => request('POST', '/api/v2/mix/account/set-margin-mode', {}, {
      symbol, productType: PRODUCT, marginCoin: MARGIN_COIN, marginMode: 'isolated',
    }),
    setLeverage: (symbol, leverage, holdSide) => request(
      'POST', '/api/v2/mix/account/set-leverage', {},
      {
        symbol, productType: PRODUCT, marginCoin: MARGIN_COIN,
        leverage: String(leverage), ...(holdSide ? { holdSide } : {}),
      },
    ),
    positions: () => request('GET', '/api/v2/mix/position/all-position', {
      productType: PRODUCT, marginCoin: MARGIN_COIN,
    }),
    placeOrder: (body) => request('POST', '/api/v2/mix/order/place-order', {}, body),
    orderDetail: (symbol, clientOid) => request('GET', '/api/v2/mix/order/detail', {
      symbol, productType: PRODUCT, clientOid,
    }),
    pendingOrders: (symbol) => request('GET', '/api/v2/mix/order/orders-pending', {
      productType: PRODUCT, symbol,
    }),
    planOrders: (symbol) => request('GET', '/api/v2/mix/order/orders-plan-pending', {
      planType: 'profit_loss', productType: PRODUCT, symbol,
    }),
    modifyTpsl: (body) => request('POST', '/api/v2/mix/order/modify-tpsl-order', {}, body),
    flashClose: (symbol, holdSide) => request('POST', '/api/v2/mix/order/close-positions', {}, {
      productType: PRODUCT, symbol, ...(holdSide ? { holdSide } : {}),
    }),
  };
}

/* ---------------------------- rekonsiliasi ---------------------------- */

function normalizeExchangePosition(row) {
  const total = Number(row.total ?? row.size ?? 0);
  return {
    symbol: row.symbol,
    side: String(row.holdSide || '').toLowerCase() === 'short' ? 'SHORT' : 'LONG',
    size: total,
    entry: Number(row.openPriceAvg || row.averageOpenPrice || 0),
    markPrice: Number(row.markPrice || 0),
    unrealizedPL: Number(row.unrealizedPL || 0),
    marginMode: row.marginMode,
    posMode: row.posMode,
    leverage: Number(row.leverage || 0),
    raw: row,
  };
}

function reconcile(localPositions, exchangeRows) {
  const exchange = (exchangeRows || [])
    .map(normalizeExchangePosition)
    .filter((p) => p.size > 0);
  const localLive = (localPositions || []).filter((p) => p.mode === 'live');
  const known = [];
  const unknown = [];
  for (const ex of exchange) {
    const local = localLive.find((p) => p.symbol === ex.symbol && p.side === ex.side);
    if (local) known.push({ local, exchange: ex });
    else unknown.push(ex);
  }
  const missing = localLive.filter(
    (p) => !exchange.some((ex) => ex.symbol === p.symbol && ex.side === p.side),
  );
  return { exchange, known, unknown, missing };
}

function jakartaDateKey(ts) {
  return new Date(ts).toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
}

function dailyRealizedPnl(trades, now = Date.now()) {
  const today = jakartaDateKey(now);
  return (trades || [])
    .filter((t) => t.closedAt && jakartaDateKey(t.closedAt) === today)
    .reduce((sum, t) => sum + Number(t.pnlUsdt || 0), 0);
}

/* ----------------------------- executor ------------------------------ */

function createLiveExecutor(config, deps = {}) {
  const client = deps.client || createLiveClient(config, deps);
  const contractsProvider = deps.contractsProvider;
  const log = deps.log || (() => {});
  const sleepFn = deps.sleep || sleep;
  const verifyAttempts = deps.verifyAttempts ?? 5;
  const verifyDelayMs = deps.verifyDelayMs ?? 1000;

  async function contractFor(symbol) {
    const contracts = await contractsProvider();
    const contract = (contracts || []).find((c) => c.symbol === symbol);
    if (!contract) throw new Error(`kontrak ${symbol} tidak ditemukan`);
    if (contract.volumePlace === undefined || contract.pricePlace === undefined) {
      throw new Error(`metadata presisi kontrak ${symbol} tidak lengkap`);
    }
    return contract;
  }

  function findPlan(plans, kind, targetPrice, contract) {
    const types = kind === 'TP'
      ? ['profit_plan', 'pos_profit'] : ['loss_plan', 'pos_loss'];
    return (plans || []).find((plan) => {
      if (!types.includes(plan.planType)) return false;
      const trigger = kind === 'TP'
        ? (plan.triggerPrice || plan.stopSurplusTriggerPrice)
        : (plan.triggerPrice || plan.stopLossTriggerPrice);
      return priceMatches(trigger, targetPrice, contract);
    });
  }

  async function verifyProtection(symbol, tpPrice, slPrice, contract) {
    for (let attempt = 0; attempt < verifyAttempts; attempt++) {
      const data = await client.planOrders(symbol);
      const plans = (data && data.entrustedList) || data || [];
      const tp = findPlan(plans, 'TP', tpPrice, contract);
      const sl = findPlan(plans, 'SL', slPrice, contract);
      if (tp && sl) return { tp, sl, plans };
      if (attempt + 1 < verifyAttempts) await sleepFn(verifyDelayMs);
    }
    return null;
  }

  async function flashCloseAndVerify(symbol, holdSide) {
    await client.flashClose(symbol, holdSide);
    for (let attempt = 0; attempt < verifyAttempts; attempt++) {
      const rows = await client.positions();
      const still = (rows || []).map(normalizeExchangePosition)
        .some((p) => p.symbol === symbol && p.size > 0);
      if (!still) return true;
      if (attempt + 1 < verifyAttempts) await sleepFn(verifyDelayMs);
    }
    return false;
  }

  /**
   * Buka posisi live dari kandidat sinyal. Mengembalikan posisi lokal,
   * atau { skipped: alasan }. Melempar error bila order gagal total.
   */
  async function openLive(candidate, localPositions, trades, now = Date.now()) {
    if (config.killSwitch) return { skipped: 'KILL_SWITCH aktif' };
    const daily = dailyRealizedPnl(trades, now);
    if (daily <= -Math.abs(config.maxDailyLossUsdt)) {
      return { skipped: `batas rugi harian tercapai (${daily.toFixed(2)} USDT)` };
    }

    const side = candidate.direction === 'BUY' ? 'LONG' : 'SHORT';
    const sign = side === 'LONG' ? 1 : -1;
    const rows = await client.positions();
    const rec = reconcile(localPositions, rows);
    if (rec.unknown.length) {
      return {
        skipped: `posisi exchange tak dikenal: ${rec.unknown.map((p) => p.symbol).join(', ')}`,
        unknown: rec.unknown,
      };
    }
    if (rec.exchange.some((p) => p.symbol === candidate.symbol)) {
      return { skipped: `sudah ada posisi exchange untuk ${candidate.symbol}` };
    }
    if (rec.exchange.length >= config.maxOpenPositions) {
      return { skipped: 'slot posisi exchange penuh' };
    }

    const contract = await contractFor(candidate.symbol);
    const marketPrice = Number(candidate.marketPrice || candidate.entry);
    // Geser level dari referensi close[1] ke harga pasar saat ini,
    // jarak risiko (R) dipertahankan.
    const plannedEntry = marketPrice;
    const slPrice = roundPrice(plannedEntry - sign * candidate.riskDistance, contract);
    const tp1Price = plannedEntry + sign * candidate.riskDistance;
    const tp2Price = plannedEntry + sign * candidate.riskDistance * 2;
    const tp3Price = roundPrice(plannedEntry + sign * candidate.riskDistance * 3, contract);
    const size = computeSize(config.notionalUsdt, marketPrice, contract);
    const clientOid = clientOidFor(candidate);

    // Idempotensi: bila order clientOid ini sudah ada, jangan kirim ulang.
    try {
      const existing = await client.orderDetail(candidate.symbol, clientOid);
      if (existing && existing.orderId) {
        return { skipped: `order ${clientOid} sudah ada di exchange` };
      }
    } catch (error) {
      if (!error.network && error.code === undefined) throw error;
      // Order belum ada / tidak ditemukan: lanjut. Error jaringan pada
      // read sudah di-retry client; bila tetap gagal, berhenti aman.
      if (error.network) throw error;
    }

    const account = await client.account(candidate.symbol);
    const hedge = account && account.posMode === 'hedge_mode';
    await client.setMarginMode(candidate.symbol);
    await client.setLeverage(
      candidate.symbol, config.leverage, hedge ? side.toLowerCase() : undefined,
    );

    const body = {
      symbol: candidate.symbol,
      productType: PRODUCT,
      marginMode: 'isolated',
      marginCoin: MARGIN_COIN,
      size,
      side: side === 'LONG' ? 'buy' : 'sell',
      ...(hedge ? { tradeSide: 'open' } : {}),
      orderType: 'market',
      clientOid,
      presetStopSurplusPrice: tp3Price,
      presetStopLossPrice: slPrice,
    };

    let order;
    try {
      order = await client.placeOrder(body);
    } catch (error) {
      if (!error.network) throw error;
      // Hasil order tidak diketahui: cek clientOid + posisi, JANGAN
      // kirim ulang order yang sama.
      log(`LIVE order ${clientOid} error jaringan, memeriksa status di exchange`);
      const detail = await client.orderDetail(candidate.symbol, clientOid).catch(() => null);
      if (!detail || !detail.orderId) {
        const after = reconcile(localPositions, await client.positions());
        if (!after.exchange.some((p) => p.symbol === candidate.symbol)) throw error;
      }
      order = detail || {};
    }

    // Verifikasi fill: posisi harus muncul di exchange.
    let exchangePos = null;
    for (let attempt = 0; attempt < verifyAttempts && !exchangePos; attempt++) {
      const after = (await client.positions() || []).map(normalizeExchangePosition);
      exchangePos = after.find((p) => p.symbol === candidate.symbol && p.side === side && p.size > 0);
      if (!exchangePos && attempt + 1 < verifyAttempts) await sleepFn(verifyDelayMs);
    }
    if (!exchangePos) {
      throw new Error(`posisi live ${candidate.symbol} tidak terverifikasi setelah order`);
    }

    const protection = await verifyProtection(candidate.symbol, tp3Price, slPrice, contract);
    if (!protection) {
      log(`LIVE TP/SL ${candidate.symbol} tidak terverifikasi, flash-close fail-safe`);
      const closed = await flashCloseAndVerify(
        candidate.symbol, hedge ? side.toLowerCase() : undefined,
      );
      throw new Error(
        `TP/SL ${candidate.symbol} gagal terpasang; posisi ${closed ? 'sudah ditutup fail-safe' : 'GAGAL ditutup, periksa manual!'}`,
      );
    }

    const entry = exchangePos.entry > 0 ? exchangePos.entry : plannedEntry;
    return {
      id: clientOid,
      mode: 'live',
      symbol: candidate.symbol,
      side,
      signalBarTime: candidate.signalBarTime,
      entry,
      plannedEntry,
      marketPriceAtOpen: marketPrice,
      stopLoss: Number(slPrice),
      currentStop: Number(slPrice),
      tp1: tp1Price,
      tp2: tp2Price,
      tp3: Number(tp3Price),
      tpHit: 0,
      riskDistance: candidate.riskDistance,
      marginUsdt: config.marginUsdt,
      leverage: config.leverage,
      marginMode: 'isolated',
      notionalUsdt: config.notionalUsdt,
      feeRatePct: config.feeRatePct ?? 0.06,
      size,
      rankScore: candidate.rankScore,
      rank: candidate.rank,
      clientOid,
      orderId: order && order.orderId,
      tpPlanOrderId: protection.tp.orderId,
      slPlanOrderId: protection.sl.orderId,
      slPlanSize: protection.sl.size ?? '',
      hedge,
      openedAt: now,
      lastPrice: exchangePos.markPrice || marketPrice,
      lastCheckedAt: now,
      status: 'OPEN',
    };
  }

  /** Geser SL ke +0,25R setelah TP1. Gagal -> flash close (fail-safe). */
  async function moveStopAfterTp1(position) {
    const sign = position.side === 'LONG' ? 1 : -1;
    const buffer = position.entry + sign * 0.25 * position.riskDistance;
    const contract = await contractFor(position.symbol);
    const triggerPrice = roundPrice(buffer, contract);
    const data = await client.planOrders(position.symbol);
    const plans = (data && data.entrustedList) || data || [];
    const slPlan = plans.find((p) => p.orderId === position.slPlanOrderId)
      || findPlan(plans, 'SL', position.currentStop, contract);
    if (!slPlan) throw new Error(`plan SL ${position.symbol} tidak ditemukan untuk modify`);
    await client.modifyTpsl({
      marginCoin: MARGIN_COIN,
      productType: PRODUCT,
      symbol: position.symbol,
      orderId: slPlan.orderId,
      triggerPrice,
      triggerType: 'fill_price',
      executePrice: '0',
      size: slPlan.size ?? position.slPlanSize ?? '',
    });
    const verified = await verifyProtection(position.symbol, position.tp3, triggerPrice, contract);
    if (!verified) throw new Error(`modify SL ${position.symbol} tidak terverifikasi`);
    return { ...position, currentStop: Number(triggerPrice), tpHit: Math.max(position.tpHit, 1) };
  }

  /**
   * Cek posisi live terhadap exchange.
   * Mengembalikan { positions, closed, unknown }.
   */
  async function checkLive(localPositions, tickers, now = Date.now()) {
    const rows = await client.positions();
    const rec = reconcile(localPositions, rows);
    const closed = [];
    const stillOpen = [];

    for (const { local, exchange } of rec.known) {
      let position = {
        ...local,
        entry: exchange.entry > 0 ? exchange.entry : local.entry,
        size: String(exchange.size),
        lastPrice: exchange.markPrice || (tickers.get(local.symbol) || {}).last || local.lastPrice,
        lastCheckedAt: now,
        unrealizedPL: exchange.unrealizedPL,
      };
      const sign = position.side === 'LONG' ? 1 : -1;
      const price = position.lastPrice;
      // TP1 dicek sebelum TP2: harga bisa loncat melewati keduanya di antara
      // dua pengecekan. Syaratnya stop belum di buffer +0,25R (bukan tpHit),
      // supaya posisi lama yang tpHit-nya sudah 2 tetap digeser SL-nya.
      const bufferStop = position.entry + sign * 0.25 * position.riskDistance;
      const stopBelumBuffer = sign * (bufferStop - position.currentStop) > 0;
      if (stopBelumBuffer && sign * (price - position.tp1) >= 0) {
        try {
          position = await moveStopAfterTp1(position);
          log(`LIVE ${position.symbol} TP1 kena, SL digeser ke +0,25R (${position.currentStop})`);
        } catch (error) {
          log(`LIVE modify SL ${position.symbol} gagal (${error.message}), flash-close fail-safe`);
          await flashCloseAndVerify(
            position.symbol, position.hedge ? position.side.toLowerCase() : undefined,
          );
          closed.push(closeRecord(position, price, 'TP1_MODIFY_FAIL_CLOSE', now));
          continue;
        }
      }
      if (sign * (price - position.tp2) >= 0) position.tpHit = Math.max(position.tpHit, 2);
      stillOpen.push(position);
    }

    for (const local of rec.missing) {
      const ticker = tickers.get(local.symbol);
      const exitPrice = (ticker && ticker.last) || local.lastPrice || local.entry;
      closed.push(closeRecord(local, exitPrice, 'EXCHANGE_CLOSED', now, true));
      log(`LIVE ${local.symbol} sudah tertutup di exchange, dicatat sebagai trade`);
    }

    const others = (localPositions || []).filter((p) => p.mode !== 'live');
    return { positions: [...others, ...stillOpen], closed, unknown: rec.unknown };
  }

  function closeRecord(position, exitPrice, reason, now, estimated = false) {
    const sign = position.side === 'LONG' ? 1 : -1;
    const pnl = position.notionalUsdt * sign * (exitPrice - position.entry) / position.entry;
    const fee = position.notionalUsdt * 2 * (position.feeRatePct ?? 0.06) / 100;
    return {
      ...position,
      status: 'CLOSED',
      exitPrice,
      exitReason: reason,
      resultR: Math.round((sign * (exitPrice - position.entry) / position.riskDistance) * 10000) / 10000,
      grossPnlUsdt: Math.round(pnl * 10000) / 10000,
      feeUsdt: Math.round(fee * 10000) / 10000,
      pnlUsdt: Math.round((pnl - fee) * 10000) / 10000,
      estimated,
      closedAt: now,
    };
  }

  async function reconcileNow(localPositions) {
    const rows = await client.positions();
    return reconcile(localPositions, rows);
  }

  return { openLive, checkLive, moveStopAfterTp1, reconcileNow, client };
}

module.exports = {
  sign,
  clientOidFor,
  computeSize,
  roundPrice,
  floorToStep,
  createLiveClient,
  createLiveExecutor,
  reconcile,
  normalizeExchangePosition,
  dailyRealizedPnl,
};
