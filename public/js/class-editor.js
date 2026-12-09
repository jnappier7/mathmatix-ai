/**
 * class-editor.js — the one form for editing a class, shared by the teacher dashboard
 * (My Classes cards) and the admin dashboard (Manage Classes). Bundled into both.
 *
 *   MMClassEditor.open({ cls, saveUrl, teachers, onSaved, onCancel }) -> <form>
 *     cls       the class as the list endpoint returned it (needs _id; reads className,
 *               period, gradeLevel, mathCourse, description, color, imageUrl)
 *     saveUrl   PATCH target for the details
 *     teachers  optional [{ _id, name }] — when given, the form offers reassignment
 *               (admin only; the teacher route ignores teacherId)
 *     onSaved / onCancel   called after a successful save / on Cancel
 *
 *   MMClassEditor.tile(cls, px) -> HTML for the class's square tile: its image if it
 *     has one, else its color, else the default gradient.
 *
 * The form paints its own light ground and ink: the admin modal is dark and the teacher
 * card is light, and it has to read on both.
 */
(function () {
    'use strict';

    var COLORS = ['#e53935', '#fb8c00', '#f9a825', '#43a047', '#00897b', '#1e88e5', '#5e35b1', '#d81b60', '#6d4c41', '#546e7a'];
    var DEFAULT_BG = 'linear-gradient(135deg, #667eea, #764ba2)';
    var HEX = /^#[0-9a-f]{6}$/i;

    function esc(t) {
        return String(t == null ? '' : t).replace(/[&<>"']/g, function (m) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m];
        });
    }

    function tile(cls, px) {
        var size = px || 44;
        var base = 'width:' + size + 'px;height:' + size + 'px;border-radius:' + Math.round(size / 4.4) + 'px;flex:none;';
        if (cls && cls.imageUrl) {
            return '<img src="' + esc(cls.imageUrl) + '" alt="" style="' + base + 'object-fit:cover;display:block;">';
        }
        var bg = cls && HEX.test(cls.color || '') ? cls.color : DEFAULT_BG;
        return '<div style="' + base + 'background:' + bg + ';display:flex;align-items:center;justify-content:center;">' +
            '<i class="fas fa-chalkboard-teacher" style="color:#fff;font-size:' + Math.round(size * 0.4) + 'px;"></i></div>';
    }

    function open(opts) {
        var cls = opts.cls;
        var color = HEX.test(cls.color || '') ? cls.color.toLowerCase() : '';
        var newFile = null;        // a picture chosen in this form, not yet uploaded
        var removeImage = false;   // the existing picture is to be removed on save
        var previewUrl = null;

        var inputCss = 'display:block;width:100%;box-sizing:border-box;margin-top:2px;padding:6px 8px;border:1px solid #cbd5e1;border-radius:6px;font-size:14px;color:#1f2937;background:#fff;';
        var labelCss = 'display:block;font-size:12px;font-weight:600;color:#475569;margin-bottom:8px;';
        function field(key, label, max, placeholder) {
            return '<label style="' + labelCss + '">' + label +
                '<input type="text" data-field="' + key + '" maxlength="' + max + '" placeholder="' + esc(placeholder) + '" value="' + esc(cls[key] || '') + '" style="' + inputCss + '"></label>';
        }

        var teacherId = cls.teacherId && cls.teacherId._id ? cls.teacherId._id : cls.teacherId;
        var teacherField = '';
        if (opts.teachers && opts.teachers.length) {
            teacherField = '<label style="' + labelCss + '">Teacher<select data-teacher style="' + inputCss + '">' +
                opts.teachers.map(function (t) {
                    return '<option value="' + esc(t._id) + '"' + (String(t._id) === String(teacherId) ? ' selected' : '') + '>' + esc(t.name) + '</option>';
                }).join('') + '</select></label>' +
                '<p data-teacher-note style="display:none;font-size:12px;color:#92400e;background:#fef3c7;border-radius:6px;padding:6px 8px;margin:-2px 0 8px;">The class and its students move to the new teacher. A student who is also in another of the current teacher\'s classes stays with them.</p>';
        }

        var form = document.createElement('form');
        form.className = 'mm-class-editor';
        form.style.cssText = 'padding:14px;background:#f8fafc;color:#1f2937;border-top:1px solid #e2e8f0;border-bottom:1px solid #e2e8f0;text-align:left;';
        form.innerHTML =
            field('className', 'Class name', 100, 'e.g., Pre-Algebra') +
            field('period', 'Period', 20, 'e.g., 3 or Block A') +
            field('gradeLevel', 'Grade level', 40, 'e.g., 7th Grade') +
            field('mathCourse', 'Math course', 60, 'e.g., Pre-Algebra') +
            field('description', 'Description', 200, 'Optional note') +
            teacherField +
            '<div style="' + labelCss + 'margin-bottom:4px;">Look</div>' +
            '<div style="display:flex;gap:12px;align-items:flex-start;margin-bottom:10px;">' +
                '<div data-preview></div>' +
                '<div style="flex:1;min-width:0;">' +
                    '<div data-swatches role="radiogroup" aria-label="Class color" style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px;"></div>' +
                    '<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">' +
                        '<button type="button" data-pick-image style="background:#fff;border:1px solid #94a3b8;color:#1f2937;border-radius:6px;padding:4px 10px;font-size:12px;font-weight:600;cursor:pointer;"><i class="fas fa-image" aria-hidden="true"></i> Upload image</button>' +
                        '<button type="button" data-remove-image style="background:none;border:none;color:#b91c1c;font-size:12px;font-weight:600;cursor:pointer;padding:4px;">Remove image</button>' +
                        '<input type="file" data-file accept="image/png,image/jpeg,image/webp,image/gif" style="display:none;">' +
                    '</div>' +
                '</div>' +
            '</div>' +
            '<p style="font-size:12px;color:#64748b;margin:0 0 10px;">Students see the class name, color and image. Grade level and math course are defaults for students who join later; students already in the class are not changed.</p>' +
            '<p data-error role="alert" style="display:none;font-size:12px;color:#b91c1c;margin:0 0 8px;"></p>' +
            '<div style="display:flex;gap:6px;">' +
                '<button type="submit" style="background:#2563eb;border:1px solid #2563eb;color:#fff;border-radius:6px;padding:6px 14px;font-size:13px;font-weight:600;cursor:pointer;">Save</button>' +
                '<button type="button" data-cancel style="background:#fff;border:1px solid #94a3b8;color:#1f2937;border-radius:6px;padding:6px 14px;font-size:13px;font-weight:600;cursor:pointer;">Cancel</button>' +
            '</div>';

        var q = function (sel) { return form.querySelector(sel); };
        var errEl = q('[data-error]');
        function fail(msg) { errEl.textContent = msg; errEl.style.display = 'block'; }

        function paint() {
            var showing = newFile ? previewUrl : (!removeImage && cls.imageUrl) || null;
            q('[data-preview]').innerHTML = tile({ imageUrl: showing, color: color }, 64);
            q('[data-remove-image]').style.display = showing ? '' : 'none';
            var custom = color && COLORS.indexOf(color) === -1;
            q('[data-swatches]').innerHTML =
                '<button type="button" role="radio" aria-checked="' + (!color) + '" data-color="" title="Default" aria-label="Default color" style="width:24px;height:24px;border-radius:50%;cursor:pointer;padding:0;background:' + DEFAULT_BG + ';border:2px solid ' + (!color ? '#1f2937' : '#fff') + ';box-shadow:0 0 0 1px #cbd5e1;"></button>' +
                COLORS.map(function (c) {
                    return '<button type="button" role="radio" aria-checked="' + (c === color) + '" data-color="' + c + '" title="' + c + '" aria-label="Color ' + c + '" style="width:24px;height:24px;border-radius:50%;cursor:pointer;padding:0;background:' + c + ';border:2px solid ' + (c === color ? '#1f2937' : '#fff') + ';box-shadow:0 0 0 1px #cbd5e1;"></button>';
                }).join('') +
                '<label title="Custom color" style="display:inline-flex;align-items:center;gap:4px;font-size:12px;color:#475569;cursor:pointer;">' +
                    '<input type="color" data-custom-color value="' + (color || '#667eea') + '" aria-label="Custom color" style="width:28px;height:26px;padding:0;border:2px solid ' + (custom ? '#1f2937' : '#cbd5e1') + ';border-radius:6px;background:#fff;cursor:pointer;">Custom</label>';
        }
        paint();

        q('[data-swatches]').addEventListener('click', function (e) {
            var b = e.target.closest('[data-color]');
            if (!b) return;
            color = b.dataset.color;
            paint();
        });
        q('[data-swatches]').addEventListener('change', function (e) {
            if (!e.target.matches('[data-custom-color]')) return;
            color = e.target.value.toLowerCase();
            paint();
        });
        q('[data-pick-image]').addEventListener('click', function () { q('[data-file]').click(); });
        q('[data-file]').addEventListener('change', function (e) {
            var f = e.target.files && e.target.files[0];
            if (!f) return;
            errEl.style.display = 'none';
            if (!/^image\//.test(f.type)) { fail('Choose an image file (JPG or PNG).'); return; }
            if (f.size > 8 * 1024 * 1024) { fail('That image is too large (8 MB max).'); return; }
            if (previewUrl) URL.revokeObjectURL(previewUrl);
            newFile = f;
            removeImage = false;
            previewUrl = URL.createObjectURL(f);
            paint();
        });
        q('[data-remove-image]').addEventListener('click', function () {
            if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = null; }
            newFile = null;
            removeImage = true;
            q('[data-file]').value = '';
            paint();
        });
        var teacherSel = q('[data-teacher]');
        if (teacherSel) {
            teacherSel.addEventListener('change', function () {
                q('[data-teacher-note]').style.display = String(teacherSel.value) !== String(teacherId) ? 'block' : 'none';
            });
        }
        q('[data-cancel]').addEventListener('click', function () {
            if (previewUrl) URL.revokeObjectURL(previewUrl);
            if (opts.onCancel) opts.onCancel();
        });

        form.addEventListener('submit', async function (e) {
            e.preventDefault();
            errEl.style.display = 'none';
            var body = { color: color };
            form.querySelectorAll('[data-field]').forEach(function (i) { body[i.dataset.field] = i.value.trim(); });
            if (!body.className) { fail('A class needs a name.'); return; }
            if (teacherSel && String(teacherSel.value) !== String(teacherId)) body.teacherId = teacherSel.value;

            var saveBtn = q('button[type="submit"]');
            saveBtn.disabled = true;
            saveBtn.textContent = 'Saving…';
            try {
                var res = await csrfFetch(opts.saveUrl, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
                var data = await res.json().catch(function () { return {}; });
                if (!res.ok) throw new Error(data.message || ('HTTP ' + res.status));

                // The details are saved. The picture is a second request; if it fails the
                // form stays open and says so, rather than reporting a clean save.
                var imageUrl = '/api/class-image/' + encodeURIComponent(cls._id);
                if (newFile) {
                    var fd = new FormData();
                    fd.append('image', newFile);
                    var up = await csrfFetch(imageUrl, { method: 'POST', body: fd });
                    var upData = await up.json().catch(function () { return {}; });
                    if (!up.ok) throw new Error('Details saved, but the image was not: ' + (upData.message || ('HTTP ' + up.status)));
                } else if (removeImage && cls.imageUrl) {
                    var del = await csrfFetch(imageUrl, { method: 'DELETE' });
                    if (!del.ok) throw new Error('Details saved, but the image could not be removed.');
                }
                if (previewUrl) URL.revokeObjectURL(previewUrl);
                if (opts.onSaved) opts.onSaved(Object.assign({}, body, data));
            } catch (err) {
                saveBtn.disabled = false;
                saveBtn.textContent = 'Save';
                fail(err.message || 'Could not save the class.');
            }
        });

        return form;
    }

    window.MMClassEditor = { open: open, tile: tile, COLORS: COLORS };
})();
