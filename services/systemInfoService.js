const os = require('os');
const path = require('path');
const fs = require('fs');
const logger = require('../utils/logger');

/**
 * Format bytes to human-readable string
 */
function formatBytes(bytes, decimals = 2) {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
}

/**
 * Format seconds to HH:MM:SS
 */
function formatUptime(seconds) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const parts = [];
  if (d > 0) parts.push(`${d}d`);
  if (h > 0) parts.push(`${h}h`);
  if (m > 0) parts.push(`${m}m`);
  parts.push(`${s}s`);
  return parts.join(' ');
}

/**
 * Get CPU usage percentage (average across all cores since last call)
 */
function getCpuUsage() {
  return new Promise((resolve) => {
    const cpus = os.cpus();
    if (!cpus || cpus.length === 0) return resolve(0);
    const startMeasure = cpus.map((cpu) => ({
      idle: cpu.times.idle,
      total: Object.values(cpu.times).reduce((a, b) => a + b, 0)
    }));

    setTimeout(() => {
      const endCpus = os.cpus();
      let totalIdle = 0;
      let totalUsed = 0;

      endCpus.forEach((cpu, i) => {
        const endIdle = cpu.times.idle;
        const endTotal = Object.values(cpu.times).reduce((a, b) => a + b, 0);
        const idleDiff = endIdle - startMeasure[i].idle;
        const totalDiff = endTotal - startMeasure[i].total;
        totalIdle += idleDiff;
        totalUsed += totalDiff - idleDiff;
      });

      const total = totalIdle + totalUsed;
      const usagePercent = total === 0 ? 0 : parseFloat(((totalUsed / total) * 100).toFixed(1));
      resolve(usagePercent);
    }, 500);
  });
}

/**
 * Get disk usage for the current working directory's drive
 */
function getDiskInfo() {
  try {
    // On Windows, check available disk space for current drive
    const cwd = process.cwd();
    const root = path.parse(cwd).root || '/';
    
    // Use os-utils style — read /proc/diskstats on Linux or estimate on Windows
    // We'll estimate from fs.statfsSync if available (Node 18+) or use fallback
    if (fs.statfsSync) {
      const stat = fs.statfsSync(root);
      const blockSize = stat.bsize || 512;
      const total = stat.blocks * blockSize;
      const free = stat.bfree * blockSize;
      const used = total - free;
      return {
        total: formatBytes(total),
        used: formatBytes(used),
        free: formatBytes(free),
        usedPercent: total > 0 ? parseFloat(((used / total) * 100).toFixed(1)) : 0,
        raw: { total, used, free }
      };
    }

    // Fallback estimate
    return { total: 'N/A', used: 'N/A', free: 'N/A', usedPercent: 0 };
  } catch (err) {
    return { total: 'N/A', used: 'N/A', free: 'N/A', usedPercent: 0 };
  }
}

/**
 * Get Node.js process memory (heap, external, RSS)
 */
function getProcessMemory() {
  const mem = process.memoryUsage();
  return {
    rss: formatBytes(mem.rss),
    heapUsed: formatBytes(mem.heapUsed),
    heapTotal: formatBytes(mem.heapTotal),
    external: formatBytes(mem.external),
    heapUsedPercent: parseFloat(((mem.heapUsed / mem.heapTotal) * 100).toFixed(1))
  };
}

/**
 * Aggregate server + OS resource info
 */
async function getServerInfo() {
  const cpuUsage = await getCpuUsage();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;
  const disk = getDiskInfo();
  const processMem = getProcessMemory();
  const cpus = os.cpus();

  return {
    server: {
      hostname: os.hostname(),
      platform: os.platform(),
      arch: os.arch(),
      osType: os.type(),
      osRelease: os.release(),
      nodeVersion: process.version,
      pid: process.pid,
      env: process.env.NODE_ENV || 'development',
      uptime: formatUptime(os.uptime()),
      processUptime: formatUptime(process.uptime()),
      startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString()
    },
    cpu: {
      model: cpus[0]?.model || 'Unknown',
      cores: cpus.length,
      speed: cpus[0]?.speed ? `${cpus[0].speed} MHz` : 'N/A',
      usagePercent: cpuUsage,
      loadAvg: os.loadavg ? os.loadavg().map(v => parseFloat(v.toFixed(2))) : [0, 0, 0]
    },
    memory: {
      total: formatBytes(totalMem),
      used: formatBytes(usedMem),
      free: formatBytes(freeMem),
      usedPercent: parseFloat(((usedMem / totalMem) * 100).toFixed(1)),
      raw: { total: totalMem, used: usedMem, free: freeMem }
    },
    disk,
    process: processMem,
    networkInterfaces: (() => {
      const ifaces = os.networkInterfaces();
      const result = {};
      for (const [name, addrs] of Object.entries(ifaces)) {
        result[name] = (addrs || []).filter(a => !a.internal).map(a => ({
          family: a.family,
          address: a.address,
          mac: a.mac
        }));
      }
      return result;
    })()
  };
}

/**
 * Get database statistics from Sequelize/MySQL
 */
async function getDatabaseInfo() {
  try {
    const sequelize = require('../config/dbConfig');
    const appConfig = require('../config/appConfig');

    // 1. Measure ping latency
    const pingStart = Date.now();
    await sequelize.authenticate();
    const pingLatencyMs = Date.now() - pingStart;

    // 2. MySQL Version
    let mysqlVersion = 'MySQL 8.0';
    try {
      const [versionResult] = await sequelize.query('SELECT VERSION() as version');
      const verRows = Array.isArray(versionResult) ? versionResult : [versionResult];
      if (verRows[0]?.version) mysqlVersion = verRows[0].version;
    } catch (_) {}

    // 3. MySQL Server Status Variables
    const statusMap = {};
    try {
      const [statusRows] = await sequelize.query(
        "SHOW STATUS WHERE Variable_name IN ('Connections', 'Threads_connected', 'Threads_running', 'Queries', 'Slow_queries', 'Uptime', 'Aborted_connects', 'Max_used_connections', 'Bytes_received', 'Bytes_sent', 'Innodb_buffer_pool_reads', 'Innodb_buffer_pool_read_requests')"
      );
      const rows = Array.isArray(statusRows) ? statusRows : [statusRows];
      rows.forEach(row => {
        if (row && row.Variable_name) statusMap[row.Variable_name] = row.Value;
      });
    } catch (err) {
      logger.warn('SHOW STATUS query error', { error: err.message });
    }

    // 4. Detailed table sizes in the current database
    let tableSizes = [];
    try {
      const [tablesResult] = await sequelize.query(
        `SELECT 
          TABLE_NAME as tableName,
          COALESCE(TABLE_ROWS, 0) as rowCount,
          ROUND((DATA_LENGTH + INDEX_LENGTH) / 1024 / 1024, 3) AS sizeMB,
          ROUND(DATA_LENGTH / 1024 / 1024, 3) AS dataSizeMB,
          ROUND(INDEX_LENGTH / 1024 / 1024, 3) AS indexSizeMB,
          ENGINE as engine,
          TABLE_COLLATION as collation,
          UPDATE_TIME as updateTime
        FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = '${appConfig.db.name}'
        ORDER BY (DATA_LENGTH + INDEX_LENGTH) DESC`
      );
      tableSizes = Array.isArray(tablesResult) ? tablesResult : [tablesResult];
    } catch (err) {
      logger.warn('information_schema.TABLES query error', { error: err.message });
    }

    // 5. Total DB size and totals
    let totalTables = tableSizes.length;
    let totalRows = 0;
    let totalSizeMB = 0;
    let totalDataSizeMB = 0;
    let totalIndexSizeMB = 0;

    tableSizes.forEach(t => {
      totalRows += parseInt(t.rowCount || 0);
      totalSizeMB += parseFloat(t.sizeMB || 0);
      totalDataSizeMB += parseFloat(t.dataSizeMB || 0);
      totalIndexSizeMB += parseFloat(t.indexSizeMB || 0);
    });

    totalSizeMB = parseFloat(totalSizeMB.toFixed(2));
    totalDataSizeMB = parseFloat(totalDataSizeMB.toFixed(2));
    totalIndexSizeMB = parseFloat(totalIndexSizeMB.toFixed(2));

    // 6. Buffer Pool Hit Ratio
    const bpReads = parseInt(statusMap['Innodb_buffer_pool_reads'] || 0);
    const bpReqs = parseInt(statusMap['Innodb_buffer_pool_read_requests'] || 0);
    const bufferPoolHitRatio = bpReqs > 0 ? parseFloat((((bpReqs - bpReads) / bpReqs) * 100).toFixed(2)) : 100;

    return {
      host: appConfig.db.host,
      port: appConfig.db.port,
      name: appConfig.db.name,
      version: mysqlVersion,
      dialect: 'MySQL',
      status: 'connected',
      pingLatencyMs,
      uptime: formatUptime(parseInt(statusMap['Uptime'] || 0)),
      connections: {
        total: parseInt(statusMap['Connections'] || 0),
        active: parseInt(statusMap['Threads_connected'] || 0),
        running: parseInt(statusMap['Threads_running'] || 0),
        maxUsed: parseInt(statusMap['Max_used_connections'] || 0),
        aborted: parseInt(statusMap['Aborted_connects'] || 0)
      },
      queries: {
        total: parseInt(statusMap['Queries'] || 0),
        slow: parseInt(statusMap['Slow_queries'] || 0)
      },
      traffic: {
        receivedBytes: formatBytes(parseInt(statusMap['Bytes_received'] || 0)),
        sentBytes: formatBytes(parseInt(statusMap['Bytes_sent'] || 0))
      },
      poolSize: {
        max: appConfig.db.pool?.max || 10,
        min: appConfig.db.pool?.min || 0
      },
      bufferPoolHitRatio,
      totalTables,
      totalRows,
      totalSizeMB,
      totalDataSizeMB,
      totalIndexSizeMB,
      tables: tableSizes
    };
  } catch (err) {
    logger.warn('getDatabaseInfo failed', { error: err.message });
    return {
      status: 'error',
      error: err.message,
      host: 'N/A',
      name: 'N/A'
    };
  }
}

/**
 * Get log file listing with sizes for the admin UI
 */
function getLogFiles() {
  try {
    const logsDir = path.join(process.cwd(), 'logs');
    if (!fs.existsSync(logsDir)) return [];

    return fs.readdirSync(logsDir)
      .filter(f => f.endsWith('.log'))
      .map(f => {
        const filePath = path.join(logsDir, f);
        const stat = fs.statSync(filePath);
        return {
          name: f,
          size: formatBytes(stat.size),
          sizeBytes: stat.size,
          modified: stat.mtime.toISOString(),
          type: f.startsWith('error') ? 'error' : f.startsWith('api') ? 'api' : 'combined'
        };
      })
      .sort((a, b) => b.sizeBytes - a.sizeBytes);
  } catch (err) {
    return [];
  }
}

/**
 * Read tail of a log file (last N lines)
 */
function readLogFileTail(filename, lines = 200) {
  try {
    const logsDir = path.join(process.cwd(), 'logs');
    const safeName = path.basename(filename); // prevent path traversal
    const filePath = path.join(logsDir, safeName);

    if (!fs.existsSync(filePath)) return [];

    const content = fs.readFileSync(filePath, 'utf8');
    const allLines = content.split('\n').filter(Boolean);
    const tail = allLines.slice(-lines);

    return tail.map(line => {
      try {
        return JSON.parse(line);
      } catch (_) {
        return { raw: line };
      }
    });
  } catch (err) {
    return [];
  }
}

module.exports = {
  getServerInfo,
  getDatabaseInfo,
  getLogFiles,
  readLogFileTail,
  formatBytes,
  formatUptime
};
