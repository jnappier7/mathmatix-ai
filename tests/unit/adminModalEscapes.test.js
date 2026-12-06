// The admin user modal builds HTML from stored text: a conversation summary
// is model-written from what a student typed, and IEP goal fields are typed
// by staff. Dropped into innerHTML raw, a summary could carry markup into an
// admin's session, and a goal containing a quote or "</textarea>" broke its
// own form field. Every such value goes through escapeHtml.
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(
    path.join(__dirname, '../../public/js/admin-dashboard.js'), 'utf8');

describe('admin user modal escapes stored text', () => {
    test('no raw summary or goal field is interpolated into HTML', () => {
        const raw = src.match(
            /\$\{\s*(?:s\.summary|goal\.description|goal\.measurementMethod|goal\.currentProgress)\b[^}]*\}/g) || [];
        expect(raw).toEqual([]);
    });

    test('each one is still rendered, escaped', () => {
        expect(src).toMatch(/\$\{escapeHtml\(s\.summary \|\| ''\)\}/);
        expect(src).toMatch(/\$\{escapeHtml\(goal\.description \|\| ''\)\}/);
        expect(src).toMatch(/\$\{escapeHtml\(goal\.measurementMethod \|\| ''\)\}/);
        expect(src).toMatch(/data-conversation-id="\$\{escapeHtml\(s\._id\)\}"/);
    });

    test('escapeHtml neutralises markup and quotes', () => {
        const body = src.match(/function escapeHtml\(s\) \{[\s\S]*?\n {4}\}/)[0];
        const escapeHtml = new Function(`${body}; return escapeHtml;`)();
        expect(escapeHtml('<img src=x onerror="a()">\'')).toBe(
            '&lt;img src=x onerror=&quot;a()&quot;&gt;&#39;');
        expect(escapeHtml(null)).toBe('');
    });
});
