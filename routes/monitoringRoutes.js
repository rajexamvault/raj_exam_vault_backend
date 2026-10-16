const express = require('express');
const router = express.Router();
const monitoringController = require('../controllers/monitoringController');
const { protect, requireAdminOrSuperAdmin } = require('../middleware/authMiddleware');

// ── Client Session Heartbeat & Stay Time Tracker (open for active user sessions) ────
router.post('/heartbeat', monitoringController.recordHeartbeat);
router.post('/session/close', monitoringController.closeUserSession);

// All subsequent monitoring dashboard routes require authentication + admin/superadmin level
router.use(protect);
router.use(requireAdminOrSuperAdmin);

// ── Dashboard Overview ────────────────────────────────────────────────────────
router.get('/stats', monitoringController.getDashboardStats);

// ── Real-time Metrics Snapshot ────────────────────────────────────────────────
router.get('/realtime', monitoringController.getRealtimeMetrics);

// ── Server & OS Info ─────────────────────────────────────────────────────────
router.get('/server', monitoringController.getServerInfo);

// ── Database Info ────────────────────────────────────────────────────────────
router.get('/database', monitoringController.getDatabaseInfo);

// ── API Logs (paginated, filtered) ───────────────────────────────────────────
router.get('/api-logs', monitoringController.getApiLogs);

// ── API Analytics (most used, slowest, errors, method breakdown) ─────────────
router.get('/api-analytics', monitoringController.getApiAnalytics);

// ── Slow API Detector ────────────────────────────────────────────────────────
router.get('/slow-apis', monitoringController.getSlowApis);

// ── User Sessions (login time, duration, device) ─────────────────────────────
router.get('/sessions', monitoringController.getUserSessions);

// ── User Activity (who hit which API, time spent) ────────────────────────────
router.get('/user-activity', monitoringController.getUserActivity);

// ── Log Files ────────────────────────────────────────────────────────────────
router.get('/logs', monitoringController.getLogFiles);
router.get('/logs/:filename', monitoringController.readLogFile);

module.exports = router;
