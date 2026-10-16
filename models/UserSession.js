const { DataTypes } = require('sequelize');
const sequelize = require('../config/dbConfig');

/**
 * UserSession - tracks login/logout events and session duration
 */
const UserSession = sequelize.define('UserSession', {
  id: {
    type: DataTypes.BIGINT,
    autoIncrement: true,
    primaryKey: true
  },
  sessionId: {
    type: DataTypes.STRING(128),
    allowNull: false,
    unique: true
  },
  userId: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  userName: {
    type: DataTypes.STRING(150),
    allowNull: true
  },
  userEmail: {
    type: DataTypes.STRING(255),
    allowNull: true
  },
  userRole: {
    type: DataTypes.STRING(50),
    allowNull: true
  },
  loginAt: {
    type: DataTypes.DATE,
    allowNull: false,
    defaultValue: DataTypes.NOW
  },
  logoutAt: {
    type: DataTypes.DATE,
    allowNull: true
  },
  lastActivityAt: {
    type: DataTypes.DATE,
    allowNull: true
  },
  durationSeconds: {
    type: DataTypes.INTEGER,
    allowNull: true,
    comment: 'Total session duration in seconds (computed on logout or heartbeat)'
  },
  ip: {
    type: DataTypes.STRING(60),
    allowNull: true
  },
  userAgent: {
    type: DataTypes.TEXT,
    allowNull: true
  },
  device: {
    type: DataTypes.STRING(100),
    allowNull: true,
    comment: 'Parsed device type e.g. Mobile / Desktop / Tablet'
  },
  status: {
    type: DataTypes.ENUM('active', 'expired', 'logged_out'),
    defaultValue: 'active'
  },
  currentPage: {
    type: DataTypes.STRING(255),
    allowNull: true,
    comment: 'Active URL path on the website e.g. /materials, /tests/1'
  }
}, {
  tableName: 'user_sessions',
  timestamps: true,
  updatedAt: 'updatedAt',
  indexes: [
    { fields: ['userId'] },
    { fields: ['sessionId'] },
    { fields: ['status'] },
    { fields: ['loginAt'] }
  ]
});

module.exports = UserSession;
