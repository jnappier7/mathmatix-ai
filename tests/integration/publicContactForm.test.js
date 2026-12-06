/**
 * Someone with NO account can reach us.
 *
 * Site audit, 2026-12-06: every public "Contact Us" / "Request a Teacher
 * Account" / "school license" link led to a page that redirected signed-out
 * visitors to the login screen. Teachers cannot self-register, so the one
 * instruction they were given could not be followed.
 */
const fs = require('fs');
const path = require('path');
const express = require('express');
const supertest = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

jest.mock('../../utils/emailService', () => ({
  sendComposedNotification: jest.fn(async () => ({ success: true })),
}));
const { sendComposedNotification } = require('../../utils/emailService');
const ContactRequest = require('../../models/contactRequest');
const contact = require('../../routes/contact');

let mongod;
let hit = 0;
const app = () => {
  const a = express();
  // One address per request, so the form's 5-an-hour limit (tested below) does
  // not decide the other cases.
  a.set('trust proxy', true);
  a.use((req, _res, next) => { if (!req.headers['x-forwarded-for']) req.headers['x-forwarded-for'] = `10.0.${Math.floor(hit / 250)}.${(hit++ % 250) + 1}`; next(); });
  a.use(express.json());
  a.use((req, _res, next) => { req.isAuthenticated = () => false; next(); });
  a.use('/api/contact', contact);
  return a;
};
const GOOD = { name: 'Dana Ruiz', email: 'Dana@Example.com', topic: 'teacher-account', school: 'Lincoln Middle', message: 'I teach 7th grade math and would like an account.' };

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  process.env.SUPPORT_ESCALATION_EMAIL = 'owner@example.com';
});
afterAll(async () => { await mongoose.disconnect(); if (mongod) await mongod.stop(); });
beforeEach(async () => { await ContactRequest.deleteMany({}); sendComposedNotification.mockClear(); });

describe('POST /api/contact (no account)', () => {
  test('stores the request and emails the owner', async () => {
    const res = await supertest(app()).post('/api/contact').send(GOOD).expect(201);
    expect(res.body).toEqual({ success: true });
    const saved = await ContactRequest.find({}).lean();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ name: 'Dana Ruiz', email: 'dana@example.com', topic: 'teacher-account', school: 'Lincoln Middle', status: 'new' });
    expect(sendComposedNotification).toHaveBeenCalledTimes(1);
    const [to, subject] = sendComposedNotification.mock.calls[0];
    expect(to).toBe('owner@example.com');
    expect(subject).toMatch(/Teacher account request: Dana Ruiz/);
  });

  test('markup in a message is escaped in the email', async () => {
    await supertest(app()).post('/api/contact').send({ ...GOOD, topic: 'question', message: 'hello <script>alert(1)</script> there' }).expect(201);
    const html = sendComposedNotification.mock.calls[0][2];
    expect(html).not.toMatch(/<script>/);
    expect(html).toMatch(/&lt;script&gt;/);
  });

  test.each([
    [{ ...GOOD, name: '' }, /name/],
    [{ ...GOOD, email: 'not-an-email' }, /email/],
    [{ ...GOOD, message: 'hi' }, /more/],
    [{ ...GOOD, school: '' }, /school/],
  ])('rejects an incomplete request', async (body, why) => {
    const res = await supertest(app()).post('/api/contact').send(body).expect(400);
    expect(res.body.message).toMatch(why);
    expect(await ContactRequest.countDocuments()).toBe(0);
  });

  test('a filled honeypot is accepted and dropped', async () => {
    await supertest(app()).post('/api/contact').send({ ...GOOD, website: 'http://spam.example' }).expect(201);
    expect(await ContactRequest.countDocuments()).toBe(0);
    expect(sendComposedNotification).not.toHaveBeenCalled();
  });

  test('an unknown topic is filed as a question; the admin list needs an admin', async () => {
    await supertest(app()).post('/api/contact').send({ ...GOOD, topic: 'weird', school: '' }).expect(201);
    expect((await ContactRequest.findOne({}).lean()).topic).toBe('question');
    await supertest(app()).get('/api/contact/admin').expect(401);
  });
});

describe('abuse', () => {
  test('one connection gets five messages an hour', async () => {
    const a = app();
    const codes = [];
    for (let i = 0; i < 6; i++) {
      codes.push((await supertest(a).post('/api/contact').set('X-Forwarded-For', '203.0.113.9').send(GOOD)).status);
    }
    expect(codes).toEqual([201, 201, 201, 201, 201, 429]);
  });
});

describe('wiring', () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, '../..', p), 'utf8');
  test('the route is mounted with the public routes, above the /api auth catch-alls', () => {
    const src = read('config/routes.js');
    const at = src.indexOf("app.use('/api/contact'");
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(src.indexOf("app.use('/api/support', isAuthenticated"));
  });
  test('the page shows a form to a signed-out visitor instead of redirecting to login', () => {
    const js = read('public/js/contact-support.js');
    expect(js).toMatch(/res\.status === 401 \|\| res\.status === 403\) showGuestContact\(\)/);
    expect(js).not.toMatch(/window\.location\.href = '\/login\.html/);
    expect(read('public/contact-support.html')).toMatch(/id="guest-form"/);
  });
});
