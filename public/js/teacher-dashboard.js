// public/js/teacher-dashboard.js
// 3X UX UPGRADE: Class-grouped students, unified profile modal, weekly comparison,
// smart alerts, mobile experience, quick wins

document.addEventListener("DOMContentLoaded", async () => {
    const studentListDiv = document.getElementById("student-list");
    const logoutBtn = document.getElementById("logoutBtn");

    // IEP Editor Elements
    const iepEditorModal = document.getElementById("iep-editor-modal");
    const iepStudentNameSpan = document.getElementById("iep-student-name");
    const currentIepStudentIdInput = document.getElementById("current-iep-student-id");
    const saveIepBtn = document.getElementById("save-iep-btn");
    const closeIepModalBtn = document.getElementById("close-iep-modal-btn");

    // Search and Filter Elements
    const studentSearchInput = document.getElementById("student-search");
    const studentFilterSelect = document.getElementById("student-filter");

    // IEP Form Elements
    const iepAccommodations = {
        extendedTime: document.getElementById("extendedTime"),
        reducedDistraction: document.getElementById("reducedDistraction"),
        calculatorAllowed: document.getElementById("calculatorAllowed"),
        audioReadAloud: document.getElementById("audioReadAloud"),
        chunkedAssignments: document.getElementById("chunkedAssignments"),
        breaksAsNeeded: document.getElementById("breaksAsNeeded"),
        digitalMultiplicationChart: document.getElementById("digitalMultiplicationChart"),
        largePrintHighContrast: document.getElementById("largePrintHighContrast"),
        mathAnxietySupport: document.getElementById("mathAnxietySupport")
    };
    const customAccommodationsInput = document.getElementById("customAccommodations");
    const readingLevelInput = document.getElementById("readingLevel");
    const preferredScaffoldsInput = document.getElementById("preferredScaffolds");
    const iepGoalsList = document.getElementById("iep-goals-list");
    const addIepGoalBtn = document.getElementById("add-iep-goal-btn");

    // Conversation History Elements
    const conversationHistoryModal = document.getElementById("conversation-history-modal");
    const historyStudentNameSpan = document.getElementById("history-student-name");
    const conversationsListDiv = document.getElementById("conversation-history-list");
    const closeHistoryModalBtn = document.getElementById("close-history-modal-btn");

    // Student Detail Modal Elements
    const studentDetailModal = document.getElementById("student-detail-modal");
    let currentStudentsData = []; // Store fetched students for detail lookup

    // === NEW STATE ===
    let currentViewMode = 'grouped'; // 'grouped' or 'flat'
    let classesData = []; // Store classes for grouped view
    let previousWeekData = null; // Store for weekly comparison
    let selectedClassId = null; // null = "All Classes"; otherwise scope student list to this class

    // --- Tab Switching Logic ---
    const tabButtons = document.querySelectorAll('.tab-btn');
    const tabContents = document.querySelectorAll('.tab-content');

    tabButtons.forEach(button => {
        button.addEventListener('click', () => {
            const targetTab = button.dataset.tab;

            // Remove active class from all tabs and buttons
            tabButtons.forEach(btn => btn.classList.remove('active'));
            tabContents.forEach(content => content.classList.remove('active'));

            // Add active class to clicked button and corresponding content
            button.classList.add('active');
            const targetContent = document.getElementById(`${targetTab}-tab`);
            if (targetContent) {
                targetContent.classList.add('active');
            }

            // Lazy-load data when tabs are first opened
            if (targetTab === 'classes' && !classesLoaded) {
                fetchClasses();
            }
            if (targetTab === 'insights' && !insightsLoaded) {
                fetchSkillGaps();
            }
        });
    });

    // --- Loading Progress Overlay ---
    const loadingOverlay = document.getElementById('teacher-loading-overlay');
    const loadingStatus = document.getElementById('loading-status');
    const loadingSubstatus = document.getElementById('loading-substatus');
    const loadingProgressFill = document.getElementById('loading-progress-fill');
    const loadingIcons = {
        students: document.getElementById('load-icon-students'),
        analytics: document.getElementById('load-icon-analytics'),
        iep: document.getElementById('load-icon-iep'),
        dashboard: document.getElementById('load-icon-dashboard')
    };

    // Teacher-specific loading messages grouped by phase
    const loadingPhases = [
        // Phase: students (0–30%)
        { phase: 'students', status: 'Pulling student records...', sub: 'Connecting to database', pct: 2 },
        { phase: 'students', status: 'Loading class rosters...', sub: 'Matching enrollment codes', pct: 8 },
        { phase: 'students', status: 'Gathering student profiles...', sub: 'Names, grades, and account info', pct: 14 },
        { phase: 'students', status: 'Checking attendance patterns...', sub: 'Reviewing recent login activity', pct: 20 },
        { phase: 'students', status: 'Organizing by class period...', sub: 'Sorting student groups', pct: 26 },

        // Phase: analytics (30–60%)
        { phase: 'analytics', status: 'Analyzing weekly performance...', sub: 'Calculating problems attempted & accuracy', pct: 32 },
        { phase: 'analytics', status: 'Computing skill mastery levels...', sub: 'Reviewing standards alignment', pct: 38 },
        { phase: 'analytics', status: 'Identifying struggling students...', sub: 'Flagging those who may need support', pct: 44 },
        { phase: 'analytics', status: 'Reviewing growth trends...', sub: 'Comparing this week to last week', pct: 50 },
        { phase: 'analytics', status: 'Building performance charts...', sub: 'Preparing visual data for you', pct: 56 },

        // Phase: iep (60–80%)
        { phase: 'iep', status: 'Assessing IEP accommodations...', sub: 'Loading individualized plans', pct: 62 },
        { phase: 'iep', status: 'Reviewing learning goals...', sub: 'Checking IEP goal progress', pct: 68 },
        { phase: 'iep', status: 'Matching scaffolds to students...', sub: 'Personalizing support settings', pct: 74 },

        // Phase: dashboard (80–100%)
        { phase: 'dashboard', status: 'Building your dashboard...', sub: 'Laying out student cards', pct: 82 },
        { phase: 'dashboard', status: 'Preparing smart alerts...', sub: 'Checking for items needing attention', pct: 88 },
        { phase: 'dashboard', status: 'Finishing up...', sub: 'Almost ready for you', pct: 94 }
    ];

    let loadingStepIndex = 0;
    let currentPhase = null;

    function setLoadingIconPhase(phase) {
        if (phase === currentPhase) return;
        // Mark previous phases as done
        const phaseOrder = ['students', 'analytics', 'iep', 'dashboard'];
        const phaseIdx = phaseOrder.indexOf(phase);
        phaseOrder.forEach((p, i) => {
            const el = loadingIcons[p];
            if (!el) return;
            el.classList.remove('active', 'done');
            if (i < phaseIdx) el.classList.add('done');
            else if (i === phaseIdx) el.classList.add('active');
        });
        currentPhase = phase;
    }

    function updateLoadingStep() {
        if (!loadingStatus || !loadingSubstatus) return;
        if (loadingStepIndex < loadingPhases.length) {
            const step = loadingPhases[loadingStepIndex];
            // Fade out, swap text, fade in
            loadingStatus.style.opacity = '0';
            loadingSubstatus.style.opacity = '0';
            setTimeout(() => {
                loadingStatus.textContent = step.status;
                loadingSubstatus.textContent = step.sub;
                loadingStatus.style.opacity = '1';
                loadingSubstatus.style.opacity = '1';
            }, 200);
            if (loadingProgressFill) loadingProgressFill.style.width = step.pct + '%';
            setLoadingIconPhase(step.phase);
            loadingStepIndex++;
        }
    }

    function dismissLoadingOverlay() {
        if (loadingProgressFill) loadingProgressFill.style.width = '100%';
        if (loadingStatus) loadingStatus.textContent = 'Ready!';
        if (loadingSubstatus) loadingSubstatus.textContent = '';
        // Mark all icons as done
        Object.values(loadingIcons).forEach(el => {
            if (el) { el.classList.remove('active'); el.classList.add('done'); }
        });
        setTimeout(() => {
            if (loadingOverlay) loadingOverlay.classList.add('fade-out');
            // Remove from DOM after animation
            setTimeout(() => { if (loadingOverlay) loadingOverlay.remove(); }, 600);
        }, 400);
    }

    // Cycle through loading messages every ~4s to cover the full load time
    const loadingInterval = setInterval(updateLoadingStep, 4000);
    updateLoadingStep(); // Show first step immediately

    // --- Initial Load ---
    // Use lightweight mode (skips skillMastery) for faster initial roster render
    await Promise.all([fetchAssignedStudents(true), fetchClassesForGrouping()]);
    clearInterval(loadingInterval);
    dismissLoadingOverlay();

    // Backfill full student data (with skillMastery) in the background
    // This enables insights, skill badges, and getCurrentLearningSkill
    fetchAssignedStudents(false).catch(() => {});

    // Re-render with class grouping now that both datasets are available
    if (classesData.length > 0 && currentStudentsData.length > 0) {
        renderStudentList(currentStudentsData);
    }
    // Paint the class-chip rail now that we have both classes + students.
    renderClassChips();

    // Deep-link: if URL carries ?student=<id> AND that student is in
    // the loaded roster, auto-open the detail modal. Useful for
    // sharing or bookmarking a student profile.
    const deepLinkStudentId = new URLSearchParams(window.location.search).get('student');
    if (deepLinkStudentId && currentStudentsData.some(s => s._id === deepLinkStudentId)) {
        openStudentProfile(deepLinkStudentId);
    }

    // Initialize search and filter
    initializeSearchAndFilter();

    // Initialize quick actions
    initializeQuickActions();

    // Initialize keyboard shortcuts
    initializeKeyboardShortcuts();

    // Initialize view toggle (grouped vs flat)
    initializeViewToggle();

    // Initialize create class modal
    initializeCreateClass();

    // Initialize profile modal tabs
    initializeProfileTabs();

    // Initialize mobile navigation
    initializeMobileNav();

    // Initialize smart alerts sidebar
    initializeSmartAlerts();

    // --- Modal Control Functions ---
    // Pushed into the URL whenever the student-detail modal opens
    // (cleared on close) so admins/teachers can share a link straight
    // to a student's profile. replaceState avoids polluting history
    // on every navigation; the deep-link is captured on initial page
    // load below (after currentStudentsData is populated).
    function setStudentParam(id) {
        try {
            const url = new URL(window.location.href);
            if (id) url.searchParams.set('student', id);
            else url.searchParams.delete('student');
            window.history.replaceState({}, '', url.toString());
        } catch (_) { /* same-origin safety; ignore */ }
    }

    function showModal(modalElement, options = {}) {
        if (modalElement) modalElement.classList.add('is-visible');
        if (modalElement === studentDetailModal && options.studentId) {
            setStudentParam(options.studentId);
        }
    }

    function hideModal(modalElement) {
        if (modalElement) modalElement.classList.remove('is-visible');
        if (modalElement === studentDetailModal) setStudentParam(null);
    }
    
    // Setup all modal close buttons
    [
        { btn: document.getElementById("iepModalCloseBtn"), modal: iepEditorModal },
        { btn: closeIepModalBtn, modal: iepEditorModal },
        { btn: document.getElementById("cancel-iep-edit-btn"), modal: iepEditorModal },
        { btn: document.getElementById("conversationModalCloseBtn"), modal: conversationHistoryModal },
        { btn: closeHistoryModalBtn, modal: conversationHistoryModal },
        { btn: document.getElementById("studentDetailModalCloseBtn"), modal: studentDetailModal },
        { btn: document.getElementById("close-student-detail-btn"), modal: studentDetailModal }
    ].forEach(item => {
        if (item.btn) item.btn.addEventListener('click', () => hideModal(item.modal));
    });

    window.addEventListener('click', (event) => {
        if (event.target === iepEditorModal) hideModal(iepEditorModal);
        if (event.target === conversationHistoryModal) hideModal(conversationHistoryModal);
        if (event.target === studentDetailModal) hideModal(studentDetailModal);
    });

    // --- IEP Form Logic ---
    const loadIepData = (iepPlan = {}) => {
        const accommodations = iepPlan.accommodations || {};

        // Load checkboxes
        Object.keys(iepAccommodations).forEach(key => {
            if(iepAccommodations[key]) {
                iepAccommodations[key].checked = accommodations[key] || false;
            }
        });

        // Load custom accommodations
        if (customAccommodationsInput) {
            customAccommodationsInput.value = (accommodations.custom || []).join('\n');
        }

        // Load other fields
        if(readingLevelInput) readingLevelInput.value = iepPlan.readingLevel || '';
        if(preferredScaffoldsInput) preferredScaffoldsInput.value = (iepPlan.preferredScaffolds || []).join(', ');

        // Load goals
        if(iepGoalsList) {
            iepGoalsList.innerHTML = '';
            (iepPlan.goals || []).forEach(goal => addIepGoalToUI(goal));
        }
    };

    const getIepDataFromForm = () => {
        // Get goals from form
        const goals = Array.from(iepGoalsList.querySelectorAll('.iep-goal-item')).map(item => ({
            description: item.querySelector('.goal-description').value,
            targetDate: item.querySelector('.goal-target-date').value,
            currentProgress: parseFloat(item.querySelector('.goal-progress').value) || 0,
            measurementMethod: item.querySelector('.goal-method').value,
            status: item.querySelector('.goal-status').value,
        }));

        // Build accommodations object
        const accommodations = Object.fromEntries(
            Object.entries(iepAccommodations).map(([key, el]) => [key, el.checked])
        );

        // Add custom accommodations array
        if (customAccommodationsInput && customAccommodationsInput.value.trim()) {
            accommodations.custom = customAccommodationsInput.value
                .split('\n')
                .map(s => s.trim())
                .filter(Boolean);
        } else {
            accommodations.custom = [];
        }

        return {
            accommodations,
            readingLevel: parseFloat(readingLevelInput.value) || null,
            preferredScaffolds: preferredScaffoldsInput.value.split(',').map(s => s.trim()).filter(Boolean),
            goals
        };
    };

    const addIepGoalToUI = (goal = {}) => {
        const li = document.createElement('li');
        li.className = 'iep-goal-item';
        li.innerHTML = `
            <label>Description:</label>
            <textarea class="goal-description" rows="2" required>${goal.description || ''}</textarea>
            <div style="display: flex; gap: 10px; margin-top: 5px;">
                <div style="flex: 1;">
                    <label>Target Date:</label>
                    <input type="date" class="goal-target-date" value="${goal.targetDate ? new Date(goal.targetDate).toISOString().substring(0, 10) : ''}" />
                </div>
                <div style="flex: 1;">
                    <label>Progress (%):</label>
                    <input type="number" class="goal-progress" min="0" max="100" value="${goal.currentProgress || 0}" />
                </div>
            </div>
            <label>Measurement Method:</label>
            <input type="text" class="goal-method" value="${goal.measurementMethod || ''}" placeholder="e.g., Quiz scores, Observation" />
            <label>Status:</label>
            <select class="goal-status">
                <option value="active" ${goal.status === 'active' ? 'selected' : ''}>Active</option>
                <option value="completed" ${goal.status === 'completed' ? 'selected' : ''}>Completed</option>
                <option value="on-hold" ${goal.status === 'on-hold' ? 'selected' : ''}>On-Hold</option>
            </select>
            <button type="button" class="remove-goal-btn">Remove Goal</button>
        `;
        iepGoalsList.appendChild(li);
        li.querySelector('.remove-goal-btn').addEventListener('click', () => li.remove());
    };

    if(addIepGoalBtn) addIepGoalBtn.addEventListener('click', () => addIepGoalToUI());

    // --- IEP Template Chip Handlers ---
    document.querySelectorAll('.iep-template-chip').forEach(chip => {
        chip.addEventListener('click', async () => {
            const templateId = chip.dataset.template;
            const studentId = currentIepStudentIdInput.value;
            if (!studentId) return;

            // Confirm merge vs. replace
            const currentHasAccommodations = Object.values(iepAccommodations).some(el => el && el.checked);
            if (currentHasAccommodations) {
                const merge = confirm(`Apply "${chip.textContent}" template?\n\nClick OK to merge with existing accommodations, or Cancel to skip.`);
                if (!merge) return;
            }

            try {
                const res = await csrfFetch(`/api/iep-templates/apply/accommodations/${studentId}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ templateId, merge: true })
                });
                if (!res.ok) throw new Error(await res.text());
                const result = await res.json();

                // Reload the IEP data into the form
                const iepRes = await csrfFetch(`/api/teacher/students/${studentId}/iep`);
                if (iepRes.ok) {
                    const iepData = await iepRes.json();
                    loadIepData(iepData);
                }

                // Visual feedback on the chip
                chip.classList.add('iep-template-applied');
                setTimeout(() => chip.classList.remove('iep-template-applied'), 2000);
            } catch (err) {
                console.error('[IEP Template] Error applying template:', err);
                showToast('Failed to apply template. Please try again.', 'error');
            }
        });
    });

    if(saveIepBtn) saveIepBtn.addEventListener('click', async () => {
        const studentId = currentIepStudentIdInput.value;
        if (!studentId) return showToast("No student selected.", 'error');

        const updatedIepPlan = getIepDataFromForm();
        try {
            const response = await csrfFetch(`/api/teacher/students/${studentId}/iep`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(updatedIepPlan)
            });
            if (!response.ok) throw new Error(await response.text());
            showToast("IEP saved successfully!", 'success');
            hideModal(iepEditorModal);
            fetchAssignedStudents();
        } catch (error) {
            console.error("Error saving IEP data:", error);
            showToast("Failed to save IEP data.", 'error');
        }
    });

    // --- Main Data Fetching and Rendering ---
    async function fetchAssignedStudents(lightweight = false) {
        if (!studentListDiv) return;
        try {
            // Year switcher (js/teacher-school-year.js): current | archived | all.
            const scope = (window.TeacherSchoolYear && window.TeacherSchoolYear.scope()) || 'current';
            const url = lightweight ? `/api/teacher/students?fields=roster&scope=${scope}` : `/api/teacher/students?scope=${scope}`;
            const response = await fetch(url);
            if (!response.ok) {
                if (response.status === 401 || response.status === 403) window.location.href = "/login.html";
                throw new Error(`HTTP error! status: ${response.status}`);
            }
            const students = await response.json();
            currentStudentsData = students; // Store for detail lookup
            const searchQuery = studentSearchInput ? studentSearchInput.value : '';
            const filterType = studentFilterSelect ? studentFilterSelect.value : 'all';
            renderStudentList(students, filterType, searchQuery);
            // Re-paint the class-chip rail so "All Classes" count reflects
            // the now-loaded roster size.
            if (typeof renderClassChips === 'function') renderClassChips();
            // Every tile, list and alert repaints from the same payload. This
            // used to be bolted on by a later reassignment of this function,
            // which ran only AFTER the initial load had already awaited the
            // original — so on load every tile sat at "--" until the first
            // 30-second poll.
            refreshDashboardStats(students);
        } catch (error) {
            console.error("Failed to fetch students:", error);
            studentListDiv.innerHTML = "<p>Error loading student data. Please refresh.</p>";
        }
    }

    function sortStudentsList(list, sortBy) {
        return list.slice().sort((a, b) => {
            switch (sortBy) {
                case 'status': {
                    const statusOrder = { struggling: 0, active: 1, inactive: 2 };
                    // `?? 1`, not `|| 1`: struggling is 0, and `0 || 1` sorted the
                    // students who need help into the middle instead of the top.
                    return (statusOrder[getStudentStatus(a)] ?? 1) - (statusOrder[getStudentStatus(b)] ?? 1);
                }
                case 'newest':
                    return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
                case 'oldest':
                    return new Date(a.createdAt || 0) - new Date(b.createdAt || 0);
                case 'name-asc': {
                    const nameA = `${a.firstName || ''} ${a.lastName || ''}`.trim().toLowerCase();
                    const nameB = `${b.firstName || ''} ${b.lastName || ''}`.trim().toLowerCase();
                    return nameA.localeCompare(nameB);
                }
                case 'name-desc': {
                    const nameA = `${a.firstName || ''} ${a.lastName || ''}`.trim().toLowerCase();
                    const nameB = `${b.firstName || ''} ${b.lastName || ''}`.trim().toLowerCase();
                    return nameB.localeCompare(nameA);
                }
                case 'last-login':
                    return (TeacherMetrics.lastActiveAt(b) || 0) - (TeacherMetrics.lastActiveAt(a) || 0);
                case 'grade': {
                    const gradeA = parseInt(a.gradeLevel) || 0;
                    const gradeB = parseInt(b.gradeLevel) || 0;
                    return gradeA - gradeB;
                }
                case 'weekly-minutes':
                    return TeacherMetrics.weekMinutes(b, 0) - TeacherMetrics.weekMinutes(a, 0);
                case 'level':
                    return (b.level || 0) - (a.level || 0);
                default:
                    return 0;
            }
        });
    }

    function renderStudentList(students, filterType = 'all', searchQuery = '') {
        studentListDiv.innerHTML = '';

        // Update student count in tab
        const countEl = document.getElementById('tab-student-count');
        if (countEl) countEl.textContent = `(${students.length})`;

        // Filter and search students
        let filteredStudents = filterStudents(students, filterType, searchQuery);

        if (filteredStudents.length === 0) {
            studentListDiv.innerHTML = searchQuery || filterType !== 'all'
                ? "<p style='padding: 20px; color: #7f8c8d; text-align: center;'>No students match your search/filter criteria.</p>"
                : "<div style='padding: 32px 20px; text-align: center;'><p style='margin:0 0 12px;'>No students yet. Create a class and share its join link.</p><button type='button' class='btn btn-primary' data-open-create-class><i class='fas fa-plus'></i> Create a class</button></div>";
            document.dispatchEvent(new CustomEvent('mm:roster-rendered', { detail: { students: [], total: students.length, filterType, searchQuery } }));
            return;
        }

        // Sort based on selected sort option
        const sortBy = document.getElementById('student-sort')?.value || 'status';
        filteredStudents = sortStudentsList(filteredStudents, sortBy);
        // The Today/table view (js/teacher-home.js) renders exactly this list —
        // one filter, one search, one class scope for every roster surface.
        document.dispatchEvent(new CustomEvent('mm:roster-rendered', { detail: { students: filteredStudents, total: students.length, filterType, searchQuery } }));

        // Render based on view mode. If the teacher has scoped to a
        // single class via the chip rail, fall back to flat — grouped
        // view would render an empty placeholder for every other
        // class, which is noise.
        if (currentViewMode === 'grouped' && classesData.length > 0 && !searchQuery && !selectedClassId) {
            renderGroupedView(filteredStudents);
        } else {
            renderFlatView(filteredStudents);
        }

        addEventListenersToButtons();
    }

    function filterStudents(students, filterType, searchQuery) {
        // Build a fast Set of student IDs that belong to the selected
        // class (if any). Lookup via cls.studentIds — the same array
        // renderGroupedView reads. Null/'__unassigned__' selectedClassId
        // means "All Classes" (no membership filter applied).
        let classMemberSet = null;
        if (selectedClassId && selectedClassId !== '__unassigned__') {
            const cls = classesData.find(c => c._id === selectedClassId);
            classMemberSet = new Set(cls && Array.isArray(cls.studentIds) ? cls.studentIds : []);
        } else if (selectedClassId === '__unassigned__') {
            // Special bucket: students not in ANY class.
            const inAnyClass = new Set();
            classesData.forEach(c => (c.studentIds || []).forEach(id => inAnyClass.add(id)));
            classMemberSet = { has: (id) => !inAnyClass.has(id) };
        }
        return students.filter(student => {
            const fullName = `${student.firstName || ''} ${student.lastName || ''}`.trim().toLowerCase();
            const username = (student.username || '').toLowerCase();
            const query = searchQuery.toLowerCase();
            const searchMatch = !query || fullName.includes(query) || username.includes(query);
            const status = getStudentStatus(student);
            let filterMatch = true;
            if (filterType === 'active') filterMatch = status === 'active';
            else if (filterType === 'struggling') filterMatch = status === 'struggling';
            else if (filterType === 'inactive') filterMatch = status === 'inactive';
            const classMatch = !classMemberSet || classMemberSet.has(student._id);
            return searchMatch && filterMatch && classMatch;
        });
    }

    function renderFlatView(students) {
        students.forEach(student => {
            studentListDiv.appendChild(createStudentCard(student));
        });
    }

    function renderGroupedView(students) {
        // Build a map of student IDs to class names
        const studentClassMap = {};
        classesData.forEach(cls => {
            if (cls.studentIds) {
                cls.studentIds.forEach(id => {
                    if (!studentClassMap[id]) studentClassMap[id] = [];
                    studentClassMap[id].push(cls);
                });
            }
        });

        // Group students by class
        const grouped = {};
        const ungrouped = [];

        students.forEach(student => {
            const classes = studentClassMap[student._id];
            if (classes && classes.length > 0) {
                classes.forEach(cls => {
                    if (!grouped[cls._id]) grouped[cls._id] = { cls, students: [] };
                    grouped[cls._id].students.push(student);
                });
            } else {
                ungrouped.push(student);
            }
        });

        // Render each class group
        Object.values(grouped).forEach(group => {
            const groupEl = document.createElement('div');
            groupEl.className = 'class-group';

            const headerEl = document.createElement('div');
            headerEl.className = 'class-group-header';
            headerEl.innerHTML = `
                <div class="class-group-name">
                    <i class="fas fa-chevron-down class-group-toggle"></i>
                    <span>${escapeHtml(group.cls.className)}</span>
                    <span style="opacity:0.8;font-size:0.85em;">(${group.students.length})</span>
                </div>
                <div class="class-group-meta">
                    <span class="class-code" title="Click to copy" data-code="${escapeHtml(group.cls.code)}">${escapeHtml(group.cls.code)}</span>
                    <button class="print-roster-btn" data-class-id="${group.cls._id}" title="Print roster">
                        <i class="fas fa-print"></i> Roster
                    </button>
                </div>
            `;

            const bodyEl = document.createElement('div');
            bodyEl.className = 'class-group-body';
            bodyEl.dataset.classId = group.cls._id;

            // Make droppable
            bodyEl.addEventListener('dragover', (e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                bodyEl.classList.add('drag-over');
            });
            bodyEl.addEventListener('dragleave', (e) => {
                if (!bodyEl.contains(e.relatedTarget)) {
                    bodyEl.classList.remove('drag-over');
                }
            });
            bodyEl.addEventListener('drop', (e) => {
                e.preventDefault();
                bodyEl.classList.remove('drag-over');
                const studentId = e.dataTransfer.getData('text/plain');
                if (studentId) handleAssignStudent(group.cls._id, studentId);
            });

            group.students.forEach(student => {
                bodyEl.appendChild(createStudentCard(student));
            });

            // Toggle collapse
            headerEl.addEventListener('click', (e) => {
                // If clicking the code chip, copy to clipboard
                const codeChip = e.target.closest('.class-code');
                if (codeChip) {
                    navigator.clipboard.writeText(codeChip.dataset.code).then(() => {
                        showToast('Class code copied!', 'success');
                    });
                    return;
                }
                // If clicking print roster
                if (e.target.closest('.print-roster-btn')) {
                    printClassRoster(group.cls, group.students);
                    return;
                }
                bodyEl.classList.toggle('collapsed');
                const toggle = headerEl.querySelector('.class-group-toggle');
                if (toggle) toggle.classList.toggle('collapsed');
            });

            groupEl.appendChild(headerEl);
            groupEl.appendChild(bodyEl);
            studentListDiv.appendChild(groupEl);
        });

        // Render ungrouped students
        const ungroupedEl = document.createElement('div');
        ungroupedEl.className = 'class-group';
        const ungroupedHeaderEl = document.createElement('div');
        ungroupedHeaderEl.className = 'class-group-header unassigned-header';
        ungroupedHeaderEl.style.background = 'linear-gradient(135deg, #95a5a6, #7f8c8d)';
        ungroupedHeaderEl.innerHTML = `
            <div class="class-group-name">
                <i class="fas fa-chevron-down class-group-toggle"></i>
                <span>Unassigned Students</span>
                <span style="opacity:0.8;font-size:0.85em;">(${ungrouped.length})</span>
            </div>
            <div class="class-group-meta" style="font-size: 0.8em; opacity: 0.85;">
                <i class="fas fa-info-circle"></i> Drag students to a class above
            </div>
        `;
        const ungroupedBodyEl = document.createElement('div');
        ungroupedBodyEl.className = 'class-group-body unassigned-drop-zone';
        ungroupedBodyEl.dataset.classId = '__unassigned__';

        // Make unassigned section droppable too (for removing from classes)
        ungroupedBodyEl.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            ungroupedBodyEl.classList.add('drag-over');
        });
        ungroupedBodyEl.addEventListener('dragleave', (e) => {
            if (!ungroupedBodyEl.contains(e.relatedTarget)) {
                ungroupedBodyEl.classList.remove('drag-over');
            }
        });
        ungroupedBodyEl.addEventListener('drop', (e) => {
            e.preventDefault();
            ungroupedBodyEl.classList.remove('drag-over');
            const studentId = e.dataTransfer.getData('text/plain');
            if (studentId) handleUnassignStudent(studentId);
        });

        if (ungrouped.length > 0) {
            ungrouped.forEach(student => {
                ungroupedBodyEl.appendChild(createStudentCard(student));
            });
        } else {
            ungroupedBodyEl.innerHTML = '<p style="padding: 16px; color: #aaa; text-align: center; font-size: 13px; margin: 0;">All students are assigned to a class.</p>';
        }

        ungroupedHeaderEl.addEventListener('click', () => {
            ungroupedBodyEl.classList.toggle('collapsed');
            const toggle = ungroupedHeaderEl.querySelector('.class-group-toggle');
            if (toggle) toggle.classList.toggle('collapsed');
        });
        ungroupedEl.appendChild(ungroupedHeaderEl);
        ungroupedEl.appendChild(ungroupedBodyEl);
        studentListDiv.appendChild(ungroupedEl);
    }

    function createStudentCard(student) {
        const studentCard = document.createElement('div');
        const status = getStudentStatus(student);
        studentCard.className = `student-card status-${status}`;
        studentCard.dataset.studentId = student._id;
        studentCard.setAttribute('role', 'article');
        studentCard.setAttribute('aria-label', `Student card for ${student.firstName || student.username}`);

        // Make draggable for class management
        studentCard.draggable = true;
        studentCard.addEventListener('dragstart', (e) => {
            e.dataTransfer.setData('text/plain', student._id);
            e.dataTransfer.effectAllowed = 'move';
            studentCard.classList.add('dragging');
            // Show all drop zones
            document.querySelectorAll('.class-group-body, .unassigned-drop-zone').forEach(el => {
                el.classList.add('drop-target-hint');
            });
        });
        studentCard.addEventListener('dragend', () => {
            studentCard.classList.remove('dragging');
            document.querySelectorAll('.drop-target-hint, .drag-over').forEach(el => {
                el.classList.remove('drop-target-hint', 'drag-over');
            });
        });

        const fullName = `${student.firstName || ''} ${student.lastName || ''}`.trim() || student.username;
        // Last ACTIVE, not last password entry: long sessions and older
        // accounts left real students reading "Never".
        const lastLoginText = TeacherMetrics.formatLastActive(student);

        const badgeClass = status === 'active' ? 'badge-active' : status === 'struggling' ? 'badge-struggling' : 'badge-inactive';
        const badgeText = status === 'active' ? 'Active' : status === 'struggling' ? 'Needs Help' : 'Inactive';
        const statusAriaLabel = status === 'active' ? 'Student is active' : status === 'struggling' ? 'Student needs help' : 'Student is inactive';

        // Find current learning skill
        const currentSkill = getCurrentLearningSkill(student);
        const currentSkillHtml = currentSkill
            ? `<span class="student-metric student-metric-skill" title="Currently learning"><i class="fas fa-brain"></i> ${escapeHtml(currentSkill)}</span>`
            : '';

        // IEP badge
        const hasIep = student.iepPlan && (
            student.iepPlan.accommodations?.extendedTime ||
            student.iepPlan.accommodations?.audioReadAloud ||
            student.iepPlan.accommodations?.calculatorAllowed ||
            student.iepPlan.accommodations?.reducedDistraction ||
            student.iepPlan.accommodations?.chunkedAssignments ||
            student.iepPlan.accommodations?.breaksAsNeeded ||
            student.iepPlan.accommodations?.largePrintHighContrast ||
            student.iepPlan.accommodations?.mathAnxietySupport ||
            student.iepPlan.accommodations?.digitalMultiplicationChart ||
            (student.iepPlan.goals && student.iepPlan.goals.length > 0)
        );
        const iepBadgeHtml = hasIep
            ? '<span class="student-iep-badge" title="IEP accommodations active" aria-label="Has IEP"><i class="fas fa-shield-alt"></i> IEP</span>'
            : '';

        // Streak badge
        const streakHtml = (student.currentStreak && student.currentStreak >= 3)
            ? `<span class="student-streak-badge" title="${student.currentStreak}-day streak" aria-label="${student.currentStreak} day streak"><i class="fas fa-fire"></i> ${student.currentStreak}</span>`
            : '';

        studentCard.innerHTML = `
            <div class="student-card-header">
                <strong><a href="#" class="student-name-link" data-student-id="${student._id}" style="color: var(--color-primary); text-decoration: none; cursor: pointer;">${fullName}</a></strong>
                <div class="student-card-badges">
                    ${iepBadgeHtml}
                    ${streakHtml}
                    <span class="student-status-badge ${badgeClass}" aria-label="${statusAriaLabel}">${badgeText}</span>
                </div>
            </div>
            <div class="student-metrics">
                <span class="student-metric"><i class="fas fa-user" aria-hidden="true"></i> ${student.username}</span>
                <span class="student-metric"><i class="fas fa-graduation-cap" aria-hidden="true"></i> Grade ${student.gradeLevel || 'N/A'}</span>
                <span class="student-metric"><i class="fas fa-trophy" aria-hidden="true"></i> Level ${student.level || 1}</span>
                <span class="student-metric"><i class="fas fa-clock" aria-hidden="true"></i> ${lastLoginText}</span>
                <span class="student-metric"><i class="fas fa-bolt" aria-hidden="true"></i> ${TeacherMetrics.weekMinutes(student, 0)} min/wk</span>
                ${currentSkillHtml}
            </div>
            <div class="card-buttons">
                <button class="view-as-student-btn submit-btn" data-student-id="${student._id}" data-student-name="${fullName}" title="See what ${fullName} sees" aria-label="View ${fullName}'s student view"><i class="fas fa-eye" aria-hidden="true"></i> View</button>
                <button class="view-iep-btn submit-btn" data-student-id="${student._id}" data-student-name="${fullName}" aria-label="Edit ${fullName}'s IEP"><i class="fas fa-clipboard-list" aria-hidden="true"></i> IEP</button>
                <button class="view-history-btn submit-btn" data-student-id="${student._id}" data-student-name="${fullName}" aria-label="View ${fullName}'s conversation history"><i class="fas fa-history" aria-hidden="true"></i> History</button>
                <button class="reset-screener-btn submit-btn btn-tertiary" data-student-id="${student._id}" data-student-name="${fullName}" aria-label="Reset ${fullName}'s placement screener"><i class="fas fa-redo" aria-hidden="true"></i> Reset</button>
            </div>
        `;
        return studentCard;
    }

    function getCurrentLearningSkill(student) {
        const mastery = student.skillMastery || {};
        let latestSkill = null;
        let latestDate = null;
        for (const [skillId, data] of Object.entries(mastery)) {
            if (data.status === 'learning' || data.status === 'practicing') {
                const practiced = data.lastPracticed ? new Date(data.lastPracticed) : null;
                if (!latestDate || (practiced && practiced > latestDate)) {
                    latestDate = practiced;
                    latestSkill = skillId;
                }
            }
        }
        if (latestSkill) {
            // Format skill ID: "adding-fractions" -> "Adding Fractions"
            return latestSkill.replace(/-/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
        }
        return null;
    }

    // Print class roster
    function printClassRoster(cls, students) {
        const printWindow = window.open('', '_blank');
        const rows = students.map(s => {
            const name = `${s.firstName || ''} ${s.lastName || ''}`.trim() || s.username;
            return `<tr><td>${name}</td><td>${s.username}</td><td>${s.gradeLevel || '-'}</td><td>Lv ${s.level || 1}</td></tr>`;
        }).join('');
        printWindow.document.write(`
            <html><head><title>${cls.className} Roster</title>
            <style>body{font-family:sans-serif;padding:20px}table{width:100%;border-collapse:collapse}th,td{padding:8px 12px;border:1px solid #ddd;text-align:left}th{background:#f0f0f0}</style>
            </head><body>
            <h2>${cls.className} - Class Roster</h2>
            <p>Code: ${cls.code} | Students: ${students.length} | Printed: ${new Date().toLocaleDateString()}</p>
            <table><thead><tr><th>Name</th><th>Username</th><th>Grade</th><th>Level</th></tr></thead><tbody>${rows}</tbody></table>
            </body></html>
        `);
        printWindow.document.close();
        printWindow.print();
    }

    // ============================================
    // DRAG-AND-DROP CLASS ASSIGNMENT
    // ============================================

    async function handleAssignStudent(classId, studentId) {
        try {
            const response = await csrfFetch(`/api/teacher/classes/${classId}/assign-student`, {
                method: 'PUT',
                body: JSON.stringify({ studentId })
            });
            if (!response.ok) {
                const data = await response.json();
                throw new Error(data.message || 'Failed to assign student');
            }
            showToast('Student moved to class', 'success');
            // Refresh classes data then re-render
            await fetchClassesForGrouping();
            applyFilters();
        } catch (err) {
            console.error('Error assigning student:', err);
            showToast(err.message || 'Failed to move student', 'error');
        }
    }

    async function handleUnassignStudent(studentId) {
        // Find which class this student is in
        let sourceClassId = null;
        for (const cls of classesData) {
            if (cls.studentIds && cls.studentIds.includes(studentId)) {
                sourceClassId = cls._id;
                break;
            }
        }
        if (!sourceClassId) {
            // Already unassigned
            return;
        }

        try {
            const response = await csrfFetch(`/api/teacher/classes/${sourceClassId}/unassign-student`, {
                method: 'PUT',
                body: JSON.stringify({ studentId })
            });
            if (!response.ok) {
                const data = await response.json();
                throw new Error(data.message || 'Failed to unassign student');
            }
            showToast('Student removed from class', 'success');
            await fetchClassesForGrouping();
            applyFilters();
        } catch (err) {
            console.error('Error unassigning student:', err);
            showToast(err.message || 'Failed to remove student from class', 'error');
        }
    }

    // ============================================
    // CREATE CLASS
    // ============================================

    function initializeCreateClass() {
        const createBtn = document.getElementById('create-class-btn');
        const modal = document.getElementById('create-class-modal');
        const closeBtn = document.getElementById('close-create-class-modal');
        const submitBtn = document.getElementById('submit-create-class');
        const nameInput = document.getElementById('new-class-name');

        if (!createBtn || !modal) return;

        const openModal = () => {
            modal.style.display = 'flex';
            nameInput.value = '';
            document.getElementById('new-class-grade').value = '';
            document.getElementById('new-class-course').value = '';
            const periodInput = document.getElementById('new-class-period');
            if (periodInput) periodInput.value = '';
            // School-year options come from the year module (js/teacher-school-year.js).
            if (window.TeacherSchoolYear) window.TeacherSchoolYear.fillYearSelect(document.getElementById('new-class-year'));
            nameInput.focus();
        };
        createBtn.addEventListener('click', openModal);
        // Every "New Class" entry point (Classes tab, empty states, the
        // new-year wizard) opens the same modal.
        window.openCreateClassModal = openModal;
        document.addEventListener('click', (e) => {
            if (e.target.closest('[data-open-create-class]')) { e.preventDefault(); openModal(); }
        });

        closeBtn.addEventListener('click', () => {
            modal.style.display = 'none';
        });

        modal.addEventListener('click', (e) => {
            if (e.target === modal) modal.style.display = 'none';
        });

        nameInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') submitBtn.click();
        });

        submitBtn.addEventListener('click', async () => {
            const className = nameInput.value.trim();
            if (!className) {
                showToast('Please enter a class name', 'error');
                nameInput.focus();
                return;
            }

            submitBtn.disabled = true;
            submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Creating...';

            try {
                const response = await csrfFetch('/api/teacher/classes', {
                    method: 'POST',
                    body: JSON.stringify({
                        className,
                        gradeLevel: document.getElementById('new-class-grade').value || undefined,
                        mathCourse: document.getElementById('new-class-course').value.trim() || undefined,
                        schoolYear: document.getElementById('new-class-year')?.value || undefined,
                        period: document.getElementById('new-class-period')?.value.trim() || undefined
                    })
                });

                if (!response.ok) {
                    const data = await response.json();
                    throw new Error(data.message || 'Failed to create class');
                }

                const data = await response.json();
                showToast(`Class "${data.class.className}" created! Code: ${data.class.code}`, 'success');
                modal.style.display = 'none';

                // Refresh classes and re-render
                await fetchClassesForGrouping();
                applyFilters();

                // Also refresh the Classes tab if it was loaded
                if (classesLoaded) fetchClasses();
                document.dispatchEvent(new CustomEvent('mm:class-created', { detail: data.class }));
            } catch (err) {
                console.error('Error creating class:', err);
                showToast(err.message || 'Failed to create class', 'error');
            } finally {
                submitBtn.disabled = false;
                submitBtn.innerHTML = '<i class="fas fa-plus"></i> Create Class';
            }
        });
    }

    // Status has ONE definition, shared by every surface (js/teacher-metrics.js).
    function getStudentStatus(student) {
        return TeacherMetrics.studentStatus(student);
    }


    function addEventListenersToButtons() {
        document.querySelectorAll('.view-as-student-btn').forEach(button => {
            button.addEventListener('click', handleViewAsStudent);
        });
        document.querySelectorAll('.view-iep-btn').forEach(button => {
            button.addEventListener('click', handleViewIep);
        });
        document.querySelectorAll('.view-history-btn').forEach(button => {
            button.addEventListener('click', handleViewHistory);
        });
        document.querySelectorAll('.reset-screener-btn').forEach(button => {
            button.addEventListener('click', handleResetScreener);
        });
        document.querySelectorAll('.student-name-link').forEach(link => {
            link.addEventListener('click', handleStudentNameClick);
        });
    }

    async function handleStudentNameClick(event) {
        event.preventDefault();
        const studentId = event.target.dataset.studentId;
        openStudentProfile(studentId);
    }

    // ── Live Workspace summary (spec §20) ──
    // Injected into the overview tab: the student's board at a glance —
    // problem in focus + status, independent-vs-supported solve counts (the
    // §12 assistance ladder), and recent notebook cards (reminders double as
    // the recent-misconception signal). Renders nothing for students who
    // haven't touched the board.
    const ASSISTANCE_LABELS = { 1: 'independent', 2: 'encouragement', 3: 'directions', 4: 'attention cue', 5: 'strategic question', 6: 'visual scaffold', 7: 'partial setup', 8: 'parallel example', 9: 'explicit instruction' };
    const CARD_ICONS = { aha: '\u2728', reminder: '\ud83d\udccc', idea: '\ud83d\udca1', strategy: '\ud83e\udded', reflection: '\ud83e\ude9e' };

    async function loadWorkspaceSummary(studentId) {
        const tab = document.getElementById('profile-overview-tab');
        if (!tab) return;
        let section = document.getElementById('detail-workspace-section');
        if (!section) {
            section = document.createElement('div');
            section.id = 'detail-workspace-section';
            section.className = 'detail-section';
            tab.appendChild(section);
        }
        section.innerHTML = '<h4 style="margin:14px 0 6px;">\ud83d\udcd0 Live Workspace</h4><p style="font-size:.85em;color:#95a5a6;">Loading\u2026</p>';

        try {
            const res = await fetch(`/api/teacher/students/${studentId}/workspace-summary`);
            if (!res.ok) throw new Error(`workspace summary ${res.status}`);
            const data = await res.json();
            renderWorkspaceSummary(section, data);
        } catch (err) {
            console.error('[TeacherDashboard] workspace summary failed:', err);
            section.innerHTML = '';
        }
    }

    function renderWorkspaceSummary(section, data) {
        const board = data.board || {};
        const cards = Array.isArray(data.learningCards) ? data.learningCards : [];
        const hasAnything = board.current || (board.completed && board.completed.length) || cards.length;
        if (!hasAnything) { section.innerHTML = ''; return; }

        const esc = (t) => { const d = document.createElement('div'); d.textContent = String(t == null ? '' : t); return d.innerHTML; };
        const assistText = (a) => a == null ? '' : (ASSISTANCE_LABELS[a] || `level ${a}`);

        let html = '<h4 style="margin:14px 0 6px;">\ud83d\udcd0 Live Workspace</h4>';

        if (board.current) {
            const status = board.current.solved ? '\u2705 solved' : `\u270f\ufe0f in progress \u00b7 ${board.current.stepCount} step${board.current.stepCount === 1 ? '' : 's'}`;
            const assist = board.current.assistance != null ? ` \u00b7 support: ${esc(assistText(board.current.assistance))}` : '';
            const src = board.current.fromWorksheet ? ' \u00b7 \ud83d\udcce from worksheet' : '';
            html += `<p style="margin:4px 0;font-size:.9em;"><strong>Now:</strong> <code>${esc(board.current.problemTex)}</code><br><span style="color:#7f8c8d;font-size:.9em;">${status}${assist}${src}</span></p>`;
        }

        const solves = (board.independentSolves || 0) + (board.supportedSolves || 0);
        if (solves > 0) {
            html += `<p style="margin:4px 0;font-size:.85em;color:#7f8c8d;">Finished this session: ${board.completed.length} \u00b7 <strong>${board.independentSolves}</strong> solved independently, <strong>${board.supportedSolves}</strong> with support</p>`;
        } else if (board.completed && board.completed.length) {
            html += `<p style="margin:4px 0;font-size:.85em;color:#7f8c8d;">Finished this session: ${board.completed.length}</p>`;
        }

        if (cards.length) {
            html += '<p style="margin:8px 0 2px;font-size:.85em;"><strong>Recent notebook cards</strong></p><ul style="margin:2px 0 0;padding-left:18px;font-size:.85em;">';
            cards.slice(0, 5).forEach((c) => {
                const icon = CARD_ICONS[c.type] || '\ud83d\udcd3';
                const seen = c.type === 'reminder' && c.seenCount >= 2 ? ` <span style="color:#e0a23c;">(\u00d7${c.seenCount})</span>` : '';
                const when = c.createdAt ? ` <span style="color:#95a5a6;">\u00b7 ${new Date(c.createdAt).toLocaleDateString()}</span>` : '';
                html += `<li>${icon} ${esc(c.title)}${seen}${when}</li>`;
            });
            html += '</ul>';
        }

        section.innerHTML = html;
    }

    async function openStudentProfile(studentId) {
        const student = currentStudentsData.find(s => s._id === studentId);
        if (!student) return;

        const fullName = `${student.firstName || ''} ${student.lastName || ''}`.trim() || student.username;
        const status = getStudentStatus(student);

        // Populate header
        document.getElementById('detail-student-name').textContent = fullName;
        document.getElementById('detail-username').textContent = student.username || '-';
        document.getElementById('detail-grade').textContent = student.gradeLevel || '-';
        document.getElementById('detail-course').textContent = student.mathCourse || '-';

        // Status badge in header
        const statusBadgeEl = document.getElementById('detail-status-badge');
        const badgeClass = status === 'active' ? 'badge-active' : status === 'struggling' ? 'badge-struggling' : 'badge-inactive';
        const badgeText = status === 'active' ? 'Active' : status === 'struggling' ? 'Needs Help' : 'Inactive';
        statusBadgeEl.innerHTML = `<span class="student-status-badge ${badgeClass}">${badgeText}</span>`;

        // Populate stats
        document.getElementById('detail-level').textContent = student.level || 1;
        document.getElementById('detail-xp').textContent = (student.xp || 0).toLocaleString();
        document.getElementById('detail-weekly-minutes').textContent = TeacherMetrics.weekMinutes(student, 0);
        document.getElementById('detail-total-minutes').textContent = student.totalActiveTutoringMinutes || 0;
        document.getElementById('detail-email').textContent = student.email || '-';
        const lastActive = TeacherMetrics.lastActiveAt(student);
        document.getElementById('detail-last-login').textContent = lastActive
            ? `Last active ${new Date(lastActive).toLocaleString()}`
            : 'Not active yet';

        // Reset to overview tab
        document.querySelectorAll('.profile-tab').forEach(t => t.classList.remove('active'));
        document.querySelectorAll('.profile-tab-content').forEach(t => t.classList.remove('active'));
        document.querySelector('[data-profile-tab="overview"]').classList.add('active');
        document.getElementById('profile-overview-tab').classList.add('active');

        // Show modal (push ?student=<id> into the URL so the view is
        // deep-linkable; cleared automatically on hideModal).
        showModal(studentDetailModal, { studentId: student._id });

        // Render sparkline (weekly activity trend)
        renderSparkline(student);

        // Live Workspace summary (spec §20): the student's board at a glance.
        loadWorkspaceSummary(studentId);

        // Load recent conversations (preview, 3 most recent)
        const conversationsDiv = document.getElementById('detail-conversations');
        conversationsDiv.innerHTML = '<p style="text-align: center; font-size: 0.85em; color: #95a5a6;"><i class="fas fa-spinner fa-spin"></i> Loading sessions...</p>';

        try {
            const response = await fetch(`/api/teacher/students/${studentId}/conversations`);
            if (!response.ok) throw new Error('Failed to load conversations');
            const conversations = await response.json();

            // Each conversation card is now a trigger for the transcript viewer
            // (public/js/teacher-transcripts.js). The data-* attributes are what
            // the viewer's delegated click handler looks for.
            const convCardHtml = (conv) => `
                    <div class="profile-conv-item"
                         data-student-id="${studentId}"
                         data-conversation-id="${conv._id}"
                         role="button"
                         tabindex="0"
                         title="View full transcript">
                        <div class="profile-conv-date">
                            <i class="fas fa-calendar"></i> ${new Date(conv.date || conv.startDate).toLocaleDateString()}
                            ${conv.activeMinutes ? ` &middot; <i class="fas fa-clock"></i> ${conv.activeMinutes} min` : ''}
                        </div>
                        <div class="profile-conv-summary">${conv.summary || 'No summary available'}</div>
                    </div>
                `;

            if (conversations.length === 0) {
                conversationsDiv.innerHTML = '<p style="color: #95a5a6; font-style: italic; font-size: 0.85em;">No sessions recorded yet.</p>';
            } else {
                conversationsDiv.innerHTML = conversations.slice(0, 3).map(convCardHtml).join('');
            }

            // Also populate the full sessions tab
            const fullHistoryDiv = document.getElementById('detail-full-history');
            if (conversations.length === 0) {
                fullHistoryDiv.innerHTML = '<p style="color: #95a5a6; font-style: italic; padding: 20px; text-align: center;">No session history found.</p>';
            } else {
                fullHistoryDiv.innerHTML = conversations.map(convCardHtml).join('');
            }
        } catch (error) {
            console.error('Error loading conversations:', error);
            conversationsDiv.innerHTML = '<p style="color: #e74c3c; font-size: 0.85em;">Error loading sessions.</p>';
        }

        // Load IEP data into the IEP tab
        loadProfileIep(studentId);

        // Setup action buttons
        const viewAsBtn = document.getElementById('detail-view-as-btn');
        const resetBtn = document.getElementById('detail-reset-btn');

        viewAsBtn.onclick = () => {
            handleViewAsStudent({ target: { closest: () => ({ dataset: { studentId: student._id, studentName: fullName } }) } });
        };

        resetBtn.onclick = () => {
            handleResetScreener({ target: { dataset: { studentId: student._id, studentName: fullName } } });
        };
    }

    function renderSparkline(student) {
        const barsDiv = document.getElementById('sparkline-bars');
        if (!barsDiv) return;

        // Real rolling weeks from the student's tutoring sessions
        // (activity.weeklyMinutes, utils/studentActivity.js). This chart used
        // to be random numbers around this week's figure.
        const labels = ['3 wks ago', '2 wks ago', 'Last wk', 'This wk'];
        const weeks = [3, 2, 1, 0].map((i, k) => ({ label: labels[k], value: TeacherMetrics.weekMinutes(student, i) }));

        const maxVal = Math.max(...weeks.map(w => w.value), 1);

        barsDiv.innerHTML = weeks.map((week, i) => {
            const height = Math.max(4, (week.value / maxVal) * 55);
            const isCurrent = i === weeks.length - 1;
            return `
                <div class="sparkline-bar ${isCurrent ? 'current' : 'past'}" style="height: ${height}px;">
                    <span class="sparkline-bar-value">${week.value}m</span>
                    <span class="sparkline-bar-label">${week.label}</span>
                </div>
            `;
        }).join('');
    }

    async function loadProfileIep(studentId) {
        const iepContent = document.getElementById('profile-iep-content');
        if (!iepContent) return;

        iepContent.innerHTML = '<p style="text-align: center; color: #95a5a6;"><i class="fas fa-spinner fa-spin"></i> Loading IEP...</p>';

        try {
            const response = await fetch(`/api/teacher/students/${studentId}/iep`);
            const iepPlan = response.ok ? await response.json() : {};

            const accommodations = iepPlan.accommodations || {};
            const goals = iepPlan.goals || [];

            // Render inline IEP view
            const accommodationLabels = {
                extendedTime: 'Extended Time',
                reducedDistraction: 'Reduced Distraction',
                calculatorAllowed: 'Calculator Allowed',
                audioReadAloud: 'Audio Read-Aloud',
                chunkedAssignments: 'Chunked Assignments',
                breaksAsNeeded: 'Breaks as Needed',
                digitalMultiplicationChart: 'Digital Multiplication Chart',
                largePrintHighContrast: 'Large Print / High Contrast',
                mathAnxietySupport: 'Math Anxiety Support'
            };
            const activeAccommodations = Object.entries(accommodations)
                .filter(([key, val]) => val === true && key !== 'custom')
                .map(([key]) => accommodationLabels[key] || key.replace(/([A-Z])/g, ' $1').trim());

            const customAccom = (accommodations.custom || []).filter(Boolean);

            let html = '<div class="profile-iep-section">';
            html += '<h5><i class="fas fa-check-circle" style="color:#27ae60;"></i> Accommodations</h5>';

            if (activeAccommodations.length > 0 || customAccom.length > 0) {
                html += '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px;">';
                activeAccommodations.forEach(a => {
                    html += `<span style="background:#e8f5e9;color:#2e7d32;padding:4px 10px;border-radius:16px;font-size:0.8em;">${a}</span>`;
                });
                customAccom.forEach(a => {
                    html += `<span style="background:#fff3e0;color:#f57c00;padding:4px 10px;border-radius:16px;font-size:0.8em;">${escapeHtml(a)}</span>`;
                });
                html += '</div>';
            } else {
                html += '<p style="color:#95a5a6;font-size:0.85em;font-style:italic;">No accommodations set.</p>';
            }

            if (iepPlan.readingLevel) {
                html += `<p style="font-size:0.85em;color:#5B6876;margin-bottom:8px;"><strong>Reading Level:</strong> ${iepPlan.readingLevel}</p>`;
            }
            if (iepPlan.preferredScaffolds && iepPlan.preferredScaffolds.length > 0) {
                html += `<p style="font-size:0.85em;color:#5B6876;margin-bottom:8px;"><strong>Preferred Scaffolds:</strong> ${iepPlan.preferredScaffolds.join(', ')}</p>`;
            }
            html += '</div>';

            // Goals with progress timeline
            if (goals.length > 0) {
                html += '<div class="profile-iep-section">';
                html += '<h5><i class="fas fa-bullseye" style="color:#27ae60;"></i> IEP Goals</h5>';
                goals.forEach((goal, gIdx) => {
                    const statusColor = goal.status === 'completed' ? '#27ae60' : goal.status === 'on-hold' ? '#f57c00' : '#1976d2';
                    const progress = goal.currentProgress || 0;
                    const targetDateStr = goal.targetDate ? new Date(goal.targetDate).toLocaleDateString() : null;

                    // Days remaining / overdue
                    let timelineNote = '';
                    if (goal.targetDate && goal.status === 'active') {
                        const daysLeft = Math.ceil((new Date(goal.targetDate) - new Date()) / (1000*60*60*24));
                        if (daysLeft < 0) timelineNote = `<span style="color:#e74c3c;font-weight:600;">${Math.abs(daysLeft)} days overdue</span>`;
                        else if (daysLeft <= 14) timelineNote = `<span style="color:#f57c00;font-weight:600;">${daysLeft} days left</span>`;
                        else timelineNote = `<span style="color:#7f8c8d;">${daysLeft} days left</span>`;
                    }

                    html += `
                        <div style="background:#f8f9fa;border-radius:8px;padding:12px;margin-bottom:10px;border-left:3px solid ${statusColor};">
                            <div style="font-size:0.85em;color:#2c3e50;margin-bottom:4px;font-weight:600;">${escapeHtml(goal.description || '')}</div>
                            <div style="display:flex;gap:12px;font-size:0.75em;color:#7f8c8d;flex-wrap:wrap;align-items:center;">
                                <span><strong>Progress:</strong> ${progress}%</span>
                                <span style="text-transform:capitalize;"><strong>Status:</strong> <span style="color:${statusColor};">${goal.status || 'active'}</span></span>
                                ${targetDateStr ? `<span><strong>Target:</strong> ${targetDateStr}</span>` : ''}
                                ${timelineNote}
                            </div>
                            <div style="margin-top:6px;height:6px;background:#e9ecef;border-radius:3px;overflow:hidden;">
                                <div style="height:100%;width:${Math.min(progress, 100)}%;background:${statusColor};border-radius:3px;transition:width 0.5s;"></div>
                            </div>
                            <div id="goal-timeline-${gIdx}" class="iep-goal-timeline" style="margin-top:8px;"></div>
                        </div>
                    `;
                });
                html += '</div>';
            }

            // Edit button
            html += `
                <div style="margin-top:12px;">
                    <button class="btn btn-primary" id="profile-edit-iep-btn" data-student-id="${studentId}">
                        <i class="fas fa-edit"></i> Edit Full IEP
                    </button>
                </div>
            `;

            iepContent.innerHTML = html;

            // Fetch and render goal progress timelines
            if (goals.length > 0) {
                try {
                    const historyRes = await fetch(`/api/teacher/students/${studentId}/iep/goal-history`);
                    if (historyRes.ok) {
                        const historyData = await historyRes.json();
                        renderGoalTimelines(historyData.goals);
                    }
                } catch (err) {
                    console.error('[IEP] Failed to load goal history:', err);
                }
            }

            // Wire up edit button
            const editBtn = document.getElementById('profile-edit-iep-btn');
            if (editBtn) {
                editBtn.addEventListener('click', () => {
                    const student = currentStudentsData.find(s => s._id === studentId);
                    const name = student ? `${student.firstName || ''} ${student.lastName || ''}`.trim() || student.username : '';
                    hideModal(studentDetailModal);
                    iepStudentNameSpan.textContent = name;
                    currentIepStudentIdInput.value = studentId;
                    showModal(iepEditorModal);
                    loadIepData(iepPlan);
                });
            }
        } catch (error) {
            console.error('Error loading IEP:', error);
            iepContent.innerHTML = '<p style="color:#e74c3c;">Error loading IEP data.</p>';
        }
    }

    function renderGoalTimelines(goalsWithHistory) {
        goalsWithHistory.forEach((goal, idx) => {
            const container = document.getElementById(`goal-timeline-${idx}`);
            if (!container) return;

            const timeline = goal.timeline || [];
            if (timeline.length === 0) {
                container.innerHTML = '<span style="font-size:0.72em;color:#bbb;font-style:italic;">No AI-tracked progress yet</span>';
                return;
            }

            // Build a mini sparkline of progress changes
            const points = timeline.map(t => ({
                date: new Date(t.date),
                progress: t.to,
                change: t.change
            }));

            // Add origin point at 0% if first entry isn't 0
            if (points.length > 0 && points[0].progress > points[0].change) {
                points.unshift({
                    date: new Date(points[0].date.getTime() - 86400000),
                    progress: points[0].progress - points[0].change,
                    change: 0
                });
            }

            const maxProgress = Math.max(...points.map(p => p.progress), 10);
            const width = 220;
            const height = 40;

            // SVG sparkline
            const xStep = points.length > 1 ? width / (points.length - 1) : width;
            const svgPoints = points.map((p, i) => {
                const x = points.length > 1 ? i * xStep : width / 2;
                const y = height - (p.progress / maxProgress) * (height - 4);
                return `${x},${y}`;
            }).join(' ');

            const lastPoint = points[points.length - 1];
            const firstDate = points[0].date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
            const lastDate = lastPoint.date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
            const totalUpdates = timeline.length;

            container.innerHTML = `
                <div style="display:flex;align-items:center;gap:10px;">
                    <svg width="${width}" height="${height}" style="flex-shrink:0;">
                        <polyline points="${svgPoints}" fill="none" stroke="#27ae60" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
                        ${points.map((p, i) => {
                            const x = points.length > 1 ? i * xStep : width / 2;
                            const y = height - (p.progress / maxProgress) * (height - 4);
                            return `<circle cx="${x}" cy="${y}" r="2.5" fill="#27ae60" />`;
                        }).join('')}
                    </svg>
                    <div style="font-size:0.7em;color:#7f8c8d;line-height:1.4;">
                        <div>${totalUpdates} update${totalUpdates !== 1 ? 's' : ''}</div>
                        <div>${firstDate} – ${lastDate}</div>
                    </div>
                </div>
            `;
        });
    }

    async function handleViewAsStudent(event) {
        const studentId = event.target.closest('button').dataset.studentId;
        const studentName = event.target.closest('button').dataset.studentName;

        const ok = await window.showConfirmDialog({
            title: `View the app as ${studentName}?`,
            message: 'You\'ll see exactly what this student sees. Nothing can be changed in view mode, and it ends after 20 minutes.',
            confirmText: 'View as student',
            type: 'info'
        });
        if (!ok) return;

        try {
            await window.ImpersonationBanner.start(studentId, { readOnly: true });
            // Redirect happens automatically in the start function
        } catch (error) {
            console.error('Failed to start student view:', error);
            alert(error.message || 'Failed to start student view. Please try again.');
        }
    }

    async function handleViewIep(event) {
        const studentId = event.target.dataset.studentId;
        iepStudentNameSpan.textContent = event.target.dataset.studentName;
        currentIepStudentIdInput.value = studentId;
        showModal(iepEditorModal);
        try {
            const iepResponse = await fetch(`/api/teacher/students/${studentId}/iep`);
            if (!iepResponse.ok) throw new Error(await iepResponse.text());
            const iepPlan = await iepResponse.json();
            loadIepData(iepPlan);
        } catch (error) {
            console.error("Error loading IEP data:", error);
            showToast("Failed to load IEP data.", 'error');
        }
    }

    async function handleViewHistory(event) {
        const studentId = event.target.dataset.studentId;
        historyStudentNameSpan.textContent = event.target.dataset.studentName;
        showModal(conversationHistoryModal);
        conversationsListDiv.innerHTML = 'Loading conversation summaries...';
        try {
            // This API call now correctly fetches from the Conversation collection via the backend route
            const response = await fetch(`/api/teacher/students/${studentId}/conversations`);
            if (!response.ok) throw new Error(await response.text());
            const conversations = await response.json();

            if (conversations.length === 0) {
                conversationsListDiv.innerHTML = "<p>No conversation history found for this student.</p>";
                return;
            }
            // Each card opens the transcript viewer via teacher-transcripts.js.
            conversationsListDiv.innerHTML = conversations.map(convo => `
                <div class="conversation-card profile-conv-item"
                     data-student-id="${studentId}"
                     data-conversation-id="${convo._id}"
                     role="button"
                     tabindex="0"
                     title="View full transcript">
                    <h4>Session on <span class="session-date">${new Date(convo.date || convo.startDate).toLocaleDateString()}</span></h4>
                    <p>${escapeHtml(TeacherMetrics.plainMath(convo.summary || 'No summary available.'))}</p>
                </div>
            `).join('');
        } catch (error) {
            console.error("Error loading conversation history:", error);
            conversationsListDiv.innerHTML = "<p>Error loading conversation history.</p>";
        }
    }

    async function handleResetScreener(event) {
        const studentId = event.target.dataset.studentId || event.target.closest('button')?.dataset.studentId;
        const studentName = event.target.dataset.studentName || event.target.closest('button')?.dataset.studentName;

        // Use themed confirm dialog
        const reason = await showConfirmDialog({
            title: `Reset Assessment for ${studentName}?`,
            message: 'This will allow the student to retake the placement screener. Enter an optional reason below.',
            confirmText: 'Reset Assessment',
            type: 'warning',
            showInput: true,
            inputPlaceholder: 'e.g., summer break, skill regression'
        });

        // User cancelled
        if (reason === null) return;

        try {
            const response = await csrfFetch(`/api/teacher/students/${studentId}/reset-assessment`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ reason: reason || 'Teacher requested reset' })
            });

            if (!response.ok) {
                const error = await response.json();
                throw new Error(error.message || 'Failed to reset assessment');
            }

            const result = await response.json();
            showToast(`${result.message} — student can now retake the screener.`, 'success');

            // Refresh student list to show updated status
            await fetchAssignedStudents();

        } catch (error) {
            console.error('Error resetting assessment:', error);
            alert(`❌ Failed to reset assessment: ${error.message}`);
        }
    }

    // ============================================
    // CLASS OVERVIEW STATS
    // ============================================

    function updateClassOverview(students) {
        const m = TeacherMetrics.classMetrics(students);
        const setText = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };

        setText('stat-total-students', m.total);
        // "Active Today" means today (local midnight), from real activity.
        setText('stat-active-now', m.activeToday);
        // "Need Attention" counts what it says: active students with recent
        // evidence of struggle. Inactive students are their own list.
        setText('stat-needs-attention', m.needHelp);
        setText('stat-avg-progress', m.avgLevel != null ? m.avgLevel.toFixed(1) : '--');
        // Average over students who actually worked this week — dividing by
        // a roster full of last year's accounts made every class look idle.
        setText('stat-weekly-minutes', m.activeByWeek[0] > 0 ? Math.round(m.minutesByWeek[0] / m.activeByWeek[0]) : 0);
        setText('overview-updated', 'Updated just now');

        const attentionCard = document.getElementById('attention-card');
        if (attentionCard) attentionCard.onclick = () => {
            studentFilterSelect.value = 'struggling';
            applyFilters();
            showToast('Showing students who need help', 'info');
        };

        updateAvgMastery(students, m);
    }

    // ============================================
    // SKILL MASTERY OVERVIEW
    // ============================================

    function updateMasteryOverview(students) {
        const m = TeacherMetrics.classMetrics(students);
        const totalMastered = m.skills.mastered;
        // "Learning" covers every in-flight state, not just status==='learning'
        // (practicing / re-fragile / needs-review were silently dropped).
        const totalLearning = m.skills.inProgress + m.skills.slipping;
        let totalReady = 0;
        students.forEach(student => {
            Object.values(student.skillMastery || {}).forEach(skill => { if (skill && skill.status === 'ready') totalReady++; });
        });
        const studentsWithSkills = m.skills.studentsWithData;
        const totalSkills = totalMastered + totalLearning + totalReady;

        const masteredEl = document.getElementById('mastery-count-mastered');
        const learningEl = document.getElementById('mastery-count-learning');
        const readyEl = document.getElementById('mastery-count-ready');
        const totalEl = document.getElementById('mastery-total-skills');
        const updatedEl = document.getElementById('mastery-overview-updated');

        if (masteredEl) masteredEl.textContent = totalMastered;
        if (learningEl) learningEl.textContent = totalLearning;
        if (readyEl) readyEl.textContent = totalReady;
        if (totalEl) totalEl.textContent = totalSkills || '--';
        if (updatedEl) updatedEl.textContent = studentsWithSkills > 0
            ? `${studentsWithSkills} student${studentsWithSkills !== 1 ? 's' : ''} with data`
            : '';

        const maxVal = Math.max(totalSkills, 1);
        updateMasteryRing('mastery-ring-mastered', totalMastered, maxVal);
        updateMasteryRing('mastery-ring-learning', totalLearning, maxVal);
        updateMasteryRing('mastery-ring-ready', totalReady, maxVal);
    }

    function updateMasteryRing(ringId, value, max) {
        const ring = document.getElementById(ringId);
        if (!ring) return;
        const pct = max > 0 ? (value / max) * 100 : 0;
        ring.setAttribute('stroke-dasharray', `${pct} ${100 - pct}`);
    }

    function updateAvgMastery(students, metrics) {
        const el = document.getElementById('stat-avg-accuracy');
        if (!el) return;
        // Normalized 0-100 (legacy rows are 0-1) — this tile read 287%.
        const m = metrics || TeacherMetrics.classMetrics(students);
        el.textContent = m.avgMastery != null ? `${m.avgMastery}%` : '--';
    }

    // ============================================
    // INSIGHTS CARDS
    // ============================================

    function updateInsightsCards(students) {
        // Struggling students (low engagement)
        const strugglingList = document.getElementById('struggling-list');
        const allStruggling = students.filter(s => getStudentStatus(s) === 'struggling');
        const strugglingStudents = allStruggling.slice(0, 5);

        if (strugglingStudents.length > 0) {
            let html = strugglingStudents.map(s => {
                const name = `${s.firstName || ''} ${s.lastName || ''}`.trim() || s.username;
                const skill = TeacherMetrics.strugglingSkills(s)[0];
                const title = skill ? ` title="${escapeHtml(skill.name || skill.skillId)}"` : '';
                return `<span class="insight-chip" data-student-id="${s._id}"${title}>${escapeHtml(name)}</span>`;
            }).join('');
            if (allStruggling.length > 5) {
                html += `<span class="insight-chip" style="background:#fff3e0;border-color:#f57c00;color:#f57c00;font-weight:600;">+${allStruggling.length - 5} more</span>`;
            }
            strugglingList.innerHTML = html;
        } else {
            strugglingList.innerHTML = '<span class="insight-empty">No one is stuck right now</span>';
        }

        // Show/hide "view all" link
        const viewAllStruggling = document.getElementById('view-all-struggling');
        if (viewAllStruggling) {
            viewAllStruggling.style.display = allStruggling.length > 5 ? '' : 'none';
            viewAllStruggling.onclick = (e) => {
                e.preventDefault();
                studentFilterSelect.value = 'struggling';
                applyFilters();
            };
        }

        // Top performers: real recent progress (skills mastered in the last 30
        // days), among students active this week. Level is lifetime XP — it
        // ranked a test account and a "needs help" student at the top.
        const excellingList = document.getElementById('excelling-list');
        const excellingStudents = students
            .filter(s => TeacherMetrics.studentStatus(s) !== 'inactive')
            .map(s => ({ s, n: (s.skillSummary && s.skillSummary.recentlyMastered || []).length }))
            .filter(x => x.n > 0)
            .sort((a, b) => b.n - a.n || TeacherMetrics.weekMinutes(b.s, 0) - TeacherMetrics.weekMinutes(a.s, 0))
            .slice(0, 5);

        if (excellingStudents.length > 0) {
            excellingList.innerHTML = excellingStudents.map(({ s, n }) => {
                const name = `${s.firstName || ''} ${s.lastName || ''}`.trim() || s.username;
                return `<span class="insight-chip" data-student-id="${s._id}">${escapeHtml(name)} (+${n} skill${n !== 1 ? 's' : ''})</span>`;
            }).join('');
        } else {
            excellingList.innerHTML = '<span class="insight-empty">No new skills mastered this month yet</span>';
        }

        // Inactive students
        const inactiveList = document.getElementById('inactive-list');
        const allInactive = students.filter(s => getStudentStatus(s) === 'inactive');
        const inactiveStudents = allInactive.slice(0, 5);

        if (inactiveStudents.length > 0) {
            let html = inactiveStudents.map(s => {
                const name = `${s.firstName || ''} ${s.lastName || ''}`.trim() || s.username;
                return `<span class="insight-chip" data-student-id="${s._id}">${escapeHtml(name)}</span>`;
            }).join('');
            if (allInactive.length > 5) {
                html += `<span class="insight-chip" style="background:#f5f5f5;color:#666;font-weight:600;">+${allInactive.length - 5} more</span>`;
            }
            inactiveList.innerHTML = html;
        } else {
            inactiveList.innerHTML = '<span class="insight-empty">All students active!</span>';
        }

        const viewAllInactive = document.getElementById('view-all-inactive');
        if (viewAllInactive) {
            viewAllInactive.style.display = allInactive.length > 5 ? '' : 'none';
            viewAllInactive.onclick = (e) => {
                e.preventDefault();
                studentFilterSelect.value = 'inactive';
                applyFilters();
            };
        }

        // Add click handlers to chips
        document.querySelectorAll('.insight-chip').forEach(chip => {
            chip.addEventListener('click', () => {
                const studentId = chip.dataset.studentId;
                if (studentId) {
                    openStudentProfile(studentId);
                }
            });
        });
    }

    // ============================================
    // SEARCH AND FILTER
    // ============================================

    function initializeSearchAndFilter() {
        if (studentSearchInput) {
            studentSearchInput.addEventListener('input', debounce(applyFilters, 300));
        }

        if (studentFilterSelect) {
            studentFilterSelect.addEventListener('change', applyFilters);
        }

        const studentSortSelect = document.getElementById('student-sort');
        if (studentSortSelect) {
            studentSortSelect.addEventListener('change', applyFilters);
        }
    }

    function applyFilters() {
        const searchQuery = studentSearchInput ? studentSearchInput.value : '';
        const filterType = studentFilterSelect ? studentFilterSelect.value : 'all';
        renderStudentList(currentStudentsData, filterType, searchQuery);
    }

    // Debounce helper
    function debounce(func, wait) {
        let timeout;
        return function executedFunction(...args) {
            const later = () => {
                clearTimeout(timeout);
                func(...args);
            };
            clearTimeout(timeout);
            timeout = setTimeout(later, wait);
        };
    }

    // ============================================
    // QUICK ACTIONS
    // ============================================

    function initializeQuickActions() {
        // Export Data
        const exportBtn = document.getElementById('qa-export-progress');
        if (exportBtn) {
            exportBtn.addEventListener('click', exportStudentData);
        }

        // Refresh
        const refreshBtn = document.getElementById('qa-refresh');
        if (refreshBtn) {
            refreshBtn.addEventListener('click', async () => {
                refreshBtn.querySelector('i').classList.add('fa-spin');
                await fetchAssignedStudents();
                refreshBtn.querySelector('i').classList.remove('fa-spin');
                showToast('Data refreshed!', 'success');
            });
        }

        // Manage Classes quick action
        const manageClassesBtn = document.getElementById('qa-manage-classes');
        if (manageClassesBtn) {
            manageClassesBtn.addEventListener('click', () => {
                const classesTabBtn = document.querySelector('[data-tab="classes"]');
                if (classesTabBtn) classesTabBtn.click();
            });
        }

        // Insights quick action
        const insightsBtn = document.getElementById('qa-insights');
        if (insightsBtn) {
            insightsBtn.addEventListener('click', () => {
                const insightsTabBtn = document.querySelector('[data-tab="insights"]');
                if (insightsTabBtn) insightsTabBtn.click();
            });
        }
    }

    function exportStudentData() {
        if (currentStudentsData.length === 0) {
            showToast('No student data to export', 'warning');
            return;
        }

        // Create CSV content
        const headers = ['Name', 'Username', 'Grade', 'Level', 'XP', 'Minutes (last 7 days)', 'Total Minutes', 'Last Active', 'Status'];
        const statusLabel = { active: 'Active', struggling: 'Needs help', inactive: 'Inactive' };
        const rows = currentStudentsData.map(s => {
            const name = `${s.firstName || ''} ${s.lastName || ''}`.trim() || s.username;
            const last = TeacherMetrics.lastActiveAt(s);
            return [
                name,
                s.username,
                s.gradeLevel || 'N/A',
                s.level || 1,
                s.xp || 0,
                TeacherMetrics.weekMinutes(s, 0),
                s.totalActiveTutoringMinutes || 0,
                last ? new Date(last).toLocaleDateString() : 'Never',
                statusLabel[getStudentStatus(s)] || getStudentStatus(s)
            ].map(csvCell).join(',');
        });

        const csv = [headers.join(','), ...rows].join('\n');

        // Download
        const blob = new Blob([csv], { type: 'text/csv' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `student-progress-${new Date().toISOString().split('T')[0]}.csv`;
        a.click();
        URL.revokeObjectURL(url);

        showToast('Export downloaded!', 'success');
    }

    // ============================================
    // KEYBOARD SHORTCUTS
    // ============================================

    function initializeKeyboardShortcuts() {
        document.addEventListener('keydown', (e) => {
            // Don't trigger shortcuts when typing in inputs
            if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') {
                // Allow Escape to close modals even in inputs
                if (e.key === 'Escape') {
                    closeAllModals();
                }
                return;
            }

            switch (e.key.toLowerCase()) {
                case 's':
                    e.preventDefault();
                    document.querySelector('[data-tab="students"]')?.click();
                    break;
                case 'c':
                    e.preventDefault();
                    document.querySelector('[data-tab="classes"]')?.click();
                    break;
                case 'r':
                    e.preventDefault();
                    document.querySelector('[data-tab="resources"]')?.click();
                    break;
                case 'i':
                    e.preventDefault();
                    document.querySelector('[data-tab="insights"]')?.click();
                    break;
                case '/':
                    e.preventDefault();
                    studentSearchInput?.focus();
                    break;
                case '?':
                    e.preventDefault();
                    const shortcutsPanel = document.getElementById('shortcuts-panel');
                    if (shortcutsPanel) {
                        shortcutsPanel.style.display = shortcutsPanel.style.display === 'none' ? 'block' : 'none';
                    }
                    break;
                case 'escape':
                    closeAllModals();
                    break;
            }
        });
    }

    function closeAllModals() {
        document.querySelectorAll('.modal-overlay.is-visible').forEach(modal => {
            modal.classList.remove('is-visible');
        });
    }

    // ============================================
    // TOAST NOTIFICATIONS
    // ============================================

    function showToast(message, type = 'info') {
        // Create container if needed
        let container = document.querySelector('.toast-container');
        if (!container) {
            container = document.createElement('div');
            container.className = 'toast-container';
            document.body.appendChild(container);
        }

        // Create toast
        const toast = document.createElement('div');
        toast.className = `toast ${type}`;
        const icon = type === 'success' ? 'check-circle' : type === 'warning' ? 'exclamation-triangle' : type === 'error' ? 'times-circle' : 'info-circle';
        toast.innerHTML = `<i class="fas fa-${icon}"></i> ${message}`;

        container.appendChild(toast);

        // Auto remove
        setTimeout(() => {
            toast.style.animation = 'slideIn 0.3s ease reverse';
            setTimeout(() => toast.remove(), 300);
        }, 3000);
    }

    // The year module and the Today view drive these. Each action reuses the
    // existing handler, so there is still exactly one code path per action.
    const asEvent = (studentId, studentName) => {
        const dataset = { studentId, studentName };
        return { target: { dataset, closest: () => ({ dataset }) } };
    };
    window.TeacherDashboard = Object.assign(window.TeacherDashboard || {}, {
        reloadRoster: () => fetchAssignedStudents(false),
        students: () => currentStudentsData,
        classes: () => classesData,
        rerender: () => applyFilters(),
        openProfile: (id) => openStudentProfile(id),
        openHistory: (id, name) => handleViewHistory(asEvent(id, name)),
        openIep: (id, name) => handleViewIep(asEvent(id, name)),
        viewAsStudent: (id, name) => handleViewAsStudent(asEvent(id, name)),
        resetScreener: (id, name) => handleResetScreener(asEvent(id, name)),
        draftMessage: (id, name, kind) => draftMessage(id, name, kind),
        toast: (msg, type) => showToast(msg, type),
        openTab: (tab) => document.querySelector(`.tab-btn[data-tab="${tab}"]`)?.click()
    });

    // One repaint path for every stat surface. Each painter is isolated so one
    // failure can't leave the rest of the page on placeholders.
    function refreshDashboardStats(students) {
        document.dispatchEvent(new CustomEvent('mm:roster-updated', { detail: { students } }));
        [updateClassOverview, updateInsightsCards, updateRightSidebar, updateWeeklyComparison,
            renderSmartAlerts, updateMasteryOverview, checkForStrugglingAlerts].forEach(paint => {
            try { paint(students); } catch (err) { console.error('[Dashboard] stat painter failed:', paint.name, err); }
        });
    }

    // ============================================
    // REAL-TIME POLLING (3x Better UX)
    // ============================================

    var pollingInterval = null;
    var previousStrugglingCount = 0;

    function startRealtimePolling() {
        // Poll every 30 seconds for updates
        pollingInterval = setInterval(async () => {
            try {
                // Roster mode: every stat now reads skillSummary, so the 30s
                // poll no longer re-downloads every student's full skill map.
                const scope = (window.TeacherSchoolYear && window.TeacherSchoolYear.scope()) || 'current';
                const response = await fetch(`/api/teacher/students?fields=roster&scope=${scope}`);
                if (response.ok) {
                    const students = await response.json();
                    // Keep full skillMastery from the background load for the
                    // features that still need it (current-skill chips, IEP).
                    const fullById = new Map(currentStudentsData.map(st => [String(st._id), st]));
                    students.forEach(st => {
                        const prev = fullById.get(String(st._id));
                        if (prev && prev.skillMastery && !st.skillMastery) st.skillMastery = prev.skillMastery;
                    });
                    currentStudentsData = students;

                    // Silent update - don't replace list if user is searching/filtering
                    const searchQuery = studentSearchInput ? studentSearchInput.value : '';
                    const filterType = studentFilterSelect ? studentFilterSelect.value : 'all';

                    // Update stats without disrupting user
                    refreshDashboardStats(students);

                    // Only re-render list if no active search
                    if (!searchQuery) {
                        renderStudentList(students, filterType, searchQuery);
                    }

                    // Update timestamp
                    const timestampEl = document.getElementById('overview-updated');
                    if (timestampEl) {
                        timestampEl.textContent = 'Updated just now';
                    }
                }
            } catch (error) {
                console.log('[Polling] Fetch failed, will retry:', error.message);
            }
        }, 30000); // 30 seconds
    }

    function stopRealtimePolling() {
        if (pollingInterval) {
            clearInterval(pollingInterval);
            pollingInterval = null;
        }
    }

    // Start polling when page loads
    startRealtimePolling();

    // Stop polling when user leaves page
    window.addEventListener('beforeunload', stopRealtimePolling);

    // Pause polling when tab is hidden, resume when visible
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            stopRealtimePolling();
        } else {
            startRealtimePolling();
            fetchAssignedStudents(); // Immediate refresh when returning
        }
    });

    // ============================================
    // STRUGGLING STUDENT ALERTS
    // ============================================

    function checkForStrugglingAlerts(students) {
        const currentStruggling = students.filter(s => getStudentStatus(s) === 'struggling');
        const currentCount = currentStruggling.length;

        // If there are new struggling students, show alert
        if (currentCount > previousStrugglingCount && previousStrugglingCount > 0) {
            const newCount = currentCount - previousStrugglingCount;
            showStrugglingAlert(newCount, currentStruggling);
        }

        previousStrugglingCount = currentCount;
    }

    function showStrugglingAlert(newCount, strugglingStudents) {
        // Create alert banner if it doesn't exist
        let alertBanner = document.getElementById('struggling-alert-banner');
        if (!alertBanner) {
            alertBanner = document.createElement('div');
            alertBanner.id = 'struggling-alert-banner';
            alertBanner.className = 'struggling-alert-banner';
            document.body.insertBefore(alertBanner, document.body.firstChild);
        }

        const names = strugglingStudents.slice(0, 3).map(s =>
            `${s.firstName || ''} ${s.lastName || ''}`.trim() || s.username
        );
        const nameText = names.join(', ') + (strugglingStudents.length > 3 ? ` and ${strugglingStudents.length - 3} more` : '');

        alertBanner.innerHTML = `
            <div class="alert-content">
                <i class="fas fa-exclamation-triangle"></i>
                <span><strong>${newCount} student${newCount > 1 ? 's' : ''} need${newCount === 1 ? 's' : ''} help!</strong> ${nameText}</span>
                <button class="alert-action-btn" onclick="document.getElementById('student-filter').value='struggling'; document.getElementById('student-filter').dispatchEvent(new Event('change'));">View</button>
                <button class="alert-dismiss-btn" onclick="this.parentElement.parentElement.style.display='none';">&times;</button>
            </div>
        `;
        alertBanner.style.display = 'flex';

        // Play notification sound if available
        try {
            const audio = new Audio('/sounds/notification.mp3');
            audio.volume = 0.3;
            audio.play().catch(() => {}); // Ignore if blocked
        } catch (e) {}

        // Auto-hide after 10 seconds
        setTimeout(() => {
            if (alertBanner) alertBanner.style.display = 'none';
        }, 10000);
    }

    // ============================================
    // BULK SELECTION
    // ============================================

    var selectedStudents = new Set();

    function toggleStudentSelection(studentId, cardElement) {
        if (selectedStudents.has(studentId)) {
            selectedStudents.delete(studentId);
            cardElement.classList.remove('selected');
        } else {
            selectedStudents.add(studentId);
            cardElement.classList.add('selected');
        }
        updateBulkActionsBar();
    }

    function updateBulkActionsBar() {
        let bulkBar = document.getElementById('bulk-actions-bar');
        if (!bulkBar) {
            bulkBar = document.createElement('div');
            bulkBar.id = 'bulk-actions-bar';
            bulkBar.className = 'bulk-actions-bar';
            document.body.appendChild(bulkBar);
        }

        if (selectedStudents.size > 0) {
            bulkBar.innerHTML = `
                <div class="bulk-content">
                    <span class="bulk-count">${selectedStudents.size} student${selectedStudents.size > 1 ? 's' : ''} selected</span>
                    <button class="bulk-btn" onclick="bulkExportSelected()"><i class="fas fa-download"></i> Export</button>
                    <button class="bulk-btn" onclick="bulkResetAssessments()"><i class="fas fa-redo"></i> Reset Assessments</button>
                    <button class="bulk-btn bulk-clear" onclick="clearSelection()"><i class="fas fa-times"></i> Clear</button>
                </div>
            `;
            bulkBar.style.display = 'flex';
        } else {
            bulkBar.style.display = 'none';
        }
    }

    window.clearSelection = function() {
        selectedStudents.clear();
        document.querySelectorAll('.student-card.selected').forEach(card => {
            card.classList.remove('selected');
        });
        updateBulkActionsBar();
    };

    window.bulkExportSelected = function() {
        const selected = currentStudentsData.filter(s => selectedStudents.has(s._id));
        if (selected.length === 0) return;

        const headers = ['Name', 'Username', 'Grade', 'Level', 'XP', 'Minutes (last 7 days)', 'Status'];
        const rows = selected.map(s => {
            const name = `${s.firstName || ''} ${s.lastName || ''}`.trim() || s.username;
            const status = getStudentStatus(s);
            return [name, s.username, s.gradeLevel || 'N/A', s.level || 1, s.xp || 0, TeacherMetrics.weekMinutes(s, 0), status].map(csvCell).join(',');
        });

        const csv = [headers.join(','), ...rows].join('\n');
        const blob = new Blob([csv], { type: 'text/csv' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `selected-students-${new Date().toISOString().slice(0, 10)}.csv`;
        a.click();
        URL.revokeObjectURL(url);

        showToast(`Exported ${selected.length} students`, 'success');
        clearSelection();
    };

    window.bulkResetAssessments = async function() {
        const count = selectedStudents.size;
        const confirmed = await showConfirmDialog({
            title: `Reset ${count} Assessments?`,
            message: `This will reset placement assessments for ${count} selected student${count > 1 ? 's' : ''}. They will be able to retake the screener.`,
            confirmText: `Reset ${count} Assessment${count > 1 ? 's' : ''}`,
            type: 'warning'
        });
        if (!confirmed) return;

        let successCount = 0;
        for (const studentId of selectedStudents) {
            try {
                const response = await csrfFetch(`/api/teacher/students/${studentId}/reset-assessment`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ reason: 'Bulk reset by teacher' })
                });
                if (response.ok) successCount++;
            } catch (error) {
                console.error(`Failed to reset ${studentId}:`, error);
            }
        }

        showToast(`Reset ${successCount}/${count} assessments`, successCount === count ? 'success' : 'warning');
        clearSelection();
        fetchAssignedStudents();
    };

    // Add click handler for bulk selection (Ctrl/Cmd + click)
    document.addEventListener('click', (e) => {
        const card = e.target.closest('.student-card');
        if (card && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            const studentId = card.dataset.studentId;
            if (studentId) {
                toggleStudentSelection(studentId, card);
            }
        }
    });

    // ============================================
    // VIEW TOGGLE (Grouped vs Flat)
    // ============================================

    function initializeViewToggle() {
        const toggleBtns = document.querySelectorAll('.view-toggle-btn');
        toggleBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                toggleBtns.forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                currentViewMode = btn.dataset.view;
                applyFilters();
            });
        });
    }

    // ============================================
    // PROFILE MODAL TABS
    // ============================================

    function initializeProfileTabs() {
        document.querySelectorAll('.profile-tab').forEach(tab => {
            tab.addEventListener('click', () => {
                document.querySelectorAll('.profile-tab').forEach(t => t.classList.remove('active'));
                document.querySelectorAll('.profile-tab-content').forEach(c => c.classList.remove('active'));
                tab.classList.add('active');
                const target = tab.dataset.profileTab;
                const panel = document.getElementById(`profile-${target}-tab`);
                if (panel) panel.classList.add('active');
            });
        });
    }

    // ============================================
    // WEEKLY COMPARISON
    // ============================================

    function updateWeeklyComparison(students) {
        // Real rolling weeks (activity.weeklyMinutes). "Last week" used to be
        // random numbers around this week. Where there is no honest history
        // (need-help, avg level), the tile shows the value with no trend.
        const m = TeacherMetrics.classMetrics(students);
        setComparisonCard('cmp-minutes', m.minutesByWeek[0], m.minutesByWeek[1], 'cmp-minutes-trend');
        setComparisonCard('cmp-active', m.activeByWeek[0], m.activeByWeek[1], 'cmp-active-trend');
        setComparisonCard('cmp-attention', m.needHelp, null, 'cmp-attention-trend', true);
        setComparisonCard('cmp-avg-level', m.avgLevel != null ? m.avgLevel.toFixed(1) : '--', null, 'cmp-level-trend');

        const periodEl = document.getElementById('comparison-period');
        if (periodEl) periodEl.textContent = 'Last 7 days vs the 7 before';
    }

    function setComparisonCard(valueId, current, previous, trendId, invertColors = false) {
        const valueEl = document.getElementById(valueId);
        const trendEl = document.getElementById(trendId);
        if (!valueEl || !trendEl) return;

        valueEl.textContent = typeof current === 'string' ? current : current.toLocaleString();

        if (previous === null || previous === undefined) {
            trendEl.style.display = 'none';
            return;
        }
        trendEl.style.display = '';

        const numCurrent = parseFloat(current);
        const numPrevious = parseFloat(previous);
        const diff = numCurrent - numPrevious;
        const pct = numPrevious > 0 ? Math.round((diff / numPrevious) * 100) : (numCurrent > 0 ? 100 : 0);

        const arrow = trendEl.querySelector('.trend-arrow');
        const pctEl = trendEl.querySelector('.trend-pct');
        const prevEl = trendEl.querySelector('.trend-prev');

        if (Math.abs(pct) < 1) {
            trendEl.className = trendEl.className.replace(/trend-up|trend-down|trend-flat/g, '') + ' trend-flat';
            if (arrow) arrow.textContent = '~';
            if (pctEl) pctEl.textContent = 'same';
        } else if (diff > 0) {
            trendEl.className = trendEl.className.replace(/trend-up|trend-down|trend-flat/g, '') + ' trend-up';
            if (arrow) arrow.textContent = '\u2191';
            if (pctEl) pctEl.textContent = `+${pct}%`;
        } else {
            trendEl.className = trendEl.className.replace(/trend-up|trend-down|trend-flat/g, '') + ' trend-down';
            if (arrow) arrow.textContent = '\u2193';
            if (pctEl) pctEl.textContent = `${pct}%`;
        }

        // Show previous week value for context
        if (prevEl) {
            const prevDisplay = typeof previous === 'string' ? previous : Math.round(numPrevious).toLocaleString();
            prevEl.textContent = `vs ${prevDisplay}`;
        }
    }

    // ============================================
    // SMART ALERTS SIDEBAR
    // ============================================

    function initializeSmartAlerts() {
        // Toggle between smart alerts and raw feed
        const viewAllBtn = document.getElementById('view-all-activity-btn');
        const backBtn = document.getElementById('back-to-alerts-btn');
        const alertsPanel = document.getElementById('smart-alerts-panel');
        const feedPanel = document.getElementById('live-feed-panel');

        if (viewAllBtn) {
            viewAllBtn.addEventListener('click', () => {
                if (alertsPanel) alertsPanel.style.display = 'none';
                if (feedPanel) feedPanel.style.display = '';
            });
        }
        if (backBtn) {
            backBtn.addEventListener('click', () => {
                if (feedPanel) feedPanel.style.display = 'none';
                if (alertsPanel) alertsPanel.style.display = '';
            });
        }

        // Alert filter buttons
        const filterBtns = document.querySelectorAll('.smart-alerts-filters .filter-btn');
        filterBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                filterBtns.forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                renderSmartAlerts(currentStudentsData, btn.dataset.filter);
            });
        });
    }

    function renderSmartAlerts(students, filter = 'all') {
        const container = document.getElementById('smart-alerts-feed');
        if (!container) return;

        const alerts = [];

        // Build actionable alerts from student data
        students.forEach(student => {
            const status = getStudentStatus(student);
            const fullName = `${student.firstName || ''} ${student.lastName || ''}`.trim() || student.username;

            if (status === 'struggling') {
                const skill = TeacherMetrics.strugglingSkills(student)[0];
                const what = skill ? escapeHtml(skill.name || skill.skillId) : 'a skill';
                const why = skill && skill.reason === 'low-accuracy' ? ` (${escapeHtml(skill.detail || '')} correct)`
                    : skill && skill.reason === 'missed-on-check' ? ' (missed it on a check)' : '';
                alerts.push({
                    type: 'struggling',
                    student,
                    message: `<strong>${escapeHtml(fullName)}</strong> is stuck on ${what}${why}`,
                    actionLabel: 'Send encouragement',
                    actionClass: 'action-encourage',
                    actionType: 'encourage',
                    priority: 1
                });
            }

            if (status === 'inactive') {
                // Alert only on a LAPSE a teacher can act on: was working, then
                // stopped (7-30 days), or a new account that never started.
                // Months-gone accounts are roster cleanup, not a to-do — they
                // flooded this feed with 90 "hasn't logged in for 999 days".
                const days = TeacherMetrics.daysSinceActive(student);
                const createdDaysAgo = student.createdAt ? (Date.now() - new Date(student.createdAt)) / 86400000 : Infinity;
                const lapsed = days !== null && days <= 30;
                const newNeverStarted = days === null && createdDaysAgo <= 30;
                if (lapsed || newNeverStarted) {
                    alerts.push({
                        type: 'inactive',
                        student,
                        message: days === null
                            ? `<strong>${escapeHtml(fullName)}</strong> hasn't started yet`
                            : `<strong>${escapeHtml(fullName)}</strong> hasn't worked in ${days} days`,
                        actionLabel: 'Send reminder',
                        actionClass: 'action-remind',
                        actionType: 'remind',
                        priority: 2
                    });
                }
            }

            // Milestone: high level students
            if ((student.level || 1) >= 5) {
                alerts.push({
                    type: 'milestones',
                    student,
                    message: `<strong>${escapeHtml(fullName)}</strong> reached Level ${student.level}!`,
                    actionLabel: 'Congratulate',
                    actionClass: 'action-celebrate',
                    actionType: 'celebrate',
                    priority: 3
                });
            }
        });

        // Sort by priority
        alerts.sort((a, b) => a.priority - b.priority);

        // Apply filter
        let filtered = alerts;
        if (filter === 'struggling') filtered = alerts.filter(a => a.type === 'struggling');
        else if (filter === 'milestones') filtered = alerts.filter(a => a.type === 'milestones');
        else if (filter === 'inactive') filtered = alerts.filter(a => a.type === 'inactive');

        // Update badge
        const badge = document.getElementById('alert-count-badge');
        const mobileBadge = document.getElementById('mobile-alert-badge');
        const urgentCount = alerts.filter(a => a.type === 'struggling' || a.type === 'inactive').length;
        if (badge) {
            badge.textContent = urgentCount;
            badge.style.display = urgentCount > 0 ? '' : 'none';
        }
        if (mobileBadge) {
            mobileBadge.textContent = urgentCount;
            mobileBadge.style.display = urgentCount > 0 ? '' : 'none';
        }

        if (filtered.length === 0) {
            container.innerHTML = `
                <div style="text-align:center;padding:30px;color:#95a5a6;">
                    <i class="fas fa-check-circle" style="font-size:32px;margin-bottom:10px;display:block;color:#27ae60;"></i>
                    <p style="margin:0;">All clear! No alerts right now.</p>
                </div>
            `;
            return;
        }

        container.innerHTML = filtered.map(alert => {
            const alertClass = alert.type === 'struggling' ? 'alert-struggle' :
                               alert.type === 'inactive' ? 'alert-inactive' : 'alert-milestone';
            return `
                <div class="smart-alert-item ${alertClass}">
                    <div class="smart-alert-message">${alert.message}</div>
                    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                        <button class="smart-alert-action ${alert.actionClass}"
                                data-action="${alert.actionType}"
                                data-student-id="${alert.student._id}"
                                data-student-name="${escapeHtml(`${alert.student.firstName || ''} ${alert.student.lastName || ''}`.trim() || alert.student.username)}">
                            <i class="fas fa-${alert.actionType === 'celebrate' ? 'trophy' : alert.actionType === 'remind' ? 'bell' : 'heart'}"></i>
                            ${alert.actionLabel}
                        </button>
                        <button class="smart-alert-action" style="background:#f0f0f0;color:#555;"
                                data-action="view"
                                data-student-id="${alert.student._id}">
                            <i class="fas fa-user"></i> Profile
                        </button>
                    </div>
                </div>
            `;
        }).join('');

        // Wire up alert action buttons
        container.querySelectorAll('.smart-alert-action').forEach(btn => {
            btn.addEventListener('click', handleSmartAlertAction);
        });
    }

    function handleSmartAlertAction(event) {
        const btn = event.target.closest('.smart-alert-action');
        if (!btn) return;

        const action = btn.dataset.action;
        const studentId = btn.dataset.studentId;
        const studentName = btn.dataset.studentName;

        if (action === 'view') {
            openStudentProfile(studentId);
            return;
        }

        if (action === 'encourage' || action === 'remind' || action === 'celebrate') {
            draftMessage(studentId, studentName, action);
        }
    }

    // Pre-written drafts a teacher edits before sending (nothing auto-sends).
    function draftMessage(studentId, studentName, kind) {
        const first = String(studentName || '').split(' ')[0] || studentName;
        const drafts = {
            encourage: [`Keep going, ${first}!`, `Hi ${first}, I saw you working through some tough problems. That effort is exactly how it clicks. Ask me in class if you want to go over it together.`],
            remind: [`We miss you, ${first}!`, `Hi ${first}, it's been a little while since you logged in. Jump back in when you can, even 10 minutes helps.`],
            celebrate: [`Amazing work, ${first}!`, `Congratulations ${first}! You've been making real progress. Keep it up!`],
            start: [`Welcome, ${first}!`, `Hi ${first}, your account is ready. Log in and say hi to your tutor, it only takes a minute to get started.`]
        };
        const [title, body] = drafts[kind] || drafts.encourage;
        if (window.TeacherAnnouncements) window.TeacherAnnouncements.draftTo({ studentIds: [studentId], title, body });
        showToast(`Drafting a message to ${first}. Review and send.`, 'success');
    }

    // ============================================
    // MOBILE NAVIGATION
    // ============================================

    // Which half of the left sidebar the mobile drawer is mirroring.
    // 'alerts' = #smart-alerts-feed, 'activity' = #live-feed-panel's raw feed.
    var mobileFeedView = 'alerts';

    /**
     * Repaint the mobile drawer from whichever desktop panel is selected.
     *
     * Both panels live in .left-sidebar, which is display:none below 968px —
     * but display:none does not stop their renderers from writing to them, so
     * they stay populated and can be mirrored here. This copies MARKUP ONLY;
     * every interaction in the drawer is delegated (see wireMobileFeed) because
     * innerHTML does not carry the listeners the renderers attached.
     */
    function paintMobileFeed() {
        const target = document.getElementById('mobile-alerts-content');
        if (!target) return;

        const sourceId = mobileFeedView === 'activity' ? 'activity-feed' : 'smart-alerts-feed';
        const source = document.getElementById(sourceId);
        const title = document.getElementById('mobile-alerts-title');
        if (title) {
            title.textContent = mobileFeedView === 'activity' ? 'Live Activity' : 'Smart Alerts';
        }

        if (!source) {
            target.innerHTML = '<div class="feed-loading">Nothing to show yet.</div>';
            return;
        }
        target.innerHTML = source.innerHTML;
    }

    function initializeMobileNav() {
        const mobileNavBtns = document.querySelectorAll('.mobile-nav-btn');
        const alertsDrawer = document.getElementById('mobile-alerts-drawer');
        const actionsDrawer = document.getElementById('mobile-actions-drawer');

        mobileNavBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                const tab = btn.dataset.mobileTab;
                mobileNavBtns.forEach(b => b.classList.remove('active'));
                btn.classList.add('active');

                // Close drawers
                if (alertsDrawer) alertsDrawer.classList.remove('open');
                if (actionsDrawer) actionsDrawer.classList.remove('open');

                if (tab === 'students') {
                    document.querySelector('[data-tab="students"]')?.click();
                } else if (tab === 'alerts') {
                    if (alertsDrawer) alertsDrawer.classList.add('open');
                    paintMobileFeed();
                } else if (tab === 'curriculum') {
                    document.querySelector('[data-tab="curriculum"]')?.click();
                } else if (tab === 'actions') {
                    if (actionsDrawer) actionsDrawer.classList.add('open');
                }
            });
        });

        // Close drawer buttons
        document.getElementById('close-alerts-drawer')?.addEventListener('click', () => {
            if (alertsDrawer) alertsDrawer.classList.remove('open');
        });
        document.getElementById('close-actions-drawer')?.addEventListener('click', () => {
            if (actionsDrawer) actionsDrawer.classList.remove('open');
        });

        // Mobile action buttons
        document.getElementById('mobile-ai-settings')?.addEventListener('click', () => {
            document.getElementById('qa-ai-settings')?.click();
            actionsDrawer?.classList.remove('open');
        });
        document.getElementById('mobile-export')?.addEventListener('click', () => {
            exportStudentData();
            actionsDrawer?.classList.remove('open');
        });
        document.getElementById('mobile-upload')?.addEventListener('click', () => {
            document.querySelector('[data-tab="resources"]')?.click();
            const uploadModal = document.getElementById('upload-resource-modal');
            if (uploadModal) uploadModal.classList.add('is-visible');
            actionsDrawer?.classList.remove('open');
        });
        document.getElementById('mobile-refresh')?.addEventListener('click', async () => {
            await fetchAssignedStudents();
            showToast('Data refreshed!', 'success');
            actionsDrawer?.classList.remove('open');
        });
        document.getElementById('mobile-messages')?.addEventListener('click', () => {
            document.querySelector('[data-tab="messages"]')?.click();
            actionsDrawer?.classList.remove('open');
        });
        // Practice Packs: #qa-practice-packs (in the display:none right sidebar)
        // is the practice-pack modal's only opener, and unlike Insights and My
        // Classes it has no tab to fall back on — so on a phone the feature was
        // unreachable. .click() fires on a hidden element, which is the same
        // mechanism mobile-ai-settings already relies on.
        document.getElementById('mobile-practice-packs')?.addEventListener('click', () => {
            document.getElementById('qa-practice-packs')?.click();
            actionsDrawer?.classList.remove('open');
        });

        // Smart-alert actions inside the mobile drawer. Delegated on the
        // container rather than bound per button, because the drawer's content
        // is an innerHTML copy of the desktop feed — cloned nodes carry no
        // listeners, and the copy is remade every time the Alerts tab is
        // tapped, so anything bound to the buttons themselves would be
        // discarded on the next open anyway.
        //
        // handleSmartAlertAction already resolves its own target via
        // closest('.smart-alert-action') and returns when there is none, so it
        // works unchanged as a delegated handler.
        const mobileAlertsContent = document.getElementById('mobile-alerts-content');
        if (mobileAlertsContent) {
            mobileAlertsContent.addEventListener('click', (e) => {
                // --- Smart Alerts view ---
                if (e.target.closest('.smart-alert-action')) {
                    handleSmartAlertAction(e);
                    // Every action lands somewhere else — a tab or the profile
                    // modal. Leaving the full-screen drawer open would cover it.
                    alertsDrawer?.classList.remove('open');
                    return;
                }

                // --- Live Activity view ---
                // Same cloned-markup problem, same fix. The feed's own handlers
                // were bound to the desktop nodes, so acknowledging an alert or
                // expanding an item did nothing here.
                const feed = window.teacherLiveFeed;
                if (!feed) return;

                const ackBtn = e.target.closest('.acknowledge-btn');
                if (ackBtn) {
                    e.stopPropagation();
                    Promise.resolve(
                        feed.acknowledgeAlert(ackBtn.dataset.conversationId, ackBtn.dataset.alertIndex)
                    )
                        // The feed re-renders the desktop panel on success; mirror
                        // it so the drawer reflects the acknowledgement too.
                        .then(() => paintMobileFeed())
                        .catch(err => console.error('[MobileFeed] acknowledge failed', err));
                    return;
                }

                const item = e.target.closest('.activity-item');
                if (item) feed.toggleAlertDetails(item);
            });
        }

        // Feed view toggle — the phone's stand-in for the sidebar's
        // "Switch to Live Feed" / "Back to Smart Alerts" buttons.
        const viewButtons = [
            [document.getElementById('mobile-view-alerts'), 'alerts'],
            [document.getElementById('mobile-view-activity'), 'activity'],
        ];
        viewButtons.forEach(([btn, view]) => {
            btn?.addEventListener('click', () => {
                mobileFeedView = view;
                viewButtons.forEach(([b, v]) => {
                    b?.classList.toggle('active', v === view);
                    b?.setAttribute('aria-selected', String(v === view));
                });
                paintMobileFeed();
            });
        });
    }

    // ============================================
    // FETCH CLASSES FOR GROUPING
    // ============================================

    async function fetchClassesForGrouping() {
        try {
            const response = await fetch('/api/teacher/classes');
            if (!response.ok) return;
            const data = await response.json();
            // Live classes only: an archived class has no chip, no drop target, no Today card.
            classesData = (data.classes || []).filter(c => c.isActive !== false);
            // Update class count badge in tab
            const classCountEl = document.getElementById('tab-class-count');
            if (classCountEl) classCountEl.textContent = `(${classesData.length})`;
            renderClassChips();
            // Today's "My classes" strip (teacher-home.js) draws from the same list.
            document.dispatchEvent(new CustomEvent('mm:classes-loaded', { detail: { classes: classesData } }));
        } catch (err) {
            console.log('Could not load classes for grouping:', err.message);
        }
    }

    // ============================================
    // CLASS-CHIP RAIL — scope the student list to one class
    // ============================================
    //
    // Paints one pill per class above the student list. "All Classes"
    // is the default; clicking a class chip sets selectedClassId, which
    // filterStudents() reads to scope the visible roster. Rail is
    // hidden when the teacher has fewer than 2 classes (no value-add).
    //
    // Counts on each chip reflect class membership only (not the
    // status filter), so a teacher can see roster size at a glance
    // before drilling in.
    function renderClassChips() {
        const rail = document.getElementById('class-chip-rail');
        if (!rail) return;

        // Hide the rail until there are 2+ classes — a single class
        // means nothing to scope away.
        if (!classesData || classesData.length < 2) {
            rail.hidden = true;
            rail.innerHTML = '';
            return;
        }
        rail.hidden = false;

        const inAnyClass = new Set();
        classesData.forEach(c => (c.studentIds || []).forEach(id => inAnyClass.add(id)));
        const unassignedCount = currentStudentsData.filter(s => !inAnyClass.has(s._id)).length;

        const chips = [
            { id: null, label: 'All Classes', count: currentStudentsData.length, icon: 'fa-layer-group' }
        ];
        classesData.forEach(c => {
            chips.push({
                id: c._id,
                label: c.className || 'Untitled Class',
                count: Array.isArray(c.studentIds) ? c.studentIds.length : 0,
                icon: 'fa-chalkboard'
            });
        });
        if (unassignedCount > 0) {
            chips.push({ id: '__unassigned__', label: 'Unassigned', count: unassignedCount, icon: 'fa-user-slash' });
        }

        rail.innerHTML = chips.map(chip => {
            const isActive = (chip.id === selectedClassId) || (chip.id === null && selectedClassId === null);
            return `
                <button type="button" class="class-chip${isActive ? ' active' : ''}"
                        role="tab" aria-selected="${isActive}"
                        data-class-id="${chip.id === null ? '' : chip.id}"
                        title="${escapeHtml(chip.label)}">
                    <i class="fas ${chip.icon}" aria-hidden="true"></i>
                    <span>${escapeHtml(chip.label)}</span>
                    <span class="class-chip-count">${chip.count}</span>
                </button>
            `;
        }).join('');

        // Wire chip clicks. Each chip carries its target classId in
        // dataset; clicking sets state and re-renders the student list
        // through the existing pipeline (search/filter/sort already
        // applied on top of the new class scope).
        rail.querySelectorAll('.class-chip').forEach(btn => {
            btn.addEventListener('click', () => {
                const raw = btn.getAttribute('data-class-id') || '';
                setSelectedClass(raw === '' ? null : raw);
            });
        });
    }

    function setSelectedClass(classId) {
        selectedClassId = classId;
        // Re-render chips so the active state moves
        renderClassChips();
        // Re-render student list through the existing pipeline. Read
        // the current search/filter values straight from the inputs
        // so the new class scope composes with whatever's already set.
        const searchEl = document.getElementById('student-search');
        const filterEl = document.getElementById('student-filter');
        const searchQuery = searchEl ? searchEl.value : '';
        const filterType = filterEl ? filterEl.value : 'all';
        renderStudentList(currentStudentsData, filterType, searchQuery);
    }

    // ============================================
    // MY CLASSES TAB (kept for backwards compat)
    // ============================================

    let classesLoaded = false;
    const classesListDiv = document.getElementById('classes-list');

    async function fetchClasses() {
        if (!classesListDiv) return;
        classesListDiv.innerHTML = '<div style="text-align: center; color: #999; padding: 40px;"><i class="fas fa-spinner fa-spin"></i> Loading classes...</div>';
        try {
            const response = await fetch('/api/teacher/classes');
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const data = await response.json();
            classesLoaded = true;
            renderClasses(data.classes || []);
        } catch (err) {
            console.error('Error fetching classes:', err);
            classesListDiv.innerHTML = '<p style="padding: 20px; color: #e74c3c; text-align: center;">Error loading classes. Please refresh.</p>';
        }
    }

    function renderClasses(classes) {
        if (!classesListDiv) return;

        if (classes.length === 0) {
            classesListDiv.innerHTML = `
                <div style="text-align: center; padding: 60px 20px; color: #888;">
                    <i class="fas fa-chalkboard-teacher" style="font-size: 48px; color: #ddd; margin-bottom: 16px; display: block;"></i>
                    <h3 style="margin: 0 0 8px; color: #666;">No Classes Yet</h3>
                    <p style="margin: 0 0 16px; font-size: 14px;">Create a class to get a join code for your students, then group, assign and monitor by class.</p>
                    <button type="button" class="btn btn-primary" data-open-create-class><i class="fas fa-plus"></i> Create your first class</button>
                </div>
            `;
            return;
        }

        classesListDiv.innerHTML = '';
        // Live classes first; archived ones fold away under a heading at the bottom.
        const live = classes.filter(c => c.isActive !== false);
        const archived = classes.filter(c => c.isActive === false);
        live.forEach(cls => classesListDiv.appendChild(classCard(cls)));
        if (archived.length) {
            const box = document.createElement('details');
            box.className = 'archived-classes';
            box.style.cssText = 'margin-top: 18px;';
            box.innerHTML = `<summary style="cursor: pointer; color: #666; font-weight: 600; padding: 8px 0;"><i class="fas fa-box-archive"></i> Archived classes (${archived.length})</summary>
                <p style="font-size: 13px; color: #888; margin: 6px 0 12px;">Join codes are closed and these don't show on Today, the class chips or the Live Drill class list. Students keep their history. Restore brings one back.</p>`;
            archived.forEach(cls => box.appendChild(classCard(cls)));
            classesListDiv.appendChild(box);
        }
        if (!live.length) {
            const note = document.createElement('p');
            note.style.cssText = 'color: #888; font-size: 14px; padding: 12px 0;';
            note.innerHTML = 'No live classes. <button type="button" class="btn btn-primary" data-open-create-class style="margin-left: 8px;"><i class="fas fa-plus"></i> Create a class</button>';
            classesListDiv.prepend(note);
        }
    }

    /** Archive, restore or delete a class from its card (teacher-owned: routes/teacher.js). */
    async function classAction(act, cls) {
        const name = cls.className || 'this class';
        if (act === 'archive' && !confirm(`Archive "${name}"?\n\nThe join code stops working and the class leaves Today, the class chips and the Live Drill class list. Students keep their history. You can restore it any time from Archived classes.`)) return;
        if (act === 'delete' && !confirm(`Delete "${name}"?\n\nIt has no students. This can't be undone.`)) return;
        try {
            const url = `/api/teacher/classes/${encodeURIComponent(cls._id)}`;
            const response = act === 'delete'
                ? await csrfFetch(url, { method: 'DELETE' })
                : await csrfFetch(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ archived: act === 'archive' }) });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.message || `HTTP ${response.status}`);
            showToast(act === 'archive' ? `Archived "${name}".` : act === 'restore' ? `Restored "${name}".` : `Deleted "${name}".`, 'success');
            fetchClasses();
            fetchClassesForGrouping();
        } catch (err) {
            showToast(err.message || 'Could not update the class.', 'error');
        }
    }

    /** Edit a class's details and look in its card (shared form: js/class-editor.js). */
    function editClass(cls, card) {
        if (card.querySelector('.mm-class-editor')) return;
        const repaint = () => { fetchClasses(); fetchClassesForGrouping(); };
        const form = window.MMClassEditor.open({
            cls,
            saveUrl: `/api/teacher/classes/${encodeURIComponent(cls._id)}`,
            onCancel: () => form.remove(),
            onSaved: (saved) => {
                showToast(`Saved "${saved.className || cls.className}".`, 'success');
                repaint();
            },
        });
        card.querySelector('.class-card-header').after(form);
        form.querySelector('[data-field="className"]').focus();
    }

    function classCard(cls) {
        {
            const card = document.createElement('div');
            card.className = 'class-card';
            card.style.cssText = 'border: 1px solid #e8ecf1; border-radius: 12px; margin-bottom: 14px; overflow: hidden; transition: box-shadow 0.2s;';
            card.addEventListener('mouseenter', () => card.style.boxShadow = '0 4px 12px rgba(0,0,0,0.08)');
            card.addEventListener('mouseleave', () => card.style.boxShadow = 'none');

            const statusBadge = cls.isActive
                ? '<span style="background: #d1fae5; color: #065f46; padding: 2px 8px; border-radius: 10px; font-size: 11px; font-weight: 600;">Active</span>'
                : cls.archivedAt
                    ? '<span style="background: #e5e7eb; color: #374151; padding: 2px 8px; border-radius: 10px; font-size: 11px; font-weight: 600;">Archived</span>'
                    : '<span style="background: #fee2e2; color: #991b1b; padding: 2px 8px; border-radius: 10px; font-size: 11px; font-weight: 600;">Inactive</span>';
            const archived = cls.isActive === false;
            const actBtn = (act, label, color) => `<button type="button" data-class-act="${act}" title="${label} this class" style="background: none; border: 1px solid ${color}; color: ${color}; border-radius: 8px; padding: 4px 10px; font-size: 12px; font-weight: 600; cursor: pointer;">${label}</button>`;
            const actions = `<div class="class-actions" style="display: flex; gap: 6px;">${actBtn('edit', 'Edit', '#2563eb')}${archived ? actBtn('restore', 'Restore', '#2563eb') : actBtn('archive', 'Archive', '#6b7280')}${cls.studentCount === 0 ? actBtn('delete', 'Delete', '#b91c1c') : ''}</div>`;

            card.innerHTML = `
                <div style="padding: 18px 20px; display: flex; align-items: center; justify-content: space-between; cursor: pointer;" class="class-card-header" data-code-id="${cls._id}">
                    <div style="display: flex; align-items: center; gap: 14px;">
                        ${window.MMClassEditor.tile(cls, 44)}
                        <div>
                            <div style="font-weight: 600; font-size: 16px; color: #2c3e50;">${escapeHtml(cls.className)} ${statusBadge}</div>
                            <div style="font-size: 13px; color: #888; margin-top: 2px;">
                                Code: <strong style="font-family: monospace; color: #667eea;">${escapeHtml(cls.code)}</strong>
                                ${cls.period ? ` · Period ${escapeHtml(cls.period)}` : ''}
                                ${cls.gradeLevel ? ` · Grade ${escapeHtml(cls.gradeLevel)}` : ''}
                                ${cls.mathCourse ? ` · ${escapeHtml(cls.mathCourse)}` : ''}
                            </div>
                        </div>
                    </div>
                    <div style="display: flex; align-items: center; gap: 20px;">
                        <div style="text-align: center;">
                            <div style="font-size: 22px; font-weight: 700; color: #2c3e50;">${cls.studentCount}</div>
                            <div style="font-size: 11px; color: #888; text-transform: uppercase;">Students</div>
                        </div>
                        <div style="text-align: center;">
                            <div style="font-size: 22px; font-weight: 700; color: #27ae60;">${cls.activeCount}</div>
                            <div style="font-size: 11px; color: #888; text-transform: uppercase;">Active</div>
                        </div>
                        ${actions}
                        <i class="fas fa-chevron-down class-expand-icon" style="color: #bbb; transition: transform 0.2s;"></i>
                    </div>
                </div>
                <div class="class-students-panel" data-panel-for="${cls._id}" style="display: none; border-top: 1px solid #e8ecf1; padding: 16px 20px; background: #fafbfc;">
                    <div style="text-align: center; color: #999; padding: 10px;"><i class="fas fa-spinner fa-spin"></i> Loading students...</div>
                </div>
            `;

            // Click to expand/collapse student list
            const header = card.querySelector('.class-card-header');
            header.addEventListener('click', () => toggleClassStudents(cls._id, card));
            // the action buttons sit in the header: they must not toggle it
            card.querySelectorAll('[data-class-act]').forEach(b => {
                b.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (b.dataset.classAct === 'edit') editClass(cls, card);
                    else classAction(b.dataset.classAct, cls);
                });
            });

            return card;
        }
    }

    async function toggleClassStudents(codeId, card) {
        const panel = card.querySelector(`[data-panel-for="${codeId}"]`);
        const icon = card.querySelector('.class-expand-icon');
        if (!panel) return;

        const isOpen = panel.style.display !== 'none';
        if (isOpen) {
            panel.style.display = 'none';
            if (icon) icon.style.transform = 'rotate(0deg)';
            return;
        }

        panel.style.display = 'block';
        if (icon) icon.style.transform = 'rotate(180deg)';

        // Skip fetch if already loaded
        if (panel.dataset.loaded === 'true') return;

        try {
            const response = await fetch(`/api/teacher/classes/${codeId}/students`);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const data = await response.json();
            panel.dataset.loaded = 'true';
            renderClassStudents(panel, data.students || []);
        } catch (err) {
            console.error('Error fetching class students:', err);
            panel.innerHTML = '<p style="color: #e74c3c; text-align: center;">Error loading students.</p>';
        }
    }

    function renderClassStudents(panel, students) {
        if (students.length === 0) {
            panel.innerHTML = '<p style="color: #888; text-align: center; padding: 10px;">No students enrolled in this class yet.</p>';
            return;
        }

        const now = new Date();
        const sevenDaysAgo = new Date(now - 7 * 24 * 60 * 60 * 1000);

        const rows = students.map(s => {
            const name = `${s.firstName || ''} ${s.lastName || ''}`.trim() || s.username;
            const lastActive = TeacherMetrics.lastActiveAt(s);
            const isActive = !!lastActive && lastActive > sevenDaysAgo.getTime();
            const lastLoginText = TeacherMetrics.formatLastActive(s);
            const statusDot = isActive
                ? '<span style="width:8px;height:8px;border-radius:50%;background:#27ae60;display:inline-block;margin-right:6px;" title="Active"></span>'
                : '<span style="width:8px;height:8px;border-radius:50%;background:#e0e0e0;display:inline-block;margin-right:6px;" title="Inactive"></span>';

            return `
                <tr style="border-bottom: 1px solid #f0f0f0;">
                    <td style="padding: 10px 12px; font-size: 14px;">${statusDot}${escapeHtml(name)}</td>
                    <td style="padding: 10px 12px; font-size: 13px; color: #888;">${escapeHtml(s.username || '')}</td>
                    <td style="padding: 10px 12px; font-size: 13px; color: #888;">${s.gradeLevel || '—'}</td>
                    <td style="padding: 10px 12px; font-size: 13px;">Lv ${s.level || 1}</td>
                    <td style="padding: 10px 12px; font-size: 13px; color: #888;">${TeacherMetrics.weekMinutes(s, 0)} min</td>
                    <td style="padding: 10px 12px; font-size: 13px; color: #888;">${lastLoginText}</td>
                </tr>
            `;
        }).join('');

        panel.innerHTML = `
            <table style="width: 100%; border-collapse: collapse;">
                <thead>
                    <tr style="border-bottom: 2px solid #e8ecf1;">
                        <th style="text-align: left; padding: 8px 12px; font-size: 12px; text-transform: uppercase; color: #888; font-weight: 600;">Name</th>
                        <th style="text-align: left; padding: 8px 12px; font-size: 12px; text-transform: uppercase; color: #888; font-weight: 600;">Username</th>
                        <th style="text-align: left; padding: 8px 12px; font-size: 12px; text-transform: uppercase; color: #888; font-weight: 600;">Grade</th>
                        <th style="text-align: left; padding: 8px 12px; font-size: 12px; text-transform: uppercase; color: #888; font-weight: 600;">Level</th>
                        <th style="text-align: left; padding: 8px 12px; font-size: 12px; text-transform: uppercase; color: #888; font-weight: 600;">This Week</th>
                        <th style="text-align: left; padding: 8px 12px; font-size: 12px; text-transform: uppercase; color: #888; font-weight: 600;">Last Login</th>
                    </tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
        `;
    }

    // RFC 4180 quoting + formula-injection guard for spreadsheet exports.
    function csvCell(value) {
        let v = value === null || value === undefined ? '' : String(value);
        if (/^[=+\-@\t\r]/.test(v)) v = "'" + v;
        return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
    }

    function escapeHtml(text) {
        if (!text) return '';
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    // ============================================
    // THEMED CONFIRM DIALOG (replaces native alert/confirm/prompt)
    // ============================================

    window.showConfirmDialog = function({ title, message, confirmText = 'Confirm', cancelText = 'Cancel', type = 'warning', showInput = false, inputPlaceholder = '' }) {
        return new Promise((resolve) => {
            const overlay = document.getElementById('confirm-dialog-overlay');
            const titleEl = document.getElementById('confirm-dialog-title');
            const messageEl = document.getElementById('confirm-dialog-message');
            const confirmBtn = document.getElementById('confirm-dialog-confirm');
            const cancelBtn = document.getElementById('confirm-dialog-cancel');
            const iconEl = document.getElementById('confirm-dialog-icon');
            const iconI = document.getElementById('confirm-dialog-icon-i');
            const inputEl = document.getElementById('confirm-dialog-input');

            titleEl.textContent = title;
            messageEl.textContent = message;
            confirmBtn.textContent = confirmText;
            cancelBtn.textContent = cancelText;

            // Icon type
            iconEl.className = `confirm-dialog-icon icon-${type}`;
            const iconMap = { warning: 'fa-exclamation-triangle', danger: 'fa-trash-alt', info: 'fa-info-circle' };
            iconI.className = `fas ${iconMap[type] || iconMap.warning}`;

            // Confirm button style
            if (type === 'danger') {
                confirmBtn.style.background = 'linear-gradient(135deg, #e74c3c, #c0392b)';
            } else {
                confirmBtn.style.background = '';
            }

            // Input
            inputEl.style.display = showInput ? 'block' : 'none';
            inputEl.placeholder = inputPlaceholder;
            inputEl.value = '';

            overlay.classList.add('is-visible');

            function cleanup(result) {
                overlay.classList.remove('is-visible');
                confirmBtn.removeEventListener('click', onConfirm);
                cancelBtn.removeEventListener('click', onCancel);
                overlay.removeEventListener('click', onOverlay);
                resolve(result);
            }

            function onConfirm() { cleanup(showInput ? inputEl.value : true); }
            function onCancel() { cleanup(showInput ? null : false); }
            function onOverlay(e) { if (e.target === overlay) cleanup(showInput ? null : false); }

            confirmBtn.addEventListener('click', onConfirm);
            cancelBtn.addEventListener('click', onCancel);
            overlay.addEventListener('click', onOverlay);

            if (showInput) {
                setTimeout(() => inputEl.focus(), 100);
            } else {
                setTimeout(() => confirmBtn.focus(), 100);
            }
        });
    };

    // ============================================
    // TAB SCROLL INDICATORS
    // ============================================

    function initializeTabScrollIndicators() {
        const tabsContainer = document.getElementById('dashboard-tabs');
        if (!tabsContainer) return;

        // Wrap the tabs in a scroll indicator wrapper
        const wrapper = document.createElement('div');
        wrapper.className = 'tabs-wrapper';
        tabsContainer.parentNode.insertBefore(wrapper, tabsContainer);
        wrapper.appendChild(tabsContainer);

        function updateScrollIndicators() {
            const { scrollLeft, scrollWidth, clientWidth } = tabsContainer;
            wrapper.classList.toggle('can-scroll-left', scrollLeft > 5);
            wrapper.classList.toggle('can-scroll-right', scrollLeft + clientWidth < scrollWidth - 5);
        }

        tabsContainer.addEventListener('scroll', updateScrollIndicators);
        window.addEventListener('resize', updateScrollIndicators);
        setTimeout(updateScrollIndicators, 100);
    }

    initializeTabScrollIndicators();

    // ============================================
    // INSIGHTS TAB - SKILL GAPS & LESSON PLANNER
    // ============================================

    let skillGapsData = [];
    let lessonPlannerHistory = [];
    let insightsLoaded = false;
    let classSnapshotData = null;

    function initializeInsightsTab() {
        // Gap filter chips
        document.querySelectorAll('[data-gap-filter]').forEach(chip => {
            chip.addEventListener('click', () => {
                document.querySelectorAll('[data-gap-filter]').forEach(c => c.classList.remove('active'));
                chip.classList.add('active');
                renderSkillGaps(skillGapsData, chip.dataset.gapFilter);
            });
        });

        // Suggestion chips
        document.querySelectorAll('.planner-suggestion-chip').forEach(chip => {
            chip.addEventListener('click', () => {
                const prompt = chip.dataset.prompt;
                document.getElementById('planner-input').value = prompt;
                sendLessonPlannerMessage(prompt);
            });
        });

        // Send button
        const sendBtn = document.getElementById('planner-send-btn');
        const input = document.getElementById('planner-input');
        if (sendBtn) {
            sendBtn.addEventListener('click', () => {
                const prompt = input.value.trim();
                if (prompt) sendLessonPlannerMessage(prompt);
            });
        }
        if (input) {
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    const prompt = input.value.trim();
                    if (prompt) sendLessonPlannerMessage(prompt);
                }
            });
        }

        // Fetch class snapshot for dynamic context chips
        fetchClassSnapshot();
    }

    async function fetchClassSnapshot() {
        try {
            const res = await fetch('/api/teacher/class-snapshot');
            if (!res.ok) return;
            classSnapshotData = await res.json();
            renderContextChips(classSnapshotData);
        } catch (err) {
            console.error('Error fetching class snapshot:', err);
        }
    }

    function renderContextChips(snapshot) {
        const container = document.getElementById('planner-context-chips');
        if (!container) return;

        const chips = [];

        // Students needing attention
        if (snapshot.needsAttention && snapshot.needsAttention.length > 0) {
            snapshot.needsAttention.slice(0, 3).forEach(s => {
                chips.push(`<button class="planner-context-chip" data-prompt="Tell me about ${s.name}. What's going on with them and what should I do?">
                    <i class="fas fa-user-clock"></i> ${escapeHtml(s.name)}: ${escapeHtml(s.reasons[0])}
                </button>`);
            });
        }

        // Inactive students alert
        if (snapshot.inactiveStudents && snapshot.inactiveStudents.length > 0) {
            const names = snapshot.inactiveStudents.slice(0, 3).join(', ');
            chips.push(`<button class="planner-context-chip" data-prompt="These students haven't been active this week: ${names}. How should I re-engage them?">
                <i class="fas fa-exclamation-circle"></i> ${snapshot.inactiveStudents.length} inactive
            </button>`);
        }

        // Rising stars
        if (snapshot.risingStars && snapshot.risingStars.length > 0) {
            chips.push(`<button class="planner-context-chip chip-growth" data-prompt="These students are showing growth: ${snapshot.risingStars.join(', ')}. How can I keep their momentum going and extend their learning?">
                <i class="fas fa-chart-line"></i> ${snapshot.risingStars.length} growing
            </button>`);
        }

        // IEP students
        if (snapshot.iepStudents && snapshot.iepStudents.length > 0) {
            chips.push(`<button class="planner-context-chip chip-iep" data-prompt="Review my IEP students: ${snapshot.iepStudents.join(', ')}. How are they progressing toward their goals and what accommodations should I make sure are in place this week?">
                <i class="fas fa-file-medical-alt"></i> ${snapshot.iepStudents.length} IEP students
            </button>`);
        }

        if (chips.length > 0) {
            container.innerHTML = chips.join('');
            container.style.display = 'flex';

            // Add click handlers
            container.querySelectorAll('.planner-context-chip').forEach(chip => {
                chip.addEventListener('click', () => {
                    const prompt = chip.dataset.prompt;
                    document.getElementById('planner-input').value = prompt;
                    sendLessonPlannerMessage(prompt);
                });
            });
        }
    }

    async function fetchSkillGaps() {
        try {
            // Fetch skill gaps and course progress in parallel
            const [gapsRes, courseRes] = await Promise.all([
                fetch('/api/teacher/class-skill-gaps'),
                fetch('/api/teacher/course-progress')
            ]);

            if (gapsRes.ok) {
                const data = await gapsRes.json();
                skillGapsData = data.gaps || [];
                renderSkillGaps(skillGapsData, 'all');
            }

            if (courseRes.ok) {
                const courseData = await courseRes.json();
                renderCourseProgress(courseData.courses || []);
            }

            insightsLoaded = true;
        } catch (err) {
            console.error('Error fetching skill gaps:', err);
            const container = document.getElementById('skill-gaps-list');
            if (container) {
                container.innerHTML = `
                    <div class="skill-gap-empty">
                        <i class="fas fa-chart-bar"></i>
                        <p>No skill data available yet. Skills will appear here as students practice.</p>
                    </div>
                `;
            }
        }
    }

    function renderSkillGaps(gaps, filter = 'all') {
        const container = document.getElementById('skill-gaps-list');
        if (!container) return;

        let filtered = gaps;
        if (filter === 'critical') {
            filtered = gaps.filter(g => g.notMasteredCount > g.totalStudents * 0.5);
        } else if (filter === 'progressing') {
            filtered = gaps.filter(g => g.learning > 0 && g.notMasteredCount <= g.totalStudents * 0.5);
        }

        if (filtered.length === 0) {
            container.innerHTML = `
                <div class="skill-gap-empty">
                    <i class="fas fa-check-circle"></i>
                    <p>${filter === 'all' ? 'No skill data yet. Skills will appear as students practice.' : 'No skills match this filter.'}</p>
                </div>
            `;
            return;
        }

        container.innerHTML = filtered.map(gap => {
            const masteredPct = (gap.mastered / gap.totalStudents * 100).toFixed(0);
            const learningPct = (gap.learning / gap.totalStudents * 100).toFixed(0);
            const notStartedPct = (100 - parseFloat(masteredPct) - parseFloat(learningPct)).toFixed(0);
            const categoryLabel = gap.category.replace(/-/g, ' ').replace(/\b\w/g, l => l.toUpperCase());

            return `
                <div class="skill-gap-item" role="listitem" data-skill-id="${gap.skillId}" tabindex="0"
                     aria-label="${gap.displayName}: ${gap.mastered} of ${gap.totalStudents} mastered">
                    <div class="skill-gap-top">
                        <span class="skill-gap-name">${escapeHtml(gap.displayName)}</span>
                        <span class="skill-gap-category">${escapeHtml(categoryLabel)}</span>
                    </div>
                    <div class="skill-gap-bar-container" role="progressbar"
                         aria-valuenow="${masteredPct}" aria-valuemin="0" aria-valuemax="100"
                         aria-label="${masteredPct}% mastered">
                        <div class="skill-gap-bar-mastered" style="width: ${masteredPct}%"></div>
                        <div class="skill-gap-bar-learning" style="width: ${learningPct}%"></div>
                        <div class="skill-gap-bar-not-started" style="width: ${notStartedPct}%"></div>
                    </div>
                    <div class="skill-gap-meta">
                        ${gap.totalStudents === 1
                            ? '<span>Only 1 student has worked on this so far</span>'
                            : `<span><strong>${gap.totalStudents}</strong> students worked on it</span>
                        ${gap.struggling ? `<span class="skill-gap-stuck"><strong>${gap.struggling}</strong> stuck</span>` : ''}
                        <span><strong>${gap.learning}</strong> still learning</span>
                        <span><strong>${gap.mastered}</strong> mastered</span>`}
                    </div>
                </div>
            `;
        }).join('');

        // Click to ask about a skill
        container.querySelectorAll('.skill-gap-item').forEach(item => {
            item.addEventListener('click', () => {
                const skillId = item.dataset.skillId;
                const gap = skillGapsData.find(g => g.skillId === skillId);
                if (gap) {
                    const prompt = `Help me plan a mini-lesson for "${gap.displayName}". ${gap.mastered} of ${gap.totalStudents} students who attempted it have mastered it, and ${gap.learning} are currently learning. What's the best approach?`;
                    document.getElementById('planner-input').value = prompt;
                    sendLessonPlannerMessage(prompt);
                }
            });

            item.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') item.click();
            });
        });
    }

    async function sendLessonPlannerMessage(prompt) {
        const responseArea = document.getElementById('planner-response');
        const input = document.getElementById('planner-input');
        const sendBtn = document.getElementById('planner-send-btn');
        if (!responseArea) return;

        // Disable input while generating
        input.value = '';
        input.disabled = true;
        sendBtn.disabled = true;

        // Show user message and typing indicator
        const userBubble = `<div style="background:var(--color-primary-light);padding:10px 14px;border-radius:var(--radius-md);margin-bottom:12px;font-weight:500;color:var(--color-text);">
            <i class="fas fa-chalkboard-teacher" style="color:var(--color-primary);margin-right:6px;" aria-hidden="true"></i>${escapeHtml(prompt)}
        </div>`;

        // If this is the first message, clear the empty state
        if (lessonPlannerHistory.length === 0) {
            responseArea.innerHTML = '';
        }

        responseArea.innerHTML += userBubble;
        responseArea.innerHTML += `<div id="planner-typing" class="planner-typing-indicator"><span></span><span></span><span></span></div>`;
        responseArea.scrollTop = responseArea.scrollHeight;

        lessonPlannerHistory.push({ role: 'user', content: prompt });

        try {
            // Use csrfFetch if available, otherwise fall back to plain fetch
            const fetchFn = typeof csrfFetch === 'function' ? csrfFetch : fetch;
            const response = await fetchFn('/api/teacher/lesson-planner', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'same-origin',
                body: JSON.stringify({
                    prompt,
                    skillGaps: skillGapsData.slice(0, 10),
                    conversationHistory: lessonPlannerHistory.slice(-12)
                })
            });

            if (!response.ok) throw new Error(`HTTP ${response.status}`);

            // Remove typing indicator
            const typing = document.getElementById('planner-typing');
            if (typing) typing.remove();

            // Create response container
            const aiDiv = document.createElement('div');
            aiDiv.style.cssText = 'margin-bottom:16px;padding:14px;background:white;border-radius:var(--radius-md);border:1px solid var(--color-border);';
            aiDiv.innerHTML = '<i class="fas fa-chalkboard-teacher" style="color:var(--color-purple);margin-right:6px;" aria-hidden="true"></i>';
            responseArea.appendChild(aiDiv);

            // Stream the response
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let fullResponse = '';
            let buffer = '';

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop(); // Keep incomplete line in buffer

                for (const line of lines) {
                    if (line.startsWith('data: ')) {
                        const data = line.slice(6).trim();
                        if (data === '[DONE]') continue;
                        try {
                            const parsed = JSON.parse(data);
                            if (parsed.text) {
                                fullResponse += parsed.text;
                                aiDiv.innerHTML = '<i class="fas fa-chalkboard-teacher" style="color:var(--color-purple);margin-right:6px;" aria-hidden="true"></i>' + renderMarkdown(fullResponse);
                                responseArea.scrollTop = responseArea.scrollHeight;
                            }
                        } catch (e) { /* skip invalid JSON */ }
                    }
                }
            }

            lessonPlannerHistory.push({ role: 'assistant', content: fullResponse });

        } catch (err) {
            console.error('Lesson planner error:', err);
            const typing = document.getElementById('planner-typing');
            if (typing) typing.remove();
            responseArea.innerHTML += `<div style="color:var(--color-danger);padding:10px;">
                <i class="fas fa-exclamation-circle"></i> Sorry, I couldn't generate a response. Please try again.
            </div>`;
        } finally {
            input.disabled = false;
            sendBtn.disabled = false;
            input.focus();
        }
    }

    // Simple markdown renderer for AI responses
    function renderMarkdown(text) {
        return text
            .replace(/#### (.+)/g, '<h4>$1</h4>')
            .replace(/### (.+)/g, '<h4>$1</h4>')
            .replace(/## (.+)/g, '<h4>$1</h4>')
            .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
            .replace(/\*(.+?)\*/g, '<em>$1</em>')
            .replace(/`(.+?)`/g, '<code>$1</code>')
            .replace(/^- (.+)$/gm, '<li>$1</li>')
            .replace(/^(\d+)\. (.+)$/gm, '<li>$2</li>')
            .replace(/(<li>.*<\/li>)/s, '<ul>$1</ul>')
            .replace(/\n\n/g, '<br><br>')
            .replace(/\n/g, '<br>');
    }

    function renderCourseProgress(courses) {
        const container = document.getElementById('course-progress-cards');
        if (!container) return;

        if (courses.length === 0) {
            container.innerHTML = `
                <div class="course-progress-empty">
                    <i class="fas fa-graduation-cap" style="font-size:1.5em;opacity:0.4;display:block;margin-bottom:8px;"></i>
                    Course progress will appear here once students start practicing skills within a course.
                </div>
            `;
            return;
        }

        container.innerHTML = courses.map(course => {
            const studentRows = course.students.slice(0, 5).map(s => `
                <div class="course-student-row">
                    <span>${escapeHtml(s.name)}</span>
                    <span style="display:flex;align-items:center;gap:6px;">
                        <span class="student-bar"><span class="student-bar-fill" style="width:${s.progressPct}%"></span></span>
                        <strong>${s.progressPct}%</strong>
                    </span>
                </div>
            `).join('');

            return `
                <div class="course-card" role="listitem" tabindex="0" aria-label="${course.course}: ${course.avgProgress}% average progress">
                    <div class="course-card-name" title="${escapeHtml(course.course)}">${escapeHtml(course.course)}</div>
                    <div class="course-card-meta">
                        <span>${course.totalSkills} skills</span>
                        <span>${course.activeStudents} student${course.activeStudents !== 1 ? 's' : ''}</span>
                    </div>
                    <div class="course-card-bar">
                        <div class="course-card-bar-fill" style="width: ${course.avgProgress}%"></div>
                    </div>
                    <div class="course-card-stats">
                        <span>Avg: <strong>${course.avgProgress}%</strong></span>
                        <span><strong>${course.totalMastered}</strong> mastered</span>
                    </div>
                    ${studentRows ? `
                        <div class="course-card-expand">
                            ${studentRows}
                            ${course.students.length > 5 ? `<div style="font-size:var(--text-xs);color:var(--color-text-muted);margin-top:4px;">+${course.students.length - 5} more</div>` : ''}
                        </div>
                    ` : ''}
                </div>
            `;
        }).join('');

        // Toggle expand on click
        container.querySelectorAll('.course-card').forEach(card => {
            card.addEventListener('click', () => {
                card.classList.toggle('expanded');
            });
            card.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') card.classList.toggle('expanded');
            });
        });
    }

    // Initialize insights tab (lazy load on first visit)
    initializeInsightsTab();

    // ============================================
    // FIX RIGHT SIDEBAR - Real computed stats
    // ============================================

    function updateRightSidebar(students) {
        const m = TeacherMetrics.classMetrics(students);
        const setText = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
        setText('summary-logins', m.activeToday);
        let masteredThisWeek = 0;
        const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
        const milestones = [];
        students.forEach(s => {
            const name = `${s.firstName || ''} ${s.lastName || ''}`.trim() || s.username;
            ((s.skillSummary && s.skillSummary.recentlyMastered) || []).forEach(r => {
                const at = new Date(r.masteredDate).getTime();
                if (at > weekAgo) masteredThisWeek++;
                milestones.push({ name, skill: r.name || r.skillId, date: at });
            });
        });
        setText('summary-problems', masteredThisWeek);
        setText('summary-time', m.minutesByWeek[0].toLocaleString());

        const milestonesDiv = document.getElementById('recent-milestones');
        if (!milestonesDiv) return;
        milestones.sort((a, b) => b.date - a.date);
        const recentMilestones = milestones.slice(0, 5);
        if (recentMilestones.length > 0) {
            milestonesDiv.innerHTML = recentMilestones.map(ms => `
                <div class="milestone-item">
                    <span class="milestone-icon" aria-hidden="true">&#127942;</span>
                    <div class="milestone-content">
                        <div class="milestone-student">${escapeHtml(ms.name)}</div>
                        <div class="milestone-text">Mastered ${escapeHtml(ms.skill)}</div>
                    </div>
                </div>
            `).join('');
        } else {
            milestonesDiv.innerHTML = '<span class="milestone-empty">No skills mastered in the last 30 days</span>';
        }
    }
});