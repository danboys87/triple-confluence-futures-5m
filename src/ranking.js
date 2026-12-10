'use strict';

/**
 * Ranking sinyal fresh 0-100, bobot sama seperti Space:
 * kerapian konfluensi 35, lebar risiko 25, zona RSI 20,
 * momentum Live R 10, likuiditas 10.
 * Rumus detail di dalam tiap faktor adalah rekonstruksi transparan;
 * bobotnya yang dipastikan sama (lihat README soal paritas).
 */
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

function scoreSignal({ ages, riskPct, rsi, direction, liveR, volumeUsdt }) {
  const totalAge = (ages || [0, 0, 0]).reduce((a, b) => a + b, 0);
  const tightness = 35 * clamp(1 - totalAge / 15, 0, 1);

  // Risiko <=2% skor penuh, menurun linear sampai 0 di 6%.
  const risk = 25 * clamp(1 - Math.max(0, riskPct - 2) / 4, 0, 1);

  // Zona momentum searah: long ideal RSI 55-70, short ideal 30-45.
  const ideal = direction === 'BUY' ? [55, 70] : [30, 45];
  const dist = rsi < ideal[0] ? ideal[0] - rsi : rsi > ideal[1] ? rsi - ideal[1] : 0;
  const rsiScore = 20 * clamp(1 - dist / 25, 0, 1);

  // Sudah berjalan searah sedikit itu bagus; terlalu jauh mengurangi ruang.
  let liveRScore;
  if (liveR < 0) liveRScore = 10 * clamp(1 + liveR, 0, 1);
  else if (liveR <= 1) liveRScore = 10;
  else liveRScore = 10 * clamp(1 - (liveR - 1) / 2, 0.3, 1);

  // Likuiditas log skala: 100k USDT -> ~0, 100jt USDT -> penuh.
  const liquidity = 10 * clamp((Math.log10(Math.max(volumeUsdt || 0, 1)) - 5) / 3, 0, 1);

  const factors = {
    tightness: round2(tightness), risk: round2(risk), rsi: round2(rsiScore),
    liveR: round2(liveRScore), liquidity: round2(liquidity),
  };
  return { score: round2(Object.values(factors).reduce((a, b) => a + b, 0)), factors };
}

function round2(v) { return Math.round(v * 100) / 100; }

/** Pilih kandidat fresh untuk slot kosong; sisanya ditandai kalah slot. */
function selectForSlots(candidates, openSymbols, maxOpenPositions) {
  const free = Math.max(0, maxOpenPositions - openSymbols.size);
  const sorted = [...candidates]
    .filter((c) => !openSymbols.has(c.symbol))
    .sort((a, b) => b.rankScore - a.rankScore);
  return sorted.map((c, i) => ({
    ...c,
    rank: i + 1,
    decision: i < free ? 'OPEN' : 'SKIPPED_CAP',
  }));
}

module.exports = { scoreSignal, selectForSlots };
