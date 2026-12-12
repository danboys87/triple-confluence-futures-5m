# Triple Confluence Futures 5 Menit

Bot Node.js mandiri untuk strategi Triple Confluence di Bitget USDT-M futures,
timeframe 5 menit. Default-nya **paper/dry-run**; modul eksekusi live Bitget
sudah tersedia tetapi hanya aktif bila diaktifkan secara eksplisit.

> **Peringatan: modul live belum teruji dengan order asli.**
> Semua test memakai mock. Jangan aktifkan live sebelum validasi paper
> cukup (target 2–4 minggu / 500–1.000 trade) dan mulai dari margin sangat
> kecil di sub-account khusus. Jangan memasukkan API key/secret/passphrase
> ke repo ini atau chat; isi hanya di Railway Variables.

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
- Exit: SL -1R, stop +0,25R setelah TP1, TP3 +3R. TP2 hanya penanda,
  tanpa analisa/eksekusi TP2.
- Scan tiap 5 menit (~1 menit setelah candle tutup), cek posisi tiap
  1 menit. Fill paper tepat di level SL/stop/TP3 yang dilewati.

## Kejujuran soal entry dan hasil

Entry paper memakai harga pasar saat sinyal terkonfirmasi setelah candle
tutup (`marketPrice`), dan level SL/TP digeser mengikuti entry dengan jarak
risiko (R) yang sama, persis jalur live. Referensi `close[1]` trade plan
hanya disimpan sebagai catatan (`referenceEntry`), tidak dipakai untuk PnL.
PnL sudah dipotong estimasi fee taker bolak-balik
(`FEE_RATE_PCT`, default 0,06% per sisi dari notional), tetapi belum
memotong funding dan slippage. Selisih ini harus diukur lewat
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

## Deploy ke Railway

1. Push repo ini ke GitHub.
2. Di Railway, buat service dari repo tersebut (Dockerfile terdeteksi
   otomatis; `railway.json` mengatur healthcheck `/health` dan 1 replica).
3. Pasang volume, set `DATA_DIR` ke mount path-nya (misalnya `/data`).
4. Untuk password dashboard, isi `DASHBOARD_PASSWORD` di Railway
   Variables. Dashboard diakses lewat domain publik Railway
   (Settings → Networking → Generate Domain), halaman utama `/`.
   Dashboard menampilkan badge **PAPER** atau **LIVE** dengan jelas.

Satu replica saja: dua instance yang berjalan bersamaan bisa membuka
posisi dobel dari sinyal yang sama.

## Mengaktifkan live (hati-hati)

Mode live aktif hanya bila **semua** ini terisi di Railway Variables:

- `LIVE_TRADING=true`
- `BITGET_API_KEY=...`
- `BITGET_API_SECRET=...`
- `BITGET_API_PASSPHRASE=...`

`LIVE_TRADING=true` dengan key belum lengkap membuat bot gagal start
dengan pesan jelas. `LIVE_TRADING=false` selalu paper, walau key terisi.

Pengaman yang berjalan di mode live:

- `clientOid` deterministik per sinyal; order yang sama tidak dikirim ulang.
- Ukuran order dari notional, dibulatkan ke bawah ke `volumePlace` /
  `sizeMultiplier`, ditolak bila di bawah `minTradeNum`/`minTradeUSDT`;
  harga TP/SL mengikuti `pricePlace`/`priceEndStep`.
- Sebelum open: cek posisi exchange (satu per pair, maks 3), set margin
  mode isolated dan leverage, order market dengan preset SL dan TP3.
- Setelah order: verifikasi posisi dan plan TP/SL terpasang; bila TP/SL
  tidak terverifikasi, posisi langsung di-flash-close (fail-safe).
- TP1 kena -> SL digeser ke +0,25R lewat modify TP/SL; gagal -> flash close.
- Rekonsiliasi state lokal vs exchange saat start dan tiap cek posisi.
  Posisi exchange yang tidak dikenal memblokir pembukaan posisi baru.
- `KILL_SWITCH=true` menghentikan pembukaan posisi baru.
- `MAX_DAILY_LOSS_USDT` (default 5) membatasi rugi terealisasi per hari
  Asia/Jakarta; tercapai -> tidak open baru hari itu.
- Retry hanya untuk request baca (GET) saat error jaringan; order tidak
  pernah diulang tanpa cek `clientOid`/posisi dulu.

Keamanan akun yang wajib sebelum live:

- Gunakan **sub-account khusus** bot dengan saldo terbatas.
- Izin API hanya **Read + Trade**; **Withdraw dan Transfer mati**.
- Aktifkan IP whitelist bila memungkinkan; akun GitHub/Railway pakai 2FA.
- Kredensial hanya sebagai sealed variables Railway.
- Mulai margin sangat kecil (misalnya `MARGIN_USDT=1` atau `2`), bukan
  langsung 10, dan pantau dashboard/log pada trade pertama.

Catatan: level SL/TP live digeser dari referensi `close[1]` ke harga pasar
saat order dengan jarak R yang sama; fill asli bisa berbeda karena
slippage, fee, dan funding, jadi hasil live tidak akan persis paper.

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
