#!/usr/bin/env node
/**
 * fullreset-bpjs.js — FULL RESET data bed di BPJS Aplicares
 *
 * PERINGATAN: TINDAKAN DESTRUKTIF.
 * Menghapus SELURUH data bed di BPJS lalu membuat ulang dari Oracle.
 * Selama proses berjalan, data bed di BPJS KOSONG.
 *
 * Pengaman:
 *   - wajib konfirmasi env CONFIRM=YES
 *   - batal bila data Oracle kosong / kapasitas tidak valid
 *   - batal bila read BPJS gagal (tidak tahu kondisi -> jangan hapus)
 *   - berhenti bila create gagal, dengan peringatan data belum lengkap
 *   - jeda antar request untuk menghindari WAF
 */

'use strict';

const bedService = require('./src/services/bedService');
const bpjsService = require('./src/services/bpjsService');
const db = require('./src/db/oracle');

const DELAY = parseInt(process.env.DELAY || '1200', 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ts = () => new Date().toISOString().slice(11, 19);
const log = (m) => console.log(`[${ts()}] ${m}`);

async function main() {
  if (process.env.CONFIRM !== 'YES') {
    console.error('DITOLAK: set CONFIRM=YES untuk menjalankan full reset.');
    process.exit(2);
  }

  await db.initialize();
  log('Database tersambung.');

  const localBeds = await bedService.getLocalBeds();
  const localTotal = bedService.getTotalCapacity(localBeds);

  // --- Pengaman 1: data sumber harus sehat ---
  if (!Array.isArray(localBeds) || localBeds.length === 0) {
    log('BATAL: data Oracle kosong. Menghapus BPJS tanpa pengganti berbahaya.');
    process.exit(1);
  }
  if (!Number.isFinite(localTotal) || localTotal <= 0) {
    log(`BATAL: total kapasitas Oracle tidak valid (${localTotal}).`);
    process.exit(1);
  }
  const badFields = localBeds.filter((b) => !Number.isFinite(parseInt(b.kapasitas, 10)));
  if (badFields.length) {
    log(`BATAL: ${badFields.length} baris memiliki kapasitas tidak valid.`);
    process.exit(1);
  }
  log(`Sumber Oracle: ${localBeds.length} bed, kapasitas ${localTotal}`);

  // --- Pengaman 2: harus bisa membaca BPJS dulu ---
  let remoteBeds;
  try {
    remoteBeds = await bpjsService.readBeds();
  } catch (err) {
    log(`BATAL: gagal membaca BPJS (${err.message}). Tidak aman menghapus tanpa tahu kondisi.`);
    process.exit(1);
  }
  log(`BPJS saat ini: ${remoteBeds.length} bed (akan dihapus semua)`);

  // ================= FASE 1: HAPUS SEMUA =================
  console.log('\n===== FASE 1: HAPUS SEMUA BED DI BPJS =====');
  let delFailed = 0;
  const delRes = await bpjsService.processBatch(
    remoteBeds,
    async (bed) => {
      await bpjsService.deleteBed(bed.kodekelas, bed.koderuang);
      await sleep(DELAY);
    },
    3
  );
  delFailed = delRes.failed;
  log(`Penghapusan: ${delRes.success} sukses, ${delFailed} gagal`);

  if (delFailed > 0) {
    log('PERINGATAN: sebagian data gagal dihapus. Melanjutkan create hanya akan');
    log('menimbulkan duplikat. Proses DIHENTIKAN — silakan periksa manual.');
    await db.closePool();
    process.exit(1);
  }

  // Verifikasi benar-benar kosong
  try {
    const after = await bpjsService.readBeds();
    log(`Verifikasi pasca-hapus: ${after.length} bed tersisa`);
    if (after.length > 0) {
      log(`PERINGATAN: masih ada ${after.length} bed. Create dibatalkan agar tidak ganda.`);
      await db.closePool();
      process.exit(1);
    }
  } catch (err) {
    log(`PERINGATAN: verifikasi gagal (${err.message}). Create dibatalkan demi keamanan.`);
    await db.closePool();
    process.exit(1);
  }

  // ================= FASE 2: BUAT ULANG =================
  console.log('\n===== FASE 2: BUAT ULANG DARI ORACLE =====');
  const createRes = await bpjsService.processBatch(
    localBeds,
    async (bed) => {
      await bpjsService.createBed(bed);
      await sleep(DELAY);
    },
    3
  );
  log(`Pembuatan: ${createRes.success} sukses, ${createRes.failed} gagal`);

  // ================= VERIFIKASI AKHIR =================
  console.log('\n===== VERIFIKASI AKHIR =====');
  let finalCount = null, finalKap = null;
  try {
    const finalBeds = await bpjsService.readBeds();
    finalCount = finalBeds.length;
    finalKap = finalBeds.reduce((a, b) => a + parseInt(b.kapasitas || 0, 10), 0);
    log(`BPJS setelah reset: ${finalCount} bed, kapasitas ${finalKap}`);
    log(`Oracle            : ${localBeds.length} bed, kapasitas ${localTotal}`);
    if (finalCount === localBeds.length && finalKap === localTotal) {
      log('STATUS: COCOK — full reset berhasil.');
    } else {
      log('STATUS: ADA SELISIH — perlu pemeriksaan.');
    }
  } catch (err) {
    log(`Verifikasi akhir gagal: ${err.message}`);
  }

  await db.closePool();
  const ok = createRes.failed === 0 && finalCount === localBeds.length;
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error('ERROR FATAL:', err.message);
  console.error(err.stack);
  process.exit(1);
});
