const express = require('express');
const router = express.Router();
const syncController = require('../controllers/syncController');

router.get('/sync', syncController.runSync);
router.post('/sync', syncController.runSync);
router.get('/sync/now', syncController.runSync);
router.post('/sync/now', syncController.runSync);

router.get('/trigger', syncController.runSync);
router.post('/trigger', syncController.runSync);

router.get('/status', (req, res) => {
  res.json({
    status: 'online',
    service: 'BPJS Bed Sync Cron',
    timestamp: new Date(),
    uptime: process.uptime(),
    endpoints: {
      trigger_sync: [
        'GET /api/sync',
        'POST /api/sync',
        'GET /api/sync/now',
        'GET /api/trigger'
      ],
      health_check: 'GET /api/status'
    }
  });
});

module.exports = router;