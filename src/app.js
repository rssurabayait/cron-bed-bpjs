const express = require('express');
const morgan = require('morgan');
const db = require('./db/oracle');
const config = require('./config');
const apiRoutes = require('./routes/api');
const logger = require('./utils/logger');
const { initScheduledJobs } = require('./cron/scheduler');

const app = express();

// ---------------------------------------------------------------------------
// Handler global: pastikan tidak ada error yang hilang tanpa jejak.
// ---------------------------------------------------------------------------
process.on('unhandledRejection', (reason) => {
  logger.error(`UNHANDLED REJECTION: ${reason && reason.stack ? reason.stack : reason}`);
});

process.on('uncaughtException', (err) => {
  logger.error(`UNCAUGHT EXCEPTION: ${err.stack || err.message}`);
  // Beri kesempatan log ter-flush, lalu keluar agar PM2 restart bersih.
  setTimeout(() => process.exit(1), 1000);
});

app.use(morgan('combined', { stream: { write: message => logger.info(message.trim()) } }));
app.use(express.json());

app.use('/api', apiRoutes);

// Graceful shutdown: tutup pool Oracle agar tidak ada sesi menggantung.
const shutdown = async (signal) => {
  logger.info(`Menerima ${signal}, menutup dengan rapi...`);
  try {
    if (typeof db.closePool === 'function') await db.closePool();
  } catch (err) {
    logger.error(`Error saat menutup pool: ${err.message}`);
  }
  process.exit(0);
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

async function startServer() {
  try {
    await db.initialize();
    logger.info('Database connected successfully.');

    initScheduledJobs();

    app.listen(config.app.port, () => {
      logger.info(`Server Application running on port ${config.app.port}`);
      // console.log(`Server Application running on port ${config.app.port}`);
    });
  } catch (err) {
    logger.error('Failed to start server:', err);
  }
}

startServer();