/**
 * A parent can approve their under-13 child FROM THE DASHBOARD.
 *
 * Site audit, 2026-12-06: a parent invited their 12-year-old, the child signed
 * up and was locked behind "ask a parent to approve", and the parent's
 * dashboard — open in the next tab — showed nothing about it and offered no
 * way to approve. The only path was an emailed link. The endpoint
 * (POST /api/consent/grant/parent) existed; no page called it, and it accepted
 * a parent account whose own email had never been confirmed.
 */
const express = require('express');
const supertest = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const User = require('../../models/user');
const { evaluateOwnConsent } = require('../../middleware/consentGate');

let mongod;
let actingAs = null;

function makeApp() {
    const app = express();
    app.use(express.json());
    app.use(async (req, _res, next) => {
        req.user = actingAs ? await User.findById(actingAs) : null;
        req.isAuthenticated = () => !!req.user;
        next();
    });
    app.use('/api/parent', require('../../routes/parent'));
    app.use('/api/consent', require('../../routes/consent'));
    return app;
}

const yearsAgo = (n) => new Date(Date.now() - n * 365.25 * 24 * 60 * 60 * 1000);
let n = 0;
async function makeUser(extra) {
    n += 1;
    return User.create({
        username: `u${n}_${Date.now()}`, email: `u${n}_${Date.now()}@example.com`, passwordHash: 'x',
        firstName: 'Test', lastName: 'User', ...extra,
    });
}

beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
});
afterAll(async () => {
    await mongoose.disconnect();
    if (mongod) await mongod.stop();
});

describe('parent dashboard: approving an under-13 child', () => {
    let app, parent, kid, teen;

    beforeEach(async () => {
        app = makeApp();
        kid = await makeUser({ firstName: 'Kid', role: 'student', roles: ['student'], dateOfBirth: yearsAgo(11) });
        teen = await makeUser({ firstName: 'Teen', role: 'student', roles: ['student'], dateOfBirth: yearsAgo(15) });
        parent = await makeUser({ firstName: 'Pat', role: 'parent', roles: ['parent'], emailVerified: true, children: [kid._id, teen._id] });
        actingAs = parent._id;
    });

    test('the children list flags the child who is waiting — and only that one', async () => {
        const res = await supertest(app).get('/api/parent/children').expect(200);
        const byName = Object.fromEntries(res.body.map((c) => [c.firstName, c]));
        expect(byName.Kid.needsParentConsent).toBe(true);
        expect(byName.Kid.parentEmailVerified).toBe(true);
        expect(byName.Teen.needsParentConsent).toBeUndefined();
    });

    test('the list does not send the consent record or the date of birth', async () => {
        const res = await supertest(app).get('/api/parent/children').expect(200);
        for (const c of res.body) {
            expect(c.dateOfBirth).toBeUndefined();
            expect(c.privacyConsent).toBeUndefined();
            expect(c.hasParentalConsent).toBeUndefined();
            expect(c.firstName).toBeTruthy();
            expect(c._id).toBeTruthy();
        }
    });

    test('approving unlocks the child and records how it was verified', async () => {
        expect(evaluateOwnConsent(await User.findById(kid._id)).allow).toBe(false);
        const res = await supertest(app).post('/api/consent/grant/parent').send({ studentId: String(kid._id) }).expect(200);
        expect(res.body.success).toBe(true);

        const after = await User.findById(kid._id);
        expect(evaluateOwnConsent(after).allow).toBe(true);
        const rec = after.privacyConsent.history[after.privacyConsent.history.length - 1];
        expect(rec.verificationMethod).toBe('parent_account');
        expect(String(rec.grantedBy)).toBe(String(parent._id));

        const list = await supertest(app).get('/api/parent/children').expect(200);
        expect(list.body.find((c) => c.firstName === 'Kid').needsParentConsent).toBeUndefined();
    });

    test('a parent who has not confirmed their own email cannot approve', async () => {
        await User.updateOne({ _id: parent._id }, { $set: { emailVerified: false } });
        const res = await supertest(app).post('/api/consent/grant/parent').send({ studentId: String(kid._id) }).expect(403);
        expect(res.body.code).toBe('PARENT_EMAIL_UNVERIFIED');
        expect(evaluateOwnConsent(await User.findById(kid._id)).allow).toBe(false);

        const list = await supertest(app).get('/api/parent/children').expect(200);
        expect(list.body.find((c) => c.firstName === 'Kid').parentEmailVerified).toBe(false);
    });

    test("a parent cannot approve someone else's child", async () => {
        const other = await makeUser({ role: 'student', roles: ['student'], dateOfBirth: yearsAgo(10) });
        await supertest(app).post('/api/consent/grant/parent').send({ studentId: String(other._id) }).expect(403);
        expect(evaluateOwnConsent(await User.findById(other._id)).allow).toBe(false);
    });
});
