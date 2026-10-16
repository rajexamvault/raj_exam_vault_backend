const { v4: uuidv4 } = require('uuid');
const logger = require('../utils/logger');
const { getClientIp, parseDevice } = require('./monitoringMiddleware');

let UserSession = null;
function getSessionModel() {
  if (!UserSession) {
    try { UserSession = require('../models/UserSession'); } catch (_) {}
  }
  return UserSession;
}

/**
 * Called when user successfully logs in.
 * Creates a new UserSession record and attaches sessionId to the response.
 */
const createSession = async (user, req, res) => {
  try {
    const sessionId = uuidv4();
    const ip = getClientIp(req);
    const ua = req.headers['user-agent'] || '';
    const device = parseDevice(ua);

    // Record in alternate memory log engine
    try {
      const alternateLogService = require('../services/alternateLogService');
      alternateLogService.recordSession({
        sessionId,
        userId: user.id,
        userName: user.name,
        userEmail: user.email,
        userRole: user.role,
        ip,
        userAgent: ua,
        device,
        currentPage: req.originalUrl || '/'
      });
    } catch (_) {}

    logger.info('User session created', {
      sessionId,
      userId: user.id,
      userName: user.name,
      role: user.role,
      ip,
      device
    });

    const model = getSessionModel();
    if (!model) return { sessionId };

    const session = await model.create({
      sessionId,
      userId: user.id,
      userName: user.name,
      userEmail: user.email,
      userRole: user.role,
      ip,
      userAgent: ua,
      device,
      loginAt: new Date(),
      lastActivityAt: new Date(),
      status: 'active'
    });

    return session;
  } catch (err) {
    logger.warn('Failed to create user session in DB', { error: err.message });
    return null;
  }
};

/**
 * Called on logout — marks session closed and computes duration
 */
const closeSession = async (sessionId) => {
  try {
    if (!sessionId) return;

    // Close in alternate session engine
    try {
      const alternateLogService = require('../services/alternateLogService');
      alternateLogService.closeUserSession(sessionId);
    } catch (_) {}

    const model = getSessionModel();
    if (!model) return;

    const session = await model.findOne({ where: { sessionId } });
    if (!session) return;

    const logoutAt = new Date();
    const durationSeconds = Math.round((logoutAt - new Date(session.loginAt)) / 1000);

    await session.update({
      logoutAt,
      durationSeconds,
      status: 'logged_out'
    });

    logger.info('User session closed', {
      sessionId,
      userId: session.userId,
      durationSeconds
    });
  } catch (err) {
    logger.warn('Failed to close session', { error: err.message });
  }
};

/**
 * Heartbeat middleware — updates lastActivityAt on every authenticated request
 */
const sessionHeartbeatMiddleware = async (req, res, next) => {
  if (req.headers['x-session-id']) {
    const sessionId = req.headers['x-session-id'];

    // Update in alternate session engine
    try {
      const alternateLogService = require('../services/alternateLogService');
      alternateLogService.updateSessionHeartbeat(sessionId, {
        currentPath: req.originalUrl || req.path
      });
    } catch (_) {}

    if (req.user) {
      const model = getSessionModel();
      if (model) {
        // Fire-and-forget — don't block the request
        model.update(
          { lastActivityAt: new Date() },
          { where: { sessionId, status: 'active' } }
        ).catch(() => {});
      }
    }
  }
  next();
};

/**
 * Auto-expire sessions that have been inactive for > 2 hours
 */
const expireInactiveSessions = async () => {
  try {
    const model = getSessionModel();
    if (!model) return;

    const { Op } = require('sequelize');
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);

    const sessions = await model.findAll({
      where: {
        status: 'active',
        lastActivityAt: { [Op.lt]: twoHoursAgo }
      }
    });

    for (const session of sessions) {
      const logoutAt = new Date();
      const durationSeconds = Math.round((logoutAt - new Date(session.loginAt)) / 1000);
      await session.update({ logoutAt, durationSeconds, status: 'expired' });
    }

    if (sessions.length > 0) {
      logger.info(`Auto-expired ${sessions.length} inactive sessions`);
    }
  } catch (err) {
    logger.warn('Session expiry cleanup failed', { error: err.message });
  }
};

// Run session cleanup every 30 minutes
setInterval(expireInactiveSessions, 30 * 60 * 1000);

module.exports = { createSession, closeSession, sessionHeartbeatMiddleware };
