# Analisis Error Handling — Sistem Bed Sync BPJS/SIRS
**RSUP Surabaya** · `cron-bed-bpjs` · dianalisis 16 Nov 2026

---

## Ringkasan Eksekutif

Sistem sudah berjalan baik secara fungsional, namun **rapuh terhadap data abnormal dan kegagalan jaringan**. Risiko terbesar bukan sekadar "error tidak terdeteksi", melainkan **error yang memicu tindakan destruktif** (menghapus seluruh data bed di BPJS) karena logika full-reset berbasis perbandingan kapasitas yang tidak divalidasi.

Skor ketahanan saat ini: **5/10**

| Aspek | Nilai | Catatan |
|---|---|---|
| Deteksi error jaringan | 7/10 | Retry ada, tapi pesan 403 sempat tidak jelas |
| Validasi data input | 2/10 | **NaN lolos → full reset palsu** |
| Pengamanan tindakan destruktif | 2/10 | Full reset tanpa gerbang konfirmasi |
| Observabilitas (logging) | 5/10 | Log ada, tapi tanpa korelasi/ID |
| Notifikasi kegagalan | 6/10 | Sudah diperbaiki, masih best-effort |
| Graceful shutdown | 0/10 | **Tidak ada sama sekali** |
| Keamanan API | 1/10 | **Endpoint sync tanpa autentikasi** |

---

## Temuan Kritis (berbukti, sudah diuji di server)

### 🔴 K1. `NaN` memicu FULL RESET destruktif — TERBUKTI

**Lokasi:** `src/controllers/syncController.js:28`, `src/services/bedService.js:20`

Uji langsung di server:
```
cleanInt('abc') -> NaN          # parseInt gagal menghasilkan NaN, Math.max(0, NaN) = NaN
total jika ada NaN: NaN
NaN !== 249 -> true             # SELALU true
```

**Dampak:** satu baris data Oracle yang tidak valid (mis. `kapasitas` berisi teks kosong/spasi aneh) membuat `localTotal` menjadi `NaN`. Perbandingan `NaN !== remoteTotal` **selalu bernilai true**, sehingga sistem masuk ke cabang `Full Reset` — **menghapus semua bed di BPJS** lalu membuat ulang. Jika data sumbernya memang rusak, BPJS akan terisi data salah.

Catatan: `Math.max(0, parseInt('abc'))` → `NaN`, bukan `0`. Ini jebakan klasik.

---

### 🔴 K2. `remoteTotal = 0` memicu penghapusan massal — TERBUKTI

**Lokasi:** `syncController.js:28`

Jika BPJS mengembalikan `list` kosong **tapi HTTP 200** (mis. endpoint mengembalikan struktur kosong, atau `response.response.list` tidak ada sehingga `readBeds` mengembalikan `[]`):

```
readBeds() -> []            # baris 53-54 bpjsService.js: "Empty response from BPJS" -> return []
remoteTotal = 0
249 !== 0 -> true           # mismatch
-> deleteAllBeds()          # hapus semua, padahal tidak ada yang perlu dihapus
-> create 32
```

Ini **tidak** menimbulkan kerusakan permanen (langsung dibuat ulang), tapi membuang-buang request dan **berisiko memicu WAF** — persis yang kita alami hari ini.

---

### 🔴 K3. Data lokal kosong → tetap lanjut hapus BPJS

**Lokasi:** `syncController.js:16-32`

Tidak ada penjagaan bila `getLocalBeds()` mengembalikan array kosong (mis. query SQL salah, atau tabel di-truncate). Alur tetap berjalan: `localTotal = 0`, mismatch → `deleteAllBeds()` menghapus semua BPJS, lalu `create 0` — **BPJS menjadi kosong total**.

*(`sync-all.js` buatan kita sudah punya pengaman ini, tapi `syncController.js` produksi BELUM.)*

---

### 🟠 K4. Tidak ada graceful shutdown

**Bukti:** `grep -rn "SIGTERM\|SIGINT\|closePool" src/` → tidak ada hasil.

Saat `pm2 restart`, koneksi Oracle pool tidak ditutup rapi. Pool dibiarkan menggantung sampai OS membersihkan. Dalam jangka panjang bisa menumpuk sesi Oracle (`ORA-00018: maximum number of sessions exceeded`).

---

### 🟠 K5. `unhandledRejection` / `uncaughtException` tidak ditangani

**Bukti:** `grep -rn "process.on" src/` → tidak ada hasil.

Uji: node-cron v4 **menangkap** error dari callback secara internal, jadi proses tidak mati (kabar baik). **Tapi** error tersebut hanya dicatat oleh node-cron dan **tidak masuk ke logger aplikasi maupun notifikasi Telegram** — sehingga kegagalan di scheduler bisa tidak terlihat sama sekali.

```js
// scheduler.js:17-19 — tidak ada try/catch
cron.schedule(scheduleTime, async () => {
  logger.info('⏰ Triggering Scheduled Bed Sync...');
  await syncController.runSync();   // error di sini hilang di log node-cron
}, ...);
```

---

### 🟠 K6. Endpoint API tanpa autentikasi

**Bukti:** `src/app.js` — tidak ada middleware auth.

`GET /api/sync` dan `/api/trigger` dapat dipanggil siapa pun yang bisa menjangkau port 3005. Setiap panggilan = full sync + berpotensi full reset. Ini **vektor penyalahgunaan dan sumber spam WAF**.

---

### 🟠 K7. SQL schema diinterpolasi langsung (risiko injeksi)

**Lokasi:** `src/db/oracle.js:30`
```js
await connection.execute(`ALTER SESSION SET CURRENT_SCHEMA = ${config.oracle.schema}`);
```
Nilai berasal dari `.env` (relatif aman karena dikendalikan admin), tapi praktik ini berbahaya bila nanti skema berasal dari input eksternal. `ALTER SESSION` juga **tidak mendukung bind variable** — solusi aman adalah validasi regex allowlist.

---

### 🟡 K8. Kegagalan Telegram bisa menggagalkan seluruh laporan sync

**Lokasi:** `syncController.js:102`
```js
await notifier.sendTelegram(...)   // jika ini throw, blok catch di bawah mengubah status
```
Saat pesan berhasil disusun tapi pengiriman gagal (jaringan), `res.json({status:'success'})` tidak pernah dikirim ke klien — padahal sync sendiri **sudah berhasil**. Hasilnya status dilaporkan salah. (Sudah dimitigasi di `notifier.js` versi baru yang menelan error, tapi urutannya sebaiknya tetap diperbaiki.)

---

### 🟡 K9. `readBeds` mengembalikan `[]` saat struktur respons tak terduga

**Lokasi:** `bpjsService.js:49-54`

Jika struktur JSON BPJS berubah (mis. `response.list` → `response.data`), sistem menganggapnya "0 bed" alih-alih "respons tidak dikenal". Dikombinasikan dengan K2 → **penghapusan massal**. Seharusnya melempar error, bukan return `[]`.

---

### 🟡 K10. Tidak ada timeout pada `getConnection()`

`oracledb.getConnection()` tanpa timeout bisa menggantung lama bila DB tidak responsif, membuat job menumpuk.

---

## Rencana Perbaikan (berurutan prioritas)

### Prioritas 1 — Cegah kerusakan data

**P1.1 Validasi angka yang benar** — `bedService.js`
```js
// Ganti:  Math.max(0, parseInt(val || 0))
const cleanInt = (val) => {
  const n = parseInt(String(val ?? '').trim(), 10);
  if (!Number.isFinite(n) || n < 0) return 0;   // NaN/negatif -> 0, BUKAN NaN
  return n;
};
```

**P1.2 Gerbang pengaman sebelum tindakan destruktif** — `syncController.js`
```js
// Sebelum Full Reset, wajib lolos semua syarat:
const guard = (localBeds, localTotal, remoteBeds, remoteTotal) => {
  if (localBeds.length === 0)         throw new Error('GUARD: data lokal kosong, sinkronisasi dibatalkan');
  if (!Number.isFinite(localTotal))   throw new Error('GUARD: total kapasitas lokal tidak valid (NaN)');
  if (!Number.isFinite(remoteTotal))  throw new Error('GUARD: total kapasitas BPJS tidak valid (NaN)');
  if (remoteBeds.length === 0 && remoteTotal === 0 && localTotal > 0)
    throw new Error('GUARD: BPJS melaporkan 0 bed — kemungkinan respons rusak, penghapusan massal dibatalkan');
  // Selisih wajar: cegah reset hanya karena selisih kecil akibat data transien
  if (Math.abs(localTotal - remoteTotal) > 0 && remoteBeds.length === 0)
    throw new Error('GUARD: anomali kapasitas, perlu verifikasi manual');
};
```

**P1.3 `readBeds` lempar error pada struktur tak dikenal** — `bpjsService.js`
```js
// Jangan: return [] saat struktur tidak sesuai
const list = response.data?.response?.list;
if (!Array.isArray(list)) {
  throw new Error('BPJS response format tidak dikenali (response.list bukan array)');
}
return list;
```
*(Array kosong yang sah tetap boleh `[]`, tapi harus dibedakan dari struktur rusak.)*

### Prioritas 2 — Observabilitas & ketahanan proses

**P2.1 Bungkus scheduler dengan try/catch + notifikasi**
```js
cron.schedule(scheduleTime, async () => {
  try {
    logger.info('⏰ Triggering Scheduled Bed Sync...');
    await syncController.runSync();
  } catch (err) {
    logger.error(`Scheduled sync gagal: ${err.message}`);
    await notifier.sendTelegram(`🔥 Scheduled sync gagal\n${err.message}`);
  }
}, { scheduled: true, timezone });
```

**P2.2 Handler global** — di `app.js`
```js
process.on('unhandledRejection', (reason) => {
  logger.error(`UNHANDLED REJECTION: ${reason?.stack || reason}`);
});
process.on('uncaughtException', (err) => {
  logger.error(`UNCAUGHT EXCEPTION: ${err.stack}`);
  // beri waktu log ter-flush, lalu keluar agar PM2 restart bersih
  setTimeout(() => process.exit(1), 1000);
});
```

**P2.3 Graceful shutdown**
```js
const shutdown = async (sig) => {
  logger.info(`Menerima ${sig}, menutup dengan rapi...`);
  try { await db.closePool(); } catch (e) { logger.error(e.message); }
  process.exit(0);
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));
```
```js
// db/oracle.js — tambahkan
async function closePool() { try { await oracledb.getPool().close(10); } catch (_) {} }
```

**P2.4 Timeout getConnection**
```js
connection = await oracledb.getConnection();   // pool sudah punya batas; tambahkan queueTimeout di createPool
// createPool({ ..., queueTimeout: 30000 })
```

### Prioritas 3 — Keamanan

**P3.1 Autentikasi endpoint sync** — token sederhana via header
```js
const API_TOKEN = process.env.API_TOKEN;
app.use('/api', (req, res, next) => {
  if (req.path === '/status') return next();        // health check tetap terbuka
  if (!API_TOKEN) return next();                    // belum dikonfigurasi -> jangan kunci
  if (req.get('X-Api-Token') === API_TOKEN) return next();
  res.status(401).json({ status: 'error', message: 'Unauthorized' });
});
```

**P3.2 Validasi nama skema Oracle**
```js
if (!/^[A-Za-z][A-Za-z0-9_$#]{0,127}$/.test(config.oracle.schema)) {
  throw new Error('Nama skema Oracle tidak valid');
}
```

### Prioritas 4 — Kualitas operasional

- **P4.1** Kirim Telegram secara non-blocking (`.catch()`), jangan `await` di jalur sukses.
- **P4.2** Tambah **ID korelasi** per eksekusi (`crypto.randomUUID()`) agar satu siklus sync mudah ditelusuri di log.
- **P4.3** Bedakan level log: `403` = `WARN` + saran tindakan; `ECONNRESET` = `WARN` (retry); `NaN`/guard = `ERROR` (perlu manusia).
- **P4.4** Tambah endpoint `/api/health` yang melaporkan: status Oracle, siklus terakhir, hasil terakhir, umur data.
- **P4.5** Alert bila **2 siklus beruntun** gagal (bukan setiap kegagalan) untuk menghindari spam.

---

## Matriks Skenario Kegagalan

| Skenario | Perilaku sekarang | Setelah perbaikan |
|---|---|---|
| Data Oracle berisi teks di kolom kapasitas | 🔴 `NaN` → full reset palsu | 🟢 `cleanInt` → 0, guard menolak |
| BPJS balas 200 tapi `list` kosong/rusak | 🔴 hapus semua lalu buat ulang | 🟢 guard batalkan, error jelas |
| Tabel Oracle kosong | 🔴 BPJS dikosongkan | 🟢 guard batalkan |
| BPJS 403 (WAF) | 🟠 retry sia-sia (sudah diperbaiki) | 🟢 1 percobaan, pesan diagnosa |
| `ECONNRESET` sesekali | 🟠 gagal sebagian, tidak di-retry | 🟢 dicatat WARN, ada ringkasan |
| Telegram mati | 🟠 status sync bisa salah lapor | 🟢 fire-and-forget, status tetap benar |
| `pm2 restart` | 🟠 sesi Oracle menggantung | 🟢 pool ditutup rapi |
| Error di scheduler | 🟠 hanya di log node-cron | 🟢 masuk logger + Telegram |
| Orang asing panggil `/api/sync` | 🔴 full sync tanpa izin | 🟢 401 Unauthorized |

---

## Catatan Implementasi

Semua perubahan di atas **tidak mengubah logika bisnis sinkronisasi** — hanya menambah pagar pengaman, validasi, dan observabilitas. Setiap patch disertai backup dan diverifikasi dengan `node --check` sebelum restart service.

Skrip `sync-all.sh` / `sync-all.js` buatan kita **sudah menerapkan** sebagian pengaman ini (data lokal kosong, error permanen 403, jeda anti-WAF), sehingga bisa dijadikan acuan pola untuk `syncController.js`.
