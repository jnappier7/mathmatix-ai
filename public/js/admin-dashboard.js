/**
 * M∆THM∆TIΧ AI - Admin Dashboard Script
 *
 * Manages all functionality for the admin dashboard, including fetching
 * and displaying user data, handling teacher assignments, and providing
 * detailed views and edits of student profiles.
 *
 * @version 2.1
 * @author Senior Developer
 */
document.addEventListener("DOMContentLoaded", async () => {
    // -------------------------------------------------------------------------
    // --- Initial Security Check ---
    // -------------------------------------------------------------------------
    try {
        const response = await fetch('/user', { credentials: 'include' });
        if (!response.ok) throw new Error("Not Authenticated");
        const { user } = await response.json();
        if (!user || user.role !== 'admin') {
            throw new Error("Access Denied");
        }
        // Expose on window so shared viewers (e.g. teacher-transcripts.js) can
        // route admin requests to the /api/admin/* endpoint.
        window.currentUser = user;
    } catch (err) {
        // If the user is not an admin, redirect them to the login page.
        window.location.href = '/login.html';
        return; // Halt script execution
    }

    // -------------------------------------------------------------------------
    // --- DOM Element Caching ---
    // -------------------------------------------------------------------------
    const teacherSelect = document.getElementById("teacherSelect");
    const assignButton = document.getElementById("assignButton");
    const studentSearch = document.getElementById("studentSearch");
    const userTableBody = document.getElementById("userTableBody");
    const studentDetailModal = document.getElementById("studentDetailModal");
    const closeModalButton = document.getElementById("closeModalButton");
    const saveChangesButton = document.getElementById("saveChangesButton");
    const cancelButton = document.getElementById("cancelButton");
    const studentProfileForm = document.getElementById("studentProfileForm");
    const studentIepForm = document.getElementById("studentIepForm");
    const modalStudentName = document.getElementById("modalStudentName");
    const modalStudentId = document.getElementById("modalStudentId");
    const conversationSummariesList = document.getElementById("conversationSummariesList");
    const iepGoalsList = document.getElementById("iepGoalsList");
    const adminAddIepGoalBtn = document.getElementById("admin-add-iep-goal-btn");

    // -------------------------------------------------------------------------
    // --- Toast Notification System ---
    // -------------------------------------------------------------------------

    function showToast(message, type = 'info', duration = 4000) {
        const container = document.getElementById('toast-container');
        if (!container) return;

        const toast = document.createElement('div');
        toast.className = `toast toast-${type}`;
        const iconMap = { success: 'check-circle', error: 'exclamation-circle', warning: 'exclamation-triangle', info: 'info-circle' };
        toast.innerHTML = `
            <i class="fas fa-${iconMap[type] || iconMap.info}"></i>
            <span>${message}</span>
            <button class="toast-close" aria-label="Dismiss">&times;</button>
        `;

        toast.querySelector('.toast-close').addEventListener('click', () => dismiss(toast));
        container.appendChild(toast);

        const timer = setTimeout(() => dismiss(toast), duration);

        function dismiss(el) {
            clearTimeout(timer);
            el.classList.add('toast-out');
            el.addEventListener('animationend', () => el.remove());
        }
    }

    // -------------------------------------------------------------------------
    // --- Debounce Utility ---
    // -------------------------------------------------------------------------

    function debounce(fn, delay) {
        let timer;
        return function(...args) {
            clearTimeout(timer);
            timer = setTimeout(() => fn.apply(this, args), delay);
        };
    }

    // -------------------------------------------------------------------------
    // --- Skeleton Loading ---
    // -------------------------------------------------------------------------

    function showUserTableSkeleton() {
        const skeleton = document.getElementById('userTableSkeleton');
        const tableContainer = document.getElementById('userTableContainer');
        if (skeleton) skeleton.style.display = 'block';
        if (tableContainer) tableContainer.style.display = 'none';
    }

    function hideUserTableSkeleton() {
        const skeleton = document.getElementById('userTableSkeleton');
        const tableContainer = document.getElementById('userTableContainer');
        if (skeleton) skeleton.style.display = 'none';
        if (tableContainer) tableContainer.style.display = 'block';
    }

    // -------------------------------------------------------------------------
    // --- State Management ---
    // -------------------------------------------------------------------------
    // `students` holds ONE PAGE of the directory, not the whole thing. Search,
    // role filter and sort are applied by the server (GET /api/admin/users), so
    // nothing here may assume it can see a user that isn't on screen.
    let students = [];
    let teacherMap = new Map(); // Use a Map for efficient O(1) teacher lookups.

    // The query that produced `students`. Every control that narrows the list
    // writes here and calls fetchUsers() — there is no client-side filtering.
    const userQuery = { page: 1, limit: 50, search: '', role: '', sort: 'newest' };
    // Server-reported totals for the CURRENT query, plus whole-directory role
    // counts for the stat cards.
    let userPageInfo = { total: 0, totalPages: 1, counts: null };
    // Guards against an older, slower response overwriting a newer one when an
    // admin types faster than the network answers.
    let userFetchSeq = 0;

    // The user table's header "select all" checkbox. This was looked up as
    // 'selectAllStudents' while the markup has always called it
    // 'selectAllCheckbox', so getElementById returned null, the change listener
    // never bound, and the header checkbox did nothing at all. Named once here
    // so the id has a single source of truth.
    const SELECT_ALL_ID = 'selectAllCheckbox';

    // Bulk selection: id -> the user record, NOT just the id. Selection now
    // outlives the page it was made on (select five on page 1, page forward,
    // select three more, export all eight), and the CSV export used to rebuild
    // rows by looking ids up in the loaded array — which no longer holds
    // everything selected. Declared up here with the rest of the state because
    // renderStudents() reads it on first paint.
    const selectedUsers = new Map();

    // -------------------------------------------------------------------------
    // --- Modal Control ---
    // -------------------------------------------------------------------------
    // The modal supports URL deep-linking via ?user=<id>. Opening pushes
    // the id into the query string (replaceState — no history pollution
    // on every cell click), closing strips it. A reload of the page with
    // ?user=<id> in the URL will re-open the detail view (handled in
    // initializeDashboard once the user list has loaded).
    const setUserParam = (id) => {
        try {
            const url = new URL(window.location.href);
            if (id) url.searchParams.set('user', id);
            else url.searchParams.delete('user');
            window.history.replaceState({}, '', url.toString());
        } catch (_) { /* same-origin safety; ignore */ }
    };
    const openModal = (id) => {
        studentDetailModal?.classList.add('is-visible');
        if (id) setUserParam(id);
    };
    const closeModal = () => {
        studentDetailModal?.classList.remove('is-visible');
        setUserParam(null);
    };

    // ---- Teacher detail modal control ----
    // Same deep-link contract as ?user= but on a separate query key so both
    // modals can coexist (e.g. arriving via ?teacher=<id> while a student
    // detail is also being viewed in a different tab).
    const teacherDetailModal = document.getElementById('teacherDetailModal');
    const closeTeacherModalButton = document.getElementById('closeTeacherModalButton');
    const teacherClassesList = document.getElementById('teacherClassesList');
    const teacherRosterSection = document.getElementById('teacherRosterSection');
    const teacherRosterList = document.getElementById('teacherRosterList');
    const teacherRosterClassName = document.getElementById('teacherRosterClassName');

    const setTeacherParam = (id) => {
        try {
            const url = new URL(window.location.href);
            if (id) url.searchParams.set('teacher', id);
            else url.searchParams.delete('teacher');
            window.history.replaceState({}, '', url.toString());
        } catch (_) { /* same-origin safety; ignore */ }
    };
    const openTeacherModalUI = (id) => {
        teacherDetailModal?.classList.add('is-visible');
        if (id) setTeacherParam(id);
    };
    const closeTeacherModal = () => {
        teacherDetailModal?.classList.remove('is-visible');
        setTeacherParam(null);
        if (teacherRosterSection) teacherRosterSection.hidden = true;
        if (teacherRosterList) teacherRosterList.innerHTML = '';
    };

    closeTeacherModalButton?.addEventListener('click', closeTeacherModal);
    teacherDetailModal?.addEventListener('click', (e) => {
        if (e.target === teacherDetailModal) closeTeacherModal();
    });

    // `user.role` is only the role the account is CURRENTLY viewing; `user.roles[]`
    // is every role it holds. Filtering on `role` alone hides multi-role accounts
    // (e.g. an admin who is also a parent never appears in the parent lists).
    function userHasRole(user, roleName) {
        if (!user) return false;
        if (Array.isArray(user.roles) && user.roles.length > 0) {
            return user.roles.includes(roleName);
        }
        return user.role === roleName;
    }

    function isTeacherUser(user) {
        return userHasRole(user, 'teacher');
    }

    function getInitials(firstName, lastName) {
        const f = (firstName || '').trim().charAt(0).toUpperCase();
        const l = (lastName || '').trim().charAt(0).toUpperCase();
        return (f + l) || '?';
    }

    function escapeHtml(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function statusPillClass(status) {
        // Backend returns 'active' | 'struggling' | 'inactive'; map struggling
        // to the existing .watch pill so colors line up with the teacher view.
        if (status === 'struggling') return 'watch';
        if (status === 'inactive') return 'inactive';
        return 'active';
    }

    function formatLastActivity(date) {
        if (!date) return 'No activity yet';
        return new Date(date).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
    }

    async function openTeacherModal(teacherId) {
        if (!teacherDetailModal) return;
        openTeacherModalUI(teacherId);

        // Reset header + body while we fetch so a previously-open teacher's
        // data doesn't bleed into the next one.
        document.getElementById('teacherModalAvatar').textContent = '…';
        document.getElementById('teacherModalName').textContent = 'Loading…';
        document.getElementById('teacherModalEmail').textContent = '';
        document.getElementById('teacherModalSummary').textContent = '';
        if (teacherRosterSection) teacherRosterSection.hidden = true;
        if (teacherRosterList) teacherRosterList.innerHTML = '';
        if (teacherClassesList) teacherClassesList.innerHTML = '<div class="teacher-classes-loading">Loading classes…</div>';

        try {
            const res = await fetch(`/api/admin/teachers/${teacherId}/classes`, { credentials: 'include' });
            if (!res.ok) throw new Error(`Server returned ${res.status}`);
            const data = await res.json();
            renderTeacherModal(teacherId, data);
        } catch (err) {
            console.error('Error loading teacher detail:', err);
            if (teacherClassesList) {
                teacherClassesList.innerHTML = '<div class="teacher-classes-empty">Could not load this teacher\'s classes.</div>';
            }
            const fallback = students.find(s => s._id === teacherId);
            if (fallback) {
                document.getElementById('teacherModalAvatar').textContent = getInitials(fallback.firstName, fallback.lastName);
                document.getElementById('teacherModalName').textContent = `${fallback.firstName || ''} ${fallback.lastName || ''}`.trim() || 'Teacher';
                document.getElementById('teacherModalEmail').textContent = fallback.email || '';
            }
        }
    }

    function renderTeacherModal(teacherId, data) {
        const teacher = data.teacher || {};
        const classes = data.classes || [];

        document.getElementById('teacherModalAvatar').textContent = getInitials(teacher.firstName, teacher.lastName);
        document.getElementById('teacherModalName').textContent = `${teacher.firstName || ''} ${teacher.lastName || ''}`.trim() || 'Teacher';
        document.getElementById('teacherModalEmail').textContent = teacher.email || '';

        const totalStudents = classes.reduce((sum, c) => sum + (c.studentCount || 0), 0);
        document.getElementById('teacherModalSummary').textContent =
            `${classes.length} class${classes.length === 1 ? '' : 'es'} · ${totalStudents} student${totalStudents === 1 ? '' : 's'} total`;

        if (!teacherClassesList) return;
        if (classes.length === 0) {
            teacherClassesList.innerHTML = '<div class="teacher-classes-empty">This teacher has not created any classes yet.</div>';
            return;
        }

        teacherClassesList.innerHTML = classes.map(c => {
            const usage = c.usage || {};
            return `
            <button type="button" class="teacher-class-card" data-classid="${escapeHtml(c._id)}" data-classname="${escapeHtml(c.className || '')}">
                <div class="teacher-class-card-head">
                    <span class="teacher-class-name">${escapeHtml(c.className || 'Untitled class')}</span>
                    <span class="teacher-class-code" title="Click to copy code" data-code="${escapeHtml(c.code || '')}">${escapeHtml(c.code || '—')}</span>
                </div>
                <div class="teacher-class-metrics">
                    <div class="teacher-class-metric"><strong>${c.studentCount || 0}</strong>Students</div>
                    <div class="teacher-class-metric"><strong>${usage.weeklyActiveStudents || 0}</strong>Active this week</div>
                    <div class="teacher-class-metric"><strong>${usage.weeklyMinutes || 0}</strong>Weekly minutes</div>
                    <div class="teacher-class-metric"><strong>${usage.problemsSolved || 0}</strong>Problems solved</div>
                </div>
            </button>`;
        }).join('');

        // Card click → load roster; code click → copy to clipboard.
        teacherClassesList.querySelectorAll('.teacher-class-card').forEach(card => {
            card.addEventListener('click', async (e) => {
                if (e.target.classList.contains('teacher-class-code')) {
                    e.stopPropagation();
                    const code = e.target.dataset.code || '';
                    try {
                        await navigator.clipboard.writeText(code);
                        showToast(`Copied code ${code}`, 'success', 2000);
                    } catch (_) {
                        // Clipboard API can be blocked (e.g. file://); fall back silently.
                    }
                    return;
                }
                teacherClassesList.querySelectorAll('.teacher-class-card').forEach(el => el.classList.remove('is-selected'));
                card.classList.add('is-selected');
                loadClassRoster(card.dataset.classid, card.dataset.classname);
            });
        });
    }

    async function loadClassRoster(classId, className) {
        if (!teacherRosterSection || !teacherRosterList) return;
        teacherRosterSection.hidden = false;
        if (teacherRosterClassName) teacherRosterClassName.textContent = className ? `· ${className}` : '';
        teacherRosterList.innerHTML = '<div class="teacher-roster-empty">Loading roster…</div>';

        try {
            const res = await fetch(`/api/admin/classes/${classId}/students`, { credentials: 'include' });
            if (!res.ok) throw new Error(`Server returned ${res.status}`);
            const data = await res.json();
            renderClassRoster(data);
        } catch (err) {
            console.error('Error loading class roster:', err);
            teacherRosterList.innerHTML = '<div class="teacher-roster-empty">Could not load this class roster.</div>';
        }
    }

    function renderClassRoster(data) {
        const students = data.students || [];
        if (students.length === 0) {
            teacherRosterList.innerHTML = '<div class="teacher-roster-empty">No students enrolled in this class.</div>';
            return;
        }
        teacherRosterList.innerHTML = students.map(s => {
            const name = `${s.firstName || ''} ${s.lastName || ''}`.trim() || s.username || 'Student';
            const pill = statusPillClass(s.status);
            const lastLogin = s.lastLogin
                ? new Date(s.lastLogin).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
                : '—';
            return `
            <div class="teacher-roster-row">
                <div>
                    <span class="teacher-roster-name">${escapeHtml(name)}</span>
                    <span class="teacher-roster-sub">${escapeHtml(s.email || s.username || '')}${s.gradeLevel ? ' · Grade ' + escapeHtml(s.gradeLevel) : ''}</span>
                </div>
                <span class="teacher-roster-stat"><strong>${s.weeklyMinutes || 0}</strong> wk min · <strong>L${s.level || 0}</strong> · ${lastLogin}</span>
                <span class="status-pill ${pill}">${escapeHtml(s.status || 'active')}</span>
                <button type="button" class="teacher-roster-action" data-studentid="${escapeHtml(s._id)}">View profile</button>
            </div>`;
        }).join('');

        teacherRosterList.querySelectorAll('.teacher-roster-action').forEach(btn => {
            btn.addEventListener('click', () => {
                const sid = btn.dataset.studentid;
                if (!sid) return;
                // Deep-link via ?user=<id> — handled on next load and by the
                // existing populateModal pipeline if the student is in scope.
                const url = new URL(window.location.href);
                url.searchParams.delete('teacher');
                url.searchParams.set('user', sid);
                window.location.href = url.toString();
            });
        });
    }

    // -------------------------------------------------------------------------
    // --- Data Fetching & Initialization ---
    // -------------------------------------------------------------------------

    /**
     * Fetches all necessary data from the server and initializes the dashboard.
     */
    async function initializeDashboard() {
        showUserTableSkeleton();
        try {
            const teachersRes = await fetch('/api/admin/teachers', { credentials: 'include' });
            if (!teachersRes.ok) throw new Error('Failed to load teacher data.');
            const teachers = await teachersRes.json();

            // Create a teacher lookup map for efficient name retrieval.
            teacherMap = new Map(teachers.map(t => [t._id, `${t.firstName} ${t.lastName}`]));
            renderTeacherOptions();

            // First page of the directory. Throws on failure so the catch below
            // shows the error row rather than an empty table.
            await fetchUsers({ throwOnError: true });

            hideUserTableSkeleton();
            fetchAndDisplayLeaderboard();
            fetchSystemStatus();

            // Deep-link: ?user=<id> opens that user's detail modal. The user may
            // not be on the page we just loaded, so fall back to fetching the
            // single record — before paging, "is it in the loaded set?" was the
            // same question as "does it exist?", and it no longer is.
            const params = new URLSearchParams(window.location.search);
            const deepLinkUserId = params.get('user');
            if (deepLinkUserId) {
                const known = students.some(s => s._id === deepLinkUserId);
                if (known || await loadUserIntoCache(deepLinkUserId)) {
                    populateModal(deepLinkUserId);
                }
            }
            // Parallel deep-link for the teacher drill-down. The teacher modal
            // fetches its own data, so we don't gate on whether the teacher
            // appears in the user list (admins may follow a link to a teacher
            // they haven't searched up yet).
            const deepLinkTeacherId = params.get('teacher');
            if (deepLinkTeacherId) {
                openTeacherModal(deepLinkTeacherId);
            }

        } catch (error) {
            console.error("Error initializing dashboard:", error);
            hideUserTableSkeleton();
            if(userTableBody) userTableBody.innerHTML = `<tr><td colspan="8" class="text-center">Error loading data. Please refresh.</td></tr>`;
        }
    }

    /**
     * Fetch the current page of the directory and repaint the table.
     *
     * All narrowing (search / role / sort / page) lives in `userQuery` and is
     * resolved by the server. Stale responses are dropped by sequence number.
     */
    async function fetchUsers({ throwOnError = false } = {}) {
        const seq = ++userFetchSeq;
        const params = new URLSearchParams({
            page: String(userQuery.page),
            limit: String(userQuery.limit),
            sort: userQuery.sort,
        });
        if (userQuery.search) params.set('search', userQuery.search);
        if (userQuery.role) params.set('role', userQuery.role);

        setUserTableBusy(true);
        try {
            const res = await fetch(`/api/admin/users?${params.toString()}`, { credentials: 'include' });
            if (!res.ok) throw new Error(`Failed to load users (${res.status})`);
            const data = await res.json();

            // A newer request already landed — this response is history.
            if (seq !== userFetchSeq) return;

            students = data.users || [];
            userPageInfo = {
                total: data.total || 0,
                totalPages: data.totalPages || 1,
                counts: data.counts || null,
            };

            // A filter change can leave us past the end of the result set.
            if (userQuery.page > userPageInfo.totalPages) {
                userQuery.page = userPageInfo.totalPages;
                return fetchUsers();
            }

            renderStudents();
            renderUserPagination();
            updateUserStatCards();
        } catch (error) {
            if (seq !== userFetchSeq) return;
            console.error('Error fetching users:', error);
            if (throwOnError) throw error;
            if (userTableBody) {
                userTableBody.innerHTML = `<tr><td colspan="8" class="text-center">Could not load users. <button type="button" class="btn btn-tertiary" id="retryUserFetch">Retry</button></td></tr>`;
                document.getElementById('retryUserFetch')?.addEventListener('click', () => fetchUsers());
            }
        } finally {
            if (seq === userFetchSeq) setUserTableBusy(false);
        }
    }

    /** Reset to page 1 and refetch — for any control that changes the result set. */
    function refetchUsersFromFirstPage() {
        userQuery.page = 1;
        fetchUsers();
    }

    function setUserTableBusy(busy) {
        const container = document.getElementById('userTableContainer');
        if (container) container.setAttribute('aria-busy', busy ? 'true' : 'false');
    }

    /**
     * Slim user records for a <select>, from GET /api/admin/users/lookup.
     *
     * The endpoint caps what it returns, so a directory larger than the cap
     * yields a partial list. Callers get `truncated` alongside the rows and are
     * expected to say so — a picker that silently omits people is how an admin
     * concludes an account doesn't exist.
     */
    async function fetchUserLookup({ role = '', search = '' } = {}) {
        const params = new URLSearchParams();
        if (role) params.set('role', role);
        if (search) params.set('search', search);
        const res = await fetch(`/api/admin/users/lookup?${params.toString()}`, { credentials: 'include' });
        if (!res.ok) throw new Error(`Lookup failed (${res.status})`);
        const data = await res.json();
        const users = data.users || [];
        users.truncated = Boolean(data.truncated);
        users.total = data.total || users.length;
        return users;
    }

    /** A trailing "…and N more" option, so a capped picker admits it's capped. */
    function truncationNotice(list) {
        if (!list.truncated) return '';
        const hidden = list.total - list.length;
        return `<option value="" disabled>— ${hidden} more not shown; use the user table to find them —</option>`;
    }

    /**
     * Pull one user into the page cache by id, for the ?user=<id> deep link when
     * that user isn't in the current page. Returns whether it landed.
     */
    async function loadUserIntoCache(userId) {
        try {
            const res = await fetch(`/api/admin/users/lookup?id=${encodeURIComponent(userId)}`, { credentials: 'include' });
            if (!res.ok) return false;
            const data = await res.json();
            const user = (data.users || [])[0];
            if (!user) return false;
            students = students.concat([user]);
            return true;
        } catch (err) {
            console.error('Deep-link user fetch failed:', err);
            return false;
        }
    }

    /**
     * Updates the user count stat cards.
     *
     * Counts come from the server and describe the whole directory — they used
     * to be derived from the loaded array, which now holds a single page and
     * would report "50 users" no matter how many exist. A multi-role account is
     * counted under every role it holds, so the role cards can sum past the total.
     */
    function updateUserStatCards() {
        const counts = userPageInfo.counts;
        if (!counts) return;

        const el = (id, val) => {
            const node = document.getElementById(id);
            if (node) node.textContent = val;
        };

        el('statTotal', counts.total ?? 0);
        el('statStudents', counts.student ?? 0);
        el('statTeachers', counts.teacher ?? 0);
        el('statParents', counts.parent ?? 0);
        el('statAdmins', counts.admin ?? 0);
    }

    /** Page indicator + prev/next, rendered under the user table. */
    function renderUserPagination() {
        const host = document.getElementById('userPagination');
        if (!host) return;

        const { total, totalPages } = userPageInfo;
        if (!total) { host.innerHTML = ''; return; }

        const first = (userQuery.page - 1) * userQuery.limit + 1;
        const last = Math.min(total, first + students.length - 1);

        host.innerHTML = `
            <div class="pagination-status" role="status" aria-live="polite">
                Showing <strong>${first}–${last}</strong> of <strong>${total}</strong>${userQuery.search || userQuery.role ? ' matching' : ''}
            </div>
            <div class="pagination-controls">
                <button type="button" class="btn btn-tertiary" id="userPagePrev" ${userQuery.page <= 1 ? 'disabled' : ''} aria-label="Previous page">
                    <i class="fas fa-chevron-left"></i> Prev
                </button>
                <span class="pagination-page">Page ${userQuery.page} of ${totalPages}</span>
                <button type="button" class="btn btn-tertiary" id="userPageNext" ${userQuery.page >= totalPages ? 'disabled' : ''} aria-label="Next page">
                    Next <i class="fas fa-chevron-right"></i>
                </button>
                <label class="pagination-size">
                    <span>Per page</span>
                    <select id="userPageSize" aria-label="Users per page">
                        ${[25, 50, 100, 200].map(n => `<option value="${n}" ${n === userQuery.limit ? 'selected' : ''}>${n}</option>`).join('')}
                    </select>
                </label>
            </div>
        `;

        document.getElementById('userPagePrev')?.addEventListener('click', () => {
            if (userQuery.page <= 1) return;
            userQuery.page -= 1;
            fetchUsers();
        });
        document.getElementById('userPageNext')?.addEventListener('click', () => {
            if (userQuery.page >= userPageInfo.totalPages) return;
            userQuery.page += 1;
            fetchUsers();
        });
        document.getElementById('userPageSize')?.addEventListener('change', (e) => {
            userQuery.limit = parseInt(e.target.value, 10) || 50;
            refetchUsersFromFirstPage();
        });
    }
    
    /**
     * Fetches and displays the top students in the leaderboard panel.
     */
    async function fetchAndDisplayLeaderboard() {
        const leaderboardTableBody = document.querySelector('#leaderboardTable tbody');
        if (!leaderboardTableBody) return;

        leaderboardTableBody.innerHTML = `<tr><td colspan="4" style="text-align:center;">Loading...</td></tr>`;
        try {
            const response = await fetch('/api/leaderboard', { credentials: 'include' });
            if (!response.ok) throw new Error('Failed to load leaderboard');
            
            const topStudents = await response.json();
            leaderboardTableBody.innerHTML = '';
            
            if (topStudents.length === 0) {
                leaderboardTableBody.innerHTML = '<tr><td colspan="4" style="text-align:center;">No data available.</td></tr>';
                return;
            }

            topStudents.forEach((student, index) => {
                const row = leaderboardTableBody.insertRow();
                row.innerHTML = `
                    <td>${index + 1}</td>
                    <td>${student.name}</td>
                    <td>${student.level}</td>
                    <td>${student.xp}</td>
                `;
            });
        } catch (error) {
            console.error('Leaderboard error:', error);
            leaderboardTableBody.innerHTML = `<tr><td colspan="4" style="text-align:center;">Could not load leaderboard.</td></tr>`;
        }
    }

    /**
     * Paints the System Status panel from a /api/admin/health-check payload.
     *
     * This panel used to be decorative: it wrote 'Online' for the database on
     * any successful fetch (the endpoint never looked at Mongo) and the endpoint
     * returned the literal string 'Operational' for the AI service. It could not
     * report a problem, so its green was worthless. Every line below now comes
     * from something actually measured.
     */
    function renderSystemStatus(data) {
        const set = (id, text, cls, title) => {
            const el = document.getElementById(id);
            if (!el) return;
            el.textContent = text;
            if (cls) el.className = cls;
            el.title = title || '';
        };
        const ok = 'status-online';
        const bad = 'status-offline';
        // "unknown yet" must not borrow either of the other two colours: green
        // would assert a cross-check nothing has verified, red would report a
        // failure that has not happened.
        const warn = 'status-unknown';

        set('dbStatus', data.database?.connected ? 'Connected' : 'Disconnected',
            data.database?.connected ? ok : bad);

        // The colour follows the reported STATUS, not just the key check. Keying
        // it off missing keys alone painted "Degraded" green whenever every key
        // was present — which is the exact production case this panel exists
        // for (keys fine, Anthropic balance empty), so the one state it had to
        // get right was the one it got wrong.
        const providers = data.providers || {};
        const missing = Object.keys(providers).filter((k) => providers[k] !== 'ok');
        const overallOk = (data.status || 'Operational') === 'Operational';
        set('aiStatus',
            missing.length ? `Missing key: ${missing.join(', ')}` : (data.status || 'Operational'),
            (missing.length || !overallOk) ? bad : ok,
            missing.length ? 'These provider keys are not configured on this instance.' : '');

        // The verifier line is the one that catches the quiet failure: the key
        // can be present and valid while the account balance is empty, and then
        // grading silently moves to the tutor's own model.
        //
        // Three states. "Cross-checked" used to cover two of them, and the one it
        // hid was the one that mattered: a freshly restarted process has no
        // Claude call behind it, so every deploy painted the most reassuring
        // label on the least evidence. lastOkAt is the evidence, and it is shown
        // rather than merely consulted — a timestamp is what makes the green
        // worth anything.
        const v = data.verifier || {};
        const at = v.lastOkAt ? new Date(v.lastOkAt).toLocaleTimeString() : null;
        if (v.degraded) {
            set('verifierStatus', 'Self-grading (fallback)', bad,
                `Tier 1 (Claude) is unreachable, so answers are being graded by the same model that `
                + `writes them. ${v.fallbacks || 0} fallback${v.fallbacks === 1 ? '' : 's'}`
                + `${v.lastFallbackStatus ? `, last HTTP ${v.lastFallbackStatus}` : ''}`
                + `${v.lastFallbackMessage ? `: ${v.lastFallbackMessage}` : ''}`);
        } else if (!at) {
            // Not an alarm — nothing has asked yet. Every answer attempt makes a
            // tier-1 call (llmVerifier step 1 always runs; the CAS only replaces
            // step 2), so this clears on the next graded answer.
            set('verifierStatus', 'Not yet confirmed', warn,
                'No Claude verifier call has completed since this instance started, so the '
                + 'cross-check is unproven either way. The next graded answer settles it.');
        } else {
            set('verifierStatus', `Cross-checked · ${at}`, ok,
                'A Claude verifier call last succeeded at ' + new Date(v.lastOkAt).toLocaleString()
                + `. Answers are graded by a model on a different provider from the one that writes them.`
                + (v.fallbacks ? ` Recovered after ${v.fallbacks} fallback${v.fallbacks === 1 ? '' : 's'} earlier in this process.` : ''));
        }

        // Shown next to the verifier state on purpose: the same rate means two
        // different things depending on whether the cross-check is intact.
        if (typeof v.unverifiableRate === 'number') {
            const pct = `${(v.unverifiableRate * 100).toFixed(1)}%`;
            // An empty ring reports 0%, which is not a good rate — it is no rate.
            // Painting it green is the same mistake as painting an unconfirmed
            // verifier green: a reassuring colour on an absence of evidence.
            set('verifierUnverifiable',
                v.sampleSize ? `${pct} of last ${v.sampleSize}` : 'no answers yet',
                !v.sampleSize ? warn : (v.unverifiableRate > 0.35 ? bad : ok),
                v.sampleSize
                    ? 'Share of answer attempts that got no usable correct/incorrect verdict.'
                    : 'No answer attempts recorded since this instance started.');
        }

        const lastSyncTime = document.getElementById('lastSyncTime');
        if (lastSyncTime) lastSyncTime.textContent = new Date().toLocaleTimeString();
    }

    /**
     * Fetches the system health and updates the status panel.
     */
    async function fetchSystemStatus() {
        if (!document.getElementById('dbStatus')) return;
        try {
            const response = await fetch('/api/admin/health-check', { credentials: 'include' });
            if (!response.ok) throw new Error('Health check failed');
            renderSystemStatus(await response.json());
        } catch (error) {
            // The endpoint itself being unreachable is its own signal, and it is
            // NOT the same as a healthy instance — say unknown, never 'Online'.
            const dbStatus = document.getElementById('dbStatus');
            const aiStatus = document.getElementById('aiStatus');
            const verifierStatus = document.getElementById('verifierStatus');
            if (dbStatus) { dbStatus.textContent = 'Unreachable'; dbStatus.className = 'status-offline'; }
            if (aiStatus) { aiStatus.textContent = 'Unknown'; aiStatus.className = 'status-offline'; }
            if (verifierStatus) { verifierStatus.textContent = 'Unknown'; verifierStatus.className = 'status-offline'; }
        }
    }

    // -------------------------------------------------------------------------
    // --- Rendering Functions ---
    // -------------------------------------------------------------------------

    function renderTeacherOptions() {
        if (!teacherSelect) return;
        teacherSelect.innerHTML = '<option value="">Unassign</option>';
        for (const [id, name] of teacherMap.entries()) {
            const option = document.createElement('option');
            option.value = id;
            option.textContent = name;
            teacherSelect.appendChild(option);
        }
    }

    // sortStudents() lived here. Sorting is a database concern now — the same
    // six keys are whitelisted server-side in routes/admin.js (USER_SORTS), so
    // ordering holds across the whole directory rather than within one page.

    /**
     * Paint the current page. No filtering or sorting happens here — `students`
     * is already the exact set the server was asked for.
     *
     * Every user-controlled field goes through escapeHtml: names and emails are
     * attacker-supplied at signup and land in both text and attribute position.
     */
    function renderStudents() {
        if (!userTableBody) return;

        if (students.length === 0) {
            const narrowed = userQuery.search || userQuery.role;
            userTableBody.innerHTML = `<tr><td colspan="8" style="text-align: center;">${
                narrowed ? 'No users match this search.' : 'No users found.'
            }</td></tr>`;
            return;
        }

        userTableBody.innerHTML = students.map(s => {
            const id = escapeHtml(s._id);
            const name = escapeHtml(`${s.firstName || ''} ${s.lastName || ''}`.trim());
            const rolesHeld = (s.roles && s.roles.length > 0) ? s.roles : [s.role];
            const rolesLabel = (s.roles && s.roles.length > 1)
                ? s.roles.map(r => r.charAt(0).toUpperCase() + r.slice(1)).join(', ')
                : (s.role || 'N/A');
            const checked = selectedUsers.has(s._id) ? ' checked' : '';
            return `
            <tr data-studentid="${id}">
                <td><input type="checkbox" class="select-student" value="${id}"${checked} aria-label="Select ${name}"></td>
                <td><a href="#" class="student-name-link">${name}</a></td>
                <td>${escapeHtml(s.email || 'N/A')}</td>
                <td>${escapeHtml(rolesLabel)}</td>
                <td>${escapeHtml(teacherMap.get(s.teacherId) || 'N/A')}</td>
                <td>${formatDate(s.createdAt)}</td>
                <td>${formatDate(s.lastLogin)}</td>
                <td>
                    <button class="btn-icon edit-roles-btn" data-userid="${id}" data-username="${name}" data-roles="${escapeHtml(rolesHeld.join(','))}" title="Edit Roles" aria-label="Edit roles for ${name}">
                        <i class="fas fa-user-tag" aria-hidden="true"></i><span class="btn-icon-label">Roles</span>
                    </button>
                    <button class="btn-icon view-as-user-btn" data-userid="${id}" data-username="${name}" data-role="${escapeHtml(s.role || '')}" title="View as ${name}" aria-label="View as ${name}">
                        <i class="fas fa-eye"></i>
                    </button>
                    <button class="btn-icon send-credentials-btn" data-userid="${id}" data-username="${name}" data-email="${escapeHtml(s.email || '')}" title="Send login credentials email" aria-label="Send credentials to ${name}">
                        <i class="fas fa-envelope"></i>
                    </button>
                    <button class="btn-icon reset-screener-btn" data-studentid="${id}" data-studentname="${name}" title="Reset Screener" aria-label="Reset screener for ${name}">
                        <i class="fas fa-redo"></i>
                    </button>
                    <button class="btn-icon btn-danger delete-user-btn" data-userid="${id}" data-username="${name}" title="Delete User" aria-label="Delete ${name}">
                        <i class="fas fa-trash"></i>
                    </button>
                </td>
            </tr>
        `;
        }).join('');

        syncSelectAllCheckbox();
    }
    
    function formatDate(dateString) {
        if (!dateString) return 'N/A';
        return new Date(dateString).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
    }

    /**
     * Populates the student detail modal with data for a given student ID.
     * @param {string} studentId - The ID of the student to display.
     */
    async function populateModal(studentId) {
        const student = students.find(s => s._id === studentId);
        if (!student) return;

        // --- Populate Profile & Static Data ---
        modalStudentId.value = student._id;
        modalStudentName.textContent = `${student.firstName} ${student.lastName}`;
        studentProfileForm.elements.firstName.value = student.firstName || '';
        studentProfileForm.elements.lastName.value = student.lastName || '';
        studentProfileForm.elements.username.value = student.username || '';
        studentProfileForm.elements.email.value = student.email || '';
        studentProfileForm.elements.gradeLevel.value = student.gradeLevel || '';
        studentProfileForm.elements.mathCourse.value = student.mathCourse || '';
        studentProfileForm.elements.tonePreference.value = student.tonePreference || '';
        studentProfileForm.elements.learningStyle.value = student.learningStyle || '';
        studentProfileForm.elements.interests.value = (student.interests || []).join(', ');

        // --- Populate Usage Stats ---
        document.getElementById("totalActiveTutoringMinutes").textContent = student.totalActiveTutoringMinutes || 0;
        document.getElementById("weeklyActiveTutoringMinutes").textContent = student.weeklyActiveTutoringMinutes || 0;
        document.getElementById("xpDisplay").textContent = student.xp || 0;
        document.getElementById("levelDisplay").textContent = student.level || 0;
        document.getElementById("lastLoginDisplay").textContent = formatDate(student.lastLogin);
        document.getElementById("createdAtDisplay").textContent = formatDate(student.createdAt);
        
        openModal(studentId);

        // --- Asynchronously Fetch Dynamic Data ---
        conversationSummariesList.innerHTML = '<li>Loading conversation history...</li>';
        const iepGoalsList = document.getElementById("iepGoalsList");
        if(iepGoalsList) iepGoalsList.innerHTML = 'Loading goals...';

        try {
            const [convoRes, iepRes] = await Promise.all([
                fetch(`/api/admin/students/${studentId}/conversations`, { credentials: 'include' }),
                fetch(`/api/admin/students/${studentId}/iep`, { credentials: 'include' })
            ]);

            if (convoRes.ok) {
                const conversations = await convoRes.json();
                // Each li is a trigger for the transcript viewer
                // (public/js/teacher-transcripts.js). The profile-conv-item
                // class picks up the existing hover/focus styling from
                // transcript-viewer.css so admins see the same affordance.
                conversationSummariesList.innerHTML = conversations.length > 0
                    ? conversations
                        .sort((a, b) => new Date(b.date || b.startDate) - new Date(a.date || a.startDate))
                        .map(s => `<li class="profile-conv-item"
                                       data-student-id="${escapeHtml(studentId)}"
                                       data-conversation-id="${escapeHtml(s._id)}"
                                       role="button"
                                       tabindex="0"
                                       title="View full transcript"><strong>${formatDate(s.date || s.startDate)}:</strong> ${escapeHtml(s.summary || '')}</li>`)
                        .join('')
                    : '<li>No conversation history found.</li>';
            } else {
                conversationSummariesList.innerHTML = '<li>Error loading conversation history.</li>';
            }

            if (iepRes.ok) {
                const iepPlan = await iepRes.json();
                const accom = iepPlan?.accommodations || {};

                // Load standard accommodations
                studentIepForm.elements.extendedTime.checked = !!accom.extendedTime;
                studentIepForm.elements.reducedDistraction.checked = !!accom.reducedDistraction;
                studentIepForm.elements.calculatorAllowed.checked = !!accom.calculatorAllowed;
                studentIepForm.elements.audioReadAloud.checked = !!accom.audioReadAloud;
                studentIepForm.elements.chunkedAssignments.checked = !!accom.chunkedAssignments;
                studentIepForm.elements.breaksAsNeeded.checked = !!accom.breaksAsNeeded;
                studentIepForm.elements.digitalMultiplicationChart.checked = !!accom.digitalMultiplicationChart;
                studentIepForm.elements.largePrintHighContrast.checked = !!accom.largePrintHighContrast;
                studentIepForm.elements.mathAnxietySupport.checked = !!accom.mathAnxietySupport;

                // Load custom accommodations
                studentIepForm.elements.customAccommodations.value = (accom.custom || []).join('\n');

                // Load other fields
                studentIepForm.elements.readingLevel.value = iepPlan?.readingLevel || '';
                studentIepForm.elements.preferredScaffolds.value = (iepPlan?.preferredScaffolds || []).join(', ');

                // Load goals
                if (iepGoalsList) {
                    iepGoalsList.innerHTML = '';
                    (iepPlan.goals || []).forEach(goal => addAdminIepGoalToUI(goal));
                }
            } else {
                 if(iepGoalsList) iepGoalsList.innerHTML = '<li>Could not load IEP data.</li>';
            }

        } catch (error) {
            console.error("Failed to load dynamic modal data:", error);
            conversationSummariesList.innerHTML = '<li>Error loading data.</li>';
        }
    }

    // -------------------------------------------------------------------------
    // --- IEP Goal Helpers ---
    // -------------------------------------------------------------------------

    function addAdminIepGoalToUI(goal = {}) {
        if (!iepGoalsList) return;
        const li = document.createElement('li');
        li.className = 'iep-goal-item';
        li.style.cssText = 'list-style:none;border:1px solid #ddd;border-radius:8px;padding:12px;margin-bottom:10px;';
        li.innerHTML = `
            <label>Description:</label>
            <textarea class="goal-description" rows="2" required style="width:100%;margin-bottom:6px;">${escapeHtml(goal.description || '')}</textarea>
            <div style="display:flex;gap:10px;margin-top:5px;">
                <div style="flex:1;">
                    <label>Target Date:</label>
                    <input type="date" class="goal-target-date" value="${goal.targetDate ? new Date(goal.targetDate).toISOString().substring(0, 10) : ''}" />
                </div>
                <div style="flex:1;">
                    <label>Progress (%):</label>
                    <input type="number" class="goal-progress" min="0" max="100" value="${escapeHtml(goal.currentProgress || 0)}" />
                </div>
            </div>
            <label>Measurement Method:</label>
            <input type="text" class="goal-method" value="${escapeHtml(goal.measurementMethod || '')}" placeholder="e.g., Quiz scores, Observation" style="width:100%;margin-bottom:6px;" />
            <label>Status:</label>
            <select class="goal-status">
                <option value="active" ${goal.status === 'active' ? 'selected' : ''}>Active</option>
                <option value="completed" ${goal.status === 'completed' ? 'selected' : ''}>Completed</option>
                <option value="on-hold" ${goal.status === 'on-hold' ? 'selected' : ''}>On-Hold</option>
            </select>
            <button type="button" class="remove-goal-btn btn" style="margin-top:6px;color:#e74c3c;border:1px solid #e74c3c;background:transparent;cursor:pointer;">Remove Goal</button>
        `;
        iepGoalsList.appendChild(li);
        li.querySelector('.remove-goal-btn').addEventListener('click', () => li.remove());
    }

    function getAdminIepGoalsFromUI() {
        if (!iepGoalsList) return [];
        return Array.from(iepGoalsList.querySelectorAll('.iep-goal-item')).map(item => ({
            description: item.querySelector('.goal-description').value,
            targetDate: item.querySelector('.goal-target-date').value,
            currentProgress: parseFloat(item.querySelector('.goal-progress').value) || 0,
            measurementMethod: item.querySelector('.goal-method').value,
            status: item.querySelector('.goal-status').value,
        }));
    }

    if (adminAddIepGoalBtn) {
        adminAddIepGoalBtn.addEventListener('click', () => addAdminIepGoalToUI());
    }

    // -------------------------------------------------------------------------
    // --- Event Handlers ---
    // -------------------------------------------------------------------------

    if (userTableBody) {
        userTableBody.addEventListener('click', async (e) => {
            // Handle student name link click — route by role so teachers open
            // the drill-down modal and everyone else opens the student profile.
            const link = e.target.closest('.student-name-link');
            if (link) {
                e.preventDefault();
                const userId = link.closest('tr')?.dataset.studentid;
                if (userId) {
                    const target = students.find(s => s._id === userId);
                    if (isTeacherUser(target)) {
                        openTeacherModal(userId);
                    } else {
                        populateModal(userId);
                    }
                }
                return;
            }

            // Handle edit roles button click
            const editRolesBtn = e.target.closest('.edit-roles-btn');
            if (editRolesBtn) {
                e.preventDefault();
                e.stopPropagation();
                const userId = editRolesBtn.dataset.userid;
                const username = editRolesBtn.dataset.username;
                const currentRoles = editRolesBtn.dataset.roles.split(',');

                // Remove any existing popover
                document.querySelectorAll('.roles-popover').forEach(el => el.remove());

                // Create popover
                const popover = document.createElement('div');
                popover.className = 'roles-popover';
                popover.style.cssText = 'position:absolute;z-index:1000;background:#fff;border:1px solid #ddd;border-radius:8px;padding:12px;box-shadow:0 4px 12px rgba(0,0,0,0.15);min-width:180px;';
                popover.innerHTML = `
                    <div style="font-weight:600;margin-bottom:8px;font-size:0.9em;">${username}</div>
                    ${['student','teacher','parent','admin'].map(r => `
                        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;margin-bottom:4px;font-size:0.9em;">
                            <input type="checkbox" class="role-cb" value="${r}" ${currentRoles.includes(r) ? 'checked' : ''}>
                            ${r.charAt(0).toUpperCase() + r.slice(1)}
                        </label>
                    `).join('')}
                    <div style="display:flex;gap:6px;margin-top:10px;">
                        <button class="btn btn-primary save-roles-btn" style="padding:4px 12px;font-size:0.85em;">Save</button>
                        <button class="btn btn-tertiary cancel-roles-btn" style="padding:4px 12px;font-size:0.85em;">Cancel</button>
                    </div>
                `;

                // Position near the button
                editRolesBtn.closest('td').style.position = 'relative';
                editRolesBtn.closest('td').appendChild(popover);

                // Cancel
                popover.querySelector('.cancel-roles-btn').addEventListener('click', () => popover.remove());

                // Save
                popover.querySelector('.save-roles-btn').addEventListener('click', async () => {
                    const newRoles = Array.from(popover.querySelectorAll('.role-cb:checked')).map(cb => cb.value);
                    if (newRoles.length === 0) {
                        showToast('Select at least one role.', 'warning');
                        return;
                    }

                    const saveBtn = popover.querySelector('.save-roles-btn');
                    saveBtn.disabled = true;
                    saveBtn.textContent = 'Saving...';

                    try {
                        const response = await csrfFetch(`/api/admin/users/${userId}/roles`, {
                            method: 'PATCH',
                            headers: { 'Content-Type': 'application/json' },
                            credentials: 'include',
                            body: JSON.stringify({ roles: newRoles })
                        });
                        const result = await response.json();
                        if (response.ok && result.success) {
                            popover.remove();
                            await initializeDashboard();
                        } else {
                            throw new Error(result.message || 'Failed to update roles');
                        }
                    } catch (error) {
                        showToast(`Error: ${error.message}`, 'error');
                        saveBtn.disabled = false;
                        saveBtn.textContent = 'Save';
                    }
                });

                // Close on outside click
                setTimeout(() => {
                    const closeHandler = (evt) => {
                        if (!popover.contains(evt.target)) {
                            popover.remove();
                            document.removeEventListener('click', closeHandler);
                        }
                    };
                    document.addEventListener('click', closeHandler);
                }, 0);

                return;
            }

            // Handle send credentials email button click
            const sendCredsBtn = e.target.closest('.send-credentials-btn');
            if (sendCredsBtn) {
                e.preventDefault();
                const userId = sendCredsBtn.dataset.userid;
                const username = sendCredsBtn.dataset.username;
                const email = sendCredsBtn.dataset.email;

                if (!confirm(`Send login credentials to ${username} (${email})?\n\nThis will:\n• Generate a new temporary password\n• Email them their username and new password\n\nTheir current password will be replaced.`)) {
                    return;
                }

                try {
                    sendCredsBtn.disabled = true;
                    sendCredsBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';

                    const response = await csrfFetch(`/api/admin/users/${userId}/send-credentials`, {
                        method: 'POST',
                        credentials: 'include'
                    });

                    const result = await response.json();

                    if (response.ok && result.success) {
                        if (result.temporaryPassword) {
                            // Email failed but password was reset - show it
                            showToast(result.message, 'warning', 6000);
                        } else {
                            showToast(result.message, 'success');
                        }
                    } else {
                        throw new Error(result.message || 'Failed to send credentials');
                    }
                } catch (error) {
                    console.error('Send credentials error:', error);
                    showToast(`Error: ${error.message}`, 'error');
                } finally {
                    sendCredsBtn.disabled = false;
                    sendCredsBtn.innerHTML = '<i class="fas fa-envelope"></i>';
                }
                return;
            }

            // Handle reset screener button click
            const resetBtn = e.target.closest('.reset-screener-btn');
            if (resetBtn) {
                e.preventDefault();
                const studentId = resetBtn.dataset.studentid;
                const studentName = resetBtn.dataset.studentname;

                const reason = prompt(
                    `Reset placement assessment for ${studentName}?\n\n` +
                    `This will allow them to retake the screener.\n\n` +
                    `Optional: Enter a reason for this reset (e.g., "summer break", "skill regression"):`
                );

                // User cancelled
                if (reason === null) return;

                try {
                    resetBtn.disabled = true;
                    resetBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';

                    const response = await csrfFetch(`/api/admin/students/${studentId}/reset-assessment`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        credentials: 'include',
                        body: JSON.stringify({ reason: reason || 'Admin requested reset' })
                    });

                    const result = await response.json();

                    if (response.ok && result.success) {
                        showToast(`${result.message} — student can now retake the screener.`, 'success', 5000);
                        await initializeDashboard(); // Refresh the dashboard
                    } else {
                        throw new Error(result.message || 'Failed to reset assessment');
                    }
                } catch (error) {
                    console.error('Reset assessment error:', error);
                    showToast(`Error: ${error.message}`, 'error');
                } finally {
                    resetBtn.disabled = false;
                    resetBtn.innerHTML = '<i class="fas fa-redo"></i>';
                }
                return;
            }

            // Handle view-as-user button click
            const viewAsBtn = e.target.closest('.view-as-user-btn');
            if (viewAsBtn) {
                e.preventDefault();
                const userId = viewAsBtn.dataset.userid;
                const username = viewAsBtn.dataset.username;
                const role = viewAsBtn.dataset.role;

                if (!confirm(`View the app as ${username}?\n\nYou'll see exactly what this ${role} sees.\nChanges are disabled in view mode.`)) {
                    return;
                }

                try {
                    viewAsBtn.disabled = true;
                    viewAsBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';

                    await window.ImpersonationBanner.start(userId, { readOnly: true });
                    // Redirect happens automatically in the start function
                } catch (error) {
                    console.error('Failed to start user view:', error);
                    showToast(`Error: ${error.message || 'Failed to start user view'}`, 'error');
                    viewAsBtn.disabled = false;
                    viewAsBtn.innerHTML = '<i class="fas fa-eye"></i>';
                }
                return;
            }

            // Handle delete button click
            const deleteBtn = e.target.closest('.delete-user-btn');
            if (deleteBtn) {
                e.preventDefault();
                const userId = deleteBtn.dataset.userid;
                const username = deleteBtn.dataset.username;

                if (!confirm(`⚠️ Are you sure you want to delete "${username}"?\n\nThis will permanently delete:\n• Their account\n• All conversation history\n• All progress data\n\nThis action CANNOT be undone.`)) {
                    return;
                }

                try {
                    deleteBtn.disabled = true;
                    deleteBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';

                    const response = await csrfFetch(`/api/admin/users/${userId}`, {
                        method: 'DELETE',
                        credentials: 'include'
                    });

                    const result = await response.json();

                    if (response.ok && result.success) {
                        showToast(result.message, 'success');
                        await initializeDashboard(); // Refresh the dashboard
                    } else {
                        throw new Error(result.message || 'Failed to delete user');
                    }
                } catch (error) {
                    console.error('Delete error:', error);
                    showToast(`Error: ${error.message}`, 'error');
                    deleteBtn.disabled = false;
                    deleteBtn.innerHTML = '<i class="fas fa-trash"></i>';
                }
            }
        });
    }

    // Each control writes its value into `userQuery` and refetches from page 1 —
    // the result set is the server's answer, so narrowing it is a round trip.
    if (studentSearch) studentSearch.addEventListener("input", debounce(() => {
        userQuery.search = studentSearch.value.trim();
        refetchUsersFromFirstPage();
    }, 300));
    const userRoleFilter = document.getElementById('userRoleFilter');
    if (userRoleFilter) userRoleFilter.addEventListener("change", () => {
        userQuery.role = userRoleFilter.value || '';
        refetchUsersFromFirstPage();
    });
    const userSortSelect = document.getElementById('userSortSelect');
    if (userSortSelect) userSortSelect.addEventListener("change", () => {
        // When the dropdown changes, sync the column-header indicators
        // so the visual state matches whichever control the user used.
        syncSortHeaderState(userSortSelect.value);
        userQuery.sort = userSortSelect.value;
        refetchUsersFromFirstPage();
    });

    // --- Clickable column-header sort ---
    // Each .th-sortable in #userListTable carries a data-sort-key.
    // Click cycles ascending → descending; setting #userSortSelect to
    // the corresponding option keeps the existing dropdown in sync and
    // the value is sent to the server, which does the actual ordering.
    // No new sort engine.
    const SORT_HEADER_MAP = {
        // headerKey: { asc: <userSortSelect value>, desc: <userSortSelect value> }
        name:      { asc: 'name-asc',  desc: 'name-desc' },
        created:   { asc: 'oldest',    desc: 'newest' },
        lastLogin: { asc: 'last-login', desc: 'last-login' } // last-login already sorts most-recent first
    };

    function syncSortHeaderState(selectValue) {
        // Map a userSortSelect value back to a header key + direction
        // so the active column header lights up correctly.
        const headers = document.querySelectorAll('.user-table thead th.th-sortable');
        headers.forEach(th => th.setAttribute('aria-sort', 'none'));
        for (const [key, dirs] of Object.entries(SORT_HEADER_MAP)) {
            const header = document.querySelector(`.user-table thead th.th-sortable[data-sort-key="${key}"]`);
            if (!header) continue;
            if (dirs.asc === selectValue)  header.setAttribute('aria-sort', 'ascending');
            if (dirs.desc === selectValue) header.setAttribute('aria-sort', 'descending');
        }
    }

    document.querySelectorAll('.user-table thead th.th-sortable').forEach(th => {
        const handler = () => {
            if (!userSortSelect) return;
            const key = th.dataset.sortKey;
            const dirs = SORT_HEADER_MAP[key];
            if (!dirs) return;
            const current = th.getAttribute('aria-sort');
            // Default cycle: clicking an inactive column starts descending
            // for date-like columns, ascending for name. Re-clicking
            // toggles direction.
            let next;
            if (current === 'ascending') next = dirs.desc;
            else if (current === 'descending') next = dirs.asc;
            else next = (key === 'name') ? dirs.asc : dirs.desc;
            userSortSelect.value = next;
            syncSortHeaderState(next);
            userQuery.sort = next;
            refetchUsersFromFirstPage();
        };
        th.addEventListener('click', handler);
        th.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handler(); }
        });
    });

    // Initialize the indicator state to reflect whatever the dropdown
    // currently shows (defaults to "newest" on first paint).
    if (userSortSelect) syncSortHeaderState(userSortSelect.value);

    if (assignButton) {
        assignButton.addEventListener("click", async () => {
            const selectedIds = Array.from(userTableBody.querySelectorAll(".select-student:checked")).map(cb => cb.value);
            if (selectedIds.length === 0) {
                showToast('Please select at least one student.', 'warning');
                return;
            }
            
            const teacherId = teacherSelect.value;
            if (!teacherId && !confirm("This will unassign the selected students from any teacher. Are you sure?")) {
                return;
            }
            
            try {
                const res = await csrfFetch("/api/admin/assign-teacher", {
                    method: "PATCH",
                    headers: { 'Content-Type': 'application/json', 'credentials': 'include' },
                    body: JSON.stringify({ studentIds: selectedIds, teacherId: teacherId || null })
                });
                const result = await res.json();
                if(!res.ok) throw new Error(result.message || "Failed to assign teacher.");
                
                showToast(result.message, 'success');
                await initializeDashboard(); // Refresh all data
            } catch (error) {
                showToast(`Error: ${error.message}`, 'error');
            }
        });
    }

    if (saveChangesButton) {
        saveChangesButton.addEventListener("click", async () => {
            const studentId = modalStudentId.value;
            if (!studentId) return;

            const profileData = {
                firstName: studentProfileForm.elements.firstName.value,
                lastName: studentProfileForm.elements.lastName.value,
                email: studentProfileForm.elements.email.value,
                gradeLevel: studentProfileForm.elements.gradeLevel.value,
                mathCourse: studentProfileForm.elements.mathCourse.value,
                tonePreference: studentProfileForm.elements.tonePreference.value,
                learningStyle: studentProfileForm.elements.learningStyle.value,
                interests: studentProfileForm.elements.interests.value.split(',').map(s => s.trim()).filter(Boolean)
            };

            // Build accommodations object
            const accommodations = {
                extendedTime: studentIepForm.elements.extendedTime.checked,
                reducedDistraction: studentIepForm.elements.reducedDistraction.checked,
                calculatorAllowed: studentIepForm.elements.calculatorAllowed.checked,
                audioReadAloud: studentIepForm.elements.audioReadAloud.checked,
                chunkedAssignments: studentIepForm.elements.chunkedAssignments.checked,
                breaksAsNeeded: studentIepForm.elements.breaksAsNeeded.checked,
                digitalMultiplicationChart: studentIepForm.elements.digitalMultiplicationChart.checked,
                largePrintHighContrast: studentIepForm.elements.largePrintHighContrast.checked,
                mathAnxietySupport: studentIepForm.elements.mathAnxietySupport.checked,
            };

            // Add custom accommodations array
            const customAccomText = studentIepForm.elements.customAccommodations.value.trim();
            if (customAccomText) {
                accommodations.custom = customAccomText.split('\n').map(s => s.trim()).filter(Boolean);
            } else {
                accommodations.custom = [];
            }

            const iepData = {
                accommodations,
                readingLevel: studentIepForm.elements.readingLevel.value,
                preferredScaffolds: studentIepForm.elements.preferredScaffolds.value.split(',').map(s => s.trim()).filter(Boolean),
                goals: getAdminIepGoalsFromUI()
            };

            saveChangesButton.disabled = true;
            saveChangesButton.textContent = 'Saving...';

            try {
                const [profileRes, iepRes] = await Promise.all([
                    csrfFetch(`/api/admin/students/${studentId}/profile`, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json', 'credentials': 'include' },
                        body: JSON.stringify(profileData)
                    }),
                    csrfFetch(`/api/admin/students/${studentId}/iep`, {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json', 'credentials': 'include' },
                        body: JSON.stringify(iepData)
                    })
                ]);

                if (!profileRes.ok || !iepRes.ok) throw new Error('Failed to save one or more sections.');

                showToast('Student updated successfully!', 'success');
                closeModal();
                await initializeDashboard();

            } catch (error) {
                showToast(`Could not save changes: ${error.message}`, 'error');
            } finally {
                saveChangesButton.disabled = false;
                saveChangesButton.textContent = 'Save Changes';
            }
        });
    }

    if (closeModalButton) closeModalButton.addEventListener('click', closeModal);
    if (cancelButton) cancelButton.addEventListener('click', closeModal);

    // -------------------------------------------------------------------------
    // --- Reports Functionality ---
    // -------------------------------------------------------------------------

    const usageReportModal = document.getElementById('usageReportModal');
    const liveActivityModal = document.getElementById('liveActivityModal');
    const summariesModal = document.getElementById('summariesModal');
    const openUsageReportBtn = document.getElementById('openUsageReportBtn');
    const openLiveActivityBtn = document.getElementById('openLiveActivityBtn');
    const openSummariesBtn = document.getElementById('openSummariesBtn');
    const closeUsageReportBtn = document.getElementById('closeUsageReportBtn');
    const closeLiveActivityBtn = document.getElementById('closeLiveActivityBtn');
    const closeSummariesBtn = document.getElementById('closeSummariesBtn');
    const applyReportFilters = document.getElementById('applyReportFilters');
    const exportReportCSV = document.getElementById('exportReportCSV');
    const refreshLiveActivityBtn = document.getElementById('refreshLiveActivityBtn');
    const refreshSummariesBtn = document.getElementById('refreshSummariesBtn');
    const applySummariesFilters = document.getElementById('applySummariesFilters');

    let currentReportData = null;
    let currentSummariesData = null;

    // Open/Close Usage Report Modal
    if (openUsageReportBtn) {
        openUsageReportBtn.addEventListener('click', () => {
            usageReportModal?.classList.add('is-visible');
            loadUsageReport();
        });
    }

    if (closeUsageReportBtn) {
        closeUsageReportBtn.addEventListener('click', () => {
            usageReportModal?.classList.remove('is-visible');
        });
    }

    // Open/Close Live Activity Modal
    if (openLiveActivityBtn) {
        openLiveActivityBtn.addEventListener('click', () => {
            liveActivityModal?.classList.add('is-visible');
            loadLiveActivity();
        });
    }

    if (closeLiveActivityBtn) {
        closeLiveActivityBtn.addEventListener('click', () => {
            liveActivityModal?.classList.remove('is-visible');
        });
    }

    // Open/Close Summaries Modal
    if (openSummariesBtn) {
        openSummariesBtn.addEventListener('click', () => {
            summariesModal?.classList.add('is-visible');
            loadSummaries();
        });
    }

    if (closeSummariesBtn) {
        closeSummariesBtn.addEventListener('click', () => {
            summariesModal?.classList.remove('is-visible');
        });
    }

    // Apply Filters
    if (applyReportFilters) {
        applyReportFilters.addEventListener('click', loadUsageReport);
    }

    // Refresh Live Activity
    if (refreshLiveActivityBtn) {
        refreshLiveActivityBtn.addEventListener('click', loadLiveActivity);
    }

    // Refresh Summaries
    if (refreshSummariesBtn) {
        refreshSummariesBtn.addEventListener('click', loadSummaries);
    }

    // Apply Summaries Filters
    if (applySummariesFilters) {
        applySummariesFilters.addEventListener('click', () => {
            if (currentSummariesData) {
                renderSummaries(currentSummariesData.users);
            }
        });
    }

    // Export CSV
    if (exportReportCSV) {
        exportReportCSV.addEventListener('click', exportUsageReportToCSV);
    }

    /**
     * Load Usage Report from API
     */
    async function loadUsageReport() {
        try {
            const role = document.getElementById('reportRoleFilter')?.value || '';
            const sortBy = document.getElementById('reportSortBy')?.value || 'lastLogin';
            const sortOrder = document.getElementById('reportSortOrder')?.value || 'desc';

            const params = new URLSearchParams();
            if (role) params.append('role', role);
            params.append('sortBy', sortBy);
            params.append('sortOrder', sortOrder);

            const response = await fetch(`/api/admin/reports/usage?${params.toString()}`, {
                credentials: 'include'
            });

            if (!response.ok) throw new Error('Failed to load usage report');

            const data = await response.json();
            currentReportData = data;

            // Update summary stats
            document.getElementById('summaryTotalUsers').textContent = data.summary.totalUsers;
            document.getElementById('summaryActiveToday').textContent = data.summary.activeToday;
            document.getElementById('summaryActiveWeek').textContent = data.summary.activeThisWeek;
            document.getElementById('summaryTotalMinutes').textContent = data.summary.totalMinutesAllTime.toLocaleString();
            document.getElementById('summaryWeekMinutes').textContent = data.summary.totalMinutesThisWeek.toLocaleString();
            document.getElementById('summaryAvgMinutes').textContent = data.summary.averageMinutesPerUser;

            // Render user table
            renderUsageReportTable(data.users);

        } catch (error) {
            console.error('Error loading usage report:', error);
            showToast('Failed to load usage report', 'error');
        }
    }

    /**
     * Render Usage Report Table
     */
    function renderUsageReportTable(users) {
        const tbody = document.getElementById('usageReportTableBody');
        if (!tbody) return;

        if (users.length === 0) {
            tbody.innerHTML = '<tr><td colspan="9" style="text-align: center;">No users found</td></tr>';
            return;
        }

        tbody.innerHTML = users.map(user => {
            const lastLogin = user.lastLogin
                ? new Date(user.lastLogin).toLocaleDateString()
                : 'Never';
            const daysSince = user.daysSinceLastLogin !== null
                ? `(${user.daysSinceLastLogin}d ago)`
                : '';

            return `
                <tr>
                    <td><strong>${user.name}</strong></td>
                    <td><span class="badge badge-${user.role}">${user.role}</span></td>
                    <td>${lastLogin} ${daysSince}</td>
                    <td>${user.totalMinutes}</td>
                    <td>${user.weeklyMinutes}</td>
                    <td>${user.sessionCount}</td>
                    <td>${user.level}</td>
                    <td>${user.xp.toLocaleString()}</td>
                    <td>${user.teacher || '-'}</td>
                </tr>
            `;
        }).join('');
    }

    /**
     * Export Usage Report to CSV
     */
    function exportUsageReportToCSV() {
        if (!currentReportData || !currentReportData.users) {
            showToast('No report data to export', 'warning');
            return;
        }

        const headers = ['Name', 'Role', 'Email', 'Last Login', 'Total Minutes', 'Weekly Minutes', 'Sessions', 'Level', 'XP', 'Teacher'];
        const rows = currentReportData.users.map(user => [
            user.name,
            user.role,
            user.email,
            user.lastLogin ? new Date(user.lastLogin).toISOString() : 'Never',
            user.totalMinutes,
            user.weeklyMinutes,
            user.sessionCount,
            user.level,
            user.xp,
            user.teacher || ''
        ]);

        const csvContent = [
            headers.join(','),
            ...rows.map(row => row.map(cell => `"${cell}"`).join(','))
        ].join('\n');

        const blob = new Blob([csvContent], { type: 'text/csv' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `usage-report-${new Date().toISOString().split('T')[0]}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    }

    /**
     * Load Live Activity Feed
     */
    async function loadLiveActivity() {
        const container = document.getElementById('liveActivityContainer');
        if (!container) return;

        container.innerHTML = '<p style="text-align: center;"><i class="fas fa-spinner fa-spin"></i> Loading...</p>';

        try {
            const response = await fetch('/api/admin/reports/live-activity', {
                credentials: 'include'
            });

            if (!response.ok) throw new Error('Failed to load live activity');

            const data = await response.json();
            renderLiveActivity(data.sessions);

        } catch (error) {
            console.error('Error loading live activity:', error);
            container.innerHTML = '<p style="text-align: center; color: red;">Failed to load live activity</p>';
        }
    }

    /**
     * Render Live Activity Cards
     */
    function renderLiveActivity(sessions) {
        const container = document.getElementById('liveActivityContainer');
        if (!container) return;

        if (sessions.length === 0) {
            container.innerHTML = `
                <div class="no-activity-message">
                    <i class="fas fa-inbox"></i>
                    <p>No active sessions in the last 10 minutes</p>
                </div>
            `;
            return;
        }

        container.innerHTML = sessions.map(session => {
            const accuracy = session.problemsAttempted > 0
                ? Math.round((session.problemsCorrect / session.problemsAttempted) * 100)
                : 0;

            const isStruggling = session.strugglingWith || session.alerts.length > 0;
            const cardClass = isStruggling ? 'activity-card struggling' : 'activity-card';

            return `
                <div class="${cardClass}">
                    <div class="activity-header">
                        <div class="activity-student-name">
                            ${session.studentName}
                            <span class="activity-topic">${session.currentTopic}</span>
                        </div>
                        <div class="activity-time">
                            <i class="fas fa-clock"></i> ${session.minutesAgo}m ago
                        </div>
                    </div>
                    <div class="activity-stats">
                        <div class="activity-stat">
                            <i class="fas fa-hourglass-half"></i> ${session.activeMinutes} min
                        </div>
                        <div class="activity-stat">
                            <i class="fas fa-tasks"></i> ${session.problemsCorrect}/${session.problemsAttempted} correct (${accuracy}%)
                        </div>
                        <div class="activity-stat">
                            <i class="fas fa-trophy"></i> Level ${session.level} (${session.xp.toLocaleString()} XP)
                        </div>
                    </div>
                    ${isStruggling ? `
                        <div class="struggle-alert">
                            <i class="fas fa-exclamation-triangle"></i>
                            <strong>Struggling with:</strong> ${session.strugglingWith || 'Current concept'}
                        </div>
                    ` : ''}
                </div>
            `;
        }).join('');
    }

    /**
     * Load User Summaries from API
     */
    async function loadSummaries() {
        const container = document.getElementById('summariesContainer');
        if (!container) return;

        container.innerHTML = '<p style="text-align: center;"><i class="fas fa-spinner fa-spin"></i> Loading...</p>';

        try {
            const response = await fetch('/api/admin/reports/summaries', {
                credentials: 'include'
            });

            if (!response.ok) throw new Error('Failed to load summaries');

            const data = await response.json();
            currentSummariesData = data;

            renderSummaries(data.users);

        } catch (error) {
            console.error('Error loading summaries:', error);
            container.innerHTML = '<p style="text-align: center; color: red;">Failed to load summaries</p>';
        }
    }

    /**
     * Render User Summaries
     */
    function renderSummaries(users) {
        const container = document.getElementById('summariesContainer');
        const countDisplay = document.getElementById('summariesCount');
        if (!container) return;

        // Apply filters
        const roleFilter = document.getElementById('summariesRoleFilter')?.value || '';
        const searchQuery = document.getElementById('summariesSearchInput')?.value.toLowerCase().trim() || '';

        let filteredUsers = users;

        if (roleFilter) {
            filteredUsers = filteredUsers.filter(u => userHasRole(u, roleFilter));
        }

        if (searchQuery) {
            filteredUsers = filteredUsers.filter(u =>
                u.name.toLowerCase().includes(searchQuery) ||
                u.email.toLowerCase().includes(searchQuery) ||
                u.username.toLowerCase().includes(searchQuery)
            );
        }

        if (countDisplay) {
            countDisplay.textContent = filteredUsers.length;
        }

        if (filteredUsers.length === 0) {
            container.innerHTML = `
                <div class="no-activity-message">
                    <i class="fas fa-inbox"></i>
                    <p>No users found matching your filters</p>
                </div>
            `;
            return;
        }

        container.innerHTML = filteredUsers.map(user => {
            const lastLogin = user.lastLogin
                ? new Date(user.lastLogin).toLocaleDateString()
                : 'Never';

            const conversationsHtml = user.recentConversations && user.recentConversations.length > 0
                ? user.recentConversations.map(conv => `
                    <div class="conversation-summary-item">
                        <div class="conversation-date">
                            <i class="fas fa-calendar"></i> ${formatDate(conv.startDate)}
                            <span style="color: #888; margin-left: 10px;">
                                <i class="fas fa-clock"></i> ${conv.activeMinutes || 0} min
                            </span>
                        </div>
                        <div class="conversation-summary-text">${conv.summary || 'No summary available'}</div>
                    </div>
                `).join('')
                : '<p style="color: #888; font-style: italic;">No recent conversation summaries</p>';

            return `
                <div class="user-summary-card" style="border: 1px solid #ddd; border-radius: 8px; padding: 20px; margin-bottom: 20px; background: white;">
                    <div style="display: flex; justify-content: space-between; align-items: start; margin-bottom: 15px;">
                        <div>
                            <h4 style="margin: 0 0 5px 0; color: #333;">
                                <i class="fas fa-user"></i> ${user.name}
                                <span class="badge badge-${user.role}" style="margin-left: 10px; font-size: 0.8em;">${user.role}</span>
                            </h4>
                            <div style="color: #666; font-size: 0.9em;">
                                <i class="fas fa-envelope"></i> ${user.email}
                                ${user.username ? `<span style="margin-left: 15px;"><i class="fas fa-at"></i> ${user.username}</span>` : ''}
                            </div>
                        </div>
                        <div style="text-align: right; font-size: 0.9em; color: #666;">
                            <div><strong>Last Login:</strong> ${lastLogin}</div>
                            ${user.teacher ? `<div><strong>Teacher:</strong> ${user.teacher}</div>` : ''}
                        </div>
                    </div>

                    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin-bottom: 15px; padding: 10px; background: #f8f9fa; border-radius: 5px;">
                        <div class="stat-item">
                            <i class="fas fa-trophy"></i> <strong>Level:</strong> ${user.level}
                        </div>
                        <div class="stat-item">
                            <i class="fas fa-star"></i> <strong>XP:</strong> ${user.xp.toLocaleString()}
                        </div>
                        <div class="stat-item">
                            <i class="fas fa-clock"></i> <strong>Total Min:</strong> ${user.totalMinutes}
                        </div>
                        <div class="stat-item">
                            <i class="fas fa-calendar-week"></i> <strong>Weekly Min:</strong> ${user.weeklyMinutes}
                        </div>
                    </div>

                    <div style="border-top: 1px solid #eee; padding-top: 15px;">
                        <h5 style="margin: 0 0 10px 0; color: #555;">
                            <i class="fas fa-comments"></i> Recent Conversation Summaries
                        </h5>
                        <div class="conversation-summaries">
                            ${conversationsHtml}
                        </div>
                    </div>
                </div>
            `;
        }).join('');
    }

    // -------------------------------------------------------------------------
    // --- Survey Responses & Analytics ---
    // -------------------------------------------------------------------------

    /**
     * Fetches survey statistics for the preview panel
     */
    async function fetchSurveyStatsPreview() {
        try {
            const response = await fetch('/api/admin/survey-stats', { credentials: 'include' });
            if (!response.ok) throw new Error('Failed to fetch survey stats');

            const data = await response.json();
            const stats = data.stats;

            // Update preview panel
            document.getElementById('totalSurveyResponses').textContent = stats.totalResponses || 0;

            // Calculate average rating from full data
            const responsesRes = await fetch('/api/admin/survey-responses?limit=1000', { credentials: 'include' });
            if (responsesRes.ok) {
                const responsesData = await responsesRes.json();
                const avgRating = responsesData.stats?.averageRating || 0;
                document.getElementById('avgRating').textContent = avgRating;
            }

            // Calculate tour completion rate
            const tourCompletionRate = stats.totalUsers > 0
                ? Math.round((stats.tourCompletedCount / stats.totalUsers) * 100)
                : 0;
            document.getElementById('tourCompletionRate').textContent = tourCompletionRate;

        } catch (error) {
            console.error('Error fetching survey stats preview:', error);
        }
    }

    /**
     * Opens the survey responses modal and loads data
     */
    async function openSurveyResponsesModal() {
        const modal = document.getElementById('surveyResponsesModal');
        if (!modal) return;

        modal.classList.add('is-visible');
        await loadSurveyResponses();
    }

    /**
     * Closes the survey responses modal
     */
    function closeSurveyResponsesModal() {
        const modal = document.getElementById('surveyResponsesModal');
        if (modal) modal.classList.remove('is-visible');
    }

    /**
     * Loads and displays survey responses
     */
    async function loadSurveyResponses() {
        try {
            const response = await fetch('/api/admin/survey-responses?limit=100', { credentials: 'include' });
            if (!response.ok) throw new Error('Failed to fetch survey responses');

            const data = await response.json();
            const { stats, responses } = data;

            // Update statistics
            document.getElementById('surveyTotalResponses').textContent = stats.totalResponses || 0;
            document.getElementById('surveyTotalUsers').textContent = stats.totalUsers || 0;
            document.getElementById('surveyAvgRating').textContent = `${stats.averageRating || 0} / 5`;
            document.getElementById('surveyAvgHelpfulness').textContent = `${stats.averageHelpfulness || 0} / 5`;
            document.getElementById('surveyAvgWillingness').textContent = `${stats.averageWillingness || 0} / 10`;

            // Get tour stats
            const statsRes = await fetch('/api/admin/survey-stats', { credentials: 'include' });
            if (statsRes.ok) {
                const statsData = await statsRes.json();
                document.getElementById('surveyTourCompleted').textContent =
                    `${statsData.stats.tourCompletedCount || 0} / ${statsData.stats.totalUsers || 0}`;
            }

            // Render rating distribution
            renderRatingDistribution(stats.ratingDistribution);

            // Render experience breakdown
            renderExperienceBreakdown(stats.experienceBreakdown);

            // Render responses table
            renderSurveyResponsesTable(responses);

            // Update count
            document.getElementById('responsesCount').textContent = responses.length;

        } catch (error) {
            console.error('Error loading survey responses:', error);
            document.getElementById('surveyResponsesTableBody').innerHTML =
                '<tr><td colspan="8" style="text-align: center; color: #e74c3c;">Failed to load survey responses</td></tr>';
        }
    }

    /**
     * Renders the rating distribution bar chart
     */
    function renderRatingDistribution(distribution) {
        const container = document.getElementById('ratingDistribution');
        if (!container) return;

        const maxCount = Math.max(...Object.values(distribution), 1);

        container.innerHTML = Object.entries(distribution)
            .sort((a, b) => parseInt(a[0]) - parseInt(b[0]))
            .map(([rating, count]) => {
                const height = (count / maxCount) * 100;
                const color = rating >= 4 ? '#4CAF50' : rating >= 3 ? '#FFC107' : '#f44336';
                return `
                    <div style="flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: flex-end;">
                        <div style="font-size: 0.9em; font-weight: bold; margin-bottom: 5px; color: #333;">${count}</div>
                        <div style="width: 100%; height: ${height}%; background: ${color}; border-radius: 4px 4px 0 0; min-height: ${count > 0 ? '20px' : '0'}; transition: height 0.3s;"></div>
                        <div style="margin-top: 8px; font-size: 0.9em; color: #666;">★${rating}</div>
                    </div>
                `;
            }).join('');
    }

    /**
     * Renders the experience breakdown
     */
    function renderExperienceBreakdown(breakdown) {
        const container = document.getElementById('experienceBreakdown');
        if (!container) return;

        const experienceColors = {
            excellent: '#4CAF50',
            good: '#8BC34A',
            okay: '#FFC107',
            frustrating: '#FF9800',
            confusing: '#f44336'
        };

        const experienceIcons = {
            excellent: 'fa-smile-beam',
            good: 'fa-smile',
            okay: 'fa-meh',
            frustrating: 'fa-frown',
            confusing: 'fa-dizzy'
        };

        if (Object.keys(breakdown).length === 0) {
            container.innerHTML = '<p style="text-align: center; color: #999;">No experience data yet</p>';
            return;
        }

        container.innerHTML = Object.entries(breakdown)
            .sort((a, b) => b[1] - a[1])
            .map(([experience, count]) => {
                const color = experienceColors[experience] || '#999';
                const icon = experienceIcons[experience] || 'fa-circle';
                return `
                    <div style="display: flex; align-items: center; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #e0e0e0;">
                        <div style="display: flex; align-items: center; gap: 10px;">
                            <i class="fas ${icon}" style="color: ${color}; font-size: 1.2em;"></i>
                            <span style="text-transform: capitalize; font-weight: 500;">${escapeHtml(experience)}</span>
                        </div>
                        <div style="display: flex; align-items: center; gap: 10px;">
                            <div style="background: ${color}; color: white; padding: 4px 12px; border-radius: 12px; font-size: 0.9em; font-weight: bold;">
                                ${count}
                            </div>
                        </div>
                    </div>
                `;
            }).join('');
    }

    /**
     * Renders the survey responses table
     */
    function renderSurveyResponsesTable(responses) {
        const tbody = document.getElementById('surveyResponsesTableBody');
        if (!tbody) return;

        if (responses.length === 0) {
            tbody.innerHTML = '<tr><td colspan="8" style="text-align: center; color: #999;">No survey responses yet</td></tr>';
            return;
        }

        // Comments are shown IN FULL, on a row of their own under the
        // numbers. They used to be cut to 40-50 characters with the rest in a
        // hover tooltip, which a phone cannot open. Everything a user typed is
        // escaped. On a phone the stylesheet turns each response into a card
        // (admin-dashboard.html, ".survey-table").
        const cell = (label, html, extra = '') =>
            `<td data-label="${label}"${extra}><span>${html}</span></td>`;
        const centered = ' style="text-align: center;"';
        const comment = (label, text) => {
            const t = String(text == null ? '' : text).trim();
            return t
                ? `<div class="survey-comment"><b>${label}</b><span>${escapeHtml(t)}</span></div>`
                : '';
        };

        tbody.innerHTML = responses.map(r => {
            const date = new Date(r.submittedAt).toLocaleString();
            const stars = Math.max(0, Math.min(5, Math.round(Number(r.rating) || 0)));
            const rating = stars ? `${'★'.repeat(stars)}${'☆'.repeat(5 - stars)}` : '-';
            const outOf = (v, n) => (v !== null && v !== undefined && v !== ''
                ? `${escapeHtml(v)} / ${n}` : '-');
            const comments = comment('Feedback', r.feedback)
                + comment('Bugs', r.bugs)
                + comment('Features', r.features);

            return `
                <tr class="survey-row${comments ? ' has-comments' : ''}">
                    ${cell('Date', escapeHtml(date), ' style="white-space: nowrap;"')}
                    ${cell('User', `${escapeHtml(r.userName || 'Unknown')}<br><small style="color: #666;">${escapeHtml(r.userEmail || '')}</small>`)}
                    ${cell('Rating', rating, centered)}
                    ${cell('Experience', escapeHtml(r.experience || '-'))}
                    ${cell('Helpfulness', outOf(r.helpfulness, 5), centered)}
                    ${cell('Difficulty', outOf(r.difficulty, 5), centered)}
                    ${cell('Willingness', outOf(r.willingness, 10), centered)}
                    ${cell('Session (min)', escapeHtml(r.sessionDuration || '-'), centered)}
                </tr>
                ${comments ? `<tr class="survey-comments"><td colspan="8">${comments}</td></tr>` : ''}
            `;
        }).join('');
    }

    // Event Listeners for Survey Modal
    const openSurveyResponsesBtn = document.getElementById('openSurveyResponsesBtn');
    const closeSurveyResponsesBtn = document.getElementById('closeSurveyResponsesBtn');
    const refreshSurveyResponsesBtn = document.getElementById('refreshSurveyResponsesBtn');

    if (openSurveyResponsesBtn) {
        openSurveyResponsesBtn.addEventListener('click', openSurveyResponsesModal);
    }

    if (closeSurveyResponsesBtn) {
        closeSurveyResponsesBtn.addEventListener('click', closeSurveyResponsesModal);
    }

    if (refreshSurveyResponsesBtn) {
        refreshSurveyResponsesBtn.addEventListener('click', loadSurveyResponses);
    }

    // Close modal on outside click
    const surveyModal = document.getElementById('surveyResponsesModal');
    if (surveyModal) {
        surveyModal.addEventListener('click', (e) => {
            if (e.target === surveyModal) {
                closeSurveyResponsesModal();
            }
        });
    }

    // -------------------------------------------------------------------------
    // --- Teacher & Roster Setup Functionality ---
    // -------------------------------------------------------------------------

    // --- Create User Modal (was Create Teacher, now supports all roles) ---
    const createTeacherModal = document.getElementById('createTeacherModal');
    const openTeacherSetupBtn = document.getElementById('openTeacherSetupBtn');
    const closeCreateTeacherBtn = document.getElementById('closeCreateTeacherBtn');
    const cancelCreateTeacher = document.getElementById('cancelCreateTeacher');
    const createTeacherForm = document.getElementById('createTeacherForm');
    const generatePasswordCheck = document.getElementById('generatePasswordCheck');
    const passwordFieldGroup = document.getElementById('passwordFieldGroup');
    const teacherCreatedResult = document.getElementById('teacherCreatedResult');
    const createAnotherTeacher = document.getElementById('createAnotherTeacher');

    // Track the last created user for follow-up actions
    let lastCreatedUserId = null;

    function hideAllFollowUps() {
        document.getElementById('followUpTeacher').style.display = 'none';
        document.getElementById('followUpParent').style.display = 'none';
        document.getElementById('followUpStudent').style.display = 'none';
        document.getElementById('followUpClassResult').style.display = 'none';
        document.getElementById('followUpParentLinkResult').style.display = 'none';
        document.getElementById('followUpStudentLinkResult').style.display = 'none';
    }

    function openCreateTeacherModal() {
        createTeacherModal?.classList.add('is-visible');
        createTeacherForm?.reset();
        teacherCreatedResult.style.display = 'none';
        createTeacherForm.style.display = 'block';
        hideAllFollowUps();
        lastCreatedUserId = null;
    }

    function closeCreateTeacherModal() {
        createTeacherModal?.classList.remove('is-visible');
    }

    if (openTeacherSetupBtn) {
        openTeacherSetupBtn.addEventListener('click', openCreateTeacherModal);
    }

    if (closeCreateTeacherBtn) {
        closeCreateTeacherBtn.addEventListener('click', closeCreateTeacherModal);
    }

    if (cancelCreateTeacher) {
        cancelCreateTeacher.addEventListener('click', closeCreateTeacherModal);
    }

    if (generatePasswordCheck) {
        generatePasswordCheck.addEventListener('change', () => {
            passwordFieldGroup.style.display = generatePasswordCheck.checked ? 'none' : 'block';
        });
    }

    if (createAnotherTeacher) {
        createAnotherTeacher.addEventListener('click', () => {
            teacherCreatedResult.style.display = 'none';
            createTeacherForm.style.display = 'block';
            createTeacherForm.reset();
            hideAllFollowUps();
            lastCreatedUserId = null;
        });
    }

    // Helper to populate follow-up selects with users by role.
    // Each role is fetched separately through /users/lookup so the server does
    // the role matching and returns a slim projection — this used to pull the
    // entire directory with every listed field and filter it three times here.
    async function populateFollowUpSelects() {
        try {
            const [students, parents, teachers] = await Promise.all([
                fetchUserLookup({ role: 'student' }),
                fetchUserLookup({ role: 'parent' }),
                fetchUserLookup({ role: 'teacher' }),
            ]);

            const toOptions = (list) => list.map(u =>
                `<option value="${escapeHtml(u._id)}">${escapeHtml(`${u.firstName} ${u.lastName}`)} (${escapeHtml(u.email || '')})</option>`
            ).join('') + truncationNotice(list);
            const studentOptions = toOptions(students);
            const parentOptions = toOptions(parents);
            const teacherOptions = toOptions(teachers);

            // Parent follow-up: pick a student
            const followUpParentStudentSelect = document.getElementById('followUpParentStudentSelect');
            if (followUpParentStudentSelect) {
                followUpParentStudentSelect.innerHTML = '<option value="">Select a student...</option>' + studentOptions;
            }

            // Student follow-up: pick a parent and/or teacher
            const followUpStudentParentSelect = document.getElementById('followUpStudentParentSelect');
            if (followUpStudentParentSelect) {
                followUpStudentParentSelect.innerHTML = '<option value="">Select a parent...</option>' + parentOptions;
            }
            const followUpStudentTeacherSelect = document.getElementById('followUpStudentTeacherSelect');
            if (followUpStudentTeacherSelect) {
                followUpStudentTeacherSelect.innerHTML = '<option value="">Select a teacher...</option>' + teacherOptions;
            }

            // Also populate the standalone link-parent modal selects
            const linkParentSelect = document.getElementById('linkParentSelect');
            if (linkParentSelect) {
                linkParentSelect.innerHTML = '<option value="">Select a parent...</option>' + parentOptions;
            }
            const linkStudentSelect = document.getElementById('linkStudentSelect');
            if (linkStudentSelect) {
                linkStudentSelect.innerHTML = '<option value="">Select a student...</option>' + studentOptions;
            }
        } catch (err) {
            console.error('Error populating follow-up selects:', err);
        }
    }

    if (createTeacherForm) {
        createTeacherForm.addEventListener('submit', async (e) => {
            e.preventDefault();

            const submitBtn = document.getElementById('createTeacherSubmit');
            submitBtn.disabled = true;
            submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Creating...';

            try {
                // Collect selected roles from checkboxes
                const selectedRoles = Array.from(
                    document.querySelectorAll('#teacherRoleCheckboxes input[name="roles"]:checked')
                ).map(cb => cb.value);

                if (selectedRoles.length === 0) {
                    showToast('Please select at least one role.', 'warning');
                    return;
                }

                const sendWelcomeEmailCheck = document.getElementById('sendWelcomeEmailCheck');
                const formData = {
                    firstName: document.getElementById('teacherFirstName').value.trim(),
                    lastName: document.getElementById('teacherLastName').value.trim(),
                    email: document.getElementById('teacherEmail').value.trim(),
                    roles: selectedRoles,
                    username: document.getElementById('teacherUsername').value.trim() || undefined,
                    generatePassword: generatePasswordCheck.checked,
                    password: !generatePasswordCheck.checked ? document.getElementById('teacherPassword').value : undefined,
                    sendEmail: sendWelcomeEmailCheck ? sendWelcomeEmailCheck.checked : false
                };

                const response = await csrfFetch('/api/admin/create-user', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify(formData)
                });

                const result = await response.json();

                if (response.ok && result.success) {
                    lastCreatedUserId = result.user._id;

                    // Show success result
                    document.getElementById('resultTeacherName').textContent = `${result.user.firstName} ${result.user.lastName}`;
                    document.getElementById('resultTeacherEmail').textContent = result.user.email;
                    document.getElementById('resultTeacherUsername').textContent = result.user.username;
                    const rolesLabel = (result.user.roles || [selectedRoles[0]]).map(r => r.charAt(0).toUpperCase() + r.slice(1)).join(', ');
                    document.getElementById('resultTeacherRole').textContent = rolesLabel;

                    if (result.temporaryPassword) {
                        document.getElementById('resultTeacherPassword').textContent = result.temporaryPassword;
                        document.getElementById('resultPasswordRow').style.display = 'block';
                    } else {
                        document.getElementById('resultPasswordRow').style.display = 'none';
                    }

                    // Show email status
                    const emailStatusEl = document.getElementById('resultEmailStatus');
                    const shareWarningEl = document.getElementById('resultShareWarning');
                    if (result.emailSent) {
                        emailStatusEl.innerHTML = '<i class="fas fa-envelope" style="color: #155724;"></i> <span style="color: #155724;">Welcome email sent to ' + result.user.email + '</span>';
                        emailStatusEl.style.display = 'block';
                        shareWarningEl.style.display = 'none';
                    } else if (formData.sendEmail && !result.emailSent) {
                        emailStatusEl.innerHTML = '<i class="fas fa-exclamation-circle" style="color: #856404;"></i> <span style="color: #856404;">Welcome email failed to send. Share credentials manually.</span>';
                        emailStatusEl.style.display = 'block';
                        shareWarningEl.style.display = 'block';
                    } else {
                        emailStatusEl.style.display = 'none';
                        shareWarningEl.style.display = 'block';
                    }

                    // Show role-specific follow-ups (multiple can show for multi-role users)
                    hideAllFollowUps();
                    let needsUserSelects = false;
                    if (selectedRoles.includes('teacher')) {
                        document.getElementById('followUpTeacher').style.display = 'block';
                    }
                    if (selectedRoles.includes('parent')) {
                        needsUserSelects = true;
                        document.getElementById('followUpParent').style.display = 'block';
                    }
                    if (selectedRoles.includes('student')) {
                        needsUserSelects = true;
                        document.getElementById('followUpStudent').style.display = 'block';
                    }
                    if (needsUserSelects) {
                        await populateFollowUpSelects();
                    }

                    createTeacherForm.style.display = 'none';
                    teacherCreatedResult.style.display = 'block';

                    // Refresh dashboard
                    await initializeDashboard();
                } else {
                    throw new Error(result.message || 'Failed to create user');
                }
            } catch (error) {
                showToast(`Error: ${error.message}`, 'error');
            } finally {
                submitBtn.disabled = false;
                submitBtn.innerHTML = '<i class="fas fa-user-plus"></i> Create User';
            }
        });
    }

    // --- Follow-up: Create class for new teacher ---
    const followUpCreateClassBtn = document.getElementById('followUpCreateClassBtn');
    if (followUpCreateClassBtn) {
        followUpCreateClassBtn.addEventListener('click', async () => {
            if (!lastCreatedUserId) return;
            const className = document.getElementById('followUpClassName').value.trim();
            if (!className) {
                showToast('Please enter a class name.', 'warning');
                return;
            }

            followUpCreateClassBtn.disabled = true;
            followUpCreateClassBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Creating...';

            try {
                const response = await csrfFetch('/api/admin/enrollment-codes', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify({
                        teacherId: lastCreatedUserId,
                        className,
                        gradeLevel: document.getElementById('followUpGradeLevel').value.trim() || undefined,
                        mathCourse: document.getElementById('followUpMathCourse').value.trim() || undefined
                    })
                });
                const result = await response.json();
                const resultEl = document.getElementById('followUpClassResult');
                if (response.ok && result.success) {
                    resultEl.innerHTML = `<i class="fas fa-check-circle"></i> Class code created: <strong>${result.enrollmentCode.code}</strong>`;
                    resultEl.style.display = 'block';
                } else {
                    throw new Error(result.message || 'Failed to create class code');
                }
            } catch (error) {
                showToast(`Error: ${error.message}`, 'error');
            } finally {
                followUpCreateClassBtn.disabled = false;
                followUpCreateClassBtn.innerHTML = '<i class="fas fa-key"></i> Create Class Code';
            }
        });
    }

    // --- Follow-up: Link child to new parent ---
    const followUpLinkChildBtn = document.getElementById('followUpLinkChildBtn');
    if (followUpLinkChildBtn) {
        followUpLinkChildBtn.addEventListener('click', async () => {
            if (!lastCreatedUserId) return;
            const studentId = document.getElementById('followUpParentStudentSelect').value;
            if (!studentId) {
                showToast('Please select a student.', 'warning');
                return;
            }

            followUpLinkChildBtn.disabled = true;
            followUpLinkChildBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Linking...';

            try {
                const response = await csrfFetch('/api/admin/link-parent-student', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify({ parentId: lastCreatedUserId, studentId })
                });
                const result = await response.json();
                const resultEl = document.getElementById('followUpParentLinkResult');
                if (response.ok && result.success) {
                    resultEl.innerHTML = `<i class="fas fa-check-circle"></i> ${result.message}`;
                    resultEl.style.display = 'block';
                } else {
                    throw new Error(result.message || 'Failed to link parent to student');
                }
            } catch (error) {
                showToast(`Error: ${error.message}`, 'error');
            } finally {
                followUpLinkChildBtn.disabled = false;
                followUpLinkChildBtn.innerHTML = '<i class="fas fa-link"></i> Link Student';
            }
        });
    }

    // --- Follow-up: Link parent and/or teacher to new student ---
    const followUpLinkStudentBtn = document.getElementById('followUpLinkStudentBtn');
    if (followUpLinkStudentBtn) {
        followUpLinkStudentBtn.addEventListener('click', async () => {
            if (!lastCreatedUserId) return;
            const parentId = document.getElementById('followUpStudentParentSelect').value;
            const teacherId = document.getElementById('followUpStudentTeacherSelect').value;

            if (!parentId && !teacherId) {
                showToast('Please select at least a parent or a teacher.', 'warning');
                return;
            }

            followUpLinkStudentBtn.disabled = true;
            followUpLinkStudentBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Linking...';

            const resultEl = document.getElementById('followUpStudentLinkResult');
            const messages = [];

            try {
                if (parentId) {
                    const response = await csrfFetch('/api/admin/link-parent-student', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        credentials: 'include',
                        body: JSON.stringify({ parentId, studentId: lastCreatedUserId })
                    });
                    const result = await response.json();
                    if (response.ok && result.success) {
                        messages.push(result.message);
                    } else {
                        messages.push(`Parent link: ${result.message}`);
                    }
                }

                if (teacherId) {
                    const response = await csrfFetch('/api/admin/assign-teacher', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        credentials: 'include',
                        body: JSON.stringify({ teacherId, studentId: lastCreatedUserId })
                    });
                    const result = await response.json();
                    if (response.ok && result.success) {
                        messages.push(result.message);
                    } else {
                        messages.push(`Teacher assign: ${result.message}`);
                    }
                }

                resultEl.innerHTML = messages.map(m => `<i class="fas fa-check-circle"></i> ${m}`).join('<br>');
                resultEl.style.display = 'block';
            } catch (error) {
                showToast(`Error: ${error.message}`, 'error');
            } finally {
                followUpLinkStudentBtn.disabled = false;
                followUpLinkStudentBtn.innerHTML = '<i class="fas fa-link"></i> Link Selected';
            }
        });
    }

    // --- Link Parent to Student Modal (standalone) ---
    const linkParentModal = document.getElementById('linkParentModal');
    const openLinkParentBtn = document.getElementById('openLinkParentBtn');
    const closeLinkParentBtn = document.getElementById('closeLinkParentBtn');
    const cancelLinkParent = document.getElementById('cancelLinkParent');
    const linkParentForm = document.getElementById('linkParentForm');
    const linkParentResult = document.getElementById('linkParentResult');
    const linkAnotherParent = document.getElementById('linkAnotherParent');

    async function openLinkParentModal() {
        linkParentModal?.classList.add('is-visible');
        linkParentForm?.reset();
        linkParentResult.style.display = 'none';
        linkParentForm.style.display = 'block';
        await populateFollowUpSelects();
    }

    function closeLinkParentModal() {
        linkParentModal?.classList.remove('is-visible');
    }

    if (openLinkParentBtn) {
        openLinkParentBtn.addEventListener('click', openLinkParentModal);
    }
    if (closeLinkParentBtn) {
        closeLinkParentBtn.addEventListener('click', closeLinkParentModal);
    }
    if (cancelLinkParent) {
        cancelLinkParent.addEventListener('click', closeLinkParentModal);
    }
    if (linkAnotherParent) {
        linkAnotherParent.addEventListener('click', () => {
            linkParentResult.style.display = 'none';
            linkParentForm.style.display = 'block';
            linkParentForm.reset();
        });
    }

    if (linkParentForm) {
        linkParentForm.addEventListener('submit', async (e) => {
            e.preventDefault();

            const submitBtn = document.getElementById('linkParentSubmit');
            submitBtn.disabled = true;
            submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Linking...';

            try {
                const parentId = document.getElementById('linkParentSelect').value;
                const studentId = document.getElementById('linkStudentSelect').value;

                const response = await csrfFetch('/api/admin/link-parent-student', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify({ parentId, studentId })
                });

                const result = await response.json();

                if (response.ok && result.success) {
                    document.getElementById('resultLinkMessage').textContent = result.message;
                    linkParentForm.style.display = 'none';
                    linkParentResult.style.display = 'block';
                    await initializeDashboard();
                } else {
                    throw new Error(result.message || 'Failed to link parent to student');
                }
            } catch (error) {
                showToast(`Error: ${error.message}`, 'error');
            } finally {
                submitBtn.disabled = false;
                submitBtn.innerHTML = '<i class="fas fa-link"></i> Link Parent & Student';
            }
        });
    }

    // --- Create Enrollment Code Modal ---
    const createEnrollmentCodeModal = document.getElementById('createEnrollmentCodeModal');
    const openEnrollmentCodeBtn = document.getElementById('openEnrollmentCodeBtn');
    const closeEnrollmentCodeBtn = document.getElementById('closeEnrollmentCodeBtn');
    const cancelCreateCode = document.getElementById('cancelCreateCode');
    const createEnrollmentCodeForm = document.getElementById('createEnrollmentCodeForm');
    const codeTeacherSelect = document.getElementById('codeTeacherSelect');
    const codeCreatedResult = document.getElementById('codeCreatedResult');
    const createAnotherCode = document.getElementById('createAnotherCode');

    async function populateTeacherSelects() {
        try {
            const response = await fetch('/api/admin/teachers', { credentials: 'include' });
            if (!response.ok) return;

            const teachers = await response.json();
            const teacherOptions = teachers.map(t =>
                `<option value="${t._id}">${t.firstName} ${t.lastName}</option>`
            ).join('');

            // Populate all teacher selects
            if (codeTeacherSelect) {
                codeTeacherSelect.innerHTML = '<option value="">Select a teacher...</option>' + teacherOptions;
            }
            const rosterTeacherSelect = document.getElementById('rosterTeacherSelect');
            if (rosterTeacherSelect) {
                rosterTeacherSelect.innerHTML = '<option value="">No teacher assignment</option>' + teacherOptions;
            }
        } catch (error) {
            console.error('Error loading teachers for selects:', error);
        }
    }

    async function populateEnrollmentCodeSelect() {
        try {
            const response = await fetch('/api/admin/enrollment-codes', { credentials: 'include' });
            if (!response.ok) return;

            const codes = await response.json();
            const codeOptions = codes.map(c =>
                `<option value="${c._id}">${c.code} - ${c.className} (${c.teacherId?.firstName || 'Unknown'})</option>`
            ).join('');

            const rosterEnrollmentCodeSelect = document.getElementById('rosterEnrollmentCodeSelect');
            if (rosterEnrollmentCodeSelect) {
                rosterEnrollmentCodeSelect.innerHTML = '<option value="">No enrollment code</option>' + codeOptions;
            }
        } catch (error) {
            console.error('Error loading enrollment codes:', error);
        }
    }

    function openCreateEnrollmentCodeModal() {
        createEnrollmentCodeModal?.classList.add('is-visible');
        createEnrollmentCodeForm?.reset();
        codeCreatedResult.style.display = 'none';
        createEnrollmentCodeForm.style.display = 'block';
        populateTeacherSelects();
    }

    function closeCreateEnrollmentCodeModal() {
        createEnrollmentCodeModal?.classList.remove('is-visible');
    }

    if (openEnrollmentCodeBtn) {
        openEnrollmentCodeBtn.addEventListener('click', openCreateEnrollmentCodeModal);
    }

    if (closeEnrollmentCodeBtn) {
        closeEnrollmentCodeBtn.addEventListener('click', closeCreateEnrollmentCodeModal);
    }

    if (cancelCreateCode) {
        cancelCreateCode.addEventListener('click', closeCreateEnrollmentCodeModal);
    }

    if (createAnotherCode) {
        createAnotherCode.addEventListener('click', () => {
            codeCreatedResult.style.display = 'none';
            createEnrollmentCodeForm.style.display = 'block';
            createEnrollmentCodeForm.reset();
        });
    }

    if (createEnrollmentCodeForm) {
        createEnrollmentCodeForm.addEventListener('submit', async (e) => {
            e.preventDefault();

            const submitBtn = document.getElementById('createEnrollmentCodeSubmit');
            submitBtn.disabled = true;
            submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Creating...';

            try {
                const formData = {
                    teacherId: document.getElementById('codeTeacherSelect').value,
                    className: document.getElementById('codeClassName').value.trim(),
                    gradeLevel: document.getElementById('codeGradeLevel').value.trim() || undefined,
                    mathCourse: document.getElementById('codeMathCourse').value.trim() || undefined,
                    customCode: document.getElementById('customCode').value.trim() || undefined,
                    maxUses: document.getElementById('codeMaxUses').value || undefined,
                    expiresAt: document.getElementById('codeExpires').value || undefined
                };

                const response = await csrfFetch('/api/admin/enrollment-codes', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify(formData)
                });

                const result = await response.json();

                if (response.ok && result.success) {
                    document.getElementById('resultEnrollmentCode').textContent = result.enrollmentCode.code;
                    document.getElementById('resultCodeClassName').textContent = result.enrollmentCode.className;
                    document.getElementById('resultCodeTeacher').textContent = result.enrollmentCode.teacherName;

                    createEnrollmentCodeForm.style.display = 'none';
                    codeCreatedResult.style.display = 'block';
                } else {
                    throw new Error(result.message || 'Failed to create enrollment code');
                }
            } catch (error) {
                showToast(`Error: ${error.message}`, 'error');
            } finally {
                submitBtn.disabled = false;
                submitBtn.innerHTML = '<i class="fas fa-key"></i> Create Code';
            }
        });
    }

    // --- Roster Import Modal ---
    const rosterImportModal = document.getElementById('rosterImportModal');
    const openRosterImportBtn = document.getElementById('openRosterImportBtn');
    const closeRosterImportBtn = document.getElementById('closeRosterImportBtn');
    const cancelRosterImport = document.getElementById('cancelRosterImport');
    const rosterImportForm = document.getElementById('rosterImportForm');
    const validateRosterBtn = document.getElementById('validateRosterBtn');
    const rosterImportResults = document.getElementById('rosterImportResults');
    const importAnotherRoster = document.getElementById('importAnotherRoster');
    const downloadSampleCSV = document.getElementById('downloadSampleCSV');
    const exportCredentialsBtn = document.getElementById('exportCredentialsBtn');

    let lastImportedStudents = [];

    function openRosterImportModal() {
        rosterImportModal?.classList.add('is-visible');
        rosterImportForm?.reset();
        rosterImportResults.style.display = 'none';
        document.querySelectorAll('#rosterImportModal .modal-section').forEach(s => {
            if (!s.closest('#rosterImportResults')) s.style.display = 'block';
        });
        populateTeacherSelects();
        populateEnrollmentCodeSelect();
    }

    function closeRosterImportModal() {
        rosterImportModal?.classList.remove('is-visible');
    }

    if (openRosterImportBtn) {
        openRosterImportBtn.addEventListener('click', openRosterImportModal);
    }

    if (closeRosterImportBtn) {
        closeRosterImportBtn.addEventListener('click', closeRosterImportModal);
    }

    if (cancelRosterImport) {
        cancelRosterImport.addEventListener('click', closeRosterImportModal);
    }

    if (importAnotherRoster) {
        importAnotherRoster.addEventListener('click', () => {
            rosterImportResults.style.display = 'none';
            document.querySelectorAll('#rosterImportModal .modal-section').forEach(s => {
                if (!s.closest('#rosterImportResults')) s.style.display = 'block';
            });
            rosterImportForm.reset();
        });
    }

    if (downloadSampleCSV) {
        downloadSampleCSV.addEventListener('click', (e) => {
            e.preventDefault();
            const csvContent = 'firstName,lastName,email,gradeLevel,mathCourse\nJohn,Smith,john.smith@school.org,7th Grade,Pre-Algebra\nJane,Doe,jane.doe@school.org,7th Grade,Pre-Algebra\n';
            const blob = new Blob([csvContent], { type: 'text/csv' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'student-roster-template.csv';
            a.click();
            URL.revokeObjectURL(url);
        });
    }

    if (exportCredentialsBtn) {
        exportCredentialsBtn.addEventListener('click', () => {
            if (lastImportedStudents.length === 0) {
                showToast('No students to export', 'warning');
                return;
            }

            const csvContent = 'firstName,lastName,email,username,temporaryPassword\n' +
                lastImportedStudents.map(s =>
                    `${s.firstName},${s.lastName},${s.email},${s.username},${s.temporaryPassword}`
                ).join('\n');

            const blob = new Blob([csvContent], { type: 'text/csv' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `student-credentials-${new Date().toISOString().split('T')[0]}.csv`;
            a.click();
            URL.revokeObjectURL(url);
        });
    }

    async function performRosterImport(dryRun = false) {
        const fileInput = document.getElementById('rosterFile');
        const teacherId = document.getElementById('rosterTeacherSelect')?.value || '';
        const enrollmentCodeId = document.getElementById('rosterEnrollmentCodeSelect')?.value || '';

        if (!fileInput.files[0]) {
            showToast('Please select a CSV file', 'warning');
            return;
        }

        const formData = new FormData();
        formData.append('file', fileInput.files[0]);

        let url = `/api/admin/roster-import?dryRun=${dryRun}`;
        if (teacherId) url += `&teacherId=${teacherId}`;
        if (enrollmentCodeId) url += `&enrollmentCodeId=${enrollmentCodeId}`;

        const submitBtn = dryRun ? validateRosterBtn : document.getElementById('importRosterBtn');
        const originalText = submitBtn.innerHTML;
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Processing...';

        try {
            const response = await fetch(url, {
                method: 'POST',
                credentials: 'include',
                body: formData
            });

            const result = await response.json();

            if (!response.ok) {
                throw new Error(result.message || 'Import failed');
            }

            displayImportResults(result, dryRun);

        } catch (error) {
            showToast(`Error: ${error.message}`, 'error');
        } finally {
            submitBtn.disabled = false;
            submitBtn.innerHTML = originalText;
        }
    }

    function displayImportResults(result, dryRun) {
        // Hide input sections, show results
        document.querySelectorAll('#rosterImportModal .modal-section').forEach(s => {
            if (!s.closest('#rosterImportResults')) s.style.display = 'none';
        });
        rosterImportResults.style.display = 'block';

        // Update stats
        document.getElementById('resultTotalRows').textContent = result.summary?.totalRows || result.summary?.totalStudents || 0;
        document.getElementById('resultCreated').textContent = dryRun ? result.summary?.validStudents || 0 : result.summary?.created || 0;
        document.getElementById('resultSkipped').textContent = result.summary?.skippedStudents || result.skippedStudents?.length || 0;
        document.getElementById('resultErrors').textContent = result.summary?.errors || result.errors?.length || 0;

        // Created students table
        const createdList = document.getElementById('createdStudentsList');
        const createdTbody = document.getElementById('createdStudentsTableBody');
        const studentsToShow = dryRun ? result.newStudents : result.createdStudents;

        if (studentsToShow && studentsToShow.length > 0) {
            createdList.style.display = 'block';
            lastImportedStudents = studentsToShow;
            createdTbody.innerHTML = studentsToShow.map(s => `
                <tr>
                    <td>${s.firstName} ${s.lastName}</td>
                    <td>${s.email}</td>
                    <td>${s.username}</td>
                    <td><code style="background: #f8f9fa; padding: 2px 6px; border-radius: 4px;">${s.temporaryPassword || (dryRun ? 'N/A (dry run)' : 'N/A')}</code></td>
                </tr>
            `).join('');

            // Hide export button for dry runs
            exportCredentialsBtn.style.display = dryRun ? 'none' : 'inline-block';
        } else {
            createdList.style.display = 'none';
        }

        // Skipped students table
        const skippedList = document.getElementById('skippedStudentsList');
        const skippedTbody = document.getElementById('skippedStudentsTableBody');

        if (result.skippedStudents && result.skippedStudents.length > 0) {
            skippedList.style.display = 'block';
            skippedTbody.innerHTML = result.skippedStudents.map(s => `
                <tr>
                    <td>${s.firstName} ${s.lastName}</td>
                    <td>${s.email}</td>
                    <td>${s.reason}</td>
                </tr>
            `).join('');
        } else {
            skippedList.style.display = 'none';
        }

        // Errors table
        const errorsList = document.getElementById('importErrorsList');
        const errorsTbody = document.getElementById('importErrorsTableBody');

        if (result.errors && result.errors.length > 0) {
            errorsList.style.display = 'block';
            errorsTbody.innerHTML = result.errors.map(e => `
                <tr>
                    <td>${e.row || '-'}</td>
                    <td>${e.field || '-'}</td>
                    <td>${e.message || e.error || 'Unknown error'}</td>
                </tr>
            `).join('');
        } else {
            errorsList.style.display = 'none';
        }

        // Refresh dashboard if not dry run
        if (!dryRun && result.createdStudents?.length > 0) {
            initializeDashboard();
        }
    }

    if (validateRosterBtn) {
        validateRosterBtn.addEventListener('click', () => performRosterImport(true));
    }

    if (rosterImportForm) {
        rosterImportForm.addEventListener('submit', (e) => {
            e.preventDefault();
            performRosterImport(false);
        });
    }

    // -------------------------------------------------------------------------
    // --- Initial Load ---
    // -------------------------------------------------------------------------
    initializeDashboard();
    fetchSurveyStatsPreview(); // Load survey stats preview

    // =========================================================================
    // ADMIN UX ENHANCEMENTS (3x Better UX)
    // =========================================================================

    // -------------------------------------------------------------------------
    // --- AUDIT TRAIL (FERPA Compliance) ---
    // -------------------------------------------------------------------------

    const auditLog = [];

    function logAdminAction(action, details, targetUserId = null) {
        const entry = {
            timestamp: new Date().toISOString(),
            action,
            details,
            targetUserId,
            adminSession: window.location.href
        };
        auditLog.push(entry);

        // Also send to server for persistent logging
        fetch('/api/admin/audit-log', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify(entry)
        }).catch(err => console.log('[Audit] Failed to send audit log:', err.message));

        // Update UI if audit panel exists
        updateAuditTrailUI();
    }

    function updateAuditTrailUI() {
        const auditPanel = document.getElementById('audit-trail-panel');
        if (!auditPanel) return;

        const recentEntries = auditLog.slice(-10).reverse();
        auditPanel.innerHTML = recentEntries.map(entry => {
            const time = new Date(entry.timestamp).toLocaleTimeString();
            return `
                <div class="audit-entry" style="padding: 8px; border-bottom: 1px solid #eee; font-size: 0.85em;">
                    <span style="color: #888;">${time}</span>
                    <strong style="color: #333; margin-left: 8px;">${entry.action}</strong>
                    <span style="color: #666; margin-left: 8px;">${entry.details}</span>
                </div>
            `;
        }).join('') || '<p style="color: #888; padding: 10px;">No recent actions</p>';
    }

    // Wrap existing admin actions with audit logging
    const originalInitializeDashboard = initializeDashboard;
    initializeDashboard = async function() {
        await originalInitializeDashboard();
        logAdminAction('DASHBOARD_LOADED', `Loaded ${students.length} students`);
    };

    // -------------------------------------------------------------------------
    // --- REAL-TIME POLLING ---
    // -------------------------------------------------------------------------

    let adminPollingInterval = null;
    let lastStudentCount = 0;
    let lastActiveSessionCount = 0;

    function startAdminPolling() {
        adminPollingInterval = setInterval(async () => {
            try {
                // Quick health check
                const healthRes = await fetch('/api/admin/health-check', { credentials: 'include' });
                if (healthRes.ok) {
                    // Same renderer as the initial load. Two copies of this
                    // painting logic is how the poll kept writing a hardcoded
                    // 'Online' over anything the first render had learned.
                    renderSystemStatus(await healthRes.json());
                }

                // Check for live activity changes
                const liveRes = await fetch('/api/admin/reports/live-activity', { credentials: 'include' });
                if (liveRes.ok) {
                    const liveData = await liveRes.json();
                    const currentActiveCount = liveData.sessions?.length || 0;

                    // Notify if more students are active
                    if (currentActiveCount > lastActiveSessionCount && lastActiveSessionCount > 0) {
                        showAdminNotification(
                            `${currentActiveCount - lastActiveSessionCount} new active session${currentActiveCount - lastActiveSessionCount > 1 ? 's' : ''}`,
                            'info'
                        );
                    }
                    lastActiveSessionCount = currentActiveCount;

                    // Update live activity badge
                    const liveCount = document.getElementById('liveActivityCount');
                    if (liveCount) {
                        liveCount.textContent = currentActiveCount;
                        liveCount.style.display = currentActiveCount > 0 ? 'inline-block' : 'none';
                    }
                }
            } catch (error) {
                console.log('[Admin Polling] Error:', error.message);
            }
        }, 45000); // Poll every 45 seconds
    }

    function stopAdminPolling() {
        if (adminPollingInterval) {
            clearInterval(adminPollingInterval);
            adminPollingInterval = null;
        }
    }

    function showAdminNotification(message, type = 'info') {
        // Delegate to the stacked toast system
        showToast(message, type);
    }

    // Start polling
    startAdminPolling();

    // Handle visibility changes
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            stopAdminPolling();
        } else {
            startAdminPolling();
        }
    });

    window.addEventListener('beforeunload', stopAdminPolling);

    // -------------------------------------------------------------------------
    // --- ENHANCED BULK OPERATIONS ---
    // -------------------------------------------------------------------------

    // Selection state (`selectedUsers`) is declared with the rest of the user-
    // directory state near the top of this file.

    function updateBulkSelectionUI() {
        const count = selectedUsers.size;
        let bulkBar = document.getElementById('admin-bulk-bar');

        if (!bulkBar) {
            bulkBar = document.createElement('div');
            bulkBar.id = 'admin-bulk-bar';
            bulkBar.style.cssText = `
                position: fixed;
                bottom: 0;
                left: 0;
                right: 0;
                background: #2c3e50;
                color: white;
                padding: 15px 30px;
                display: none;
                justify-content: center;
                align-items: center;
                gap: 20px;
                z-index: 9999;
                box-shadow: 0 -4px 20px rgba(0, 0, 0, 0.3);
            `;
            document.body.appendChild(bulkBar);
        }

        if (count > 0) {
            bulkBar.innerHTML = `
                <span style="font-weight: 600;">${count} user${count > 1 ? 's' : ''} selected</span>
                <button onclick="bulkAssignTeacher()" style="background: #3498db; color: white; border: none; padding: 8px 16px; border-radius: 4px; cursor: pointer;">
                    <i class="fas fa-chalkboard-teacher"></i> Assign Teacher
                </button>
                <button onclick="bulkExportUsers()" style="background: #27ae60; color: white; border: none; padding: 8px 16px; border-radius: 4px; cursor: pointer;">
                    <i class="fas fa-download"></i> Export
                </button>
                <button onclick="bulkResetScreeners()" style="background: #f39c12; color: white; border: none; padding: 8px 16px; border-radius: 4px; cursor: pointer;">
                    <i class="fas fa-redo"></i> Reset Screeners
                </button>
                <button onclick="clearBulkSelection()" style="background: transparent; color: #ccc; border: 1px solid #666; padding: 8px 16px; border-radius: 4px; cursor: pointer;">
                    <i class="fas fa-times"></i> Clear
                </button>
            `;
            bulkBar.style.display = 'flex';
        } else {
            bulkBar.style.display = 'none';
        }
    }

    window.clearBulkSelection = function() {
        selectedUsers.clear();
        document.querySelectorAll('.select-student:checked').forEach(cb => cb.checked = false);
        syncSelectAllCheckbox();
        updateBulkSelectionUI();
    };

    window.bulkAssignTeacher = async function() {
        const teacherId = prompt('Enter teacher ID or leave blank to unassign:');
        if (teacherId === null) return; // Cancelled

        const ids = Array.from(selectedUsers.keys());
        try {
            const res = await csrfFetch("/api/admin/assign-teacher", {
                method: "PATCH",
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ studentIds: ids, teacherId: teacherId || null })
            });
            const result = await res.json();
            if (res.ok) {
                logAdminAction('BULK_ASSIGN_TEACHER', `Assigned ${ids.length} students to teacher ${teacherId || 'none'}`, ids.join(','));
                showAdminNotification(`Assigned ${ids.length} students`, 'success');
                clearBulkSelection();
                await initializeDashboard();
            } else {
                throw new Error(result.message);
            }
        } catch (error) {
            showAdminNotification(`Error: ${error.message}`, 'error');
        }
    };

    window.bulkExportUsers = function() {
        // Straight from the selection map — `students` is one page, and a
        // selection may span several.
        const selected = Array.from(selectedUsers.values());
        if (selected.length === 0) return;

        logAdminAction('BULK_EXPORT', `Exported ${selected.length} users`);

        const headers = ['Name', 'Email', 'Username', 'Grade', 'Teacher', 'Level', 'XP'];
        const rows = selected.map(s => [
            `${s.firstName} ${s.lastName}`,
            s.email || '',
            s.username || '',
            s.gradeLevel || '',
            teacherMap.get(s.teacherId) || '',
            s.level || 1,
            s.xp || 0
        ]);

        const csv = [headers.join(','), ...rows.map(r => r.map(c => `"${c}"`).join(','))].join('\n');
        const blob = new Blob([csv], { type: 'text/csv' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `bulk-export-${new Date().toISOString().slice(0, 10)}.csv`;
        a.click();
        URL.revokeObjectURL(url);

        showAdminNotification(`Exported ${selected.length} users`, 'success');
        clearBulkSelection();
    };

    window.bulkResetScreeners = async function() {
        const count = selectedUsers.size;
        if (!confirm(`Reset placement screeners for ${count} selected users?`)) return;

        const ids = Array.from(selectedUsers.keys());
        let successCount = 0;

        for (const studentId of ids) {
            try {
                const response = await csrfFetch(`/api/admin/students/${studentId}/reset-assessment`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify({ reason: 'Bulk reset by admin' })
                });
                if (response.ok) successCount++;
            } catch (error) {
                console.error(`Failed to reset ${studentId}:`, error);
            }
        }

        logAdminAction('BULK_RESET_SCREENERS', `Reset ${successCount}/${count} screeners`);
        showAdminNotification(`Reset ${successCount}/${count} screeners`, successCount === count ? 'success' : 'warning');
        clearBulkSelection();
        await initializeDashboard();
    };

    /** Remember the whole record, so an export can rebuild the row off-page. */
    function selectUser(id) {
        const record = students.find(s => s._id === id) || selectedUsers.get(id);
        if (record) selectedUsers.set(id, record);
    }

    /**
     * Reflect the page's selection state on the header checkbox: checked when
     * every row on this page is selected, indeterminate when only some are.
     * Without this, paging away and back showed an unchecked "select all" above
     * a page of checked rows.
     */
    function syncSelectAllCheckbox() {
        const box = document.getElementById(SELECT_ALL_ID);
        if (!box) return;
        const onPage = students.length;
        const picked = students.filter(s => selectedUsers.has(s._id)).length;
        box.checked = onPage > 0 && picked === onPage;
        box.indeterminate = picked > 0 && picked < onPage;
    }

    // Listen for checkbox changes
    if (userTableBody) {
        userTableBody.addEventListener('change', (e) => {
            if (e.target.classList.contains('select-student')) {
                const studentId = e.target.value;
                if (e.target.checked) selectUser(studentId);
                else selectedUsers.delete(studentId);
                syncSelectAllCheckbox();
                updateBulkSelectionUI();
            }
        });
    }

    // Select all checkbox — scoped to the rows on THIS page, which is what the
    // checkbox sits above. Selections on other pages are left alone.
    const selectAllCheckbox = document.getElementById(SELECT_ALL_ID);
    if (selectAllCheckbox) {
        selectAllCheckbox.addEventListener('change', () => {
            const checkboxes = document.querySelectorAll('.select-student');
            checkboxes.forEach(cb => {
                cb.checked = selectAllCheckbox.checked;
                if (selectAllCheckbox.checked) selectUser(cb.value);
                else selectedUsers.delete(cb.value);
            });
            selectAllCheckbox.indeterminate = false;
            updateBulkSelectionUI();
        });
    }

    // -------------------------------------------------------------------------
    // --- KEYBOARD SHORTCUTS ---
    // -------------------------------------------------------------------------

    document.addEventListener('keydown', (e) => {
        // Ctrl/Cmd + F: Focus search
        if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
            e.preventDefault();
            if (studentSearch) studentSearch.focus();
        }

        // Escape: Close modals and clear selection
        if (e.key === 'Escape') {
            closeModal();
            closeSurveyResponsesModal();
            if (usageReportModal) usageReportModal.classList.remove('is-visible');
            if (liveActivityModal) liveActivityModal.classList.remove('is-visible');
            if (summariesModal) summariesModal.classList.remove('is-visible');
            if (waitlistModal) waitlistModal.classList.remove('is-visible');
            clearBulkSelection();
        }

        // Ctrl/Cmd + R: Refresh dashboard
        if ((e.ctrlKey || e.metaKey) && e.key === 'r' && !e.shiftKey) {
            e.preventDefault();
            showAdminNotification('Refreshing dashboard...', 'info');
            initializeDashboard();
        }
    });

    // Toast animations are now handled by CSS in the HTML file

    // -------------------------------------------------------------------------
    // --- Email Waitlist Management ---
    // -------------------------------------------------------------------------

    const waitlistModal = document.getElementById('waitlistModal');
    const openWaitlistBtn = document.getElementById('openWaitlistBtn');
    const closeWaitlistBtn = document.getElementById('closeWaitlistBtn');
    const waitlistSearch = document.getElementById('waitlistSearch');
    const waitlistRoleFilter = document.getElementById('waitlistRoleFilter');
    const exportWaitlistCSV = document.getElementById('exportWaitlistCSV');
    const waitlistTableBody = document.getElementById('waitlistTableBody');

    let allWaitlistEntries = [];

    async function fetchWaitlistData() {
        try {
            const res = await fetch('/api/admin/waitlist', { credentials: 'include' });
            if (!res.ok) throw new Error('Failed to fetch waitlist');
            const data = await res.json();
            allWaitlistEntries = data.entries || [];
            updateWaitlistQuickStats(allWaitlistEntries);
            renderWaitlistTable(allWaitlistEntries);
        } catch (err) {
            console.error('[Waitlist] Fetch error:', err);
            if (waitlistTableBody) {
                waitlistTableBody.innerHTML = '<tr><td colspan="4" style="text-align:center;color:#e74c3c;">Failed to load waitlist data.</td></tr>';
            }
        }
    }

    function updateWaitlistQuickStats(entries) {
        const counts = { student: 0, parent: 0, teacher: 0, other: 0 };
        entries.forEach(e => { counts[e.role] = (counts[e.role] || 0) + 1; });
        const total = entries.length;

        // Sidebar quick stats
        const qs = id => document.getElementById(id);
        if (qs('waitlistTotal')) qs('waitlistTotal').textContent = total;
        if (qs('waitlistStudents')) qs('waitlistStudents').textContent = counts.student;
        if (qs('waitlistParents')) qs('waitlistParents').textContent = counts.parent;
        if (qs('waitlistTeachers')) qs('waitlistTeachers').textContent = counts.teacher;
        if (qs('waitlistOther')) qs('waitlistOther').textContent = counts.other;

        // Modal stats
        if (qs('waitlistModalTotal')) qs('waitlistModalTotal').textContent = total;
        if (qs('waitlistModalStudents')) qs('waitlistModalStudents').textContent = counts.student;
        if (qs('waitlistModalParents')) qs('waitlistModalParents').textContent = counts.parent;
        if (qs('waitlistModalTeachers')) qs('waitlistModalTeachers').textContent = counts.teacher;
        if (qs('waitlistModalOther')) qs('waitlistModalOther').textContent = counts.other;
    }

    function renderWaitlistTable(entries) {
        if (!waitlistTableBody) return;
        const search = (waitlistSearch?.value || '').toLowerCase();
        const roleFilter = waitlistRoleFilter?.value || '';

        const filtered = entries.filter(e => {
            const matchSearch = !search || e.email.toLowerCase().includes(search);
            const matchRole = !roleFilter || e.role === roleFilter;
            return matchSearch && matchRole;
        });

        if (filtered.length === 0) {
            waitlistTableBody.innerHTML = '<tr><td colspan="4" style="text-align:center;">No waitlist entries found.</td></tr>';
        } else {
            waitlistTableBody.innerHTML = filtered.map(e => {
                const date = new Date(e.createdAt).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
                const roleLabel = e.role.charAt(0).toUpperCase() + e.role.slice(1);
                return `<tr>
                    <td>${escapeHTML(e.email)}</td>
                    <td><span class="role-badge role-badge-${e.role}">${roleLabel}</span></td>
                    <td>${date}</td>
                    <td><button class="btn btn-danger btn-sm waitlist-delete-btn" data-id="${e._id}" title="Delete"><i class="fas fa-trash"></i></button></td>
                </tr>`;
            }).join('');
        }

        const countEl = document.getElementById('waitlistCount');
        if (countEl) countEl.textContent = `Showing ${filtered.length} of ${entries.length} entries`;
    }

    function escapeHTML(str) {
        const div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }

    // Open modal
    if (openWaitlistBtn) {
        openWaitlistBtn.addEventListener('click', () => {
            if (waitlistModal) {
                waitlistModal.classList.add('is-visible');
                fetchWaitlistData();
            }
        });
    }

    // Close modal
    if (closeWaitlistBtn) {
        closeWaitlistBtn.addEventListener('click', () => {
            if (waitlistModal) waitlistModal.classList.remove('is-visible');
        });
    }
    if (waitlistModal) {
        waitlistModal.addEventListener('click', (e) => {
            if (e.target === waitlistModal) waitlistModal.classList.remove('is-visible');
        });
    }

    // Search & filter
    if (waitlistSearch) waitlistSearch.addEventListener('input', debounce(() => renderWaitlistTable(allWaitlistEntries), 300));
    if (waitlistRoleFilter) waitlistRoleFilter.addEventListener('change', () => renderWaitlistTable(allWaitlistEntries));

    // Delete entry
    if (waitlistTableBody) {
        waitlistTableBody.addEventListener('click', async (e) => {
            const btn = e.target.closest('.waitlist-delete-btn');
            if (!btn) return;
            const id = btn.dataset.id;
            if (!confirm('Remove this email from the waitlist?')) return;
            try {
                const res = await csrfFetch(`/api/admin/waitlist/${id}`, { method: 'DELETE' });
                if (!res.ok) throw new Error('Delete failed');
                showToast('Waitlist entry removed.', 'success');
                allWaitlistEntries = allWaitlistEntries.filter(e => e._id !== id);
                updateWaitlistQuickStats(allWaitlistEntries);
                renderWaitlistTable(allWaitlistEntries);
            } catch (err) {
                console.error('[Waitlist] Delete error:', err);
                showToast('Failed to remove entry.', 'error');
            }
        });
    }

    // Export CSV
    if (exportWaitlistCSV) {
        exportWaitlistCSV.addEventListener('click', () => {
            if (allWaitlistEntries.length === 0) {
                showToast('No waitlist entries to export.', 'warning');
                return;
            }
            const header = 'Email,Role,Signed Up\n';
            const rows = allWaitlistEntries.map(e => {
                const date = new Date(e.createdAt).toISOString().split('T')[0];
                return `"${e.email}","${e.role}","${date}"`;
            }).join('\n');
            const blob = new Blob([header + rows], { type: 'text/csv' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `waitlist-export-${new Date().toISOString().split('T')[0]}.csv`;
            a.click();
            URL.revokeObjectURL(url);
            showToast('CSV exported successfully.', 'success');
        });
    }

    // Fetch initial sidebar stats on load
    fetchWaitlistData();

    // --- Merge Accounts Modal ---
    const mergeAccountsModal = document.getElementById('mergeAccountsModal');
    const openMergeAccountsBtn = document.getElementById('openMergeAccountsBtn');
    const closeMergeAccountsBtn = document.getElementById('closeMergeAccountsBtn');
    const cancelMergeAccounts = document.getElementById('cancelMergeAccounts');
    const mergeAccountsForm = document.getElementById('mergeAccountsForm');
    const mergeAccountsResult = document.getElementById('mergeAccountsResult');
    const mergeAnother = document.getElementById('mergeAnother');

    async function populateMergeSelects() {
        try {
            // Already sorted by last name server-side.
            const users = await fetchUserLookup({});
            const options = users.map(u => {
                const roles = (u.roles && u.roles.length ? u.roles : [u.role]).filter(Boolean).join(', ');
                const label = `${u.lastName}, ${u.firstName} (${u.email || 'no email'}) — ${roles}`;
                return `<option value="${escapeHtml(u._id)}">${escapeHtml(label)}</option>`;
            }).join('') + truncationNotice(users);
            const sourceSelect = document.getElementById('mergeSourceSelect');
            const targetSelect = document.getElementById('mergeTargetSelect');
            if (sourceSelect) sourceSelect.innerHTML = '<option value="">Select source account...</option>' + options;
            if (targetSelect) targetSelect.innerHTML = '<option value="">Select target account...</option>' + options;
        } catch (err) {
            console.error('Failed to populate merge selects:', err);
        }
    }

    async function openMergeAccountsModal() {
        mergeAccountsModal?.classList.add('is-visible');
        mergeAccountsForm?.reset();
        mergeAccountsResult.style.display = 'none';
        mergeAccountsForm.style.display = 'block';
        await populateMergeSelects();
    }

    function closeMergeAccountsModal() {
        mergeAccountsModal?.classList.remove('is-visible');
    }

    if (openMergeAccountsBtn) {
        openMergeAccountsBtn.addEventListener('click', openMergeAccountsModal);
    }
    if (closeMergeAccountsBtn) {
        closeMergeAccountsBtn.addEventListener('click', closeMergeAccountsModal);
    }
    if (cancelMergeAccounts) {
        cancelMergeAccounts.addEventListener('click', closeMergeAccountsModal);
    }
    if (mergeAnother) {
        mergeAnother.addEventListener('click', () => {
            mergeAccountsResult.style.display = 'none';
            mergeAccountsForm.style.display = 'block';
            mergeAccountsForm.reset();
        });
    }

    if (mergeAccountsForm) {
        mergeAccountsForm.addEventListener('submit', async (e) => {
            e.preventDefault();

            const sourceUserId = document.getElementById('mergeSourceSelect').value;
            const targetUserId = document.getElementById('mergeTargetSelect').value;

            if (!sourceUserId || !targetUserId) {
                showToast('Please select both source and target accounts.', 'warning');
                return;
            }
            if (sourceUserId === targetUserId) {
                showToast('Source and target cannot be the same account.', 'warning');
                return;
            }

            // Confirm before proceeding
            const sourceText = document.getElementById('mergeSourceSelect').selectedOptions[0]?.text || '';
            const targetText = document.getElementById('mergeTargetSelect').selectedOptions[0]?.text || '';
            if (!confirm(`Are you sure you want to merge?\n\nSOURCE (will be DELETED): ${sourceText}\nTARGET (will keep): ${targetText}\n\nThis action cannot be undone.`)) {
                return;
            }

            const submitBtn = document.getElementById('mergeAccountsSubmit');
            submitBtn.disabled = true;
            submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Merging...';

            try {
                const conflictResolution = {
                    subscriptionTier: document.getElementById('mergeSubTier').value,
                    xp: document.getElementById('mergeXp').value,
                    skillMastery: document.getElementById('mergeSM').value
                };
                const auditNotes = document.getElementById('mergeNotes').value;

                const response = await csrfFetch('/api/admin/merge-accounts', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify({ sourceUserId, targetUserId, conflictResolution, auditNotes })
                });

                const result = await response.json();

                if (response.ok && result.success) {
                    document.getElementById('mergeResultMessage').textContent = result.message;
                    const auditDiv = document.getElementById('mergeAuditDetails');
                    if (auditDiv && result.audit && result.audit.changes) {
                        auditDiv.innerHTML = '<strong>Changes made:</strong><ul>' +
                            result.audit.changes.map(c => `<li>${c}</li>`).join('') +
                            '</ul>';
                    }
                    mergeAccountsForm.style.display = 'none';
                    mergeAccountsResult.style.display = 'block';
                    await initializeDashboard();
                } else {
                    throw new Error(result.message || 'Failed to merge accounts');
                }
            } catch (error) {
                showToast(`Error: ${error.message}`, 'error');
            } finally {
                submitBtn.disabled = false;
                submitBtn.innerHTML = '<i class="fas fa-code-branch"></i> Merge Accounts';
            }
        });
    }

    // ============================================================
    // Conversion Funnel (signup-cohort) — modal + sidebar preview
    // ============================================================
    let funnelChartInstance = null;

    // Build the query string from the modal controls. A day-count range is
    // converted to an explicit createdAt window; 'all' drops the window.
    function funnelQueryString() {
        const role = document.getElementById('funnelRole')?.value || 'student';
        const range = document.getElementById('funnelRange')?.value || '90';
        const params = new URLSearchParams({ role });
        if (range === 'all') {
            params.set('all', 'true');
        } else {
            const days = parseInt(range, 10) || 90;
            const end = new Date();
            const start = new Date(end.getTime() - days * 24 * 60 * 60 * 1000);
            params.set('startDate', start.toISOString());
            params.set('endDate', end.toISOString());
        }
        return params.toString();
    }

    async function loadFunnelData() {
        const tbody = document.getElementById('funnelTableBody');
        try {
            const response = await fetch(`/api/admin/funnel?${funnelQueryString()}`, { credentials: 'include' });
            if (!response.ok) throw new Error('Failed to fetch funnel');
            const data = await response.json();
            const s = data.summary || {};

            document.getElementById('funnelSignups').textContent = s.signups ?? 0;
            document.getElementById('funnelActivationRate').textContent = `${s.activationRate ?? 0}%`;
            document.getElementById('funnelPaidRate').textContent = `${s.paidConversionRate ?? 0}%`;
            document.getElementById('funnelChurnRate').textContent = `${s.churnRate ?? 0}%`;

            const label = document.getElementById('funnelWindowLabel');
            if (label) {
                label.textContent = data.filters?.allTime
                    ? 'Window: all signups ever (by signup date)'
                    : `Window: ${new Date(data.filters.startDate).toLocaleDateString()} – ${new Date(data.filters.endDate).toLocaleDateString()} (by signup date)`;
            }

            renderFunnelTable(data.funnel || []);
            renderFunnelChart(data.funnel || []);
        } catch (err) {
            console.error('Error loading funnel data:', err);
            if (tbody) tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; color:#e74c3c;">Failed to load funnel data</td></tr>';
        }
    }

    function renderFunnelTable(funnel) {
        const tbody = document.getElementById('funnelTableBody');
        if (!tbody) return;
        if (!funnel.length) {
            tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; color:#999;">No data</td></tr>';
            return;
        }
        tbody.innerHTML = funnel.map((stage, i) => `
            <tr>
                <td><strong>${stage.stage}</strong></td>
                <td style="text-align:center; font-weight:600;">${stage.count}</td>
                <td style="text-align:center;">${i === 0 ? '—' : stage.pctOfPrevious + '%'}</td>
                <td style="text-align:center;">${stage.pctOfTotal}%</td>
            </tr>
        `).join('');
    }

    function renderFunnelChart(funnel) {
        const canvas = document.getElementById('funnelChart');
        if (!canvas || typeof Chart === 'undefined') return;
        // Destroy a prior instance so re-opening the modal doesn't leak charts.
        if (funnelChartInstance) { funnelChartInstance.destroy(); funnelChartInstance = null; }
        funnelChartInstance = new Chart(canvas.getContext('2d'), {
            type: 'bar',
            data: {
                labels: funnel.map(s => s.stage),
                datasets: [{ label: 'Users', data: funnel.map(s => s.count), backgroundColor: '#7b1fa2' }]
            },
            options: {
                indexAxis: 'y',
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: { x: { beginAtZero: true, ticks: { precision: 0 } } }
            }
        });
    }

    async function openFunnelModal() {
        const modal = document.getElementById('funnelModal');
        if (!modal) return;
        modal.classList.add('is-visible');
        await loadFunnelData();
    }

    function closeFunnelModal() {
        const modal = document.getElementById('funnelModal');
        if (modal) modal.classList.remove('is-visible');
    }

    const openFunnelBtn = document.getElementById('openFunnelBtn');
    if (openFunnelBtn) openFunnelBtn.addEventListener('click', openFunnelModal);
    const closeFunnelBtn = document.getElementById('closeFunnelBtn');
    if (closeFunnelBtn) closeFunnelBtn.addEventListener('click', closeFunnelModal);
    const refreshFunnelBtn = document.getElementById('refreshFunnelBtn');
    if (refreshFunnelBtn) refreshFunnelBtn.addEventListener('click', loadFunnelData);
    document.getElementById('funnelRole')?.addEventListener('change', loadFunnelData);
    document.getElementById('funnelRange')?.addEventListener('change', loadFunnelData);

    const funnelModalEl = document.getElementById('funnelModal');
    if (funnelModalEl) {
        funnelModalEl.addEventListener('click', (e) => {
            if (e.target === funnelModalEl) closeFunnelModal();
        });
    }

    // Sidebar preview (last 90 days, students) — best-effort, non-blocking.
    (async () => {
        try {
            const r = await fetch('/api/admin/funnel?role=student', { credentials: 'include' });
            if (!r.ok) return;
            const d = await r.json();
            const s = d.summary || {};
            const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
            set('funnelPreviewSignups', s.signups ?? 0);
            set('funnelPreviewActivation', `${s.activationRate ?? 0}%`);
            set('funnelPreviewPaid', `${s.paidConversionRate ?? 0}%`);
        } catch (_) { /* preview is best-effort */ }
    })();

    // ============================================================
    // Growth console — School Signals + Impact & Retention modals
    // (entry points for /api/admin/school-signals, /impact-report,
    //  /dormancy-summary; same modal conventions as the funnel above)
    // ============================================================

    // Domains and caveats come from the API but originate in user input
    // (email addresses), so everything interpolated into innerHTML is escaped.
    function escapeHtmlText(v) {
        const d = document.createElement('div');
        d.textContent = String(v ?? '');
        return d.innerHTML;
    }

    function renderCaveats(listId, caveats) {
        const ul = document.getElementById(listId);
        if (!ul) return;
        ul.innerHTML = (caveats || []).map(c => `<li>${escapeHtmlText(c)}</li>`).join('');
    }

    // ---- School Signals ----

    async function loadSchoolSignals() {
        const tbody = document.getElementById('ssTableBody');
        try {
            const readyOnly = document.getElementById('ssReadyOnlyToggle')?.checked ? 'true' : 'false';
            const r = await fetch(`/api/admin/school-signals?readyOnly=${readyOnly}`, { credentials: 'include' });
            if (!r.ok) throw new Error('Failed to fetch school signals');
            const data = await r.json();

            const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
            set('ssSchoolsInferred', data.totals?.schoolsInferred ?? 0);
            set('ssReadyCount', data.totals?.readyForOutreach ?? 0);
            set('ssTeachersConsidered', data.totals?.teachersConsidered ?? 0);

            const clusters = data.clusters || [];
            if (!clusters.length) {
                tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; color:#888;">No institutional domains yet — teachers on personal email are invisible to this report.</td></tr>';
            } else {
                tbody.innerHTML = clusters.map(c => {
                    let status = '<span style="color:#94a3b8;">—</span>';
                    if (c.alreadyLicensed) {
                        status = '<span class="status-pill" style="background:#ede9fe;color:#5b21b6;border-color:#ddd6fe;">Renewal</span>';
                    } else if (c.readyForOutreach) {
                        status = '<span class="status-pill" style="background:#dcfce7;color:#15803d;border-color:#bbf7d0;">Ready</span>';
                    }
                    return `<tr>
                        <td>${escapeHtmlText(c.domain)}</td>
                        <td>${c.teachers ?? 0}</td>
                        <td>${c.activeTeachers ?? 0}</td>
                        <td>${c.students ?? 0}</td>
                        <td>${c.activeStudents ?? 0}</td>
                        <td>${(c.tutoringMinutes ?? 0).toLocaleString()}</td>
                        <td>${status}</td>
                    </tr>`;
                }).join('');
            }

            renderCaveats('ssCaveats', data.caveats);
        } catch (err) {
            console.error('Error loading school signals:', err);
            if (tbody) tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; color:#e74c3c;">Failed to load school signals</td></tr>';
        }
    }

    // ---- Impact & Retention ----

    async function loadImpactAndRetention() {
        const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
        try {
            const r = await fetch('/api/admin/impact-report', { credentials: 'include' });
            if (!r.ok) throw new Error('Failed to fetch impact report');
            const data = await r.json();

            const c = data.cohort || {};
            const g = data.growth || {};
            set('irMeasured', `${c.measured ?? 0} / ${c.enrolled ?? 0} (${c.measuredPct ?? 0}%)`);
            const gain = g.meanThetaGain ?? 0;
            set('irMeanGain', `${gain > 0 ? '+' : ''}${gain}`);
            set('irMonths', g.meanMonthsOfGrowth ?? 0);
            set('irCi', g.ci95 ? `${g.ci95.low} to ${g.ci95.high}` : 'n too small');

            // Distribution: a 3-segment bar (status semantics — growth is good,
            // decline is serious) with counts printed in the legend, so the
            // reading never depends on color alone.
            const d = data.distribution || {};
            const measured = c.measured ?? 0;
            const bar = document.getElementById('irDistBar');
            const legend = document.getElementById('irDistLegend');
            if (bar && legend) {
                const segs = [
                    { label: 'Grew', count: d.grew ?? 0, bg: '#bbf7d0' },
                    { label: 'Stable', count: d.stable ?? 0, bg: '#e2e8f0' },
                    { label: 'Declined', count: d.declined ?? 0, bg: '#fecaca' },
                ];
                bar.innerHTML = measured
                    ? segs.filter(x => x.count > 0).map(x =>
                        `<div style="flex:${x.count};background:${x.bg};" title="${x.label}: ${x.count}"></div>`).join('')
                    : '<div style="flex:1;background:#f1f5f9;" title="No growth checks yet"></div>';
                legend.innerHTML = segs.map(x => `<span>${x.label}: <strong>${x.count}</strong></span>`).join('');
            }

            renderCaveats('irCaveats', data.caveats);
        } catch (err) {
            console.error('Error loading impact report:', err);
            set('irMeasured', 'error');
        }

        try {
            const r = await fetch('/api/admin/dormancy-summary', { credentials: 'include' });
            if (!r.ok) throw new Error('Failed to fetch dormancy summary');
            const d = await r.json();
            set('doTotal', d.total ?? 0);
            set('doWithParent', d.withLinkedParent ?? 0);
            set('doEmailable', d.emailableToday ?? 0);
            const b = d.buckets || {};
            const bucketsEl = document.getElementById('doBuckets');
            if (bucketsEl) {
                bucketsEl.innerHTML =
                    `Gone 14–30 days: <strong>${b.d14to30 ?? 0}</strong> · ` +
                    `30–90 days: <strong>${b.d30to90 ?? 0}</strong> · ` +
                    `90+ days: <strong>${b.d90plus ?? 0}</strong> · ` +
                    `never logged in: <strong>${b.never ?? 0}</strong>`;
            }
        } catch (err) {
            console.error('Error loading dormancy summary:', err);
            set('doTotal', 'error');
        }
    }

    // ---- Modal wiring (mirrors the funnel modal above) ----

    function wireGrowthModal(modalId, openBtnId, closeBtnId, refreshBtnId, loader) {
        const modal = document.getElementById(modalId);
        if (!modal) return;
        const open = async () => { modal.classList.add('is-visible'); await loader(); };
        const close = () => modal.classList.remove('is-visible');
        document.getElementById(openBtnId)?.addEventListener('click', open);
        document.getElementById(closeBtnId)?.addEventListener('click', close);
        document.getElementById(refreshBtnId)?.addEventListener('click', loader);
        modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
    }

    wireGrowthModal('schoolSignalsModal', 'openSchoolSignalsBtn', 'closeSchoolSignalsBtn', 'refreshSchoolSignalsBtn', loadSchoolSignals);
    wireGrowthModal('impactModal', 'openImpactReportBtn', 'closeImpactBtn', 'refreshImpactBtn', loadImpactAndRetention);
    document.getElementById('ssReadyOnlyToggle')?.addEventListener('change', loadSchoolSignals);

    console.log('[Admin Dashboard] 3x UX enhancements loaded: Audit Trail, Real-time Polling, Bulk Operations');
});