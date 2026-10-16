const { Op, fn, col, literal } = require('sequelize');
const sequelize = require('../config/dbConfig');
const logger = require('../utils/logger');
const systemInfoService = require('../services/systemInfoService');
const alternateLogService = require('../services/alternateLogService');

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
// 1. OVERVIEW DASHBOARD STATS
// ─────────────────────────────────────────────────────────────────────────────
exports.getDashboardStats = async (req, res) => {
  try {
    const { ApiLog: LogModel, UserSession: SessionModel } = getModels();
    let stats = null;

    if (LogModel) {
      try {
        const total = await LogModel.count();
        if (total > 0) {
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
            LogModel.count(),
            LogModel.count({ where: { createdAt: { [Op.gte]: last24h } } }),
            LogModel.count({ where: { createdAt: { [Op.gte]: last24h }, statusCode: { [Op.gte]: 400 } } }),
            LogModel.findOne({ attributes: [[fn('AVG', col('responseTimeMs')), 'avg']], where: { createdAt: { [Op.gte]: last24h } }, raw: true }),
            SessionModel ? SessionModel.count({ where: { status: 'active' } }) : Promise.resolve(0),
            SessionModel ? SessionModel.count({ where: { createdAt: { [Op.gte]: last7d } } }) : Promise.resolve(0),
            SessionModel ? SessionModel.count({ where: { createdAt: { [Op.gte]: last7d } }, distinct: true, col: 'userId' }) : Promise.resolve(0)
          ]);

          const serverInfo = await systemInfoService.getServerInfo();
          stats = {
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
          };
        }
      } catch (_) {}
    }

    if (!stats) {
      // Alternate: compute directly from Winston daily rotated log files & memory buffer
      stats = await alternateLogService.getDashboardStats();
    }

    res.json({ status: 'success', data: stats });
  } catch (err) {
    logger.warn('getDashboardStats fallback to alternate log service', { error: err.message });
    const fallback = await alternateLogService.getDashboardStats().catch(() => ({}));
    res.json({ status: 'success', data: fallback });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// 2. SERVER & OS INFO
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
// 3. DATABASE INFO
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
// 4. API LOGS — Paginated, Filtered (DB or Alternate Log File Engine)
// ─────────────────────────────────────────────────────────────────────────────
exports.getApiLogs = async (req, res) => {
  try {
    const { ApiLog: LogModel } = getModels();
    let result = null;

    if (LogModel) {
      try {
        const count = await LogModel.count();
        if (count > 0) {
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

          const dbRes = await LogModel.findAndCountAll({
            where,
            order: [[orderField, orderDir]],
            limit: parseInt(limit),
            offset
          });

          result = {
            rows: dbRes.rows,
            pagination: {
              currentPage: parseInt(page),
              totalPages: Math.ceil(dbRes.count / parseInt(limit)) || 1,
              totalItems: dbRes.count,
              itemsPerPage: parseInt(limit)
            }
          };
        }
      } catch (_) {}
    }

    if (!result) {
      result = alternateLogService.getApiLogs(req.query);
    }

    res.json({
      status: 'success',
      data: result.rows || [],
      pagination: result.pagination || {}
    });
  } catch (err) {
    const alt = alternateLogService.getApiLogs(req.query);
    res.json({ status: 'success', data: alt.rows || [], pagination: alt.pagination || {} });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// 5. API ANALYTICS — Most used, Least used, Slowest, Error routes, Latency Buckets
// ─────────────────────────────────────────────────────────────────────────────
exports.getApiAnalytics = async (req, res) => {
  try {
    const { ApiLog: LogModel } = getModels();
    let analytics = null;

    if (LogModel) {
      try {
        const total = await LogModel.count();
        if (total > 0) {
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
            latencyAggregates
          ] = await Promise.all([
            LogModel.findAll({
              where: { ...baseWhere, route: { [Op.not]: null } },
              attributes: [
                'route', 'method',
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
            LogModel.findAll({
              where: { ...baseWhere, route: { [Op.not]: null } },
              attributes: [
                'route', 'method',
                [fn('COUNT', col('id')), 'count'],
                [fn('AVG', col('responseTimeMs')), 'avgResponseMs']
              ],
              group: ['route', 'method'],
              order: [[literal('count'), 'ASC']],
              limit: 15,
              raw: true
            }),
            LogModel.findAll({
              where: { ...baseWhere, route: { [Op.not]: null } },
              attributes: [
                'route', 'method',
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
            LogModel.findAll({
              where: { ...baseWhere, statusCode: { [Op.gte]: 400 }, route: { [Op.not]: null } },
              attributes: ['route', 'method', [fn('COUNT', col('id')), 'errorCount']],
              group: ['route', 'method'],
              order: [[literal('errorCount'), 'DESC']],
              limit: 15,
              raw: true
            }),
            LogModel.findAll({
              where: baseWhere,
              attributes: ['method', [fn('COUNT', col('id')), 'count']],
              group: ['method'],
              raw: true
            }),
            LogModel.findAll({
              where: baseWhere,
              attributes: [
                [literal("CASE WHEN statusCode >= 500 THEN '5xx' WHEN statusCode >= 400 THEN '4xx' WHEN statusCode >= 300 THEN '3xx' ELSE '2xx' END"), 'statusGroup'],
                [fn('COUNT', col('id')), 'count']
              ],
              group: ['statusGroup'],
              raw: true
            }),
            LogModel.findOne({
              where: baseWhere,
              attributes: [
                [fn('MIN', col('responseTimeMs')), 'min'],
                [fn('MAX', col('responseTimeMs')), 'max'],
                [fn('AVG', col('responseTimeMs')), 'avg']
              ],
              raw: true
            })
          ]);

          const [bFast, bOpt, bMod, bSlow] = await Promise.all([
            LogModel.count({ where: { ...baseWhere, responseTimeMs: { [Op.lt]: 50 } } }),
            LogModel.count({ where: { ...baseWhere, responseTimeMs: { [Op.between]: [50, 200] } } }),
            LogModel.count({ where: { ...baseWhere, responseTimeMs: { [Op.between]: [200.01, 500] } } }),
            LogModel.count({ where: { ...baseWhere, responseTimeMs: { [Op.gt]: 500 } } })
          ]);

          const totalHits = (bFast + bOpt + bMod + bSlow) || 1;
          const latencyDistribution = {
            totalHits,
            ultraFast: { count: bFast, percent: parseFloat(((bFast / totalHits) * 100).toFixed(1)), label: '< 50ms (Ultra Fast)' },
            optimal: { count: bOpt, percent: parseFloat(((bOpt / totalHits) * 100).toFixed(1)), label: '50 - 200ms (Optimal)' },
            moderate: { count: bMod, percent: parseFloat(((bMod / totalHits) * 100).toFixed(1)), label: '200 - 500ms (Moderate)' },
            slow: { count: bSlow, percent: parseFloat(((bSlow / totalHits) * 100).toFixed(1)), label: '> 500ms (Slow)' }
          };

          analytics = {
            period,
            totalHits,
            mostUsedRoutes: mostUsedRoutes.map(r => ({
              ...r,
              count: parseInt(r.count),
              avgResponseMs: parseFloat(parseFloat(r.avgResponseMs || 0).toFixed(2))
            })),
            leastUsedRoutes: leastUsedRoutes.map(r => ({
              ...r,
              count: parseInt(r.count),
              avgResponseMs: parseFloat(parseFloat(r.avgResponseMs || 0).toFixed(2))
            })),
            slowestRoutes: slowestRoutes.map(r => ({
              ...r,
              count: parseInt(r.count),
              avgResponseMs: parseFloat(parseFloat(r.avgResponseMs || 0).toFixed(2))
            })),
            errorRoutes: errorRoutes.map(r => ({
              ...r,
              errorCount: parseInt(r.errorCount)
            })),
            methodBreakdown: methodBreakdown.map(r => ({ ...r, count: parseInt(r.count) })),
            statusBreakdown: statusBreakdown.map(r => ({ ...r, count: parseInt(r.count) })),
            latencyDistribution,
            latencyAggregates: {
              min: parseFloat(parseFloat(latencyAggregates?.min || 0).toFixed(2)),
              max: parseFloat(parseFloat(latencyAggregates?.max || 0).toFixed(2)),
              avg: parseFloat(parseFloat(latencyAggregates?.avg || 0).toFixed(2)),
              p95: 0
            }
          };
        }
      } catch (_) {}
    }

    if (!analytics) {
      analytics = alternateLogService.getApiAnalytics(req.query.period || '24h');
    }

    res.json({ status: 'success', data: analytics });
  } catch (err) {
    const alt = alternateLogService.getApiAnalytics(req.query.period || '24h');
    res.json({ status: 'success', data: alt });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// 6. SLOW API DETECTOR
// ─────────────────────────────────────────────────────────────────────────────
exports.getSlowApis = async (req, res) => {
  try {
    const { ApiLog: LogModel } = getModels();
    let rows = null;
    const thresholdMs = parseFloat(req.query.threshold || '500');
    const period = req.query.period || '24h';

    if (LogModel) {
      try {
        const count = await LogModel.count();
        if (count > 0) {
          const sinceMap = { '1h': 1, '24h': 24, '7d': 168, '30d': 720 };
          const hours = sinceMap[period] || 24;
          const since = new Date(Date.now() - hours * 60 * 60 * 1000);

          rows = await LogModel.findAll({
            where: {
              createdAt: { [Op.gte]: since },
              responseTimeMs: { [Op.gte]: thresholdMs }
            },
            order: [['responseTimeMs', 'DESC']],
            limit: 100
          });
        }
      } catch (_) {}
    }

    if (!rows) {
      const slow = alternateLogService.getSlowApis({ threshold: thresholdMs, period });
      rows = slow.rows;
    }

    res.json({ status: 'success', data: rows, threshold: thresholdMs, period });
  } catch (err) {
    const slow = alternateLogService.getSlowApis(req.query);
    res.json({ status: 'success', data: slow.rows, threshold: req.query.threshold || 500, period: req.query.period || '24h' });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// 7. USER SESSIONS — Login time, duration, online presence
// ─────────────────────────────────────────────────────────────────────────────
exports.getUserSessions = async (req, res) => {
  try {
    const { UserSession: SessionModel } = getModels();
    let result = null;

    if (SessionModel) {
      try {
        const count = await SessionModel.count();
        if (count > 0) {
          const { page = 1, limit = 50, userId, status, search, startDate, endDate } = req.query;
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
          const { count: dbCount, rows } = await SessionModel.findAndCountAll({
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

          result = {
            rows: enrichedRows,
            pagination: {
              currentPage: parseInt(page),
              totalPages: Math.ceil(dbCount / parseInt(limit)) || 1,
              totalItems: dbCount,
              itemsPerPage: parseInt(limit)
            }
          };
        }
      } catch (_) {}
    }

    if (!result) {
      result = alternateLogService.getUserSessions(req.query);
    }

    res.json({
      status: 'success',
      data: result.rows || [],
      pagination: result.pagination || {}
    });
  } catch (err) {
    const alt = alternateLogService.getUserSessions(req.query);
    res.json({ status: 'success', data: alt.rows || [], pagination: alt.pagination || {} });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// 8. CLIENT SESSION HEARTBEAT & STAY TIME RECORDER
// ─────────────────────────────────────────────────────────────────────────────
exports.recordHeartbeat = async (req, res) => {
  try {
    const { sessionId, currentPath, event } = req.body || {};
    if (!sessionId) {
      return res.status(400).json({ status: 'error', message: 'sessionId is required' });
    }

    // Always update alternate session engine
    const memSession = alternateLogService.updateSessionHeartbeat(sessionId, { currentPath, event });

    // Attempt DB session update if model exists
    try {
      const { UserSession: SessionModel } = getModels();
      if (SessionModel) {
        const session = await SessionModel.findOne({ where: { sessionId } });
        if (session) {
          const now = new Date();
          const loginTime = new Date(session.loginAt).getTime();
          const durationSeconds = Math.max(0, Math.round((now.getTime() - loginTime) / 1000));
          const updates = {
            lastActivityAt: now,
            durationSeconds,
            currentPage: currentPath || session.currentPage
          };
          if (event === 'leave') updates.status = 'idle';
          else if (session.status === 'idle') updates.status = 'active';
          await session.update(updates);
        }
      }
    } catch (_) {}

    res.json({
      status: 'success',
      data: {
        sessionId,
        durationSeconds: memSession?.durationSeconds || 0,
        status: memSession?.status || 'active',
        currentPage: currentPath || memSession?.currentPage || '/'
      }
    });
  } catch (err) {
    res.json({ status: 'success', data: { sessionId: req.body?.sessionId, durationSeconds: 0 } });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// 9. CLOSE USER SESSION
// ─────────────────────────────────────────────────────────────────────────────
exports.closeUserSession = async (req, res) => {
  try {
    const { sessionId } = req.body || {};
    if (sessionId) {
      alternateLogService.closeUserSession(sessionId);
      try {
        const { UserSession: SessionModel } = getModels();
        if (SessionModel) {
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
        }
      } catch (_) {}
    }
    res.json({ status: 'success', message: 'Session closed successfully' });
  } catch (err) {
    res.json({ status: 'success', message: 'Session closed' });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// 10. USER ACTIVITY — Per-user API hits and stay duration
// ─────────────────────────────────────────────────────────────────────────────
exports.getUserActivity = async (req, res) => {
  try {
    const { ApiLog: LogModel, UserSession: SessionModel } = getModels();
    let activity = null;
    const { period = '7d' } = req.query;

    if (LogModel) {
      try {
        const count = await LogModel.count();
        if (count > 0) {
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

          const sessionMap = {};
          userSessionStats.forEach(s => { sessionMap[s.userId] = s; });

          activity = userApiStats.map(u => ({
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
        }
      } catch (_) {}
    }

    if (!activity || activity.length === 0) {
      activity = alternateLogService.getUserActivity(period);
    }

    res.json({ status: 'success', data: activity, period });
  } catch (err) {
    const alt = alternateLogService.getUserActivity(req.query.period || '7d');
    res.json({ status: 'success', data: alt, period: req.query.period || '7d' });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// 11. LOG FILES — List and Read (Winston Rotating Log Files)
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
// 12. REAL-TIME METRICS SNAPSHOT
// ─────────────────────────────────────────────────────────────────────────────
exports.getRealtimeMetrics = async (req, res) => {
  try {
    const serverInfo = await systemInfoService.getServerInfo();
    const { ApiLog: LogModel, UserSession: SessionModel } = getModels();
    let metrics = null;

    if (LogModel) {
      try {
        const last5min = new Date(Date.now() - 5 * 60 * 1000);
        const [reqs5m, errors5m, activeSessions] = await Promise.all([
          LogModel.count({ where: { createdAt: { [Op.gte]: last5min } } }),
          LogModel.count({ where: { createdAt: { [Op.gte]: last5min }, statusCode: { [Op.gte]: 400 } } }),
          SessionModel ? SessionModel.count({ where: { status: 'active' } }) : Promise.resolve(0)
        ]);

        if (reqs5m > 0 || activeSessions > 0) {
          metrics = {
            timestamp: new Date().toISOString(),
            cpu: serverInfo.cpu,
            memory: serverInfo.memory,
            disk: serverInfo.disk,
            process: serverInfo.process,
            requests5m: reqs5m,
            errors5m: errors5m,
            activeSessions: Math.max(activeSessions, 1)
          };
        }
      } catch (_) {}
    }

    if (!metrics) {
      metrics = await alternateLogService.getRealtimeMetrics();
    }

    res.json({ status: 'success', data: metrics });
  } catch (err) {
    const alt = await alternateLogService.getRealtimeMetrics().catch(() => ({}));
    res.json({ status: 'success', data: alt });
  }
};
