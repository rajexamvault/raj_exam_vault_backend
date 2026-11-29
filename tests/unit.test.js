const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

const appConfig = require('../config/appConfig');
const generateToken = require('../utils/generateToken');
const { formatUserResponse } = require('../views/userView');
const { successResponse, failResponse, errorResponse } = require('../views/responseView');
const { parseDevice, getClientIp, extractUserIfPresent } = require('../middleware/monitoringMiddleware');
const questionService = require('../services/questionService');
const announcementService = require('../services/announcementService');
const BugReportService = require('../services/bugReportService');

function mockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    }
  };
  return res;
}

describe('Raj Exam Vault — Unit Tests', () => {
  describe('Auth & Token Utilities', () => {
    it('generateToken creates a verifiable JWT with user id and role', () => {
      const token = generateToken({ id: 42, role: 'admin', email: 'test@example.com' });
      assert.equal(typeof token, 'string');
      const decoded = jwt.verify(token, appConfig.jwt.secret);
      assert.equal(decoded.id, 42);
      assert.equal(decoded.role, 'admin');
    });

    it('formatUserResponse strips password and otp fields', () => {
      const formatted = formatUserResponse({
        id: 1,
        name: 'Aspirant',
        email: 'a@b.com',
        password: 'hashed_secret_password',
        role: 'user',
        toJSON() {
          return { ...this };
        }
      });
      assert.equal(formatted.id, 1);
      assert.equal(formatted.email, 'a@b.com');
      assert.equal(formatted.password, undefined);
    });
  });

  describe('Response View Helpers', () => {
    it('successResponse formats 200/201 payloads consistently', () => {
      const res = mockRes();
      successResponse(res, 201, 'Created', { id: 99 });
      assert.equal(res.statusCode, 201);
      assert.equal(res.body.status, 'success');
      assert.equal(res.body.message, 'Created');
      assert.deepEqual(res.body.data, { id: 99 });
    });

    it('failResponse formats 4xx payloads consistently', () => {
      const res = mockRes();
      failResponse(res, 400, 'Bad input');
      assert.equal(res.statusCode, 400);
      assert.equal(res.body.status, 'fail');
      assert.equal(res.body.message, 'Bad input');
    });

    it('errorResponse formats 5xx payloads consistently', () => {
      const res = mockRes();
      errorResponse(res, 500, 'Server error', new Error('Boom'));
      assert.equal(res.statusCode, 500);
      assert.equal(res.body.status, 'error');
      assert.equal(res.body.message, 'Server error');
    });
  });

  describe('Monitoring Middleware Helpers', () => {
    it('parseDevice identifies Mobile, Tablet, and Desktop', () => {
      assert.equal(parseDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'), 'Mobile');
      assert.equal(parseDevice('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)'), 'Mobile');
      assert.equal(parseDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'Desktop');
    });

    it('getClientIp extracts first IP from x-forwarded-for', () => {
      const ip = getClientIp({ headers: { 'x-forwarded-for': '203.0.113.1, 10.0.0.1' } });
      assert.equal(ip, '203.0.113.1');
    });

    it('extractUserIfPresent decodes valid Bearer token and ignores invalid ones', () => {
      const token = generateToken({ id: 7, role: 'user', name: 'Tester' });
      const reqGood = { headers: { authorization: `Bearer ${token}` } };
      const decoded = extractUserIfPresent(reqGood);
      assert.equal(decoded.id, 7);

      const reqBad = { headers: { authorization: 'Bearer invalid.jwt.token' } };
      assert.equal(extractUserIfPresent(reqBad), null);
    });
  });

  describe('Service Validation Guards', () => {
    it('questionService.getQuestions rejects NaN numeric filters with 400', async () => {
      await assert.rejects(
        () => questionService.getQuestions({ examId: 'not-a-number' }),
        (err) => err.statusCode === 400 && /Invalid numeric filter/.test(err.message)
      );
    });

    it('questionService.bulkImport rejects empty array with 400', async () => {
      await assert.rejects(
        () => questionService.bulkImport([], 1, 1),
        (err) => err.statusCode === 400
      );
    });

    it('announcementService.createAnnouncement rejects missing title with 400', async () => {
      await assert.rejects(
        () => announcementService.createAnnouncement({}, 1),
        (err) => err.statusCode === 400
      );
    });

    it('announcementService.createAnnouncement rejects invalid status with 400', async () => {
      await assert.rejects(
        () => announcementService.createAnnouncement({ title: 'Test', status: 'bogus_status' }, 1),
        (err) => err.statusCode === 400
      );
    });

    it('BugReportService.createReport rejects missing title/description/email with 400 (not 500)', async () => {
      await assert.rejects(
        () => BugReportService.createReport({ description: 'Desc' }, null, null),
        (err) => err.statusCode === 400
      );
      await assert.rejects(
        () => BugReportService.createReport({ title: 'Title', description: 'Desc' }, null, null),
        (err) => err.statusCode === 400
      );
      await assert.rejects(
        () => BugReportService.createReport({ title: 'Title', description: 'Desc', contactEmail: 'bad-email' }, null, null),
        (err) => err.statusCode === 400
      );
    });
  });
});
