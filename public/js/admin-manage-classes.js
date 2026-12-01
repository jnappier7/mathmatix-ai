/**
 * Admin Manage Classes - Add/Remove students from classes
 */

document.addEventListener('DOMContentLoaded', () => {
    const manageClassesModal = document.getElementById('manageClassesModal');
    const openManageClassesBtn = document.getElementById('openManageClassesBtn');
    const closeManageClassesModal = document.getElementById('closeManageClassesModal');

    const classListContainer = document.getElementById('classListContainer');
    const noClassSelected = document.getElementById('noClassSelected');
    const classStudentManagement = document.getElementById('classStudentManagement');
    const selectedClassName = document.getElementById('selectedClassName');
    const selectedClassCode = document.getElementById('selectedClassCode');
    const classStudentCount = document.getElementById('classStudentCount');
    const classStudentsList = document.getElementById('classStudentsList');

    const addStudentSearch = document.getElementById('addStudentSearch');
    const availableStudentsList = document.getElementById('availableStudentsList');
    const addSelectedStudentsBtn = document.getElementById('addSelectedStudentsBtn');
    const selectedStudentCountEl = document.getElementById('selectedStudentCount');

    let currentClassId = null;
    let currentClassStudents = new Set();
    let allStudents = []; // Students loaded from API (capped — see allStudentsTruncated)
    let allStudentsTruncated = false; // True when the directory is larger than the lookup cap
    let selectedStudentIds = new Set(); // Students checked for adding

    // Open modal
    if (openManageClassesBtn) {
        openManageClassesBtn.addEventListener('click', () => {
            manageClassesModal.classList.add('is-visible');
            loadClasses();
            loadAllStudents();
            resetClassSelection();
        });
    }

    // Close modal
    if (closeManageClassesModal) {
        closeManageClassesModal.addEventListener('click', () => {
            manageClassesModal.classList.remove('is-visible');
        });
    }

    if (manageClassesModal) {
        manageClassesModal.addEventListener('click', (e) => {
            if (e.target === manageClassesModal) {
                manageClassesModal.classList.remove('is-visible');
            }
        });
    }

    // Filter students as user types (client-side)
    if (addStudentSearch) {
        addStudentSearch.addEventListener('input', renderAvailableStudents);
    }

    // Add selected students button
    if (addSelectedStudentsBtn) {
        addSelectedStudentsBtn.addEventListener('click', addSelectedStudentsToClass);
    }

    // Load students for the roster picker (once on modal open).
    //
    // Role matching moved to the server: this filtered on `u.role === 'student'`,
    // the role a user is CURRENTLY VIEWING, so a student who also holds another
    // role and happened to be on that dashboard was missing from the picker with
    // no error — the roles-vs-role trap in CLAUDE.md §12. /users/lookup?role=
    // matches roles HELD via anyRole().
    async function loadAllStudents() {
        try {
            const response = await fetch('/api/admin/users/lookup?role=student', { credentials: 'include' });
            if (!response.ok) throw new Error('Failed to load users');

            const data = await response.json();
            allStudents = data.users || [];
            allStudentsTruncated = Boolean(data.truncated);
        } catch (error) {
            console.error('[ManageClasses] Load all students error:', error);
            allStudents = [];
            allStudentsTruncated = false;
        }
    }

    // Load all classes
    async function loadClasses() {
        classListContainer.innerHTML = '<p style="color: #999; text-align: center; padding: 20px;"><i class="fas fa-spinner fa-spin"></i></p>';

        try {
            const response = await fetch('/api/admin/enrollment-codes');
            if (!response.ok) throw new Error('Failed to load classes');

            const classes = await response.json();

            if (classes.length === 0) {
                classListContainer.innerHTML = `
                    <div style="text-align: center; padding: 30px; color: #666;">
                        <p>No classes yet</p>
                        <p style="font-size: 0.85em;">Use "Create Class Code" to create one</p>
                    </div>
                `;
                return;
            }

            const tag = (c) => (c.isActive === false
                ? `<span style="margin-left: 6px; font-size: 0.75em; padding: 1px 6px; border-radius: 8px; background: ${c.archivedAt ? '#e5e7eb' : '#fee2e2'}; color: ${c.archivedAt ? '#374151' : '#991b1b'};">${c.archivedAt ? 'Archived' : 'Inactive'}</span>`
                : '');
            const btn = (act, label, color, id) => `<button type="button" data-class-act="${act}" data-id="${id}" style="background: none; border: 1px solid ${color}; color: ${color}; border-radius: 6px; padding: 2px 8px; font-size: 0.78em; cursor: pointer;">${label}</button>`;
            classListContainer.innerHTML = classes.map(c => `
                <div class="class-list-item" data-class-id="${c._id}"
                     style="padding: 12px; cursor: pointer; border-bottom: 1px solid #f0f0f0; transition: background 0.2s;">
                    <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px;">
                        <div style="font-weight: 500; color: #333;">${escapeHtml(c.className || 'Unnamed Class')}${tag(c)}</div>
                        <div style="display: flex; gap: 4px;">${btn('edit', 'Edit', '#2563eb', c._id)}${c.isActive === false ? btn('restore', 'Restore', '#2563eb', c._id) : btn('archive', 'Archive', '#6b7280', c._id)}${btn('delete', 'Delete', '#b91c1c', c._id)}</div>
                    </div>
                    <div style="font-size: 0.85em; color: #999; margin-top: 4px;">
                        <span style="font-family: monospace; background: #f0f0f0; padding: 2px 6px; border-radius: 3px;">${escapeHtml(c.code)}</span>
                        <span style="margin-left: 10px;"><i class="fas fa-users"></i> ${c.enrolledStudents?.length || 0}</span>
                        ${c.period ? `<span style="margin-left: 10px;">Period ${escapeHtml(c.period)}</span>` : ''}
                    </div>
                    <div style="font-size: 0.8em; color: #666; margin-top: 4px;">
                        Teacher: ${c.teacherId?.firstName || 'Unknown'} ${c.teacherId?.lastName || ''}
                    </div>
                </div>
            `).join('');

            // Archive / restore / delete (routes/admin.js PATCH + DELETE /enrollment-codes/:id)
            classListContainer.querySelectorAll('[data-class-act]').forEach(b => {
                b.addEventListener('click', async (e) => {
                    e.stopPropagation();
                    const c = classes.find(x => x._id === b.dataset.id);
                    const name = (c && c.className) || 'this class';
                    const n = (c && c.enrolledStudents && c.enrolledStudents.length) || 0;
                    const act = b.dataset.classAct;
                    if (act === 'edit') { if (c) openClassEditor(c); return; }
                    try {
                        let response;
                        if (act === 'delete') {
                            if (n > 0 && !confirm(`"${name}" has ${n} student${n === 1 ? '' : 's'}. Delete it anyway?\n\nTheir enrollment in this class is removed (accounts stay). Archive keeps everything.`)) return;
                            if (n === 0 && !confirm(`Delete "${name}"? This can't be undone.`)) return;
                            response = await csrfFetch(`/api/admin/enrollment-codes/${c._id}${n > 0 ? '?force=1' : ''}`, { method: 'DELETE' });
                        } else {
                            if (act === 'archive' && !confirm(`Archive "${name}"? The join code closes and the class leaves the teacher's live lists; students keep their history.`)) return;
                            response = await csrfFetch(`/api/admin/enrollment-codes/${c._id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ archived: act === 'archive' }) });
                        }
                        const data = await response.json().catch(() => ({}));
                        if (!response.ok) throw new Error(data.message || `HTTP ${response.status}`);
                        if (currentClassId === c._id && act === 'delete') { currentClassId = null; classStudentManagement.style.display = 'none'; noClassSelected.style.display = 'block'; }
                        loadClasses();
                    } catch (err) {
                        alert(err.message || 'Could not update the class.');
                    }
                });
            });

            // Add click handlers
            classListContainer.querySelectorAll('.class-list-item').forEach(item => {
                item.addEventListener('click', () => {
                    classListContainer.querySelectorAll('.class-list-item').forEach(i => {
                        i.style.background = '';
                        i.style.borderLeft = '';
                    });
                    item.style.background = '#e8f4f8';
                    item.style.borderLeft = '3px solid #e74c3c';
                    selectClass(item.dataset.classId);
                });

                item.addEventListener('mouseenter', () => {
                    if (item.dataset.classId !== currentClassId) {
                        item.style.background = '#f5f5f5';
                    }
                });

                item.addEventListener('mouseleave', () => {
                    if (item.dataset.classId !== currentClassId) {
                        item.style.background = '';
                    }
                });
            });

        } catch (error) {
            console.error('[ManageClasses] Load error:', error);
            classListContainer.innerHTML = '<p style="color: #e74c3c; text-align: center; padding: 20px;">Error loading classes</p>';
        }
    }

    // Edit a class's details in place (routes/admin.js PATCH /enrollment-codes/:id).
    // The form replaces the row; Save and Cancel both repaint the list.
    function openClassEditor(c) {
        const item = classListContainer.querySelector(`.class-list-item[data-class-id="${c._id}"]`);
        if (!item) return;
        const field = (key, label, max, placeholder) => `
            <label style="display: block; font-size: 0.8em; color: #555; margin-bottom: 6px;">${label}
                <input type="text" data-field="${key}" maxlength="${max}" placeholder="${placeholder}" value="${escapeHtml(c[key] || '')}"
                       style="display: block; width: 100%; box-sizing: border-box; margin-top: 2px; padding: 5px 8px; border: 1px solid #ccc; border-radius: 4px; font-size: 1.1em; color: #333; background: #fff;">
            </label>`;
        const form = document.createElement('form');
        form.style.cssText = 'padding: 12px; border-bottom: 1px solid #f0f0f0; background: #f8fafc;';
        form.innerHTML = `
            ${field('className', 'Class name', 100, 'e.g., Pre-Algebra')}
            ${field('period', 'Period', 20, 'e.g., 3 or Block A')}
            ${field('gradeLevel', 'Grade level', 40, 'e.g., 7th Grade')}
            ${field('mathCourse', 'Math course', 60, 'e.g., Pre-Algebra')}
            ${field('description', 'Description', 200, 'Optional note')}
            <p style="font-size: 0.75em; color: #777; margin: 0 0 8px;">Grade level and math course are defaults for students who join later; students already in the class are not changed.</p>
            <div style="display: flex; gap: 6px;">
                <button type="submit" class="btn btn-primary" style="padding: 4px 12px; font-size: 0.85em;">Save</button>
                <button type="button" data-cancel class="btn btn-tertiary" style="padding: 4px 12px; font-size: 0.85em;">Cancel</button>
            </div>`;
        item.replaceWith(form);
        form.querySelector('[data-field="className"]').focus();
        form.querySelector('[data-cancel]').addEventListener('click', loadClasses);
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const body = {};
            form.querySelectorAll('[data-field]').forEach(i => { body[i.dataset.field] = i.value.trim(); });
            if (!body.className) { alert('A class needs a name.'); return; }
            const saveBtn = form.querySelector('button[type="submit"]');
            saveBtn.disabled = true;
            try {
                const response = await csrfFetch(`/api/admin/enrollment-codes/${c._id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
                const data = await response.json().catch(() => ({}));
                if (!response.ok) throw new Error(data.message || `HTTP ${response.status}`);
                if (currentClassId === c._id) selectedClassName.textContent = body.className;
                loadClasses();
            } catch (err) {
                saveBtn.disabled = false;
                alert(err.message || 'Could not save the class.');
            }
        });
    }

    // Select a class
    async function selectClass(classId) {
        currentClassId = classId;
        noClassSelected.style.display = 'none';
        classStudentManagement.style.display = 'block';

        // Reset search and selections
        addStudentSearch.value = '';
        selectedStudentIds.clear();
        updateAddSelectedButton();

        await loadClassStudents(classId);
        renderAvailableStudents();
    }

    // Load students in selected class
    async function loadClassStudents(classId) {
        classStudentsList.innerHTML = '<p style="padding: 20px; color: #666; text-align: center; margin: 0;"><i class="fas fa-spinner fa-spin"></i></p>';

        try {
            const response = await fetch(`/api/admin/enrollment-codes/${classId}/students`);
            if (!response.ok) throw new Error('Failed to load students');

            const data = await response.json();

            selectedClassName.textContent = data.className || 'Unnamed Class';
            selectedClassCode.textContent = data.code;
            classStudentCount.textContent = data.totalEnrolled;

            // Track current students for filtering available list
            currentClassStudents = new Set(data.students.map(s => s._id));

            if (data.students.length === 0) {
                classStudentsList.innerHTML = `
                    <div style="padding: 30px; text-align: center; color: #666;">
                        <p>No students in this class</p>
                        <p style="font-size: 0.85em;">Select students above to add them</p>
                    </div>
                `;
                return;
            }

            classStudentsList.innerHTML = data.students.map(student => `
                <div class="class-student-item" style="display: flex; justify-content: space-between; align-items: center; padding: 10px 12px; border-bottom: 1px solid #f0f0f0;">
                    <div>
                        <span style="font-weight: 500;">${escapeHtml(student.firstName)} ${escapeHtml(student.lastName)}</span>
                        <span style="color: #999; font-size: 0.85em; margin-left: 8px;">${escapeHtml(student.email || student.username)}</span>
                    </div>
                    <div style="display: flex; align-items: center; gap: 10px;">
                        <span style="font-size: 0.75em; color: #666;">${student.enrollmentMethod || 'unknown'}</span>
                        <button class="remove-student-btn" data-student-id="${student._id}"
                                style="background: #fee; color: #e74c3c; border: none; padding: 4px 8px; border-radius: 4px; cursor: pointer; font-size: 12px;"
                                title="Remove from class">
                            <i class="fas fa-times"></i>
                        </button>
                    </div>
                </div>
            `).join('');

            // Add remove handlers
            classStudentsList.querySelectorAll('.remove-student-btn').forEach(btn => {
                btn.addEventListener('click', async () => {
                    if (confirm('Remove this student from the class?')) {
                        await removeStudentFromClass(btn.dataset.studentId);
                    }
                });
            });

        } catch (error) {
            console.error('[ManageClasses] Load students error:', error);
            classStudentsList.innerHTML = '<p style="color: #e74c3c; padding: 20px; text-align: center; margin: 0;">Error loading students</p>';
        }
    }

    // Render available students list (filtered, with checkboxes)
    function renderAvailableStudents() {
        if (!currentClassId) {
            availableStudentsList.innerHTML = '<p style="padding: 10px; color: #666; text-align: center; margin: 0;">Select a class to see available students</p>';
            return;
        }

        const query = (addStudentSearch.value || '').toLowerCase().trim();

        // Filter: exclude students already in class, then apply search
        let available = allStudents.filter(s => !currentClassStudents.has(s._id));

        if (query) {
            available = available.filter(s =>
                `${s.firstName || ''} ${s.lastName || ''}`.toLowerCase().includes(query) ||
                (s.email || '').toLowerCase().includes(query) ||
                (s.username || '').toLowerCase().includes(query)
            );
        }

        if (available.length === 0) {
            availableStudentsList.innerHTML = query
                ? '<p style="padding: 10px; color: #666; text-align: center; margin: 0;">No matching students found</p>'
                : '<p style="padding: 10px; color: #666; text-align: center; margin: 0;">All students are already in this class</p>';
            return;
        }

        // Say so when the list is capped, rather than letting an admin read a
        // partial roster as "this student doesn't exist".
        const truncationNote = allStudentsTruncated
            ? '<p style="padding: 8px 10px; color: #8a6d3b; background: #fcf8e3; font-size: 0.85em; margin: 0;">Showing the first 500 students. Narrow the search to find others.</p>'
            : '';

        availableStudentsList.innerHTML = truncationNote + available.map(student => `
            <label class="available-student-item" data-student-id="${student._id}"
                 style="display: flex; align-items: center; padding: 8px 10px; cursor: pointer; border-bottom: 1px solid #f0f0f0; gap: 10px; margin: 0;">
                <input type="checkbox" class="add-student-checkbox" value="${student._id}"
                       ${selectedStudentIds.has(student._id) ? 'checked' : ''}
                       style="cursor: pointer; width: 16px; height: 16px; flex-shrink: 0;">
                <div style="flex: 1; min-width: 0;">
                    <span style="font-weight: 500;">${escapeHtml(student.firstName)} ${escapeHtml(student.lastName)}</span>
                    <span style="color: #999; font-size: 0.85em; margin-left: 8px;">${escapeHtml(student.email || student.username || '')}</span>
                </div>
            </label>
        `).join('');

        // Add checkbox change handlers
        availableStudentsList.querySelectorAll('.add-student-checkbox').forEach(cb => {
            cb.addEventListener('change', () => {
                if (cb.checked) {
                    selectedStudentIds.add(cb.value);
                } else {
                    selectedStudentIds.delete(cb.value);
                }
                updateAddSelectedButton();
            });
        });

        // Hover effect
        availableStudentsList.querySelectorAll('.available-student-item').forEach(item => {
            item.addEventListener('mouseenter', () => {
                item.style.background = '#e8f5e9';
            });
            item.addEventListener('mouseleave', () => {
                item.style.background = '';
            });
        });
    }

    // Update the "Add Selected" button visibility and count
    function updateAddSelectedButton() {
        const count = selectedStudentIds.size;
        if (addSelectedStudentsBtn) {
            addSelectedStudentsBtn.style.display = count > 0 ? 'inline-block' : 'none';
        }
        if (selectedStudentCountEl) {
            selectedStudentCountEl.textContent = count;
        }
    }

    // Add all selected students to the class
    async function addSelectedStudentsToClass() {
        if (selectedStudentIds.size === 0) return;

        const ids = Array.from(selectedStudentIds);
        addSelectedStudentsBtn.disabled = true;
        addSelectedStudentsBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Adding...';

        try {
            const response = await csrfFetch(`/api/admin/enrollment-codes/${currentClassId}/students`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ studentIds: ids })
            });

            const data = await response.json();

            if (!response.ok) {
                alert('Failed to add students: ' + (data.message || 'Unknown error'));
                return;
            }

            if (data.success) {
                // Clear selections and reload
                selectedStudentIds.clear();
                updateAddSelectedButton();
                await loadClassStudents(currentClassId);
                renderAvailableStudents();
                loadClasses();
            } else {
                alert('Failed to add students: ' + (data.message || 'Unknown error'));
            }
        } catch (error) {
            console.error('[ManageClasses] Add error:', error);
            alert('Error adding students to class');
        } finally {
            addSelectedStudentsBtn.disabled = false;
            addSelectedStudentsBtn.innerHTML = '<i class="fas fa-plus"></i> Add Selected (<span id="selectedStudentCount">' + selectedStudentIds.size + '</span>)';
            // Re-bind the count element reference
            const newCountEl = document.getElementById('selectedStudentCount');
            if (newCountEl) newCountEl.textContent = selectedStudentIds.size;
        }
    }

    // Remove student from class
    async function removeStudentFromClass(studentId) {
        try {
            const response = await csrfFetch(`/api/admin/enrollment-codes/${currentClassId}/students/${studentId}`, {
                method: 'DELETE'
            });

            const data = await response.json();

            if (data.success) {
                await loadClassStudents(currentClassId);
                renderAvailableStudents();
                loadClasses();
            } else {
                alert('Failed to remove student: ' + data.message);
            }
        } catch (error) {
            console.error('[ManageClasses] Remove error:', error);
            alert('Error removing student from class');
        }
    }

    // Reset class selection
    function resetClassSelection() {
        currentClassId = null;
        currentClassStudents.clear();
        selectedStudentIds.clear();
        updateAddSelectedButton();
        noClassSelected.style.display = 'block';
        classStudentManagement.style.display = 'none';
    }

    // Helper
    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text || '';
        return div.innerHTML;
    }
});
