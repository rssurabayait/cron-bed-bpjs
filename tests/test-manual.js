const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const db = require('../src/db/oracle');
const bedService = require('../src/services/bedService');
const bpjsService = require('../src/services/bpjsService');
const config = require('../src/config');
const logger = require('../src/utils/logger');

async function runTest() {
  logger.info('\n🚀 MEMULAI MANUAL TEST...\n');
  const startTime = Date.now();

  try {
    logger.info('DEBUG: Checking Oracle Config...');
    // ... rest of the code
    logger.info(`DB Helper User: ${config.oracle.user ? 'DEFINED' : 'UNDEFINED'}`);
    logger.info(`DB Helper ConnectString: ${config.oracle.connectString ? 'DEFINED' : 'UNDEFINED'}`);
    if (config.oracle.connectString) {
      logger.info(`DB Helper ConnectString Value (first 10 chars): ${config.oracle.connectString.substring(0, 10)}...`);
    }

    logger.info('1️⃣  Connecting to Oracle Database...');
    await db.initialize();
    logger.info('✅  Database Connected!\n');

    logger.info('2️⃣  Fetching Data from Local Database (Query SQL)...');
    const localBeds = await bedService.getLocalBeds();
    const localTotal = await bedService.getTotalCapacity(localBeds);

    logger.info(`✅  Success! Ditemukan: ${localBeds.length} records.`);
    logger.info(`📊  Total Kapasitas Lokal: ${localTotal}`);

    if (localBeds.length > 0) {
      logger.info('--- Sampel 5 Data Pertama (Lokal) ---');
      logger.info(JSON.stringify(localBeds.slice(0, 5), null, 2));
    }
    logger.info('');

    logger.info('3️⃣  Fetching Data from BPJS API...');
    const remoteBeds = await bpjsService.readBeds();

    const remoteTotal = remoteBeds.reduce((acc, curr) => acc + parseInt(curr.kapasitas || 0), 0);

    logger.info(`✅  Success! Ditemukan: ${remoteBeds.length} records di Cloud BPJS.`);
    logger.info(`📊  Total Kapasitas BPJS: ${remoteTotal}`);

    if (remoteBeds.length > 0) {
      logger.info('--- Sampel 5 Data Pertama (BPJS) ---');
      logger.info(JSON.stringify(remoteBeds.slice(0, 5), null, 2));
    }
    logger.info('');

    logger.info('4️⃣  KESIMPULAN SYNC:');
    if (localTotal === remoteTotal) {
      logger.info('🟢  DATA MATCH (SAMA). System akan melakukan UPDATE.');
    } else {
      logger.info('🔴  DATA MISMATCH (BEDA). System akan melakukan DELETE ALL -> CREATE.');
      logger.info(`    Selisih: ${Math.abs(localTotal - remoteTotal)} bed.`);
    }

  } catch (error) {
    logger.error('\n❌  TEST GAGAL!');
    logger.error(`Pesan Error: ${error.message}`);
  } finally {
    const duration = Date.now() - startTime;
    logger.info(`Total Waktu: ${duration}ms`);
    logger.info('\n🏁 Test Selesai. Tekan Ctrl+C untuk keluar jika tidak close otomatis.');
    process.exit(0);
  }
}

runTest();