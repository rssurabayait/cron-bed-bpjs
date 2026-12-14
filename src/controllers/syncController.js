const bedService = require('../services/bedService');
const bpjsService = require('../services/bpjsService');
const sirsService = require('../services/sirsService');
const logger = require('../utils/logger');
const notifier = require('../utils/notifier');


// ---------------------------------------------------------------------------
// GUARD: pengaman sebelum tindakan DESTRUKTIF (hapus massal di BPJS).
// Full reset hanya boleh jalan bila data benar-benar valid & terpercaya.
// Tanpa ini, satu baris data rusak (NaN) atau respons BPJS yang aneh bisa
// menghapus seluruh data bed.
// ---------------------------------------------------------------------------
const assertSafeToReset = (localBeds, localTotal, remoteBeds, remoteTotal) => {
  const problems = [];

  if (!Array.isArray(localBeds) || localBeds.length === 0) {
    problems.push('data bed lokal kosong');
  }
  if (!Number.isFinite(localTotal)) {
    problems.push(`total kapasitas lokal tidak valid (${localTotal})`);
  }
  if (!Number.isFinite(remoteTotal)) {
    problems.push(`total kapasitas BPJS tidak valid (${remoteTotal})`);
  }
  if (localTotal > 0 && (!Array.isArray(remoteBeds) || remoteBeds.length === 0)) {
    problems.push('BPJS melaporkan 0 bed padahal RS memiliki data');
  }
  if (localTotal <= 0) {
    problems.push('total kapasitas lokal 0 atau negatif');
  }

  if (problems.length) {
    throw new Error(`GUARD menolak full reset: ${problems.join('; ')}. ` +
      'Sinkronisasi dibatalkan agar data BPJS tidak rusak. Periksa query Oracle dan respons BPJS.');
  }
};

const runSync = async (req, res) => {
  const source = req ? 'MANUAL-API' : 'CRON-SCHEDULER';
  const startTime = Date.now();
  let logSummary = '';

  logger.info(`--- START SYNC [${source}] ---`);

  try {
    logger.info('Fetching local beds from database...');
    const localBeds = await bedService.getLocalBeds();
    const localTotal = bedService.getTotalCapacity(localBeds);
    logger.info(`Local beds fetched: ${localBeds.length} records, total capacity: ${localTotal}`);

    try { // BPJS phase: gagal = catat, lanjut ke SIRS
    logger.info('Fetching remote beds from BPJS API...');
    const remoteBeds = await bpjsService.readBeds();
    const remoteTotal = remoteBeds.reduce((acc, curr) => acc + parseInt(curr.kapasitas || 0), 0);
    logger.info(`Remote beds fetched: ${remoteBeds.length} records, total capacity: ${remoteTotal}`);

    logger.info(`Comparison -> Local: ${localTotal} | BPJS: ${remoteTotal}`);

    const hasStructureMismatch = localBeds.length !== remoteBeds.length ||
      localBeds.some(l => !remoteBeds.some(r => r.koderuang === l.koderuang && r.kodekelas === l.kodekelas));

    if (localTotal !== remoteTotal || hasStructureMismatch) {
      // Wajib lolos pengaman sebelum menghapus data massal
      assertSafeToReset(localBeds, localTotal, remoteBeds, remoteTotal);
      logSummary = `⚠️ *Mismatch Detected* (RS: ${localTotal} vs BPJS: ${remoteTotal}${hasStructureMismatch ? ', kelas/ruang berbeda' : ''}). Performing Full Reset.`;
      logger.warn('Capacity or Structure Mismatch! Deleting all remote beds...');

      await bpjsService.deleteAllBeds();

      logger.info(`Creating ${localBeds.length} beds in parallel...`);
      const createResults = await bpjsService.processBatch(
        localBeds,
        (bed) => bpjsService.createBed(bed),
        5 // 5 concurrent requests (safer against WAF/ECONNRESET)
      );

      logSummary += `\n✅ Created: ${createResults.success}\n❌ Failed: ${createResults.failed}`;
      logger.info(logSummary.replace(/\*/g, ''));
    } else {
      logSummary = `✅ *Capacity Match* (${localTotal}). Performing Update.`;
      logger.info(`Updating ${localBeds.length} beds in parallel...`);

      const updateResults = await bpjsService.processBatch(
        localBeds,
        (bed) => bpjsService.updateBed(bed),
        10 // 10 concurrent requests
      );

      logSummary += `\n✅ Updated: ${updateResults.success}\n❌ Failed: ${updateResults.failed}`;
      logger.info(logSummary.replace(/\*/g, ''));
    }
    } catch (bpjsError) {
      const bpjsMsg = `🔥 *BPJS SYNC FAILED*\nError: ${bpjsError.message}`;
      logger.error(bpjsMsg);
      logger.error(bpjsError.stack);
      logSummary += bpjsMsg;
    }

    // Sync to SIRS (SIRANAP) for non-COVID beds
    logger.info('Starting SIRS (SIRANAP) sync...');
    try {
      const remoteSirsBeds = await sirsService.getRemoteBeds();
      logger.info(`Remote SIRS beds: ${remoteSirsBeds.length} records`);
      
      const sirsBedsMap = new Map();
      remoteSirsBeds.forEach(bed => {
        if (bed.ruang) {
          sirsBedsMap.set(`${bed.id_tt}|${String(bed.ruang).trim().toUpperCase()}`, bed);
        }
      });
      
      logger.info(`Syncing ${localBeds.length} beds to SIRS...`);
      const sirsResults = await sirsService.processBatch(
        localBeds,
        async (bed) => {
          // ponytail: 1 nama ruang bisa punya beberapa kelas -> cocokkan id_tt + ruang
          const key = `${sirsService.transformBedData(bed).id_tt}|${String(bed.namaruang).trim().toUpperCase()}`;
          const existingSirsBed = sirsBedsMap.get(key);
          if (existingSirsBed) {
            await sirsService.updateBed(bed, existingSirsBed);
          } else {
            await sirsService.createBed(bed);
          }
        },
        5
      );
      
      logSummary += `\n\n📊 SIRS Sync:\n✅ Success: ${sirsResults.success}\n❌ Failed: ${sirsResults.failed}`;
      logger.info(`SIRS sync completed: ${sirsResults.success} success, ${sirsResults.failed} failed`);
    } catch (sirsError) {
      logger.error(`SIRS sync failed: ${sirsError.message}`);
      logSummary += `\n\n⚠️ SIRS Sync: FAILED - ${sirsError.message}`;
    }

    const duration = ((Date.now() - startTime) / 1000).toFixed(2);
    logger.info(`--- SYNC COMPLETED in ${duration}s ---`);

    await notifier.sendTelegram(`${logSummary}\n⏱ Duration: ${duration}s`);

    if (res) res.json({ status: 'success', summary: logSummary, duration: `${duration}s` });

  } catch (error) {
    const errorMsg = `🔥 *SYNC FAILED*\nError: ${error.message}`;
    logger.error(errorMsg);
    logger.error(error.stack);

    await notifier.sendTelegram(errorMsg);

    if (res) res.status(500).json({ status: 'error', message: error.message });
  }
};

module.exports = { runSync };