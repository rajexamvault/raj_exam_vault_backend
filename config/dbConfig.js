const { Sequelize } = require('sequelize');
const appConfig = require('./appConfig');

const sequelizeOptions = {
  host: appConfig.db.host,
  port: appConfig.db.port,
  dialect: appConfig.db.dialect,
  logging: appConfig.db.logging,
  timezone: '+05:30', // Indian Standard Time (IST)
  define: {
    charset: 'utf8mb4',
    collate: 'utf8mb4_unicode_ci',
    timestamps: true,
    underscored: false
  },
  pool: appConfig.db.pool
};

if (appConfig.db.ssl) {
  sequelizeOptions.dialectOptions = {
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
    ssl: {
      require: true,
      rejectUnauthorized: false
    }
  };
} else {
  sequelizeOptions.dialectOptions = {
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000
  };
}

const sequelize = new Sequelize(
  appConfig.db.name,
  appConfig.db.user,
  appConfig.db.password,
  sequelizeOptions
);

module.exports = sequelize;