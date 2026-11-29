const morgan = require('morgan');
const jwt = require('jsonwebtoken');
const appConfig = require('../config/appConfig');
const logger = require('../utils/logger');

// Sensitive fields to strip from request body before logging
const SENSITIVE_FIELDS = ['password', 'confirmPassword', 'token', 'secret', 'pin', 'otp', 'cardNumber', 'cvv'];

/**
 * Sanitize request body — remove passwords, secrets etc.
 */
function sanitizeBody(body) {
  if (!body || typeof body !== 'object') return null;
  const sanitized = { ...body };
  for (const field of SENSITIVE_FIELDS) {
    if (sanitized[field] !== undefined) sanitized[field] = '[REDACTED]';
  }
  return sanitized;
}

/**
 * Parse device type from user-agent string
 */
function parseDevice(ua = '') {
  if (/mobile|android|iphone|ipad|phone/i.test(ua)) return 'Mobile';
  if (/tablet|ipad/i.test(ua)) return 'Tablet';
  return 'Desktop';
}

/**
 * Get real client IP from request (handles proxies)
 */
function getClientIp(req) {
  return (
    (req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    req.headers['x-real-ip'] ||
    req.connection?.remoteAddress ||
    req.socket?.remoteAddress ||
    req.ip ||
    'unknown'
  );
}

/**
 * Extract user from Authorization Bearer token without rejecting
 */
function extractUserIfPresent(req) {
  if (req.user) return req.user;
  try {
    const authHeader = req.headers['authorization'];
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.split(' ')[1];
      if (token && token !== 'null' && token !== 'undefined') {
        const decoded = jwt.verify(token, appConfig.jwt.secret);
        req.user = decoded;
        return decoded;
      }
    }
  } catch (_) {}
  return null;
}

/**
 * Morgan HTTP logging middleware streaming to Winston
 */
const morganMiddleware = morgan(
  function (tokens, req, res) {
    extractUserIfPresent(req);
    return JSON.stringify({
      method: tokens.method(req, res),
      url: tokens.url(req, res),
      status: tokens.status(req, res),
      responseTime: tokens['response-time'](req, res),
      contentLength: tokens.res(req, res, 'content-length'),
      userAgent: req.headers['user-agent'],
      ip: getClientIp(req),
      userId: req.user?.id || null,
      userName: req.user?.name || null,
      userRole: req.user?.role || null,
      sessionId: req.headers['x-session-id'] || null
    });
  },
  {
    stream: {
      write: (message) => {
        try {
          const data = JSON.parse(message);
          logger.http('API Request', data);
        } catch (_) {
          logger.http(message.trim());
        }
      }
    }
  }
);

/**
 * Full API request/response logger — saves to DB ApiLog table
 * Should be placed AFTER morgan but BEFORE routes
 */
let ApiLog = null;
function lazyGetApiLog() {
  if (!ApiLog) {
    try {
      ApiLog = require('../models/ApiLog');
    } catch (_) {}
  }
  return ApiLog;
}

const apiLoggerMiddleware = (req, res, next) => {
  const startTime = process.hrtime.bigint();
  req._monitoringStartTime = startTime;

  // Extract user early if token present
  extractUserIfPresent(req);

  // Capture response finish
  const originalEnd = res.end.bind(res);
  let responseSize = 0;

  res.end = function (chunk, encoding, callback) {
    if (chunk) {
      responseSize = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk, encoding || 'utf8');
    }
    originalEnd(chunk, encoding, callback);
  };

  res.on('finish', async () => {
    try {
      const endTime = process.hrtime.bigint();
      const durationMs = Number(endTime - startTime) / 1_000_000;

      const route = req.route?.path
        ? `${req.baseUrl || ''}${req.route.path}`
        : (req.originalUrl || req.url || '').split('?')[0];

      const hitData = {
        method: req.method,
        url: req.originalUrl || req.url,
        route,
        statusCode: res.statusCode,
        responseTimeMs: parseFloat(durationMs.toFixed(2)),
        userId: req.user?.id || null,
        userRole: req.user?.role || null,
        userName: req.user?.name || null,
        sessionId: req.headers['x-session-id'] || null,
        ip: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
        responseSize,
        timestamp: new Date()
      };

      // Always record to alternate log engine (independent of database)
      try {
        const alternateLogService = require('../services/alternateLogService');
        alternateLogService.recordApiHit(hitData);
      } catch (_) {}

      const model = lazyGetApiLog();
      if (!model) return;

      const sanitizedBody = sanitizeBody(req.body);

      await model.create({
        ...hitData,
        requestBody: sanitizedBody ? JSON.stringify(sanitizedBody).slice(0, 4000) : null,
        referer: req.headers['referer'] || req.headers['referrer'] || null,
        errorMessage: res.statusCode >= 400 ? (res.locals?.errorMessage || null) : null
      });
    } catch (err) {
      // Don't crash server on logging failure
      logger.warn('ApiLog DB write failed:', { error: err.message });
    }
  });

  next();
};

module.exports = { morganMiddleware, apiLoggerMiddleware, getClientIp, parseDevice, extractUserIfPresent };
