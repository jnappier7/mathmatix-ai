// Survey responses on the admin dashboard: a comment is shown in full and
// escaped. It used to be cut to 40-50 characters with the rest in a hover
// tooltip (unreadable on a phone), and went into innerHTML raw.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '../../public');
const src = fs.readFileSync(path.join(root, 'js/admin-dashboard.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'admin-dashboard.html'), 'utf8');

function render(responses) {
    const esc = src.match(/function escapeHtml\(s\) \{[\s\S]*?\n {4}\}/)[0];
    const fn = src.match(/function renderSurveyResponsesTable\(responses\) \{[\s\S]*?\n {4}\}\n/)[0];
    const tbody = { innerHTML: '' };
    const document = { getElementById: () => tbody };
    new Function('document', 'responses',
        `${esc}\n${fn}\nrenderSurveyResponsesTable(responses);`)(document, responses);
    return tbody.innerHTML;
}

describe('admin survey responses', () => {
    const long = 'It marked my fraction wrong even though it was right. '.repeat(8).trim();
    const out = render([{
        submittedAt: '2026-12-01T17:00:00Z',
        userName: '<i>Eliza</i>', userEmail: 'e@example.org',
        rating: 4, experience: 'good', helpfulness: 4, difficulty: 3,
        willingness: 0, sessionDuration: 12,
        feedback: long,
        bugs: '<img src=x onerror="alert(1)">',
        features: '"quotes" & more'
    }]);

    test('a long comment is shown whole', () => {
        expect(long.length).toBeGreaterThan(400);
        expect(out).toContain(long);
        expect(out).not.toMatch(/\.\.\./);
    });

    test('what a user typed is escaped everywhere', () => {
        expect(out).not.toMatch(/<img|<i>/);
        expect(out).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
        expect(out).toContain('&lt;i&gt;Eliza&lt;/i&gt;');
        expect(out).toContain('&quot;quotes&quot; &amp; more');
    });

    test('a willingness of 0 is a score, not a blank', () => {
        expect(out).toContain('0 / 10');
    });

    test('a response with no comments gets no comments row', () => {
        const bare = render([{ submittedAt: '2026-12-01T17:00:00Z', rating: 5 }]);
        expect(bare).not.toContain('survey-comments');
    });

    test('nothing is truncated or hidden in a tooltip in the source', () => {
        const fn = src.match(/function renderSurveyResponsesTable[\s\S]*?\n {4}\}\n/)[0];
        expect(fn).not.toMatch(/substring|title=|text-overflow/);
    });

    test('the table has the hooks the phone layout styles', () => {
        expect(html).toMatch(/<table class="user-table survey-table">/);
        expect(html).toMatch(/\.survey-table thead \{ display: none; \}/);
        expect(out).toContain('data-label="Rating"');
    });
});
