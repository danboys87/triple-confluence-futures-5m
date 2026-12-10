'use strict';

/**
 * Triple Confluence Futures 5 Menit.
 * Default PAPER. LIVE hanya bila LIVE_TRADING=true + ketiga kredensial
 * Bitget terisi di environment (Railway Variables).
 */

const http = require('http');
const { loadConfig } = require('./src/config');
const { createBot } = require('./src/bot');
const { dashboardHtml, isAuthorized } = require('./src/dashboard');

async function main() {
  const config = loadConfig();
  const bot = createBot(config);
  const args = process.argv.slice(2);

  await bot.init();
  if (args.includes('--once')) {
    await bot.checkPositions();
    const { summary } = await bot.scanOnce();
    console.log(JSON.stringify({ scan: summary, book: bot.summary() }, null, 2));
    return;
  }

  const server = http.createServer((req, res) => {
    if (req.url !== '/health' && !isAuthorized(req, config.dashboardPassword)) {
      res.writeHead(401, { 'www-authenticate': 'Basic realm="dashboard"' });
      res.end('Password dashboard diperlukan');
    } else if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, mode: config.liveTrading ? 'LIVE' : 'PAPER', liveTrading: config.liveTrading }));
    } else if (req.url === '/api/summary') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(bot.summary(), null, 2));
    } else if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(dashboardHtml());
    } else {
      res.writeHead(404); res.end();
    }
  });
  server.listen(config.port, () => console.log(`health di :${config.port} (${config.liveTrading ? 'LIVE' : 'PAPER'})`));

  // Cek posisi tiap 1 menit; scan tiap 5 menit, ~1 menit setelah candle tutup.
  const tick = async () => {
    try {
      await bot.checkPositions();
      const now = new Date();
      if (now.getMinutes() % 5 === 1) await bot.scanOnce();
    } catch (error) {
      console.error('tick error:', error.message);
    }
  };
  await tick();
  setInterval(tick, 60_000);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
