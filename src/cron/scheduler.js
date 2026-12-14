const cron = require('node-cron');
const config = require('../config');
const syncController = require('../controllers/syncController');
const logger = require('../utils/logger');

const initScheduledJobs = () => {
  const scheduleTime = config.cron.schedule;
  const timezone = config.cron.timezone;

  if (!cron.validate(scheduleTime)) {
    logger.error(`CRON Expression Invalid: ${scheduleTime}`);
    return;
  }

  logger.info(`Scheduler initialized. Pattern: [${scheduleTime}] Timezone: [${timezone}]`);

  cron.schedule(scheduleTime, async () => {
    // Tanpa try/catch, error dari runSync hanya tercatat oleh node-cron
    // dan tidak pernah terlihat di log aplikasi / notifikasi.
    try {
      logger.info('⏰ Triggering Scheduled Bed Sync...');
      await syncController.runSync();
    } catch (err) {
      logger.error(`Scheduled sync gagal: ${err.message}`);
      logger.error(err.stack || '');
      try {
        const notifier = require('../utils/notifier');
        await notifier.sendTelegram('Scheduled sync gagal: ' + err.message);
      } catch (notifyErr) {
        logger.error(`Gagal mengirim notifikasi: ${notifyErr.message}`);
      }
    }
  }, {
    scheduled: true,
    timezone: timezone
  });
};

module.exports = { initScheduledJobs };