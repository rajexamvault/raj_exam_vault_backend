const { DataTypes } = require('sequelize');
const sequelize = require('../config/dbConfig');

/**
 * ApiLog - records every HTTP request with full metadata
 */
const ApiLog = sequelize.define('ApiLog', {
  id: {
    type: DataTypes.BIGINT,
    autoIncrement: true,
    primaryKey: true
  },
  method: {
    type: DataTypes.STRING(10),
    allowNull: false
  },
  url: {
    type: DataTypes.TEXT,
    allowNull: false
  },
  route: {
    type: DataTypes.STRING(255),
    allowNull: true,
    comment: 'Express matched route pattern e.g. /api/exams/:id'
  },
  statusCode: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  responseTimeMs: {
    type: DataTypes.FLOAT,
    allowNull: true,
    comment: 'Response time in milliseconds'
  },
  userId: {
    type: DataTypes.INTEGER,
    allowNull: true,
    comment: 'Authenticated user id, null for anonymous'
  },
  userRole: {
    type: DataTypes.STRING(50),
    allowNull: true
  },
  userName: {
    type: DataTypes.STRING(100),
    allowNull: true
  },
  sessionId: {
    type: DataTypes.STRING(128),
    allowNull: true,
    comment: 'User session identifier for correlation'
  },
  ip: {
    type: DataTypes.STRING(60),
    allowNull: true
  },
  userAgent: {
    type: DataTypes.TEXT,
    allowNull: true
  },
  requestBody: {
    type: DataTypes.TEXT('long'),
    allowNull: true,
    comment: 'Sanitized request body JSON'
  },
  responseSize: {
    type: DataTypes.INTEGER,
    allowNull: true,
    comment: 'Response size in bytes'
  },
  errorMessage: {
    type: DataTypes.TEXT,
    allowNull: true
  },
  referer: {
    type: DataTypes.TEXT,
    allowNull: true
  }
}, {
  tableName: 'api_logs',
  timestamps: true,
  updatedAt: false,
  indexes: [
    { fields: ['userId'] },
    { fields: ['method'] },
    { fields: ['statusCode'] },
    { fields: ['responseTimeMs'] },
    { fields: ['createdAt'] },
    { fields: ['route'] }
  ]
});

module.exports = ApiLog;
