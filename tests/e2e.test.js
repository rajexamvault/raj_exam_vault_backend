const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
require('dotenv').config();

const { User, Otp, TestAttempt, UserSession, ApiLog, sequelize } = require('../models');

const BASE_URL = process.env.TEST_BASE_URL || `http://localhost:${process.env.PORT || 5000}`;

async function api(path, { method = 'GET', token = null, body = null, headers = {} } = {}) {
  const opts = {
    method,
    headers: {
      ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers
    }
  };
  if (body) {
    opts.body = body instanceof FormData ? body : JSON.stringify(body);
  }
  const res = await fetch(`${BASE_URL}${path}`, opts);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, ok: res.ok, json, headers: res.headers };
}

describe('Raj Exam Vault — End-to-End API & User Journey Suite', { timeout: 120000 }, () => {
  const ts = Date.now();
  const userEmail = `e2e_user_${ts}@example.com`;
  const userPassword = 'UserPass@123';
  const userNewPassword = 'UserPass@456';
  const superAdminEmail = `e2e_superadmin_${ts}@example.com`;
  const superAdminPassword = 'SuperPass@123';
  const adminEmail = `e2e_admin_${ts}@example.com`;

  let userToken = null;
  let userId = null;
  let userSessionId = null;
  let superAdminToken = null;
  let superAdminId = null;
  let createdAdminId = null;

  let examId = null;
  let stageId = null;
  let subjectId = null;
  let topicId = null;
  let syllabusItemId = null;
  let questionId = null;
  let bulkQuestionIds = [];
  let mockTestId = null;
  let attemptId = null;
  let materialId = null;
  let currentAffairId = null;
  let announcementId = null;
  let bugReportId = null;
  let bookmarkId = null;

  after(async () => {
    // Best-effort cleanup of any remaining test records
    try {
      if (attemptId) await TestAttempt.destroy({ where: { id: attemptId } });
      if (mockTestId) await api(`/api/tests/${mockTestId}`, { method: 'DELETE', token: superAdminToken });
      if (questionId) await api(`/api/questions/${questionId}`, { method: 'DELETE', token: superAdminToken });
      if (bulkQuestionIds.length > 0) {
        await api('/api/questions/bulk-delete', { method: 'POST', token: superAdminToken, body: { ids: bulkQuestionIds } });
      }
      if (materialId) await api(`/api/materials/${materialId}`, { method: 'DELETE', token: superAdminToken });
      if (currentAffairId) await api(`/api/current-affairs/${currentAffairId}`, { method: 'DELETE', token: superAdminToken });
      if (announcementId) await api(`/api/announcements/${announcementId}`, { method: 'DELETE', token: superAdminToken });
      if (bugReportId) await api(`/api/reports/${bugReportId}`, { method: 'DELETE', token: superAdminToken });
      if (syllabusItemId) await api(`/api/syllabus/items/${syllabusItemId}`, { method: 'DELETE', token: superAdminToken });
      if (topicId) await api(`/api/syllabus/topics/${topicId}`, { method: 'DELETE', token: superAdminToken });
      if (subjectId) await api(`/api/syllabus/subjects/${subjectId}`, { method: 'DELETE', token: superAdminToken });
      if (stageId) await api(`/api/syllabus/stages/${stageId}`, { method: 'DELETE', token: superAdminToken });
      if (examId) await api(`/api/exams/${examId}`, { method: 'DELETE', token: superAdminToken });
      if (createdAdminId) await User.destroy({ where: { id: createdAdminId } });
      if (userId) {
        await UserSession.destroy({ where: { userId } });
        await User.destroy({ where: { id: userId } });
      }
      if (superAdminId) {
        await UserSession.destroy({ where: { userId: superAdminId } });
        await User.destroy({ where: { id: superAdminId } });
      }
      await Otp.destroy({ where: { email: [userEmail, adminEmail] } });
      await sequelize.close();
    } catch (err) {
      console.warn('Cleanup warning:', err.message);
    }
  });

  // ── 1. HEALTH & ROOT ────────────────────────────────────────────────────────
  describe('1. Health & Root Endpoints', () => {
    it('GET / returns running status', async () => {
      const r = await api('/');
      assert.equal(r.status, 200);
      assert.equal(r.json.status, 'success');
    });

    it('GET /api/health returns healthy DB status', async () => {
      const r = await api('/api/health');
      assert.equal(r.status, 200);
      assert.equal(r.json.status, 'healthy');
      assert.equal(r.json.database.status, 'connected');
    });

    it('GET /api/nonexistent-route returns 404 JSON', async () => {
      const r = await api('/api/nonexistent-route-xyz');
      assert.equal(r.status, 404);
    });
  });

  // ── 2. AUTHENTICATION & USER ONBOARDING ─────────────────────────────────────
  describe('2. Auth Flow (Signup -> OTP -> Login -> Password Reset)', () => {
    it('POST /api/auth/signup validates missing fields (400)', async () => {
      const r = await api('/api/auth/signup', { method: 'POST', body: { email: userEmail } });
      assert.equal(r.status, 400);
    });

    it('POST /api/auth/signup registers user and creates OTP', async () => {
      const r = await api('/api/auth/signup', {
        method: 'POST',
        body: { name: 'E2E Test Aspirant', email: userEmail, password: userPassword }
      });
      assert.equal(r.status, 201);
      assert.equal(r.json.data.email, userEmail);
    });

    it('POST /api/auth/resend-signup-otp issues a fresh OTP', async () => {
      const r = await api('/api/auth/resend-signup-otp', {
        method: 'POST',
        body: { email: userEmail }
      });
      assert.equal(r.status, 200);
    });

    it('POST /api/auth/verify-signup-otp rejects wrong OTP and accepts valid OTP', async () => {
      const bad = await api('/api/auth/verify-signup-otp', {
        method: 'POST',
        body: { email: userEmail, otp: '000000' }
      });
      assert.equal(bad.status, 400);

      const otpRecord = await Otp.findOne({
        where: { email: userEmail, purpose: 'SIGNUP_VERIFICATION', isUsed: false },
        order: [['id', 'DESC']]
      });
      assert.ok(otpRecord, 'OTP record should exist in DB');

      const good = await api('/api/auth/verify-signup-otp', {
        method: 'POST',
        body: { email: userEmail, otp: otpRecord.otp }
      });
      assert.equal(good.status, 200);
      assert.ok(good.json.data.token);
      userId = good.json.data.user.id;
    });

    it('POST /api/auth/login rejects bad password and succeeds with valid credentials', async () => {
      const bad = await api('/api/auth/login', {
        method: 'POST',
        body: { email: userEmail, password: 'WrongPassword!' }
      });
      assert.equal(bad.status, 401);

      const good = await api('/api/auth/login', {
        method: 'POST',
        body: { email: userEmail, password: userPassword }
      });
      assert.equal(good.status, 200);
      userToken = good.json.data.token;
      userSessionId = good.json.data.sessionId;
      assert.ok(userToken);
    });

    it('GET /api/user/check-username checks availability', async () => {
      const r = await api(`/api/user/check-username?username=e2e_user_${ts}`);
      assert.equal(r.status, 200);
    });

    it('Forgot password -> Verify Reset OTP -> Reset Password -> Login', async () => {
      const f = await api('/api/auth/forgot-password', {
        method: 'POST',
        body: { email: userEmail }
      });
      assert.equal(f.status, 200);

      const otpRecord = await Otp.findOne({
        where: { email: userEmail, purpose: 'PASSWORD_RESET', isUsed: false },
        order: [['id', 'DESC']]
      });
      assert.ok(otpRecord, 'Password reset OTP should exist in DB');

      const v = await api('/api/auth/verify-reset-otp', {
        method: 'POST',
        body: { email: userEmail, otp: otpRecord.otp }
      });
      assert.equal(v.status, 200);

      const reset = await api('/api/auth/reset-password', {
        method: 'POST',
        body: { email: userEmail, otp: otpRecord.otp, newPassword: userNewPassword }
      });
      assert.equal(reset.status, 200);

      const loginNew = await api('/api/auth/login', {
        method: 'POST',
        body: { email: userEmail, password: userNewPassword }
      });
      assert.equal(loginNew.status, 200);
      userToken = loginNew.json.data.token;
    });
  });

  // ── 3. USER PROFILE & PROTECTED GUARD ───────────────────────────────────────
  describe('3. User Profile & Auth Guard', () => {
    it('GET /api/user/me rejects unauthenticated requests (401)', async () => {
      const r = await api('/api/user/me');
      assert.equal(r.status, 401);
    });

    it('GET /api/user/me returns authenticated user', async () => {
      const r = await api('/api/user/me', { token: userToken });
      assert.equal(r.status, 200);
      assert.equal(r.json.data.user.email, userEmail);
    });

    it('PUT /api/user/profile updates user profile', async () => {
      const r = await api('/api/user/profile', {
        method: 'PUT',
        token: userToken,
        body: { name: 'E2E Updated Aspirant', bio: 'Preparing for RAS', targetExam: 'RPSC RAS' }
      });
      assert.equal(r.status, 200);
    });

    it('PUT /api/user/change-password changes password', async () => {
      const r = await api('/api/user/change-password', {
        method: 'PUT',
        token: userToken,
        body: { currentPassword: userNewPassword, newPassword: userPassword }
      });
      assert.equal(r.status, 200);
    });
  });

  // ── 4. SUPERADMIN BOOTSTRAP & ADMIN MANAGEMENT ──────────────────────────────
  describe('4. SuperAdmin Bootstrap, RBAC & User Management', () => {
    it('POST /api/auth/setup-superadmin creates test superadmin', async () => {
      const r = await api('/api/auth/setup-superadmin', {
        method: 'POST',
        body: { name: 'E2E SuperAdmin', email: superAdminEmail, password: superAdminPassword }
      });
      assert.equal(r.status, 201);
      superAdminToken = r.json.data.token;
      superAdminId = r.json.data.user.id;
      assert.ok(superAdminToken);
    });

    it('Aspirant user is forbidden from GET /api/superadmin/stats (403)', async () => {
      const r = await api('/api/superadmin/stats', { token: userToken });
      assert.equal(r.status, 403);
    });

    it('GET /api/superadmin/stats returns KPIs', async () => {
      const r = await api('/api/superadmin/stats', { token: superAdminToken });
      assert.equal(r.status, 200);
    });

    it('GET /api/superadmin/roles & /permissions return RBAC data', async () => {
      const roles = await api('/api/superadmin/roles', { token: superAdminToken });
      assert.equal(roles.status, 200);
      const perms = await api('/api/superadmin/permissions', { token: superAdminToken });
      assert.equal(perms.status, 200);
    });

    it('SuperAdmin can create, list, toggle, and delete an admin', async () => {
      const create = await api('/api/superadmin/admins', {
        method: 'POST',
        token: superAdminToken,
        body: { name: 'E2E Temp Admin', email: adminEmail, role: 'admin' }
      });
      assert.equal(create.status, 201);
      createdAdminId = create.json.data?.admin?.id || create.json.data?.user?.id || create.json.data?.id;
      assert.ok(createdAdminId, 'Created admin ID should be returned');

      const list = await api('/api/superadmin/admins', { token: superAdminToken });
      assert.equal(list.status, 200);

      const toggle = await api(`/api/superadmin/admins/${createdAdminId}/status`, {
        method: 'PUT',
        token: superAdminToken,
        body: { status: 'inactive' }
      });
      assert.equal(toggle.status, 200);

      const del = await api(`/api/superadmin/admins/${createdAdminId}`, {
        method: 'DELETE',
        token: superAdminToken
      });
      assert.equal(del.status, 200);
      createdAdminId = null;
    });

    it('SuperAdmin can list and inspect users', async () => {
      const list = await api('/api/superadmin/users', { token: superAdminToken });
      assert.equal(list.status, 200);

      const detail = await api(`/api/superadmin/users/${userId}`, { token: superAdminToken });
      assert.equal(detail.status, 200);
    });
  });

  // ── 5. EXAMS & SYLLABUS HIERARCHY ───────────────────────────────────────────
  describe('5. Exams & Syllabus Hierarchy CRUD', () => {
    it('POST /api/exams creates an exam & GET /api/exams lists it', async () => {
      const create = await api('/api/exams', {
        method: 'POST',
        token: superAdminToken,
        body: {
          title: `E2E Test Exam ${ts}`,
          shortName: `E2E${ts}`,
          category: 'RPSC',
          conductingBody: 'RPSC',
          description: 'Automated E2E test exam',
          status: 'active',
          subjects: ['General Studies E2E']
        }
      });
      assert.equal(create.status, 201);
      examId = create.json.data?.exam?.id || create.json.data?.id;
      assert.ok(examId);

      const list = await api('/api/exams');
      assert.equal(list.status, 200);

      const one = await api(`/api/exams/${examId}`);
      assert.equal(one.status, 200);

      const upd = await api(`/api/exams/${examId}`, {
        method: 'PUT',
        token: superAdminToken,
        body: { description: 'Updated E2E exam description' }
      });
      assert.equal(upd.status, 200);
    });

    it('Syllabus Stage -> Subject -> Topic -> Item CRUD & Tree', async () => {
      const st = await api(`/api/syllabus/stages/${examId}`, {
        method: 'POST',
        token: superAdminToken,
        body: { name: 'Prelims E2E', stageOrder: 1, durationMinutes: 120, totalMarks: 100 }
      });
      assert.equal(st.status, 201);
      stageId = st.json.data?.stage?.id || st.json.data?.id;
      assert.ok(stageId);

      const getSt = await api(`/api/syllabus/stages/${examId}`);
      assert.equal(getSt.status, 200);

      const updSt = await api(`/api/syllabus/stages/${stageId}`, {
        method: 'PUT',
        token: superAdminToken,
        body: { name: 'Prelims E2E Updated' }
      });
      assert.equal(updSt.status, 200);

      const sub = await api('/api/syllabus/subjects', {
        method: 'POST',
        token: superAdminToken,
        body: { examId, stageId, name: 'Rajasthan History E2E', code: `RH-${ts}`, totalMarks: 50 }
      });
      assert.equal(sub.status, 201);
      subjectId = sub.json.data?.subject?.id || sub.json.data?.id;
      assert.ok(subjectId);

      const getSubByStage = await api(`/api/syllabus/subjects/${stageId}`);
      assert.equal(getSubByStage.status, 200);

      const getSubByExam = await api(`/api/syllabus/exam-subjects/${examId}`);
      assert.equal(getSubByExam.status, 200);

      const getExamSub = await api(`/api/exams/${examId}/subjects`);
      assert.equal(getExamSub.status, 200);

      const top = await api('/api/syllabus/topics', {
        method: 'POST',
        token: superAdminToken,
        body: { subjectId, name: 'Mewar Dynasty E2E', difficultyLevel: 'medium' }
      });
      assert.equal(top.status, 201);
      topicId = top.json.data?.topic?.id || top.json.data?.id;
      assert.ok(topicId);

      const getTop = await api(`/api/syllabus/topics/${subjectId}`);
      assert.equal(getTop.status, 200);

      const item = await api('/api/syllabus/items', {
        method: 'POST',
        token: superAdminToken,
        body: { examId, stageId, subjectId, topicId, title: 'Maharana Pratap E2E', importance: 'high' }
      });
      assert.equal(item.status, 201);
      syllabusItemId = item.json.data?.item?.id || item.json.data?.id;
      assert.ok(syllabusItemId);

      const getItems = await api(`/api/syllabus/items?topicId=${topicId}`);
      assert.equal(getItems.status, 200);

      const tree = await api(`/api/syllabus/tree/${examId}`);
      assert.equal(tree.status, 200);
    });
  });

  // ── 6. QUESTION BANK (SINGLE + BULK IMPORT + READ + UPDATE) ─────────────────
  describe('6. Question Bank CRUD & Bulk Import', () => {
    it('POST /api/questions creates a bilingual question', async () => {
      const r = await api('/api/questions', {
        method: 'POST',
        token: superAdminToken,
        body: {
          examId,
          subjectId,
          topicId,
          questionHindi: 'हल्दीघाटी का युद्ध कब हुआ था?',
          questionEnglish: 'When did the Battle of Haldighati take place?',
          options: [
            { id: 'A', textHindi: '1576', textEnglish: '1576', isCorrect: true },
            { id: 'B', textHindi: '1527', textEnglish: '1527', isCorrect: false },
            { id: 'C', textHindi: '1544', textEnglish: '1544', isCorrect: false },
            { id: 'D', textHindi: '1568', textEnglish: '1568', isCorrect: false }
          ],
          correctAnswer: 'A',
          difficultyLevel: 'easy',
          marks: 2.0,
          negativeMarks: 0.66
        }
      });
      assert.equal(r.status, 201);
      questionId = r.json.data?.question?.id || r.json.data?.id;
      assert.ok(questionId);
    });

    it('POST /api/questions/bulk-import imports multiple questions with flexible answer formats', async () => {
      const r = await api('/api/questions/bulk-import', {
        method: 'POST',
        token: superAdminToken,
        body: {
          examId,
          subjectId,
          topicId,
          questions: [
            {
              questionEnglish: 'Capital of Rajasthan?',
              options: ['Jodhpur', 'Jaipur', 'Udaipur', 'Kota'],
              answer: 'B'
            },
            {
              questionEnglish: 'Pink City?',
              options: [
                { id: 'A', textEnglish: 'Ajmer', isCorrect: false },
                { id: 'B', textEnglish: 'Bikaner', isCorrect: false },
                { id: 'C', textEnglish: 'Jaipur', isCorrect: true },
                { id: 'D', textEnglish: 'Alwar', isCorrect: false }
              ]
            }
          ]
        }
      });
      assert.equal(r.status, 201);
      bulkQuestionIds = r.json.data?.questionIds || [];
      assert.equal(bulkQuestionIds.length, 2);
    });

    it('GET /api/questions, /stats, /random-sample, /:id and PUT /:id work', async () => {
      const list = await api(`/api/questions?examId=${examId}`);
      assert.equal(list.status, 200);

      const stats = await api('/api/questions/stats');
      assert.equal(stats.status, 200);

      const sample = await api(`/api/questions/random-sample?examId=${examId}&limit=2`);
      assert.equal(sample.status, 200);

      const one = await api(`/api/questions/${questionId}`);
      assert.equal(one.status, 200);

      const upd = await api(`/api/questions/${questionId}`, {
        method: 'PUT',
        token: superAdminToken,
        body: { difficultyLevel: 'medium' }
      });
      assert.equal(upd.status, 200);
    });
  });

  // ── 7. MOCK TESTS & STUDENT ATTEMPT FLOW ────────────────────────────────────
  describe('7. Mock Tests & Student Exam Engine (Start -> Submit -> Leaderboard)', () => {
    it('Admin creates mock test and maps questions', async () => {
      const create = await api('/api/tests', {
        method: 'POST',
        token: superAdminToken,
        body: {
          examId,
          subjectId,
          topicId,
          title: `E2E Mock Test ${ts}`,
          description: 'End-to-end test',
          durationMinutes: 30,
          totalMarks: 10,
          totalQuestions: 3,
          negativeMarking: 0.33,
          isFree: true,
          status: 'published',
          testType: 'topic_wise'
        }
      });
      assert.equal(create.status, 201);
      mockTestId = create.json.data?.mockTest?.id || create.json.data?.id;
      assert.ok(mockTestId);

      const addQ = await api(`/api/tests/${mockTestId}/add-questions`, {
        method: 'POST',
        token: superAdminToken,
        body: { questionIds: [questionId, ...bulkQuestionIds] }
      });
      assert.equal(addQ.status, 200);

      const getOne = await api(`/api/tests/${mockTestId}`);
      assert.equal(getOne.status, 200);
    });

    it('Aspirant starts test, submits answers, and views leaderboard & vault analytics', async () => {
      const start = await api(`/api/tests/${mockTestId}/start`, {
        method: 'POST',
        token: userToken
      });
      assert.equal(start.status, 200);
      attemptId = start.json.data?.attempt?.id || start.json.data?.attemptId;
      assert.ok(attemptId, 'Attempt ID should be returned on start');

      const submit = await api(`/api/tests/attempts/${attemptId}/submit`, {
        method: 'POST',
        token: userToken,
        body: {
          answers: {
            [questionId]: 'A',
            [bulkQuestionIds[0]]: 'B',
            [bulkQuestionIds[1]]: 'A' // intentionally wrong
          },
          timeTakenSeconds: 45
        }
      });
      assert.equal(submit.status, 200);

      const lb = await api(`/api/tests/${mockTestId}/leaderboard`);
      assert.equal(lb.status, 200);

      const vaultStats = await api('/api/user/vault/stats', { token: userToken });
      assert.equal(vaultStats.status, 200);

      const vaultAttempts = await api('/api/user/vault/attempts', { token: userToken });
      assert.equal(vaultAttempts.status, 200);

      const strengths = await api('/api/user/vault/subject-strengths', { token: userToken });
      assert.equal(strengths.status, 200);
    });

    it('Aspirant can bookmark and unbookmark a question in vault', async () => {
      const toggle = await api('/api/user/vault/bookmarks', {
        method: 'POST',
        token: userToken,
        body: { itemType: 'question', itemId: questionId, notes: 'Important battle date' }
      });
      assert.ok(toggle.status === 200 || toggle.status === 201);

      const list = await api('/api/user/vault/bookmarks', { token: userToken });
      assert.equal(list.status, 200);
      const bms = list.json.data?.bookmarks || list.json.data || [];
      if (Array.isArray(bms) && bms.length > 0) {
        bookmarkId = bms[0].id;
        const del = await api(`/api/user/vault/bookmarks/${bookmarkId}`, {
          method: 'DELETE',
          token: userToken
        });
        assert.equal(del.status, 200);
      }
    });

    it('Admin can remove a question from mock test and update test', async () => {
      const upd = await api(`/api/tests/${mockTestId}`, {
        method: 'PUT',
        token: superAdminToken,
        body: { title: `E2E Mock Test Updated ${ts}` }
      });
      assert.equal(upd.status, 200);

      const rem = await api(`/api/tests/${mockTestId}/questions/${questionId}`, {
        method: 'DELETE',
        token: superAdminToken
      });
      assert.equal(rem.status, 200);
    });
  });

  // ── 8. STUDY MATERIALS ──────────────────────────────────────────────────────
  describe('8. Study Materials CRUD & Tracking', () => {
    it('Create, read, track view/download, update, delete study material', async () => {
      const create = await api('/api/materials', {
        method: 'POST',
        token: superAdminToken,
        body: {
          examId,
          subjectId,
          title: `E2E Study Notes ${ts}`,
          description: 'Test notes PDF',
          materialType: 'notes',
          fileUrl: 'https://example.com/e2e-notes.pdf',
          isFree: true
        }
      });
      assert.equal(create.status, 201);
      materialId = create.json.data?.material?.id || create.json.data?.id;
      assert.ok(materialId);

      const list = await api('/api/materials');
      assert.equal(list.status, 200);

      const one = await api(`/api/materials/${materialId}`);
      assert.equal(one.status, 200);

      const view = await api(`/api/materials/view/${materialId}`, { method: 'POST' });
      assert.equal(view.status, 200);

      const dl = await api(`/api/materials/download/${materialId}`, { method: 'POST' });
      assert.equal(dl.status, 200);

      const upd = await api(`/api/materials/${materialId}`, {
        method: 'PUT',
        token: superAdminToken,
        body: { title: `E2E Study Notes Updated ${ts}` }
      });
      assert.equal(upd.status, 200);

      const del = await api(`/api/materials/${materialId}`, {
        method: 'DELETE',
        token: superAdminToken
      });
      assert.equal(del.status, 200);
      materialId = null;
    });
  });

  // ── 9. CURRENT AFFAIRS ──────────────────────────────────────────────────────
  describe('9. Current Affairs CRUD & Tracking', () => {
    it('Create, read, digest, stats, view, like, update, delete current affair', async () => {
      const create = await api('/api/current-affairs', {
        method: 'POST',
        token: superAdminToken,
        body: {
          titleEnglish: `E2E Rajasthan Current Affair ${ts}`,
          summaryEnglish: 'Test summary',
          contentEnglish: 'Detailed current affairs content for E2E testing.',
          category: 'rajasthan',
          date: '2026-11-29',
          status: 'published'
        }
      });
      assert.equal(create.status, 201);
      currentAffairId = create.json.data?.currentAffair?.id || create.json.data?.article?.id || create.json.data?.id;
      assert.ok(currentAffairId);

      assert.equal((await api('/api/current-affairs')).status, 200);
      assert.equal((await api('/api/current-affairs/digest')).status, 200);
      assert.equal((await api('/api/current-affairs/stats')).status, 200);
      assert.equal((await api(`/api/current-affairs/${currentAffairId}`)).status, 200);
      assert.equal((await api(`/api/current-affairs/view/${currentAffairId}`, { method: 'POST' })).status, 200);
      assert.equal((await api(`/api/current-affairs/like/${currentAffairId}`, { method: 'POST' })).status, 200);
      assert.equal((await api(`/api/current-affairs/${currentAffairId}`, {
        method: 'PUT',
        token: superAdminToken,
        body: { summary: 'Updated E2E summary' }
      })).status, 200);
      assert.equal((await api(`/api/current-affairs/${currentAffairId}`, {
        method: 'DELETE',
        token: superAdminToken
      })).status, 200);
      currentAffairId = null;
    });
  });

  // ── 10. ANNOUNCEMENTS ───────────────────────────────────────────────────────
  describe('10. Announcements CRUD & Flash Ticker', () => {
    it('Create, read, flash-ticker, stats, update, delete announcement', async () => {
      const create = await api('/api/announcements', {
        method: 'POST',
        token: superAdminToken,
        body: {
          title: `E2E Notification ${ts}`,
          content: 'E2E exam date announced.',
          category: 'notification',
          priority: 'high',
          isFlashTicker: true,
          status: 'published'
        }
      });
      assert.equal(create.status, 201);
      announcementId = create.json.data?.announcement?.id || create.json.data?.id;
      assert.ok(announcementId);

      assert.equal((await api('/api/announcements')).status, 200);
      assert.equal((await api('/api/announcements/flash-ticker')).status, 200);
      assert.equal((await api('/api/announcements/stats')).status, 200);
      assert.equal((await api(`/api/announcements/${announcementId}`)).status, 200);
      assert.equal((await api(`/api/announcements/${announcementId}`, {
        method: 'PUT',
        token: superAdminToken,
        body: { priority: 'medium' }
      })).status, 200);
      assert.equal((await api(`/api/announcements/${announcementId}`, {
        method: 'DELETE',
        token: superAdminToken
      })).status, 200);
      announcementId = null;
    });
  });

  // ── 11. UNIVERSAL SEARCH ────────────────────────────────────────────────────
  describe('11. Universal Search & Suggestions', () => {
    it('GET /api/search & /api/search/suggest return results', async () => {
      const s = await api('/api/search?q=E2E');
      assert.equal(s.status, 200);
      const sug = await api('/api/search/suggest?q=E2E');
      assert.equal(sug.status, 200);
    });
  });

  // ── 12. BUG REPORTS ─────────────────────────────────────────────────────────
  describe('12. Bug Reports Flow', () => {
    it('User submits report -> views my reports -> Admin inspects, updates & deletes', async () => {
      const create = await api('/api/reports', {
        method: 'POST',
        token: userToken,
        body: {
          title: `E2E Bug ${ts}`,
          description: 'Testing bug report endpoint',
          category: 'ui',
          severity: 'low',
          pageUrl: 'http://localhost:3000/exams'
        }
      });
      assert.equal(create.status, 201);
      bugReportId = create.json.data?.report?.id || create.json.data?.id;
      assert.ok(bugReportId);

      assert.equal((await api('/api/reports/my', { token: userToken })).status, 200);
      assert.equal((await api('/api/reports/stats', { token: superAdminToken })).status, 200);
      assert.equal((await api('/api/reports', { token: superAdminToken })).status, 200);
      assert.equal((await api(`/api/reports/${bugReportId}`, { token: superAdminToken })).status, 200);
      assert.equal((await api(`/api/reports/${bugReportId}`, {
        method: 'PATCH',
        token: superAdminToken,
        body: { status: 'resolved', adminNotes: 'Resolved in E2E test' }
      })).status, 200);
      assert.equal((await api(`/api/reports/${bugReportId}`, {
        method: 'DELETE',
        token: superAdminToken
      })).status, 200);
      bugReportId = null;
    });
  });

  // ── 13. MONITORING & SESSION TELEMETRY ──────────────────────────────────────
  describe('13. Monitoring & Telemetry Endpoints', () => {
    it('Heartbeat, stats, realtime, server, database, logs, sessions, analytics', async () => {
      const hb = await api('/api/monitoring/heartbeat', {
        method: 'POST',
        token: userToken,
        headers: userSessionId ? { 'x-session-id': userSessionId } : {},
        body: { sessionId: userSessionId, page: '/mock-tests' }
      });
      assert.equal(hb.status, 200);

      assert.equal((await api('/api/monitoring/stats', { token: superAdminToken })).status, 200);
      assert.equal((await api('/api/monitoring/realtime', { token: superAdminToken })).status, 200);
      assert.equal((await api('/api/monitoring/server', { token: superAdminToken })).status, 200);
      assert.equal((await api('/api/monitoring/database', { token: superAdminToken })).status, 200);
      assert.equal((await api('/api/monitoring/api-logs?limit=5', { token: superAdminToken })).status, 200);
      assert.equal((await api('/api/monitoring/api-analytics', { token: superAdminToken })).status, 200);
      assert.equal((await api('/api/monitoring/slow-apis', { token: superAdminToken })).status, 200);
      assert.equal((await api('/api/monitoring/sessions?limit=5', { token: superAdminToken })).status, 200);
      assert.equal((await api('/api/monitoring/user-activity?limit=5', { token: superAdminToken })).status, 200);
      assert.equal((await api('/api/monitoring/logs', { token: superAdminToken })).status, 200);

      const close = await api('/api/monitoring/session/close', {
        method: 'POST',
        body: { sessionId: userSessionId }
      });
      assert.equal(close.status, 200);

      const logout = await api('/api/auth/logout', {
        method: 'POST',
        token: userToken,
        body: { sessionId: userSessionId }
      });
      assert.equal(logout.status, 200);
    });
  });
});
