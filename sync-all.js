#!/usr/bin/env node
/**
 * sync-all.js — Worker sinkronisasi penuh (BPJS + SIRS)
 *
 * Dipanggil oleh sync-all.sh. Memakai modul yang SAMA dengan service
 * produksi (bedService, bpjsService, sirsService) supaya logika transformasi
 * data tidak pernah menyimpang dari cron harian.
 *
 * Variabel environment:
 *   TARGET_BPJS=1|0   aktifkan fase BPJS
 *   TARGET_SIRS=1|0   aktifkan fase SIRS
 *   DRY_RUN=1|0       tampilkan rencana, tidak mengirim
 *   DELAY=<ms>        jeda antar batch
 */

'use strict';

const bedService = require('./src/services/bedService');
const bpjsService = require('./src/services/bpjsService');
const sirsService = require('./src/services/sirsService');
const db = require('./src/db/oracle');

const TARGET_BPJS = process.env.TARGET_BPJS === '1';
const TARGET_SIRS = process.env.TARGET_SIRS === '1';
const DRY_RUN = process.env.DRY_RUN === '1';
const DELAY = parseInt(process.env.DELAY || '1500', 10);

const C = {
  green: '\x1b[0;32m', red: '\x1b[0;31m', yellow: '\x1b[1;33m',
  cyan: '\x1b[0;36m', bold: '\x1b[1m', nc: '\x1b[0m'
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (msg) => console.log(`${C.cyan}[${new Date().toISOString().slice(11, 19)}]${C.nc} ${msg}`);

const summary = {
  bpjs: { skipped: true, read: null, deleted: 0, created: 0, updated: 0, failed: 0, error: null },
  sirs: { skipped: true, read: null, created: 0, updated: 0, failed: 0, error: null }
};

// ---------------------------------------------------------------------------
// Fase BPJS
// ---------------------------------------------------------------------------
async function runBpjs(localBeds, localTotal) {
  console.log(`\n${C.bold}===== FASE BPJS APLICARES =====${C.nc}`);
  summary.bpjs.skipped = false;

  log('Membaca data bed dari BPJS...');
  let remoteBeds;
  try {
    remoteBeds = await bpjsService.readBeds();
    summary.bpjs.read = remoteBeds.length;
    log(`${C.green}BPJS saat ini: ${remoteBeds.length} bed${C.nc}`);
  } catch (err) {
    summary.bpjs.error = err.message;
    console.log(`${C.red}Gagal membaca BPJS: ${err.message}${C.nc}`);
    if (/403/.test(err.message)) {
      console.log(`${C.yellow}BPJS menolak (403). Fase BPJS dihentikan.${C.nc}`);
    }
    return;
  }

  const remoteTotal = remoteBeds.reduce((a, b) => a + parseInt(b.kapasitas || 0, 10), 0);
  log(`Total kapasitas — Lokal: ${C.bold}${localTotal}${C.nc} | BPJS: ${C.bold}${remoteTotal}${C.nc}`);

  const mismatch = localTotal !== remoteTotal;

  if (DRY_RUN) {
    console.log(`\n${C.yellow}--- DRY-RUN: rencana fase BPJS ---${C.nc}`);
    if (mismatch) {
      console.log(`  Kapasitas TIDAK cocok -> FULL RESET:`);
      console.log(`    1. Hapus ${remoteBeds.length} bed di BPJS`);
      console.log(`    2. Buat ulang ${localBeds.length} bed dari Oracle`);
    } else {
      console.log(`  Kapasitas cocok -> UPDATE:`);
      console.log(`    Update ${localBeds.length} bed di BPJS`);
    }
    console.log(`  Jeda antar batch: ${DELAY}ms`);
    return;
  }

  if (mismatch) {
    log(`${C.yellow}Kapasitas tidak cocok -> FULL RESET (hapus lalu buat ulang)${C.nc}`);

    log(`Menghapus ${remoteBeds.length} bed di BPJS...`);
    const delRes = await bpjsService.processBatch(
      remoteBeds,
      async (bed) => {
        await bpjsService.deleteBed(bed.kodekelas, bed.koderuang);
        await sleep(DELAY);
      },
      5
    );
    summary.bpjs.deleted = delRes.success;
    summary.bpjs.failed += delRes.failed;

    if (delRes.failed > 0) {
      log(`${C.red}${delRes.failed} penghapusan gagal — pembuatan dibatalkan agar data tidak ganda.${C.nc}`);
      summary.bpjs.error = `${delRes.failed} delete gagal`;
      return;
    }

    log(`Membuat ${localBeds.length} bed dari Oracle...`);
    const createRes = await bpjsService.processBatch(
      localBeds,
      async (bed) => {
        await bpjsService.createBed(bed);
        await sleep(DELAY);
      },
      5
    );
    summary.bpjs.created = createRes.success;
    summary.bpjs.failed += createRes.failed;
  } else {
    log(`Kapasitas cocok -> update ${localBeds.length} bed...`);
    const updRes = await bpjsService.processBatch(
      localBeds,
      async (bed) => {
        await bpjsService.updateBed(bed);
        await sleep(DELAY);
      },
      5
    );
    summary.bpjs.updated = updRes.success;
    summary.bpjs.failed += updRes.failed;
  }
}

// ---------------------------------------------------------------------------
// Fase SIRS
// ---------------------------------------------------------------------------
async function runSirs(localBeds) {
  console.log(`\n${C.bold}===== FASE SIRS (SIRANAP) =====${C.nc}`);
  summary.sirs.skipped = false;

  log('Membaca data bed dari SIRS...');
  let remoteSirs;
  try {
    remoteSirs = await sirsService.getRemoteBeds();
    summary.sirs.read = remoteSirs.length;
    log(`${C.green}SIRS saat ini: ${remoteSirs.length} bed${C.nc}`);
  } catch (err) {
    summary.sirs.error = err.message;
    console.log(`${C.red}Gagal membaca SIRS: ${err.message}${C.nc}`);
    return;
  }

  // SIRS dicocokkan per (id_tt | ruang) — satu ruang bisa punya beberapa kelas
  const sirsMap = new Map();
  remoteSirs.forEach((bed) => {
    if (bed.ruang) sirsMap.set(`${bed.id_tt}|${bed.ruang}`, bed);
  });

  // Klasifikasikan dulu: mana yang akan update, mana yang create
  const plan = localBeds.map((bed) => {
    const key = `${sirsService.transformBedData(bed).id_tt}|${bed.namaruang}`;
    const existing = sirsMap.get(key);
    return { bed, existing, action: existing ? 'update' : 'create' };
  });
  const toCreate = plan.filter((p) => p.action === 'create');
  const toUpdate = plan.filter((p) => p.action === 'update');

  log(`Rencana: ${toUpdate.length} update, ${toCreate.length} baru dari ${localBeds.length} bed lokal`);

  if (DRY_RUN) {
    console.log(`\n${C.yellow}--- DRY-RUN: rencana fase SIRS ---${C.nc}`);
    toUpdate.slice(0, 10).forEach((p) =>
      console.log(`  UPDATE  ${p.bed.koderuang} / ${p.bed.namaruang}`));
    if (toUpdate.length > 10) console.log(`  ... dan ${toUpdate.length - 10} update lain`);
    toCreate.slice(0, 10).forEach((p) =>
      console.log(`  CREATE  ${p.bed.koderuang} / ${p.bed.namaruang}`));
    if (toCreate.length > 10) console.log(`  ... dan ${toCreate.length - 10} create lain`);
    console.log(`  Jeda antar batch: ${DELAY}ms`);
    return;
  }

  log(`Menyinkronkan ${plan.length} bed ke SIRS...`);
  const res = await sirsService.processBatch(
    plan,
    async (p) => {
      if (p.existing) {
        await sirsService.updateBed(p.bed, p.existing);
      } else {
        await sirsService.createBed(p.bed);
      }
      await sleep(DELAY);
    },
    3
  );

  summary.sirs.created = toCreate.length;
  summary.sirs.updated = toUpdate.length;
  summary.sirs.failed = res.failed;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  let exitCode = 0;

  try {
    log('Menghubungkan ke Oracle...');
    await db.initialize();
    log(`${C.green}Database tersambung.${C.nc}`);

    log('Mengambil data bed dari Oracle (SIMRS)...');
    const localBeds = await bedService.getLocalBeds();
    const localTotal = bedService.getTotalCapacity(localBeds);
    log(`${C.green}Data lokal: ${localBeds.length} bed, total kapasitas ${localTotal}${C.nc}`);

    if (localBeds.length === 0) {
      console.log(`${C.red}Data lokal kosong — dibatalkan agar tidak menghapus data remote.${C.nc}`);
      process.exit(1);
    }

    if (TARGET_BPJS) await runBpjs(localBeds, localTotal);
    if (TARGET_SIRS) await runSirs(localBeds);
  } catch (err) {
    console.error(`${C.red}Error fatal: ${err.message}${C.nc}`);
    console.error(err.stack);
    exitCode = 1;
  } finally {
    try { await db.close?.(); } catch (_) { /* abaikan */ }
  }

  // ---------- Ringkasan ----------
  console.log(`\n${C.bold}===== RINGKASAN =====${C.nc}`);

  if (!summary.bpjs.skipped) {
    const b = summary.bpjs;
    if (b.error) {
      console.log(`BPJS : ${C.red}GAGAL${C.nc} — ${b.error}`);
      exitCode = 1;
    } else if (DRY_RUN) {
      console.log(`BPJS : ${C.yellow}DRY-RUN${C.nc} (remote ${b.read} bed)`);
    } else {
      const parts = [];
      if (b.deleted) parts.push(`dihapus ${b.deleted}`);
      if (b.created) parts.push(`dibuat ${b.created}`);
      if (b.updated) parts.push(`diupdate ${b.updated}`);
      if (b.failed) parts.push(`gagal ${b.failed}`);
      console.log(`BPJS : ${b.failed ? C.yellow : C.green}${parts.join(', ') || 'tidak ada perubahan'}${C.nc}`);
      if (b.failed) exitCode = 1;
    }
  }

  if (!summary.sirs.skipped) {
    const s = summary.sirs;
    if (s.error) {
      console.log(`SIRS : ${C.red}GAGAL${C.nc} — ${s.error}`);
      exitCode = 1;
    } else if (DRY_RUN) {
      console.log(`SIRS : ${C.yellow}DRY-RUN${C.nc} (remote ${s.read} bed)`);
    } else {
      console.log(`SIRS : ${s.failed ? C.yellow : C.green}update ${s.updated}, create ${s.created}, gagal ${s.failed}${C.nc}`);
      if (s.failed) exitCode = 1;
    }
  }

  process.exit(exitCode);
}

main();
