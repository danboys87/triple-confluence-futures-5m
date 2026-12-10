# Triple Confluence Futures 5 Menit — Paper/Dry-Run

Bot Node.js mandiri untuk strategi Triple Confluence di Bitget USDT-M futures,
timeframe 5 menit. Repo ini dibuat untuk validasi paper dan persiapan deploy
dry-run ke Railway.

> **Paper/dry-run only. Belum siap live.**
> Program ini hanya membaca data publik Bitget dan CoinGecko lalu mencatat
> posisi virtual. Tidak ada order live, tidak ada API key, dan
> `LIVE_TRADING=true` ditolak saat start karena modul eksekusi live belum
> diaktifkan. Jangan memasukkan API key/secret/passphrase ke repo ini.

## Aturan strategi

- Tiga mesin: Cardwell RSI, Adaptive RSI vs Supertrend-on-ARSI, dan
  market-structure break (swing 5 bar). Sinyal hanya bila ketiganya searah
  dalam jendela 5 bar, dinilai dari candle 5 menit yang sudah tutup
  (`engineLag=0`).
- Sumber scan: Top 150 Marketcap CoinGecko (cache sekali per hari kalender
  Asia/Jakarta; stablecoin, wrapped/staking token, XAUT/PAXG, dan saham/ETF
  tokenisasi dikeluarkan; tanpa backfill di bawah peringkat 150), dipetakan
  ke pair USDT-M futures Bitget. Opsi `SCAN_SOURCE=watchlist` memakai
  8 pair: NEAR, HYPE, INJ, LINK, PUMP, AERO, ONDO, UNI.
- BUY membuka LONG, SELL membuka SHORT. Hanya sinyal fresh pada candle
  tertutup terakhir yang membuka posisi.
- Ranking sinyal fresh 0–100: kerapian konfluensi 35, lebar risiko 25,
  zona RSI 20, momentum Live R 10, likuiditas 10. Skor tertinggi mengisi
  slot sampai maksimal 3 posisi, satu posisi per pair.
- Margin 10 USDT, leverage 5x isolated (notional 50 USDT).
- Exit: SL -1R, stop +0,25R setelah TP1, TP3 +3R, atau tutup manual
  (belum ada UI manual di repo ini). TP2 hanya penanda, tanpa
  analisa/eksekusi TP2.
- Scan tiap 5 menit (~1 menit setelah candle tutup), cek posisi tiap
  1 menit. Fill paper tepat di level SL/stop/TP3 yang dilewati.

## Kejujuran soal entry dan hasil

Entry paper memakai referensi `close[1]` (close candle sebelum candle
sinyal), sama seperti trade plan Space. Harga itu sudah lewat saat sinyal
terkonfirmasi, jadi hasil paper/backtest lebih optimistis daripada fill
live yang memakai harga pasar setelah candle tutup. PnL paper juga belum
memotong fee, funding, dan slippage. Selisih ini harus diukur lewat
shadow run sebelum keputusan live apa pun.

## Menjalankan

```bash
npm test
npm run once          # satu kali cek posisi + scan, lalu keluar
npm start             # loop + health endpoint di :$PORT/health
```

Konfigurasi lewat environment variable, lihat `.env.example`.
State persisten di `DATA_DIR/state.json` (di Railway: pasang volume dan
set `DATA_DIR` ke mount path volume, misalnya `/data`).

## Deploy dry-run ke Railway

1. Push repo ini ke GitHub.
2. Di Railway, buat service dari repo tersebut (Dockerfile terdeteksi
   otomatis; `railway.json` mengatur healthcheck `/health` dan 1 replica).
3. Pasang volume, set `DATA_DIR` ke mount path-nya.
4. Setting live disiapkan sebagai placeholder di Railway Variables:
   `LIVE_TRADING=false`, `BITGET_API_KEY=`, `BITGET_API_SECRET=`, dan
   `BITGET_API_PASSPHRASE=` (ketiganya kosong selama paper/dry-run;
   `LIVE_TRADING=true` tetap ditolak sampai modul live aktif). Untuk password dashboard, isi variable
   `DASHBOARD_PASSWORD` di Railway Variables (jangan tulis password asli
   di repo); browser akan meminta password saat dashboard dibuka.
   Dashboard diakses lewat domain publik Railway (Settings → Networking →
   Generate Domain), halaman utama `/`.

Satu replica saja: dua instance yang berjalan bersamaan bisa membuka
posisi paper dobel dari sinyal yang sama.

## Keterbatasan paritas terhadap Space

- Engine strategi disalin dari repo `triple-confluence-close-entry`
  (closed candles, `engineLag=0`); kesamaan sinyal terhadap Space belum
  dibuktikan lewat shadow run.
- Bobot ranking sama dengan Space, tetapi rumus detail di dalam tiap
  faktor adalah rekonstruksi transparan di `src/ranking.js`, bukan salinan
  persis kode Space.
- Filter tokenized stock/ETF memakai heuristik nama CoinGecko plus syarat
  `baseCoin` huruf kapital pada kontrak Bitget; bisa berbeda dari filter
  Space pada kasus tepi.
- Jumlah candle riwayat per scan default 600 (`HISTORY_BARS`).
