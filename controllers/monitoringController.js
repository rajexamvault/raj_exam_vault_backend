const { Op, fn, col, literal } = require('sequelize');
const sequelize = require('../config/dbConfig');
const logger = require('../utils/logger');
const systemInfoService = require('../services/systemInfoService');

let ApiLog = null;
let UserSession = null;

function getModels() {
  if (!ApiLog) {
    try { ApiLog = require('../models/ApiLog'); } catch (_) {}
  }
  if (!UserSession) {
    try { UserSession = require('../models/UserSession'); } catch (_) {}
  }
  return { ApiLog, UserSession };
}

// ─────────────────────────────────────────────────────────────────────────────
// OVERVIEW DASHBOARD STATS
// ─────────────────────────────────────────────────────────────────────────────
exports.getDashboardStats = async (req, res) => {
  try {
    const { ApiLog: LogModel, UserSession: SessionModel } = getModels();

    const now = new Date();
    const last24h = new Date(now - 24 * 60 * 60 * 1000);
    const last7d = new Date(now - 7 * 24 * 60 * 60 * 1000);

    const [
      totalRequests,
      requestsLast24h,
      errorRequests24h,
      avgResponseTime,
      activeSessions,
      totalSessions7d,
      totalUniqueUsers
    ] = await Promise.all([
      LogModel ? LogModel.count() : Promise.resolve(0),
      LogModel ? LogModel.count({ where: { createdAt: { [Op.gte]: last24h } } }) : Promise.resolve(0),
      LogModel ? LogModel.count({ where: { createdAt: { [Op.gte]: last24h }, statusCode: { [Op.gte]: 400 } } }) : Promise.resolve(0),
      LogModel ? LogModel.findOne({ attributes: [[fn('AVG', col('responseTimeMs')), 'avg']], where: { createdAt: { [Op.gte]: last24h } }, raw: true }) : Promise.resolve(null),
      SessionModel ? SessionModel.count({ where: { status: 'active' } }) : Promise.resolve(0),
      SessionModel ? SessionModel.count({ where: { createdAt: { [Op.gte]: last7d } } }) : Promise.resolve(0),
      SessionModel ? SessionModel.count({ where: { createdAt: { [Op.gte]: last7d } }, distinct: true, col: 'userId' }) : Promise.resolve(0)
    ]);

    const serverInfo = await systemInfoService.getServerInfo();

    res.json({
      status: 'success',
      data: {
        requests: {
          total: totalRequests,
          last24h: requestsLast24h,
          errors24h: errorRequests24h,
          errorRate24h: requestsLast24h > 0 ? parseFloat(((errorRequests24h / requestsLast24h) * 100).toFixed(1)) : 0,
          avgResponseMs: avgResponseTime?.avg ? parseFloat(parseFloat(avgResponseTime.avg).toFixed(2)) : 0
        },
        sessions: {
          active: activeSessions,
          total7d: totalSessions7d,
          uniqueUsers7d: totalUniqueUsers
        },
        system: {
          cpuPercent: serverInfo.cpu.usagePercent,
          memoryPercent: serverInfo.memory.usedPercent,
          uptime: serverInfo.server.uptime,
          processUptime: serverInfo.server.processUptime
        }
      }
    });
  } catch (err) {
    logger.error('getDashboardStats error', { error: err.message, stack: err.stack });
    res.status(500).json({ status: 'error', message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// SERVER & OS INFO
// ─────────────────────────────────────────────────────────────────────────────
exports.getServerInfo = async (req, res) => {
  try {
    const info = await systemInfoService.getServerInfo();
    res.json({ status: 'success', data: info });
  } catch (err) {
    logger.error('getServerInfo error', { error: err.message });
    res.status(500).json({ status: 'error', message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// DATABASE INFO
// ─────────────────────────────────────────────────────────────────────────────
exports.getDatabaseInfo = async (req, res) => {
  try {
    const info = await systemInfoService.getDatabaseInfo();
    res.json({ status: 'success', data: info });
  } catch (err) {
    logger.error('getDatabaseInfo error', { error: err.message });
    res.status(500).json({ status: 'error', message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// API LOGS — Paginated, Filtered
// ─────────────────────────────────────────────────────────────────────────────
exports.getApiLogs = async (req, res) => {
  try {
    const { ApiLog: LogModel } = getModels();
    if (!LogModel) return res.json({ status: 'success', data: [], pagination: {} });

    const {
      page = 1,
      limit = 50,
      method,
      statusCode,
      userId,
      route,
      minResponseTime,
      search,
      startDate,
      endDate,
      sortBy = 'createdAt',
      sortDir = 'DESC'
    } = req.query;

    const where = {};
    if (method) where.method = method.toUpperCase();
    if (statusCode) where.statusCode = parseInt(statusCode);
    if (userId) where.userId = parseInt(userId);
    if (route) where.route = { [Op.like]: `%${route}%` };
    if (minResponseTime) where.responseTimeMs = { [Op.gte]: parseFloat(minResponseTime) };
    if (search) where.url = { [Op.like]: `%${search}%` };
    if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) where.createdAt[Op.gte] = new Date(startDate);
      if (endDate) where.createdAt[Op.lte] = new Date(endDate);
    }

    const offset = (parseInt(page) - 1) * parseInt(limit);
    const validSortFields = ['createdAt', 'responseTimeMs', 'statusCode', 'method'];
    const orderField = validSortFields.includes(sortBy) ? sortBy : 'createdAt';
    const orderDir = sortDir === 'ASC' ? 'ASC' : 'DESC';

    const { count, rows } = await LogModel.findAndCountAll({
      where,
      order: [[orderField, orderDir]],
      limit: parseInt(limit),
      offset
    });

    res.json({
      status: 'success',
      data: rows,
      pagination: {
        currentPage: parseInt(page),
        totalPages: Math.ceil(count / parseInt(limit)),
        totalItems: count,
        itemsPerPage: parseInt(limit)
      }
    });
  } catch (err) {
    logger.error('getApiLogs error', { error: err.message });
    res.status(500).json({ status: 'error', message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────
// API ANALYTICS — Most used, Least used, Slowest, Error-prone, Delay Distribution
// ─────────────────────────────────────────────────────────────────────────────
exports.getApiAnalytics = async (req, res) => {
  try {
    const { ApiLog: LogModel } = getModels();
    if (!LogModel) return res.json({ status: 'success', data: {} });

    const { period = '24h' } = req.query;
    const sinceMap = { '1h': 1, '24h': 24, '7d': 168, '30d': 720 };
    const hours = sinceMap[period] || 24;
    const since = new Date(Date.now() - hours * 60 * 60 * 1000);

    const baseWhere = { createdAt: { [Op.gte]: since } };

    const [
      mostUsedRoutes,
      leastUsedRoutes,
      slowestRoutes,
      errorRoutes,
      methodBreakdown,
      statusBreakdown,
      requestsOverTime,
      latencyAggregates
    ] = await Promise.all([
      // Most hit routes
      LogModel.findAll({
        where: { ...baseWhere, route: { [Op.not]: null } },
        attributes: [
          'route',
          'method',
          [fn('COUNT', col('id')), 'count'],
          [fn('AVG', col('responseTimeMs')), 'avgResponseMs'],
          [fn('MIN', col('responseTimeMs')), 'minResponseMs'],
          [fn('MAX', col('responseTimeMs')), 'maxResponseMs']
        ],
        group: ['route', 'method'],
        order: [[literal('count'), 'DESC']],
        limit: 20,
        raw: true
      }),
      // Genuine least hit routes
      LogModel.findAll({
        where: { ...baseWhere, route: { [Op.not]: null } },
        attributes: [
          'route',
          'method',
          [fn('COUNT', col('id')), 'count'],
          [fn('AVG', col('responseTimeMs')), 'avgResponseMs']
        ],
        group: ['route', 'method'],
        order: [[literal('count'), 'ASC']],
        limit: 15,
        raw: true
      }),
      // Slowest routes (avg response time with at least 2 hits)
      LogModel.findAll({
        where: { ...baseWhere, route: { [Op.not]: null } },
        attributes: [
          'route',
          'method',
          [fn('AVG', col('responseTimeMs')), 'avgResponseMs'],
          [fn('COUNT', col('id')), 'count'],
          [fn('MAX', col('responseTimeMs')), 'maxResponseMs']
        ],
        group: ['route', 'method'],
        having: literal('COUNT(id) >= 2'),
        order: [[literal('avgResponseMs'), 'DESC']],
        limit: 15,
        raw: true
      }),
      // Routes with most errors (4xx / 5xx)
      LogModel.findAll({
        where: { ...baseWhere, statusCode: { [Op.gte]: 400 }, route: { [Op.not]: null } },
        attributes: ['route', 'method', [fn('COUNT', col('id')), 'errorCount']],
        group: ['route', 'method'],
        order: [[literal('errorCount'), 'DESC']],
        limit: 15,
        raw: true
      }),
      // HTTP method breakdown
      LogModel.findAll({
        where: baseWhere,
        attributes: ['method', [fn('COUNT', col('id')), 'count']],
        group: ['method'],
        raw: true
      }),
      // Status code breakdown
      LogModel.findAll({
        where: baseWhere,
        attributes: ['statusCode', [fn('COUNT', col('id')), 'count']],
        group: ['statusCode'],
        order: [[literal('count'), 'DESC']],
        raw: true
      }),
      // Requests over time
      period === '7d' || period === '30d'
        ? LogModel.findAll({
            where: baseWhere,
            attributes: [[fn('DATE', col('createdAt')), 'date'], [fn('COUNT', col('id')), 'count']],
            group: [fn('DATE', col('createdAt'))],
            order: [[literal('date'), 'ASC']],
            raw: true
          })
        : LogModel.findAll({
            where: baseWhere,
            attributes: [[fn('HOUR', col('createdAt')), 'hour'], [fn('COUNT', col('id')), 'count']],
            group: [fn('HOUR', col('createdAt'))],
            order: [[literal('hour'), 'ASC']],
            raw: true
          }),
      // Latency Delay Buckets & Aggregates
      LogModel.findOne({
        where: baseWhere,
        attributes: [
          [fn('COUNT', col('id')), 'totalRequests'],
          [fn('AVG', col('responseTimeMs')), 'avgDelay'],
          [fn('MIN', col('responseTimeMs')), 'minDelay'],
          [fn('MAX', col('responseTimeMs')), 'maxDelay'],
          [literal("SUM(CASE WHEN responseTimeMs < 50 THEN 1 ELSE 0 END)"), 'ultraFastCount'],
          [literal("SUM(CASE WHEN responseTimeMs >= 50 AND responseTimeMs < 200 THEN 1 ELSE 0 END)"), 'fastCount'],
          [literal("SUM(CASE WHEN responseTimeMs >= 200 AND responseTimeMs < 500 THEN 1 ELSE 0 END)"), 'moderateCount'],
          [literal("SUM(CASE WHEN responseTimeMs >= 500 THEN 1 ELSE 0 END)"), 'slowCount']
        ],
        raw: true
      })
    ]);

    const totalReq = parseInt(latencyAggregates?.totalRequests || 0);
    const ultraFast = parseInt(latencyAggregates?.ultraFastCount || 0);
    const fast = parseInt(latencyAggregates?.fastCount || 0);
    const moderate = parseInt(latencyAggregates?.moderateCount || 0);
    const slow = parseInt(latencyAggregates?.slowCount || 0);

    const latencyDistribution = {
      total: totalReq,
      avgDelayMs: parseFloat(parseFloat(latencyAggregates?.avgDelay || 0).toFixed(2)),
      minDelayMs: parseFloat(parseFloat(latencyAggregates?.minDelay || 0).toFixed(2)),
      maxDelayMs: parseFloat(parseFloat(latencyAggregates?.maxDelay || 0).toFixed(2)),
      buckets: [
        { label: 'Ultra Fast (<50ms)', count: ultraFast, pct: totalReq > 0 ? parseFloat(((ultraFast / totalReq) * 100).toFixed(1)) : 0, color: 'emerald' },
        { label: 'Optimal (50-200ms)', count: fast, pct: totalReq > 0 ? parseFloat(((fast / totalReq) * 100).toFixed(1)) : 0, color: 'blue' },
        { label: 'Moderate (200-500ms)', count: moderate, pct: totalReq > 0 ? parseFloat(((moderate / totalReq) * 100).toFixed(1)) : 0, color: 'amber' },
        { label: 'Slow (>500ms)', count: slow, pct: totalReq > 0 ? parseFloat(((slow / totalReq) * 100).toFixed(1)) : 0, color: 'rose' }
      ]
    };

    res.json({
      status: 'success',
      data: {
        period,
        mostUsedRoutes: mostUsedRoutes.map(r => ({
          ...r,
          count: parseInt(r.count),
          avgResponseMs: parseFloat(parseFloat(r.avgResponseMs || 0).toFixed(2)),
          minResponseMs: parseFloat(parseFloat(r.minResponseMs || 0).toFixed(2)),
          maxResponseMs: parseFloat(parseFloat(r.maxResponseMs || 0).toFixed(2))
        })),
        leastUsedRoutes: leastUsedRoutes.map(r => ({
          ...r,
          count: parseInt(r.count),
          avgResponseMs: parseFloat(parseFloat(r.avgResponseMs || 0).toFixed(2))
        })),
        slowestRoutes: slowestRoutes.map(r => ({
          ...r,
          avgResponseMs: parseFloat(parseFloat(r.avgResponseMs || 0).toFixed(2)),
          maxResponseMs: parseFloat(parseFloat(r.maxResponseMs || 0).toFixed(2)),
          count: parseInt(r.count)
        })),
        errorRoutes: errorRoutes.map(r => ({ ...r, errorCount: parseInt(r.errorCount) })),
        methodBreakdown: methodBreakdown.map(r => ({ ...r, count: parseInt(r.count) })),
        statusBreakdown: statusBreakdown.map(r => ({ ...r, count: parseInt(r.count) })),
        requestsOverTime,
        latencyDistribution
      }
    });
  } catch (err) {
    logger.error('getApiAnalytics error', { error: err.message });
    res.status(500).json({ status: 'error', message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// USER SESSIONS — Login history & stay time
// ─────────────────────────────────────────────────────────────────────────────
exports.getUserSessions = async (req, res) => {
  try {
    const { UserSession: SessionModel } = getModels();
    if (!SessionModel) return res.json({ status: 'success', data: [], pagination: {} });

    const {
      page = 1,
      limit = 50,
      userId,
      status,
      search,
      startDate,
      endDate
    } = req.query;

    const where = {};
    if (userId) where.userId = parseInt(userId);
    if (status) where.status = status;
    if (search) {
      where[Op.or] = [
        { userName: { [Op.like]: `%${search}%` } },
        { userEmail: { [Op.like]: `%${search}%` } }
      ];
    }
    if (startDate || endDate) {
      where.loginAt = {};
      if (startDate) where.loginAt[Op.gte] = new Date(startDate);
      if (endDate) where.loginAt[Op.lte] = new Date(endDate);
    }

    const offset = (parseInt(page) - 1) * parseInt(limit);

    const { count, rows } = await SessionModel.findAndCountAll({
      where,
      order: [['loginAt', 'DESC']],
      limit: parseInt(limit),
      offset
    });

    const now = Date.now();
    const enrichedRows = rows.map(s => {
      const plain = s.toJSON();
      const loginTime = new Date(plain.loginAt).getTime();
      const lastActive = plain.lastActivityAt ? new Date(plain.lastActivityAt).getTime() : loginTime;
      const secondsSinceActive = Math.round((now - lastActive) / 1000);

      // Real-time live stay calculation
      let currentDuration = plain.durationSeconds || Math.round((lastActive - loginTime) / 1000);
      if (plain.status === 'active') {
        currentDuration = Math.max(0, Math.round((now - loginTime) / 1000));
      }

      return {
        ...plain,
        durationSeconds: currentDuration,
        isOnline: plain.status === 'active' && secondsSinceActive < 90,
        secondsSinceActive
      };
    });

    res.json({
      status: 'success',
      data: enrichedRows,
      pagination: {
        currentPage: parseInt(page),
        totalPages: Math.ceil(count / parseInt(limit)),
        totalItems: count,
        itemsPerPage: parseInt(limit)
      }
    });
  } catch (err) {
    logger.error('getUserSessions error', { error: err.message });
    res.status(500).json({ status: 'error', message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// CLIENT SESSION HEARTBEAT & STAY TIME RECORDER
// ─────────────────────────────────────────────────────────────────────────────
exports.recordHeartbeat = async (req, res) => {
  try {
    const { UserSession: SessionModel } = getModels();
    if (!SessionModel) return res.status(500).json({ status: 'error', message: 'UserSession model unavailable' });

    const { sessionId, currentPath, event } = req.body || {};
    if (!sessionId) {
      return res.status(400).json({ status: 'error', message: 'sessionId is required' });
    }

    const session = await SessionModel.findOne({ where: { sessionId } });
    if (!session) {
      return res.status(404).json({ status: 'error', message: 'Session not found' });
    }

    const now = new Date();
    const loginTime = new Date(session.loginAt).getTime();
    const durationSeconds = Math.max(0, Math.round((now.getTime() - loginTime) / 1000));

    const updates = {
      lastActivityAt: now,
      durationSeconds,
      currentPage: currentPath || session.currentPage
    };

    if (event === 'leave') {
      updates.status = 'idle';
    } else if (session.status === 'idle') {
      updates.status = 'active';
    }

    await session.update(updates);

    res.json({
      status: 'success',
      data: {
        sessionId,
        durationSeconds,
        status: updates.status || session.status,
        currentPage: updates.currentPage
      }
    });
  } catch (err) {
    logger.warn('recordHeartbeat failed', { error: err.message });
    res.status(500).json({ status: 'error', message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// CLOSE USER SESSION (LOGOUT / UNLOAD)
// ─────────────────────────────────────────────────────────────────────────────
exports.closeUserSession = async (req, res) => {
  try {
    const { UserSession: SessionModel } = getModels();
    if (!SessionModel) return res.status(500).json({ status: 'error', message: 'UserSession model unavailable' });

    const { sessionId } = req.body || {};
    if (!sessionId) return res.status(400).json({ status: 'error', message: 'sessionId required' });

    const session = await SessionModel.findOne({ where: { sessionId } });
    if (session) {
      const now = new Date();
      const durationSeconds = Math.max(0, Math.round((now.getTime() - new Date(session.loginAt).getTime()) / 1000));
      await session.update({
        logoutAt: now,
        lastActivityAt: now,
        durationSeconds,
        status: 'logged_out'
      });
    }

    res.json({ status: 'success', message: 'Session closed successfully' });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// USER ACTIVITY — Per-user API hits and session stats
// ─────────────────────────────────────────────────────────────────────────────
exports.getUserActivity = async (req, res) => {
  try {
    const { ApiLog: LogModel, UserSession: SessionModel } = getModels();
    if (!LogModel) return res.json({ status: 'success', data: [] });

    const { period = '7d' } = req.query;
    const sinceMap = { '24h': 24, '7d': 168, '30d': 720 };
    const hours = sinceMap[period] || 168;
    const since = new Date(Date.now() - hours * 60 * 60 * 1000);

    const [userApiStats, userSessionStats] = await Promise.all([
      LogModel.findAll({
        where: { createdAt: { [Op.gte]: since }, userId: { [Op.not]: null } },
        attributes: [
          'userId', 'userName', 'userRole',
          [fn('COUNT', col('id')), 'totalRequests'],
          [fn('AVG', col('responseTimeMs')), 'avgResponseMs'],
          [fn('MAX', col('createdAt')), 'lastActivity']
        ],
        group: ['userId', 'userName', 'userRole'],
        order: [[literal('totalRequests'), 'DESC']],
        limit: 50,
        raw: true
      }),
      SessionModel ? SessionModel.findAll({
        where: { loginAt: { [Op.gte]: since }, userId: { [Op.not]: null } },
        attributes: [
          'userId',
          [fn('COUNT', col('id')), 'sessionCount'],
          [fn('SUM', col('durationSeconds')), 'totalDurationSeconds'],
          [fn('AVG', col('durationSeconds')), 'avgDurationSeconds']
        ],
        group: ['userId'],
        raw: true
      }) : Promise.resolve([])
    ]);

    // Merge session data into user stats
    const sessionMap = {};
    userSessionStats.forEach(s => { sessionMap[s.userId] = s; });

    const merged = userApiStats.map(u => ({
      userId: u.userId,
      userName: u.userName,
      userRole: u.userRole,
      totalRequests: parseInt(u.totalRequests),
      avgResponseMs: parseFloat(parseFloat(u.avgResponseMs || 0).toFixed(2)),
      lastActivity: u.lastActivity,
      sessionCount: parseInt(sessionMap[u.userId]?.sessionCount || 0),
      totalTimeSpentSeconds: parseInt(sessionMap[u.userId]?.totalDurationSeconds || 0),
      avgSessionSeconds: parseInt(sessionMap[u.userId]?.avgDurationSeconds || 0)
    }));

    res.json({ status: 'success', data: merged, period });
  } catch (err) {
    logger.error('getUserActivity error', { error: err.message });
    res.status(500).json({ status: 'error', message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// LOG FILES — List and Read
// ─────────────────────────────────────────────────────────────────────────────
exports.getLogFiles = async (req, res) => {
  try {
    const files = systemInfoService.getLogFiles();
    res.json({ status: 'success', data: files });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
};

exports.readLogFile = async (req, res) => {
  try {
    const { filename } = req.params;
    const lines = parseInt(req.query.lines) || 200;
    const data = systemInfoService.readLogFileTail(filename, lines);
    res.json({ status: 'success', data, filename, lines });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// SLOW API THRESHOLD — configurable
// ─────────────────────────────────────────────────────────────────────────────
exports.getSlowApis = async (req, res) => {
  try {
    const { ApiLog: LogModel } = getModels();
    if (!LogModel) return res.json({ status: 'success', data: [] });

    const thresholdMs = parseFloat(req.query.threshold || '500');
    const period = req.query.period || '24h';
    const sinceMap = { '1h': 1, '24h': 24, '7d': 168, '30d': 720 };
    const hours = sinceMap[period] || 24;
    const since = new Date(Date.now() - hours * 60 * 60 * 1000);

    const rows = await LogModel.findAll({
      where: {
        createdAt: { [Op.gte]: since },
        responseTimeMs: { [Op.gte]: thresholdMs }
      },
      order: [['responseTimeMs', 'DESC']],
      limit: 100
    });

    res.json({ status: 'success', data: rows, threshold: thresholdMs, period });
  } catch (err) {
    logger.error('getSlowApis error', { error: err.message });
    res.status(500).json({ status: 'error', message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// REAL-TIME METRICS SNAPSHOT
// ─────────────────────────────────────────────────────────────────────────────
exports.getRealtimeMetrics = async (req, res) => {
  try {
    const serverInfo = await systemInfoService.getServerInfo();
    const { ApiLog: LogModel, UserSession: SessionModel } = getModels();

    const last5min = new Date(Date.now() - 5 * 60 * 1000);
    const [reqs5m, errors5m, activeSessions] = await Promise.all([
      LogModel ? LogModel.count({ where: { createdAt: { [Op.gte]: last5min } } }) : Promise.resolve(0),
      LogModel ? LogModel.count({ where: { createdAt: { [Op.gte]: last5min }, statusCode: { [Op.gte]: 400 } } }) : Promise.resolve(0),
      SessionModel ? SessionModel.count({ where: { status: 'active' } }) : Promise.resolve(0)
    ]);

    res.json({
      status: 'success',
      data: {
        timestamp: new Date().toISOString(),
        cpu: serverInfo.cpu,
        memory: serverInfo.memory,
        disk: serverInfo.disk,
        process: serverInfo.process,
        requests5m: reqs5m,
        errors5m: errors5m,
        activeSessions
      }
    });
  } catch (err) {
    logger.error('getRealtimeMetrics error', { error: err.message });
    res.status(500).json({ status: 'error', message: err.message });
  }
};
