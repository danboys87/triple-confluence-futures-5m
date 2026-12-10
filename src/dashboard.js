'use strict';

const crypto = require('crypto');

/** Dashboard sederhana satu halaman: ringkasan, posisi terbuka, trade terakhir. */
function dashboardHtml() {
  return `<!doctype html>
<html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Triple Confluence Futures 5 Menit</title>
<style>
body{font-family:system-ui,sans-serif;margin:0;background:#0f1115;color:#e8eaed}
main{max-width:760px;margin:0 auto;padding:20px 16px 40px}
h1{font-size:20px;margin:0 0 4px}.sub{color:#9aa0a6;font-size:13px;margin-bottom:16px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:18px}
.card{background:#1a1d24;border:1px solid #2a2e38;border-radius:12px;padding:12px}
.card .k{color:#9aa0a6;font-size:12px}.card .v{font-size:20px;font-weight:700;margin-top:2px}
h2{font-size:15px;margin:18px 0 8px}
.row{background:#1a1d24;border:1px solid #2a2e38;border-radius:10px;padding:10px 12px;margin-bottom:8px;font-size:14px}
.mut{color:#9aa0a6;font-size:12px}.pos{color:#34d399}.neg{color:#f87171}
.badge{font-size:11px;padding:2px 7px;border-radius:99px;background:#2a2e38}
.mode{font-size:13px;font-weight:800;padding:4px 10px;border-radius:8px;vertical-align:middle}
.mode.live{background:#7f1d1d;color:#fecaca}.mode.paper{background:#1e3a2f;color:#a7f3d0}
</style></head><body><main>
<h1>Triple Confluence Futures 5 Menit <span class="mode paper" id="mode">…</span></h1>
<div class="sub" id="sub">Memuat…</div>
<div class="cards" id="cards"></div>
<h2>Posisi Terbuka</h2><div id="open"></div>
<h2>Trade Terakhir</h2><div id="trades"></div>
</main><script>
const fmt=(n,d=2)=>(n>0?'+':'')+Number(n||0).toLocaleString('id-ID',{minimumFractionDigits:d,maximumFractionDigits:d});
const cls=n=>n>0?'pos':n<0?'neg':'';
const price=n=>Number(n).toLocaleString('id-ID',{maximumSignificantDigits:8});
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function load(){
  const d=await (await fetch('/api/summary')).json();
  const modeEl=document.getElementById('mode');
  modeEl.textContent=d.liveTrading?'● LIVE':'PAPER';
  modeEl.className='mode '+(d.liveTrading?'live':'paper');
  document.getElementById('sub').textContent=(d.liveTrading?'LIVE TRADING — order asli di Bitget':'Paper / dry-run — bukan live trading')
    +(d.killSwitch?' · KILL SWITCH AKTIF':'')
    +((d.liveStatus&&d.liveStatus.blockedReason)?' · '+d.liveStatus.blockedReason:'')
    +' · '+d.source+' · margin '+d.config.marginUsdt+' USDT × '+d.config.leverage+'x · maks '+d.config.maxOpenPositions+' posisi · PnL setelah estimasi fee'
    +(d.lastScan?' · scan terakhir '+new Date(d.lastScan.at).toLocaleString('id-ID')+' ('+d.lastScan.scanned+' pair)':'');
  const cards=[['Open',d.open.length+'/'+d.config.maxOpenPositions,''],['PnL Mengambang',fmt(d.floatingPnlUsdt)+' USDT',cls(d.floatingPnlUsdt)],
    ['Close',d.closedCount,''],['PnL Sudah Close',fmt(d.realizedPnlUsdt)+' USDT',cls(d.realizedPnlUsdt)],
    ['Total PnL',fmt(d.totalPnlUsdt)+' USDT',cls(d.totalPnlUsdt)],
    ['Menang/Kalah/Impas',d.wins+'/'+d.losses+'/'+d.impas+' · '+d.winrate+'%','']];
  document.getElementById('cards').innerHTML=cards.map(c=>'<div class="card"><div class="k">'+c[0]+'</div><div class="v '+c[2]+'">'+c[1]+'</div></div>').join('');
  document.getElementById('open').innerHTML=d.open.length?d.open.map(p=>
    '<div class="row"><b>'+esc(p.symbol)+'</b> <span class="badge">'+esc(p.side)+'</span> '
    +'<span class="'+cls(p.pnlUsdt)+'">'+fmt(p.pnlUsdt)+' USDT ('+fmt(p.liveR)+'R)</span>'
    +'<div class="mut">Entry '+price(p.entry)+' · Stop '+price(p.currentStop)+' · TP1 '+price(p.tp1)+' · TP3 '+price(p.tp3)+(p.tpHit?' · TP'+p.tpHit+' kena':'')+'</div></div>').join('')
    :'<div class="row mut">Tidak ada posisi terbuka</div>';
  document.getElementById('trades').innerHTML=d.recentTrades.length?d.recentTrades.map(t=>
    '<div class="row"><b>'+esc(t.symbol)+'</b> <span class="badge">'+esc(t.side)+'</span> '+esc(t.exitReason)+' '
    +'<span class="'+cls(t.pnlUsdt)+'">'+fmt(t.pnlUsdt)+' USDT ('+fmt(t.resultR)+'R)</span>'
    +'<div class="mut">'+new Date(t.closedAt).toLocaleString('id-ID')+'</div></div>').join('')
    :'<div class="row mut">Belum ada trade tertutup</div>';
}
load();setInterval(load,30000);
</script></body></html>`;
}

/**
 * Basic Auth untuk dashboard. Aktif hanya bila DASHBOARD_PASSWORD diisi
 * (di Railway: Variables, jangan tulis password asli di repo).
 * Username bebas/diabaikan, yang dicek password-nya.
 */
function isAuthorized(req, password) {
  if (!password) return true;
  const header = req.headers && req.headers.authorization;
  if (!header || !header.startsWith('Basic ')) return false;
  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  const given = decoded.slice(decoded.indexOf(':') + 1);
  const a = Buffer.from(given); const b = Buffer.from(password);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { dashboardHtml, isAuthorized };
