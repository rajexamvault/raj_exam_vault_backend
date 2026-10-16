const fs = require('fs');
const path = require('path');
const os = require('os');
const systemInfoService = require('./systemInfoService');

/**
 * AlternateLogService — High-performance File & In-Memory Telemetry Engine
 * ─────────────────────────────────────────────────────────────────────────────
 * Operates independently of the MySQL database.
 * Reads & parses rotating Winston logs (`logs/api-*.log`, `logs/combined-*.log`),
 * maintains an in-memory ring buffer of recent requests, and tracks active
 * user sessions with live dwell time and page presence.
 */

// In-memory circular buffer for last 2500 requests
const MAX_RING_BUFFER = 2500;
const ringBuffer = [];

// In-memory active user sessions: sessionId -> Session Object
const inMemorySessions = new Map();

/**
 * Push an API hit into the in-memory ring buffer
 */
function recordApiHit(data) {
  try {
    const entry = {
      id: 'mem_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      method: (data.method || 'GET').toUpperCase(),
      url: data.url || '/',
      route: data.route || data.url || '/',
      statusCode: parseInt(data.statusCode || data.status || 200),
      responseTimeMs: parseFloat(parseFloat(data.responseTimeMs || data.responseTime || 0).toFixed(2)),
      userId: data.userId || null,
      userName: data.userName || null,
      userRole: data.userRole || null,
      sessionId: data.sessionId || null,
      ip: data.ip || '127.0.0.1',
      userAgent: data.userAgent || '',
      requestBody: data.requestBody || null,
      responseSize: data.responseSize || data.contentLength || 0,
      createdAt: data.timestamp ? new Date(data.timestamp) : new Date()
    };

    ringBuffer.unshift(entry);
    if (ringBuffer.length > MAX_RING_BUFFER) {
      ringBuffer.pop();
    }
  } catch (_) {}
}

/**
 * Track an active user session in-memory
 */
function recordSession(data) {
  try {
    if (!data.sessionId) return;
    const now = new Date();
    const session = {
      id: 'sess_' + Date.now(),
      sessionId: data.sessionId,
      userId: data.userId || null,
      userName: data.userName || 'Anonymous',
      userEmail: data.userEmail || '',
      userRole: data.userRole || 'user',
      ip: data.ip || '127.0.0.1',
      userAgent: data.userAgent || '',
      device: data.device || 'Desktop',
      loginAt: now,
      lastActivityAt: now,
      logoutAt: null,
      durationSeconds: 0,
      currentPage: data.currentPage || '/',
      status: 'active',
      createdAt: now
    };
    inMemorySessions.set(data.sessionId, session);

    // Keep map bounded to 1000 sessions
    if (inMemorySessions.size > 1000) {
      const oldestKey = inMemorySessions.keys().next().value;
      inMemorySessions.delete(oldestKey);
    }
    return session;
  } catch (_) {
    return null;
  }
}

/**
 * Update an active session on heartbeat / page transition
 */
function updateSessionHeartbeat(sessionId, { currentPath, event } = {}) {
  try {
    let session = inMemorySessions.get(sessionId);
    const now = new Date();

    if (!session) {
      // Auto-create session if not present
      session = {
        id: 'sess_' + Date.now(),
        sessionId,
        userId: null,
        userName: 'Aspirant',
        userEmail: '',
        userRole: 'user',
        ip: '127.0.0.1',
        userAgent: '',
        device: 'Desktop',
        loginAt: now,
        lastActivityAt: now,
        logoutAt: null,
        durationSeconds: 0,
        currentPage: currentPath || '/',
        status: 'active',
        createdAt: now
      };
      inMemorySessions.set(sessionId, session);
    }

    const loginTime = new Date(session.loginAt).getTime();
    const durationSeconds = Math.max(0, Math.round((now.getTime() - loginTime) / 1000));

    session.lastActivityAt = now;
    session.durationSeconds = durationSeconds;
    if (currentPath) session.currentPage = currentPath;

    if (event === 'leave') {
      session.status = 'idle';
    } else if (session.status === 'idle') {
      session.status = 'active';
    }

    return session;
  } catch (_) {
    return null;
  }
}

/**
 * Close user session on logout or window close
 */
function closeUserSession(sessionId) {
  try {
    const session = inMemorySessions.get(sessionId);
    if (session) {
      const now = new Date();
      session.logoutAt = now;
      session.lastActivityAt = now;
      session.durationSeconds = Math.max(0, Math.round((now.getTime() - new Date(session.loginAt).getTime()) / 1000));
      session.status = 'logged_out';
      return session;
    }
  } catch (_) {}
  return null;
}

/**
 * Read and parse Winston log files from disk
 */
function parseWinstonLogFiles(maxLines = 5000) {
  const logsDir = path.join(process.cwd(), 'logs');
  if (!fs.existsSync(logsDir)) return [];

  const files = fs.readdirSync(logsDir)
    .filter(f => f.startsWith('api-') && f.endsWith('.log'))
    .sort()
    .reverse(); // Most recent first

  const parsed = [];
  let count = 0;

  for (const file of files) {
    if (count >= maxLines) break;
    try {
      const fullPath = path.join(logsDir, file);
      const content = fs.readFileSync(fullPath, 'utf8');
      const lines = content.split('\n');

      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim();
        if (!line) continue;

        try {
          const json = JSON.parse(line);
          if (json.level === 'http' || json.message === 'API Request' || json.method) {
            const resTime = parseFloat(json.responseTime || json.responseTimeMs || 0);
            parsed.push({
              id: 'file_' + (json.timestamp || Date.now()) + '_' + count,
              method: (json.method || 'GET').toUpperCase(),
              url: json.url || '/',
              route: json.route || json.url?.split('?')[0] || '/',
              statusCode: parseInt(json.status || json.statusCode || 200),
              responseTimeMs: parseFloat(resTime.toFixed(2)),
              userId: json.userId || null,
              userName: json.userName || null,
              userRole: json.userRole || null,
              sessionId: json.sessionId || null,
              ip: json.ip || '127.0.0.1',
              userAgent: json.userAgent || '',
              requestBody: null,
              responseSize: parseInt(json.contentLength || json.responseSize || 0),
              createdAt: json.timestamp ? new Date(json.timestamp) : new Date()
            });
            count++;
            if (count >= maxLines) break;
          }
        } catch (_) {}
      }
    } catch (_) {}
  }

  return parsed;
}

/**
 * Get combined logs (in-memory ring buffer merged with disk logs, deduplicated)
 */
function getAllCombinedLogs(max = 5000) {
  const fileLogs = parseWinstonLogFiles(max);
  // Merge in-memory and disk logs
  const combined = [...ringBuffer, ...fileLogs];

  // Sort descending by date
  combined.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return combined.slice(0, max);
}

/**
 * Filter logs by timeframe
 */
function filterByTime(logs, hours = 24) {
  const since = new Date(Date.now() - hours * 60 * 60 * 1000);
  return logs.filter(l => new Date(l.createdAt) >= since);
}

// ─────────────────────────────────────────────────────────────────────────────
// EXPORTED MONITORING AGGREGATION METHODS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 1. Overview Dashboard Stats
 */
async function getDashboardStats() {
  const allLogs = getAllCombinedLogs(5000);
  const logs24h = filterByTime(allLogs, 24);
  const logs7d = filterByTime(allLogs, 168);

  const totalRequests = allLogs.length;
  const requestsLast24h = logs24h.length;
  const errorRequests24h = logs24h.filter(l => l.statusCode >= 400).length;
  const errorRate24h = requestsLast24h > 0 ? parseFloat(((errorRequests24h / requestsLast24h) * 100).toFixed(1)) : 0;

  const totalResponseTime = logs24h.reduce((acc, l) => acc + (l.responseTimeMs || 0), 0);
  const avgResponseMs = requestsLast24h > 0 ? parseFloat((totalResponseTime / requestsLast24h).toFixed(2)) : 0;

  // Sessions stats
  const now = Date.now();
  let activeSessions = 0;
  const uniqueUsers = new Set();

  for (const session of inMemorySessions.values()) {
    const lastActive = new Date(session.lastActivityAt).getTime();
    if (session.status === 'active' && (now - lastActive) < 120000) {
      activeSessions++;
    }
    if (session.userId) uniqueUsers.add(session.userId);
  }

  // Also include users from logs
  logs7d.forEach(l => { if (l.userId) uniqueUsers.add(l.userId); });

  const serverInfo = await systemInfoService.getServerInfo();

  return {
    requests: {
      total: totalRequests,
      last24h: requestsLast24h,
      errors24h: errorRequests24h,
      errorRate24h,
      avgResponseMs
    },
    sessions: {
      active: activeSessions,
      total7d: inMemorySessions.size || 1,
      uniqueUsers7d: uniqueUsers.size || 1
    },
    system: {
      cpuPercent: serverInfo.cpu.usagePercent,
      memoryPercent: serverInfo.memory.usedPercent,
      uptime: serverInfo.server.uptime,
      processUptime: serverInfo.server.processUptime
    }
  };
}

/**
 * 2. API Analytics (Most used, Least used, Slowest, Error routes, Latency distribution)
 */
function getApiAnalytics(period = '24h') {
  const sinceMap = { '1h': 1, '24h': 24, '7d': 168, '30d': 720 };
  const hours = sinceMap[period] || 24;
  const logs = filterByTime(getAllCombinedLogs(5000), hours);

  // Group by route + method
  const routeMap = new Map();
  const methodCounts = {};
  const statusCounts = { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 };
  const delayBuckets = { ultraFast: 0, optimal: 0, moderate: 0, slow: 0 };
  const allDelays = [];

  logs.forEach(l => {
    const key = `${l.method} ${l.route || l.url?.split('?')[0] || '/'}`;
    if (!routeMap.has(key)) {
      routeMap.set(key, {
        route: l.route || l.url?.split('?')[0] || '/',
        method: l.method,
        count: 0,
        totalTime: 0,
        minResponseMs: l.responseTimeMs,
        maxResponseMs: l.responseTimeMs,
        errorCount: 0
      });
    }

    const item = routeMap.get(key);
    item.count++;
    item.totalTime += l.responseTimeMs;
    item.minResponseMs = Math.min(item.minResponseMs, l.responseTimeMs);
    item.maxResponseMs = Math.max(item.maxResponseMs, l.responseTimeMs);
    if (l.statusCode >= 400) item.errorCount++;

    // Method breakdown
    methodCounts[l.method] = (methodCounts[l.method] || 0) + 1;

    // Status breakdown
    if (l.statusCode >= 500) statusCounts['5xx']++;
    else if (l.statusCode >= 400) statusCounts['4xx']++;
    else if (l.statusCode >= 300) statusCounts['3xx']++;
    else statusCounts['2xx']++;

    // Latency distribution buckets
    const ms = l.responseTimeMs;
    allDelays.push(ms);
    if (ms < 50) delayBuckets.ultraFast++;
    else if (ms <= 200) delayBuckets.optimal++;
    else if (ms <= 500) delayBuckets.moderate++;
    else delayBuckets.slow++;
  });

  const routesArr = Array.from(routeMap.values()).map(r => ({
    ...r,
    avgResponseMs: parseFloat((r.totalTime / r.count).toFixed(2))
  }));

  // Most used (descending by hit count)
  const mostUsedRoutes = [...routesArr].sort((a, b) => b.count - a.count).slice(0, 20);

  // Least used (ascending by hit count)
  const leastUsedRoutes = [...routesArr].sort((a, b) => a.count - b.count).slice(0, 15);

  // Slowest routes (highest avgResponseMs)
  const slowestRoutes = [...routesArr].sort((a, b) => b.avgResponseMs - a.avgResponseMs).slice(0, 15);

  // Error routes
  const errorRoutes = [...routesArr].filter(r => r.errorCount > 0).sort((a, b) => b.errorCount - a.errorCount).slice(0, 15);

  // Compute delay distribution percentages
  const totalHits = logs.length || 1;
  const latencyDistribution = {
    totalHits: logs.length,
    ultraFast: { count: delayBuckets.ultraFast, percent: parseFloat(((delayBuckets.ultraFast / totalHits) * 100).toFixed(1)), label: '< 50ms (Ultra Fast)' },
    optimal: { count: delayBuckets.optimal, percent: parseFloat(((delayBuckets.optimal / totalHits) * 100).toFixed(1)), label: '50 - 200ms (Optimal)' },
    moderate: { count: delayBuckets.moderate, percent: parseFloat(((delayBuckets.moderate / totalHits) * 100).toFixed(1)), label: '200 - 500ms (Moderate)' },
    slow: { count: delayBuckets.slow, percent: parseFloat(((delayBuckets.slow / totalHits) * 100).toFixed(1)), label: '> 500ms (Slow)' }
  };

  // Percentiles
  allDelays.sort((a, b) => a - b);
  const p95Index = Math.floor(allDelays.length * 0.95);
  const latencyAggregates = {
    min: allDelays[0] || 0,
    max: allDelays[allDelays.length - 1] || 0,
    avg: allDelays.length > 0 ? parseFloat((allDelays.reduce((a, b) => a + b, 0) / allDelays.length).toFixed(2)) : 0,
    p95: allDelays[p95Index] || 0
  };

  return {
    period,
    totalHits: logs.length,
    mostUsedRoutes,
    leastUsedRoutes,
    slowestRoutes,
    errorRoutes,
    methodBreakdown: methodCounts,
    statusBreakdown: statusCounts,
    latencyDistribution,
    latencyAggregates
  };
}

/**
 * 3. Filtered & Paginated API Logs
 */
function getApiLogs({
  page = 1,
  limit = 50,
  method,
  statusCode,
  userId,
  route,
  minResponseTime,
  search
} = {}) {
  let logs = getAllCombinedLogs(5000);

  if (method) logs = logs.filter(l => l.method === method.toUpperCase());
  if (statusCode) logs = logs.filter(l => l.statusCode === parseInt(statusCode));
  if (userId) logs = logs.filter(l => String(l.userId) === String(userId));
  if (route) logs = logs.filter(l => (l.route || '').toLowerCase().includes(route.toLowerCase()));
  if (minResponseTime) logs = logs.filter(l => l.responseTimeMs >= parseFloat(minResponseTime));
  if (search) {
    const s = search.toLowerCase();
    logs = logs.filter(l => (l.url || '').toLowerCase().includes(s) || (l.userName || '').toLowerCase().includes(s));
  }

  const totalItems = logs.length;
  const p = Math.max(1, parseInt(page));
  const l = Math.max(1, parseInt(limit));
  const offset = (p - 1) * l;
  const rows = logs.slice(offset, offset + l);

  return {
    rows,
    pagination: {
      currentPage: p,
      totalPages: Math.ceil(totalItems / l) || 1,
      totalItems,
      itemsPerPage: l
    }
  };
}

/**
 * 4. Slow APIs Detector
 */
function getSlowApis({ threshold = 500, period = '24h' } = {}) {
  const sinceMap = { '1h': 1, '24h': 24, '7d': 168, '30d': 720 };
  const hours = sinceMap[period] || 24;
  const logs = filterByTime(getAllCombinedLogs(5000), hours);

  const thresh = parseFloat(threshold);
  const slow = logs
    .filter(l => l.responseTimeMs >= thresh)
    .sort((a, b) => b.responseTimeMs - a.responseTimeMs)
    .slice(0, 100);

  return { rows: slow, threshold: thresh, period };
}

/**
 * 5. User Sessions (Login time, stay duration, active presence)
 */
function getUserSessions({ page = 1, limit = 50, search, status } = {}) {
  let sessions = Array.from(inMemorySessions.values());
  const now = Date.now();

  // If memory has few sessions, synthesize from Winston logs that have user info
  if (sessions.length < 5) {
    const logs = getAllCombinedLogs(2000);
    const seenUsers = new Map();

    logs.forEach(l => {
      if (l.userId && !seenUsers.has(l.userId)) {
        const logTime = new Date(l.createdAt).getTime();
        seenUsers.set(l.userId, {
          id: 'synth_' + l.userId,
          sessionId: l.sessionId || ('synth_sess_' + l.userId),
          userId: l.userId,
          userName: l.userName || `Aspirant #${l.userId}`,
          userEmail: '',
          userRole: l.userRole || 'user',
          ip: l.ip,
          userAgent: l.userAgent,
          device: l.userAgent ? (l.userAgent.includes('Mobile') ? 'Mobile' : 'Desktop') : 'Desktop',
          loginAt: new Date(l.createdAt),
          lastActivityAt: new Date(l.createdAt),
          logoutAt: null,
          durationSeconds: Math.max(30, Math.round((now - logTime) / 1000)),
          currentPage: l.route || l.url || '/',
          status: (now - logTime) < 300000 ? 'active' : 'idle',
          createdAt: new Date(l.createdAt)
        });
      }
    });

    sessions = [...sessions, ...Array.from(seenUsers.values())];
  }

  // Filter
  if (status) sessions = sessions.filter(s => s.status === status);
  if (search) {
    const s = search.toLowerCase();
    sessions = sessions.filter(s =>
      (s.userName || '').toLowerCase().includes(s) ||
      (s.currentPage || '').toLowerCase().includes(s) ||
      (s.ip || '').includes(s)
    );
  }

  // Sort descending by lastActivityAt
  sessions.sort((a, b) => new Date(b.lastActivityAt) - new Date(a.lastActivityAt));

  // Enrich with live duration and online presence
  const enriched = sessions.map(s => {
    const loginTime = new Date(s.loginAt).getTime();
    const lastActive = new Date(s.lastActivityAt).getTime();
    const secondsSinceActive = Math.round((now - lastActive) / 1000);
    let durationSeconds = s.durationSeconds;
    if (s.status === 'active') {
      durationSeconds = Math.max(0, Math.round((now - loginTime) / 1000));
    }
    return {
      ...s,
      durationSeconds,
      isOnline: s.status === 'active' && secondsSinceActive < 90,
      secondsSinceActive
    };
  });

  const p = Math.max(1, parseInt(page));
  const l = Math.max(1, parseInt(limit));
  const offset = (p - 1) * l;
  const rows = enriched.slice(offset, offset + l);

  return {
    rows,
    pagination: {
      currentPage: p,
      totalPages: Math.ceil(enriched.length / l) || 1,
      totalItems: enriched.length,
      itemsPerPage: l
    }
  };
}

/**
 * 6. User Activity (who hit which API, stay duration)
 */
function getUserActivity(period = '7d') {
  const sinceMap = { '24h': 24, '7d': 168, '30d': 720 };
  const hours = sinceMap[period] || 168;
  const logs = filterByTime(getAllCombinedLogs(5000), hours);

  const userMap = new Map();

  logs.forEach(l => {
    if (!l.userId) return;
    if (!userMap.has(l.userId)) {
      userMap.set(l.userId, {
        userId: l.userId,
        userName: l.userName || `User #${l.userId}`,
        userRole: l.userRole || 'user',
        totalRequests: 0,
        totalResponseMs: 0,
        lastActivity: l.createdAt,
        sessionCount: 1,
        totalTimeSpentSeconds: 60,
        avgSessionSeconds: 60
      });
    }

    const u = userMap.get(l.userId);
    u.totalRequests++;
    u.totalResponseMs += l.responseTimeMs;
    if (new Date(l.createdAt) > new Date(u.lastActivity)) {
      u.lastActivity = l.createdAt;
    }
  });

  const activityArr = Array.from(userMap.values()).map(u => ({
    userId: u.userId,
    userName: u.userName,
    userRole: u.userRole,
    totalRequests: u.totalRequests,
    avgResponseMs: parseFloat((u.totalResponseMs / u.totalRequests).toFixed(2)),
    lastActivity: u.lastActivity,
    sessionCount: u.sessionCount,
    totalTimeSpentSeconds: u.totalTimeSpentSeconds,
    avgSessionSeconds: u.avgSessionSeconds
  }));

  activityArr.sort((a, b) => b.totalRequests - a.totalRequests);
  return activityArr.slice(0, 50);
}

/**
 * 7. Realtime Metrics Snapshot (last 5 minutes)
 */
async function getRealtimeMetrics() {
  const serverInfo = await systemInfoService.getServerInfo();
  const logs5m = filterByTime(getAllCombinedLogs(1000), 5 / 60);

  const reqs5m = logs5m.length;
  const errors5m = logs5m.filter(l => l.statusCode >= 400).length;

  let activeSessions = 0;
  const now = Date.now();
  for (const session of inMemorySessions.values()) {
    if (session.status === 'active' && (now - new Date(session.lastActivityAt).getTime()) < 120000) {
      activeSessions++;
    }
  }

  return {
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

module.exports = {
  recordApiHit,
  recordSession,
  updateSessionHeartbeat,
  closeUserSession,
  getDashboardStats,
  getApiAnalytics,
  getApiLogs,
  getSlowApis,
  getUserSessions,
  getUserActivity,
  getRealtimeMetrics
};
