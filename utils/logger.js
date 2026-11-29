const winston = require('winston');
const DailyRotateFile = require('winston-daily-rotate-file');
const path = require('path');
const fs = require('fs');

// Ensure logs directory exists
const logsDir = path.join(process.cwd(), 'logs');
if (!fs.existsSync(logsDir)) fs.mkdirSync(logsDir, { recursive: true });

// Custom log format
const logFormat = winston.format.combine(
  winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss.SSS' }),
  winston.format.errors({ stack: true }),
  winston.format.json()
);

const consoleFormat = winston.format.combine(
  winston.format.colorize(),
  winston.format.timestamp({ format: 'HH:mm:ss' }),
  winston.format.printf(({ timestamp, level, message, ...meta }) => {
    const metaStr = Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : '';
    return `${timestamp} [${level}]: ${message}${metaStr}`;
  })
);

// Shared transport options
const dailyRotateOptions = {
  datePattern: 'YYYY-MM-DD',
  zippedArchive: true,
  maxSize: '20m',
  maxFiles: '30d',
  format: logFormat
};

// Create the logger
const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: logFormat,
  defaultMeta: { service: 'raj-exam-vault' },
  transports: [
    // Error logs - separate file
    new DailyRotateFile({
      ...dailyRotateOptions,
      filename: path.join(logsDir, 'error-%DATE%.log'),
      level: 'error'
    }),
    // Combined logs - all levels
    new DailyRotateFile({
      ...dailyRotateOptions,
      filename: path.join(logsDir, 'combined-%DATE%.log')
    }),
    // API access logs - separate
    new DailyRotateFile({
      ...dailyRotateOptions,
      filename: path.join(logsDir, 'api-%DATE%.log'),
      level: 'http'
    })
  ]
});

// Always log to stdout/stderr so cloud hosts (Render, Docker) capture logs
logger.add(new winston.transports.Console({
  format: process.env.NODE_ENV === 'production' ? logFormat : consoleFormat,
  level: process.env.NODE_ENV === 'production' ? 'info' : 'debug'
}));

// Add http level support
winston.addColors({ http: 'magenta' });

module.exports = logger;
