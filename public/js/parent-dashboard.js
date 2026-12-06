// public/js/parent-dashboard.js
// 3x Better: Toast system, parallel loading, skill mastery ring, weekly summary,
// growth sparkline, copy-to-clipboard, skeleton loading, accessibility improvements.

document.addEventListener("DOMContentLoaded", async () => {

    // ============================================
    // UPGRADE / TRIAL PROMPT
    // Deep-linked from the "your child hit their free limit" email
    // (parent-dashboard.html?upgrade=1). Gives the parent — the card holder —
    // a one-click way to start the child's 7-day Mathmatix+ trial.
    // ============================================
    (function initParentUpgradePrompt() {
        const params = new URLSearchParams(window.location.search);

        async function startTrial(btn) {
            if (btn) { btn.disabled = true; btn.textContent = 'Starting…'; }
            try {
                const res = await csrfFetch('/api/billing/create-checkout-session', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ pack: 'unlimited', trial: true }), credentials: 'include'
                });
                const data = await res.json();
                if (data && data.url) { window.location.href = data.url; return; }
                throw new Error((data && data.message) || 'checkout failed');
            } catch (e) {
                if (typeof showToast === 'function') showToast('Could not start checkout. Please try again.', 'error');
                if (btn) { btn.disabled = false; btn.textContent = 'Start 7-day free trial'; }
            }
        }

        function openUpgrade() {
            if (document.getElementById('parent-upgrade-modal')) return;
            const modal = document.createElement('div');
            modal.id = 'parent-upgrade-modal';
            modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;z-index:10000;';
            modal.innerHTML = `
                <div style="background:#fff;border-radius:16px;padding:32px;max-width:420px;width:92%;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,0.3);">
                    <h2 style="margin:0 0 8px;color:#0d9488;">Unlock unlimited tutoring</h2>
                    <p style="color:#555;margin:0 0 16px;line-height:1.5;">Give your child unlimited 24/7 AI tutoring, voice sessions, and homework help. Free for 7 days, then $9.95/month. Cancel anytime.</p>
                    <button id="parent-start-trial" style="background:#0d9488;color:#fff;border:none;padding:14px 28px;border-radius:10px;font-size:16px;font-weight:700;cursor:pointer;width:100%;">Start 7-day free trial</button>
                    <button id="parent-upgrade-close" style="background:transparent;color:#888;border:none;padding:10px;cursor:pointer;font-size:13px;width:100%;margin-top:8px;">Maybe later</button>
                    <div style="color:#999;font-size:12px;margin-top:10px;">Card required. We'll remind you before the trial ends — no surprise charges.</div>
                </div>`;
            document.body.appendChild(modal);
            document.getElementById('parent-start-trial').addEventListener('click', (e) => startTrial(e.currentTarget));
            const close = () => modal.remove();
            document.getElementById('parent-upgrade-close').addEventListener('click', close);
            modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
        }

        // Auto-open when the parent arrives from the email deep link.
        if (params.get('upgrade') === '1') openUpgrade();
        // Expose a hook so any "Upgrade" button on the page can reuse it.
        window.openParentUpgrade = openUpgrade;
    })();

    // ============================================
    // TRANSLATION LOOKUP
    // For strings this file injects at runtime. The static markup carries
    // data-i18n attributes, but anything written here lands after apply() has
    // already run — and several of these overwrite a tagged element, so without
    // the lookup they quietly revert a translated page to English.
    // Falls back to the English literal: a missing key must never blank the UI.
    // ============================================

    function t(key, fallback) {
        const translated = window.MathmatixI18n && window.MathmatixI18n.t(key);
        return translated || fallback;
    }

    // Built as a node rather than an HTML string: these are translated strings,
    // and apostrophes/ampersands in them have no business being parsed as markup.
    function setChatPlaceholder(key, fallback) {
        if (!parentChatContainer) return;
        const p = document.createElement('p');
        p.className = 'text-gray-500 text-center py-2';
        p.textContent = t(key, fallback);
        parentChatContainer.replaceChildren(p);
    }

    // ============================================
    // TOAST NOTIFICATION SYSTEM
    // ============================================

    function showToast(message, type = 'info', duration = 4000) {
        const container = document.getElementById('toast-container');
        if (!container) return;

        const icons = {
            success: 'fa-check-circle',
            error: 'fa-exclamation-circle',
            warning: 'fa-exclamation-triangle',
            info: 'fa-info-circle'
        };

        const toast = document.createElement('div');
        toast.className = `toast toast-${type}`;
        toast.setAttribute('role', 'alert');
        toast.innerHTML = `
            <i class="fas ${icons[type] || icons.info} toast-icon"></i>
            <span>${message}</span>
            <button class="toast-close" aria-label="Dismiss notification">&times;</button>
        `;

        toast.querySelector('.toast-close').addEventListener('click', () => {
            toast.classList.add('toast-exit');
            setTimeout(() => toast.remove(), 300);
        });

        container.appendChild(toast);

        if (duration > 0) {
            setTimeout(() => {
                if (toast.parentElement) {
                    toast.classList.add('toast-exit');
                    setTimeout(() => toast.remove(), 300);
                }
            }, duration);
        }
    }

    // ============================================
    // COPY TO CLIPBOARD
    // ============================================

    function setupCopyButtons() {
        const copyBtn = document.getElementById('copy-code-btn');
        const mobileCopyBtn = document.getElementById('mobile-copy-code-btn');

        function handleCopy(btn) {
            if (!btn) return;
            btn.addEventListener('click', async () => {
                const codeEl = document.getElementById('generated-code-value');
                const code = codeEl ? codeEl.textContent.trim() : '';
                if (!code) return;

                try {
                    await navigator.clipboard.writeText(code);
                    btn.classList.add('copied');
                    const originalHTML = btn.innerHTML;
                    btn.innerHTML = '<i class="fas fa-check"></i> Copied!';
                    showToast('Invite code copied to clipboard!', 'success', 3500);
                    setTimeout(() => {
                        btn.classList.remove('copied');
                        btn.innerHTML = originalHTML;
                    }, 3500);
                } catch (err) {
                    // Fallback for older browsers
                    const textArea = document.createElement('textarea');
                    textArea.value = code;
                    textArea.style.position = 'fixed';
                    textArea.style.opacity = '0';
                    document.body.appendChild(textArea);
                    textArea.select();
                    document.execCommand('copy');
                    document.body.removeChild(textArea);
                    btn.classList.add('copied');
                    const originalHTML = btn.innerHTML;
                    btn.innerHTML = '<i class="fas fa-check"></i> Copied!';
                    showToast('Invite code copied!', 'success', 3500);
                    setTimeout(() => {
                        btn.classList.remove('copied');
                        btn.innerHTML = originalHTML;
                    }, 3500);
                }
            });
        }

        handleCopy(copyBtn);
        handleCopy(mobileCopyBtn);
    }

    // ============================================
    // SKELETON LOADING
    // ============================================

    function showChildrenSkeleton() {
        if (!childrenListContainer) return;
        childrenListContainer.innerHTML = `
            <div class="skeleton skeleton-card" style="height: 200px; margin-bottom: 15px;"></div>
            <div class="skeleton skeleton-card" style="height: 200px; margin-bottom: 15px;"></div>
        `;
    }

    function hideChildrenSkeleton() {
        const skeletons = childrenListContainer?.querySelectorAll('.skeleton');
        if (skeletons) skeletons.forEach(s => s.remove());
    }

    // ============================================
    // SVG SKILL MASTERY RING
    // ============================================

    // Translate a dashboard string into the parent's language (i18n.js, which on
    // this page follows parentLanguage). English fallback when a key is missing.
    // `n` picks the `_one` key for a count of 1; {placeholders} fill from params.
    function tr(key, english, params, n) {
        const I = window.MathmatixI18n;
        let text = null;
        if (I && n === 1) text = I.t(key + '_one');
        if (!text && I) text = I.t(key);
        if (!text) text = english;
        return params ? text.replace(/\{(\w+)\}/g, (m, k) => (params[k] != null ? params[k] : '')) : text;
    }

    // Accessible confirm on the page's own theme (native <dialog>: focus moves in,
    // Escape cancels). Resolves true only on the confirm button.
    function confirmDialog({ title, message, confirmText, cancelText }) {
        return new Promise((resolve) => {
            const dlg = document.createElement('dialog');
            dlg.className = 'mm-confirm-dialog';
            dlg.setAttribute('aria-labelledby', 'mm-confirm-title');
            dlg.innerHTML = `
                <h2 id="mm-confirm-title">${escText(title)}</h2>
                <p>${escText(message)}</p>
                <div class="mm-confirm-actions">
                    <button type="button" class="btn mm-confirm-cancel">${escText(cancelText)}</button>
                    <button type="button" class="btn btn-primary mm-confirm-ok">${escText(confirmText)}</button>
                </div>`;
            document.body.appendChild(dlg);
            let result = false;
            dlg.querySelector('.mm-confirm-ok').addEventListener('click', () => { result = true; dlg.close(); });
            dlg.querySelector('.mm-confirm-cancel').addEventListener('click', () => dlg.close());
            dlg.addEventListener('close', () => { dlg.remove(); resolve(result); });
            dlg.showModal();
            dlg.querySelector('.mm-confirm-ok').focus();
        });
    }

    // "Add a child": one question, one path each (desktop panel and the mobile
    // drawer share the markup pattern). Yes → link their account with the code
    // from their tutor; No → an invite code + a sign-up link with it pre-filled.
    document.querySelectorAll('[data-add-child]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const scope = btn.closest('.add-child-panel');
            if (!scope) return;
            scope.querySelectorAll('[data-add-child]').forEach((b) => {
                const on = b === btn;
                b.setAttribute('aria-expanded', String(on));
                b.classList.toggle('is-selected', on);
            });
            scope.querySelectorAll('.add-child-path').forEach((path) => {
                path.hidden = path.dataset.path !== btn.dataset.addChild;
            });
            const firstField = scope.querySelector(`.add-child-path[data-path="${btn.dataset.addChild}"] input, .add-child-path[data-path="${btn.dataset.addChild}"] button`);
            if (firstField) firstField.focus();
        });
    });

    // Settings live behind the header gear on desktop (they used to hold a whole
    // column permanently). Phones keep the bottom-nav Settings drawer.
    const settingsDialog = document.getElementById('parent-settings-dialog');
    const openSettingsBtn = document.getElementById('open-settings-btn');
    if (settingsDialog && openSettingsBtn) {
        openSettingsBtn.addEventListener('click', () => {
            settingsDialog.showModal();
            openSettingsBtn.setAttribute('aria-expanded', 'true');
        });
        settingsDialog.addEventListener('close', () => {
            openSettingsBtn.setAttribute('aria-expanded', 'false');
            openSettingsBtn.focus();
        });
        settingsDialog.querySelector('[data-close-settings]')?.addEventListener('click', () => settingsDialog.close());
        // Click on the backdrop closes it.
        settingsDialog.addEventListener('click', (e) => { if (e.target === settingsDialog) settingsDialog.close(); });
    }

    function escText(v) {
        return String(v == null ? '' : v).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    }

    // Skills the child has PRACTICED, split by state, with placed-out skills
    // stated apart — placement isn't mastery the child earned here
    // (server: utils/parentSkillPicture.js).
    function buildSkillMasteryRing(skillsSummary) {
        const mastered = skillsSummary?.mastered || 0;
        const learning = skillsSummary?.learning || 0;
        const needsReview = skillsSummary?.needsReview || 0;
        const placedOut = skillsSummary?.placedOut || 0;
        const practiced = skillsSummary?.practiced ?? (mastered + learning);
        // needs-review skills are practiced skills too; the ring shows each once.
        const inProgress = Math.max(0, practiced - mastered - needsReview);
        const total = mastered + inProgress + needsReview;

        const placedLine = placedOut > 0
            ? `<div class="skill-legend-item" style="color: var(--color-text-muted);" title="${escText(tr('parent.ring.placedOutTip', 'Skills the placement test showed are already known — not practiced here'))}">
                   <span class="skill-legend-dot" style="background: #bdc3c7;"></span>
                   <span>${escText(tr('parent.ring.placedOut', '{n} placed out (placement test)', { n: placedOut }))}</span>
               </div>`
            : '';

        if (total === 0) {
            return placedOut > 0
                ? `<div class="skill-mastery-container"><div class="skill-legend">${placedLine}
                     <div class="skill-legend-item" style="color: var(--color-text-muted);"><span>${escText(tr('parent.ring.noneYet', 'No skills practiced yet'))}</span></div></div></div>`
                : '';
        }

        const radius = 32;
        const circumference = 2 * Math.PI * radius;
        const masteredLen = (mastered / total) * circumference;
        const learningLen = (inProgress / total) * circumference;
        const reviewLen = (needsReview / total) * circumference;
        const arc = (len, offset, color) => len > 0
            ? `<circle cx="40" cy="40" r="${radius}" fill="none" stroke="${color}" stroke-width="8"
                   stroke-dasharray="${len} ${circumference - len}" stroke-dashoffset="${-offset}"
                   transform="rotate(-90 40 40)" stroke-linecap="round"/>`
            : '';
        const summary = tr('parent.ring.summary', '{total} practiced skills: {mastered} mastered, {inProgress} in progress, {review} need review',
            { total, mastered, inProgress, review: needsReview });

        return `
            <div class="skill-mastery-container">
                <div class="skill-ring-wrapper">
                    <svg viewBox="0 0 80 80" width="80" height="80" role="img" aria-label="${summary}">
                        <circle cx="40" cy="40" r="${radius}" fill="none" stroke="#e9ecef" stroke-width="8"/>
                        ${arc(masteredLen, 0, '#27ae60')}
                        ${arc(learningLen, masteredLen, '#3498db')}
                        ${arc(reviewLen, masteredLen + learningLen, '#f39c12')}
                    </svg>
                    <div class="skill-ring-center" aria-hidden="true">
                        <div class="skill-ring-number">${total}</div>
                        <div class="skill-ring-label">${escText(tr('parent.ring.practiced', 'practiced'))}</div>
                    </div>
                </div>
                <div class="skill-legend">
                    <div class="skill-legend-item">
                        <span class="skill-legend-dot" style="background: #27ae60;"></span>
                        <span>${escText(tr('parent.ring.mastered', '{n} mastered', { n: mastered }))}</span>
                    </div>
                    <div class="skill-legend-item">
                        <span class="skill-legend-dot" style="background: #3498db;"></span>
                        <span>${escText(tr('parent.ring.inProgress', '{n} in progress', { n: inProgress }))}</span>
                    </div>
                    <div class="skill-legend-item">
                        <span class="skill-legend-dot" style="background: #f39c12;"></span>
                        <span>${escText(tr('parent.ring.needsReview', '{n} need review', { n: needsReview }, needsReview))}</span>
                    </div>
                    ${placedLine}
                </div>
            </div>
        `;
    }

    // School grade, courses, and placement — labeled, because the stored
    // mathCourse is the screener's assessed level, not the class the child is in.
    function buildProfileLine(progress) {
        const p = progress.profile || {};
        const parts = [];
        const g = progress.gradeLevel;
        if (g != null && g !== '') {
            parts.push(/^\d{1,2}$/.test(String(g))
                ? escText(tr('parent.profile.grade', 'Grade {g}', { g }))
                : /^(k|kindergarten)$/i.test(String(g)) ? escText(tr('parent.profile.kindergarten', 'Kindergarten')) : escText(p.schoolGrade || g));
        }
        if (p.courses && p.courses.length) parts.push(escText(tr('parent.profile.courses', 'Courses: {list}', { list: p.courses.join(', ') }, p.courses.length)));
        if (p.placement && p.placement.level) {
            const when = p.placement.date
                ? ` (${new Date(p.placement.date).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })})`
                : '';
            parts.push(escText(tr('parent.profile.placement', 'Placement: {level} level', { level: p.placement.level })) + escText(when));
        }
        if (progress.streak && progress.streak.current > 0) {
            parts.push(escText(tr('parent.profile.streak', '{n}-day streak', { n: progress.streak.current })));
        }
        parts.push(escText(tr('parent.profile.minTotal', '{n} min total', { n: progress.totalActiveTutoringMinutes || 0 })));
        return parts.join(' · ');
    }

    // ============================================
    // WEEKLY SUMMARY CARD
    // ============================================

    function buildWeeklySummary(weeklyStats) {
        if (!weeklyStats) return '';
        // null when no answers were graded — never "0%" for zero problems.
        const accuracy = typeof weeklyStats.accuracy === 'number' ? weeklyStats.accuracy : null;
        const problems = weeklyStats.problemsAttempted || 0;
        const minutes = weeklyStats.activeMinutes || 0;
        const sessions = weeklyStats.sessionCount || 0;

        // Don't show if no activity
        if (problems === 0 && minutes === 0 && sessions === 0) {
            return `
                <div class="weekly-summary" style="justify-content: center;">
                    <div style="grid-column: 1 / -1; text-align: center; color: var(--color-text-muted); font-size: 0.85em; padding: 8px;">
                        <i class="fas fa-calendar-week"></i> ${escText(tr('parent.week.none', 'No activity in the last 7 days'))}
                    </div>
                </div>
            `;
        }

        return `
            <div class="weekly-summary-period" style="font-size: 0.75em; color: var(--color-text-muted); margin: 4px 0 2px;">${escText(tr('parent.week.last7', 'Last 7 days'))}</div>
            <div class="weekly-summary" role="region" aria-label="${escText(tr('parent.week.last7', 'Last 7 days'))}">
                <div class="weekly-stat">
                    <div class="weekly-stat-value">${sessions}</div>
                    <div class="weekly-stat-label">${escText(tr('parent.stat.sessions', 'Sessions'))}</div>
                </div>
                <div class="weekly-stat">
                    <div class="weekly-stat-value">${problems === 0 && sessions > 0 ? '—' : problems}</div>
                    <div class="weekly-stat-label"${problems === 0 && sessions > 0 ? ` title="${escText(tr('parent.stat.problemsUntracked', 'No answers were checked in these sessions'))}"` : ''}>${escText(tr('parent.stat.problems', 'Problems'))}</div>
                </div>
                <div class="weekly-stat">
                    <div class="weekly-stat-value">${accuracy === null ? '—' : accuracy + '%'}</div>
                    <div class="weekly-stat-label">${escText(tr('parent.stat.accuracy', 'Accuracy'))}</div>
                </div>
                <div class="weekly-stat">
                    <div class="weekly-stat-value">${Math.round(minutes)}</div>
                    <div class="weekly-stat-label">${escText(tr('parent.stat.minutes', 'Minutes'))}</div>
                </div>
            </div>
        `;
    }

    // ============================================
    // GROWTH TREND SPARKLINE
    // ============================================

    function buildGrowthSparkline(growthData) {
        if (!growthData || !growthData.history || growthData.history.length < 2) return '';

        const history = growthData.history;
        const totalGrowth = growthData.totalGrowth || 0;
        const isPositive = totalGrowth >= 0;

        // Build SVG sparkline
        const width = 260;
        const height = 40;
        const padding = 4;

        // Extract theta values (cumulative)
        let runningTheta = 0;
        const points = history.map((h, i) => {
            runningTheta += (h.thetaChange || 0);
            return runningTheta;
        });

        const minVal = Math.min(...points);
        const maxVal = Math.max(...points);
        const range = maxVal - minVal || 1;

        const coords = points.map((val, i) => {
            const x = padding + (i / (points.length - 1)) * (width - 2 * padding);
            const y = height - padding - ((val - minVal) / range) * (height - 2 * padding);
            return `${x},${y}`;
        });

        const polyline = coords.join(' ');
        const strokeColor = isPositive ? '#27ae60' : '#e74c3c';
        const fillColor = isPositive ? 'rgba(39,174,96,0.1)' : 'rgba(231,76,60,0.1)';

        // Create fill polygon (area under curve)
        const firstX = padding;
        const lastX = padding + (width - 2 * padding);
        const fillPoints = `${firstX},${height} ${polyline} ${lastX},${height}`;

        const badgeColor = isPositive ? 'background: #d5f5e3; color: #1e8449;' : 'background: #fadbd8; color: #c0392b;';
        const badgeText = isPositive
            ? `<i class="fas fa-arrow-up"></i> +${Math.abs(totalGrowth).toFixed(2)}`
            : `<i class="fas fa-arrow-down"></i> ${totalGrowth.toFixed(2)}`;

        return `
            <div class="growth-sparkline-container">
                <div class="growth-sparkline-header">
                    <span class="growth-sparkline-title"><i class="fas fa-chart-line"></i> Growth Trend</span>
                    <span class="growth-sparkline-badge" style="${badgeColor}">${badgeText}</span>
                </div>
                <svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" preserveAspectRatio="none" aria-label="Growth trend chart showing ${history.length} data points">
                    <polygon points="${fillPoints}" fill="${fillColor}"/>
                    <polyline points="${polyline}" fill="none" stroke="${strokeColor}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
                    <!-- Latest point dot -->
                    <circle cx="${coords[coords.length - 1].split(',')[0]}" cy="${coords[coords.length - 1].split(',')[1]}" r="3" fill="${strokeColor}"/>
                </svg>
                <div style="font-size: 0.72em; color: var(--color-text-muted); margin-top: 4px;">
                    ${history.length} growth check${history.length !== 1 ? 's' : ''} completed
                </div>
            </div>
        `;
    }

    // --- Dashboard Elements ---
    const childrenListContainer = document.getElementById("children-list-container");
    const loadingChildren = document.getElementById("loading-children");
    const generateCodeBtn = document.getElementById("generate-code-btn");
    const inviteCodeOutput = document.getElementById("invite-code-output");
    const generatedCodeValue = document.getElementById("generated-code-value");
    const codeExpiresAt = document.getElementById("code-expires-at");
    const linkStudentForm = document.getElementById("link-student-form");
    const studentLinkCodeInput = document.getElementById("studentLinkCode");
    const linkStudentMessage = document.getElementById("link-student-message");

    // --- Parent Settings Elements ---
    const parentSettingsForm = document.getElementById("parent-settings-form");
    const settingsSaveMessage = document.getElementById("settings-save-message");

    // --- Parent Chat Widget Elements ---
    const childSelector = document.getElementById("childSelector");
    const parentChatContainer = document.getElementById("parent-chat-container-inner");
    const parentUserInput = document.getElementById("parent-user-input");
    const parentSendButton = document.getElementById("parent-send-button");
    const parentThinkingIndicator = document.getElementById("parent-thinking-indicator");

    let children = []; // Stores linked children data
    let selectedChild = null; // Stores the currently selected child for chat
    let currentParentId = null; // Store the parent's ID

    const PARENT_CHAT_MAX_MESSAGE_LENGTH = 1800;

    // Tutor configuration (simplified for parent dashboard)
    const TUTOR_CONFIG = {
        "bob": { name: "Bob", image: "bob.png" },
        "maya": { name: "Maya", image: "maya.png" },
        "ms-maria": { name: "Ms. Maria", image: "ms-maria.png" },
        "mr-nappier": { name: "Mr. Nappier", image: "mr-nappier.png" },
        "ms-rashida": { name: "Ms. Rashida", image: "ms-rashida-v2.png" },
        "mr-sierawski": { name: "Mr. Sierawski", image: "mr-sierawski-v2.png" },
        "prof-davies": { name: "Prof. Davies", image: "prof-davies-v2.png" },
        "ms-alex": { name: "Ms. Alex", image: "ms-alex-v2.png" },
        "mr-lee": { name: "Mr. Lee", image: "mr-lee-v2.png" },
        "mr-wiggles": { name: "Mr. Wiggles", image: "mr-wiggles-v2.png" },
        "dr-g": { name: "Dr. G", image: "dr-g-v2.png" },
        "default": { name: "Math Tutor", image: "default-tutor.png" }
    };

    // --- Authenticate and Load Parent User Data ---
    async function loadParentUser() {
        try {
            const res = await fetch("/user", { credentials: 'include' });
            if (!res.ok) {
                showToast("Session expired. Please log in again.", "warning");
                setTimeout(() => { window.location.href = "/login.html"; }, 1500);
                return null;
            }
            const data = await res.json();
            currentParentId = data.user._id;
            return data.user;
        } catch (error) {
            console.error("ERROR: Failed to load parent user data:", error);
            showToast("Could not load session. Redirecting to login...", "error");
            setTimeout(() => { window.location.href = "/login.html"; }, 1500);
            return null;
        }
    }

    // Current tutor info for chat bubbles
    let currentTutorInfo = { name: 'Math Tutor', image: 'default-tutor.png' };

    // --- Markdown rendering for AI messages (matches main chat) ---
    function renderParentMarkdown(text) {
        if (typeof marked === 'undefined' || !marked.parse) {
            // Fallback: escape HTML
            const div = document.createElement('div');
            div.textContent = text;
            return div.innerHTML;
        }

        // Protect LaTeX blocks from markdown parsing
        const blocks = [];
        let processed = text
            .replace(/\\\[([\s\S]*?)\\\]/g, (m) => { blocks.push(m); return `@@LB${blocks.length - 1}@@`; })
            .replace(/\\\(([\s\S]*?)\\\)/g, (m) => { blocks.push(m); return `@@LB${blocks.length - 1}@@`; });

        let html = marked.parse(processed, { breaks: true });

        // Restore LaTeX blocks
        blocks.forEach((b, i) => { html = html.replace(`@@LB${i}@@`, b); });

        // Sanitize
        if (typeof DOMPurify !== 'undefined') {
            html = DOMPurify.sanitize(html, {
                ALLOWED_TAGS: ['p', 'br', 'strong', 'em', 'u', 'code', 'pre', 'ul', 'ol', 'li',
                               'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'a', 'span', 'div', 'blockquote'],
                ALLOWED_ATTR: ['href', 'class', 'target', 'rel', 'style']
            });
        }

        return html;
    }

    // --- MathJax rendering helper ---
    function renderParentMath(element) {
        if (window.MathJax && window.MathJax.typesetPromise) {
            window.MathJax.typesetPromise([element]).catch(() => {});
        } else if (window.ensureMathJax) {
            window.ensureMathJax().then(() => {
                if (window.MathJax && window.MathJax.typesetPromise) {
                    window.MathJax.typesetPromise([element]).catch(() => {});
                }
            });
        }
    }

    // --- Helper for appending messages to parent chat widget ---
    function appendParentMessage(sender, text, tutorInfo = null) {
        // Update tutor info if provided
        if (tutorInfo && tutorInfo.tutorName) {
            currentTutorInfo = { name: tutorInfo.tutorName, image: tutorInfo.tutorImage || 'default-tutor.png' };
        }

        const container = document.createElement("div");
        container.className = `message-container ${sender}`;

        if (sender === 'user') {
            container.setAttribute('aria-label', 'Your message');
        } else {
            container.setAttribute('aria-label', `Message from ${currentTutorInfo.name}`);
        }

        // Create avatar for AI messages
        if (sender === 'ai') {
            const avatar = document.createElement("div");
            avatar.className = 'message-avatar';

            const avatarImg = document.createElement("img");
            avatarImg.src = `/images/tutor_avatars/${currentTutorInfo.image}`;
            avatarImg.alt = currentTutorInfo.name;
            avatarImg.loading = 'lazy';
            avatarImg.onerror = () => { avatarImg.src = '/images/tutor_avatars/default-tutor.png'; };

            avatar.appendChild(avatarImg);
            container.appendChild(avatar);
        }

        const msg = document.createElement("div");
        msg.className = `message ${sender} message-widget`;

        // Render content: markdown + math for AI, plain text for user
        if (sender === 'ai') {
            msg.innerHTML = renderParentMarkdown(text);
        } else {
            msg.textContent = text;
        }

        container.appendChild(msg);

        parentChatContainer.appendChild(container);
        parentChatContainer.scrollTop = parentChatContainer.scrollHeight;

        // Render math in AI messages
        if (sender === 'ai') {
            setTimeout(() => renderParentMath(msg), 0);
        }
    }

    // --- Update Tutor Avatar Display ---
    function updateTutorAvatar(child) {
        const tutorAvatarContainer = document.getElementById('tutor-avatar-container');
        const tutorAvatarImg = document.getElementById('tutor-avatar-img');
        const tutorNameDisplay = document.getElementById('tutor-name');

        if (!child || !child.selectedTutorId) {
            // Reset to default tutor
            currentTutorInfo = { name: 'Math Tutor', image: 'default-tutor.png' };
            if (tutorAvatarContainer) tutorAvatarContainer.style.display = 'none';
            return;
        }

        const tutorId = child.selectedTutorId;
        const tutor = TUTOR_CONFIG[tutorId] || TUTOR_CONFIG['default'];

        // Update current tutor info for chat bubbles
        currentTutorInfo = { name: tutor.name, image: tutor.image };

        if (tutorAvatarImg) {
            tutorAvatarImg.src = `/images/tutor_avatars/${tutor.image}`;
            tutorAvatarImg.alt = tutor.name;
        }
        if (tutorNameDisplay) tutorNameDisplay.textContent = tutor.name;
        if (tutorAvatarContainer) tutorAvatarContainer.style.display = 'block';
    }

    // --- Load children with PARALLEL progress fetching ---
    async function loadChildren() {
        if (loadingChildren) loadingChildren.style.display = 'block';
        showChildrenSkeleton();
        if (childSelector) childSelector.innerHTML = '<option value="">Select Child</option>';

        try {
            // Step 1: Fetch the list of linked children
            const childrenRes = await fetch("/api/parent/children", { credentials: 'include' });
            if (!childrenRes.ok) {
                if (childrenRes.status === 401 || childrenRes.status === 403) {
                    window.location.href = "/login.html";
                }
                throw new Error(`HTTP error! status: ${childrenRes.status}`);
            }
            const fetchedChildren = await childrenRes.json();
            children = fetchedChildren;

            if (loadingChildren) loadingChildren.style.display = 'none';

            if (children.length === 0) {
                childrenListContainer.innerHTML = `
                    <div style="text-align: center; padding: 40px 20px;">
                        <i class="fas fa-users" style="font-size: 3em; color: var(--color-primary-bg, #d6eaf8); margin-bottom: 16px; display: block;"></i>
                        <h3 style="font-size: 1.1em; color: var(--color-text, #2c3e50); margin-bottom: 8px;">No children linked yet</h3>
                        <p style="color: var(--color-text-muted, #7f8c8d); font-size: 0.9em; margin-bottom: 20px; max-width: 300px; margin-left: auto; margin-right: auto;">
                            Generate an invite code or enter your child's link code to get started.
                        </p>
                        <button class="btn btn-primary" onclick="document.getElementById('generate-code-btn')?.click()">
                            <i class="fas fa-plus"></i> Generate Invite Code
                        </button>
                    </div>`;
                if (childSelector) childSelector.disabled = true;
                if (parentUserInput) parentUserInput.disabled = true;
                if (parentSendButton) parentSendButton.disabled = true;
                return;
            }

            // Step 2: Populate dropdown
            children.forEach((child, i) => {
                const option = document.createElement('option');
                option.value = child._id;
                option.textContent = `${child.firstName} ${child.lastName}`;
                childSelector.appendChild(option);
                if (i === 0) {
                    selectedChild = child;
                    childSelector.value = child._id;
                    updateTutorAvatar(selectedChild);
                }
            });

            if (childSelector) childSelector.disabled = false;
            if (parentUserInput) parentUserInput.disabled = false;
            if (parentSendButton) parentSendButton.disabled = false;
            setChatPlaceholder('parent.askAboutProgress', 'Select a child and ask a question about their progress.');

            // Step 3: PARALLEL fetch — progress + growth for all children at once
            childrenListContainer.innerHTML = '';
            renderConsentRequests(children.filter(c => c.needsParentConsent));

            const progressPromises = children.map(async (child) => {
                try {
                    // Fetch progress and growth data in parallel per child
                    const [progressRes, growthRes] = await Promise.all([
                        fetch(`/api/parent/child/${child._id}/progress`, { credentials: 'include' }),
                        fetch(`/api/parent/child/${child._id}/growth-history`, { credentials: 'include' })
                    ]);

                    const progress = progressRes.ok ? await progressRes.json() : null;
                    const growthData = growthRes.ok ? await growthRes.json() : null;

                    return { child, progress, growthData, error: progress ? null : 'Failed to load' };
                } catch (err) {
                    console.error(`Could not fetch data for child ${child._id}:`, err);
                    return { child, progress: null, growthData: null, error: err.message };
                }
            });

            const results = await Promise.all(progressPromises);

            // Render all cards in order
            results.forEach(({ child, progress, growthData, error }) => {
                if (progress) {
                    renderChildCard(progress, growthData);
                } else {
                    const errorCard = document.createElement('div');
                    errorCard.className = 'child-card';
                    errorCard.innerHTML = `
                        <h3>${child.firstName} ${child.lastName}</h3>
                        <p style="color: var(--color-danger); font-size: 0.9em;">
                            <i class="fas fa-exclamation-triangle"></i> Could not load progress data.
                            <button class="btn btn-tertiary" style="margin-top: 8px; font-size: 0.85em;" onclick="location.reload()">
                                <i class="fas fa-redo"></i> Retry
                            </button>
                        </p>
                    `;
                    childrenListContainer.appendChild(errorCard);
                }
            });

        } catch (error) {
            console.error("Parent dashboard error fetching children list:", error);
            if (loadingChildren) loadingChildren.style.display = 'none';
            childrenListContainer.innerHTML = `
                <div style="text-align: center; padding: 20px; color: var(--color-danger);">
                    <i class="fas fa-exclamation-triangle" style="font-size: 2em; margin-bottom: 10px; display: block;"></i>
                    <p>Failed to load children data.</p>
                    <button class="btn btn-primary" style="margin-top: 12px;" onclick="location.reload()">
                        <i class="fas fa-redo"></i> Refresh Page
                    </button>
                </div>
            `;
        }
    }

    // A child under 13 is locked out of the tutor until a parent approves.
    // The approval used to exist only as an emailed link; a parent sitting on
    // this page, with the child beside them and blocked, had nothing to press.
    function renderConsentRequests(waiting) {
        waiting.forEach((child) => {
            const card = document.createElement('div');
            card.className = 'child-card consent-request';
            card.setAttribute('role', 'region');
            card.setAttribute('aria-label', 'Approval needed');
            card.style.cssText = 'border:2px solid #b45309;background:#fffbeb;color:#1f2937;';

            const h = document.createElement('h3');
            h.style.cssText = 'color:#92400e;margin:0 0 8px;';
            h.textContent = `${child.firstName} is waiting for your approval`;
            const p = document.createElement('p');
            p.style.cssText = 'color:#1f2937;font-size:0.95em;margin:0 0 12px;';
            p.textContent = `${child.firstName} is under 13, so the tutor stays locked until a parent says yes. `
                + 'By approving, you agree that Mathmatix may collect and use your child\'s information to tutor them, as described in our ';
            const a = document.createElement('a');
            a.href = '/privacy.html'; a.target = '_blank'; a.rel = 'noopener';
            a.textContent = 'Privacy Policy';
            p.appendChild(a);
            p.appendChild(document.createTextNode('. You can withdraw approval at any time.'));

            const btn = document.createElement('button');
            btn.className = 'btn btn-primary';
            btn.type = 'button';
            btn.textContent = `Approve ${child.firstName}'s account`;
            const note = document.createElement('p');
            note.setAttribute('role', 'status');
            note.style.cssText = 'color:#1f2937;font-size:0.9em;margin:10px 0 0;';

            if (!child.parentEmailVerified) {
                btn.disabled = true;
                note.textContent = 'First confirm your own email address — open the link we sent you when you signed up, then reload this page.';
            }

            btn.addEventListener('click', async () => {
                btn.disabled = true;
                note.textContent = 'Saving…';
                try {
                    const res = await csrfFetch('/api/consent/grant/parent', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        credentials: 'include',
                        body: JSON.stringify({ studentId: child._id })
                    });
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok || !data.success) throw new Error(data.message || 'Could not save your approval.');
                    card.style.cssText = 'border:2px solid #047857;background:#ecfdf5;color:#1f2937;';
                    h.style.color = '#065f46';
                    h.textContent = `${child.firstName} is approved`;
                    p.textContent = `${child.firstName} can start now — have them reload their page.`;
                    btn.remove();
                    note.textContent = '';
                } catch (err) {
                    btn.disabled = false;
                    note.textContent = err.message;
                }
            });

            card.append(h, p, btn, note);
            childrenListContainer.prepend(card);
        });
    }

    function renderChildCard(progress, growthData) {
        const card = document.createElement('div');
        card.className = 'child-card';
        card.dataset.childId = progress._id;

        // Build IEP accommodations display
        let accommodationsHTML = '';
        if (progress.iepPlan && progress.iepPlan.accommodations) {
            const accom = progress.iepPlan.accommodations;
            const activeAccommodations = [];

            if (accom.extendedTime) activeAccommodations.push('Extended Time');
            if (accom.reducedDistraction) activeAccommodations.push('Reduced Distraction');
            if (accom.calculatorAllowed) activeAccommodations.push('Calculator Allowed');
            if (accom.audioReadAloud) activeAccommodations.push('Audio Read-Aloud');
            if (accom.chunkedAssignments) activeAccommodations.push('Chunked Assignments');
            if (accom.breaksAsNeeded) activeAccommodations.push('Breaks as Needed');
            if (accom.digitalMultiplicationChart) activeAccommodations.push('Digital Multiplication Chart');
            if (accom.largePrintHighContrast) activeAccommodations.push('Large Print/High Contrast');
            if (accom.mathAnxietySupport) activeAccommodations.push('Math Anxiety Support');
            if (accom.custom && accom.custom.length > 0) {
                activeAccommodations.push(...accom.custom);
            }

            if (activeAccommodations.length > 0) {
                accommodationsHTML = `
                    <div class="iep-accommodations" style="margin-top: 12px;">
                        <strong><i class="fas fa-universal-access"></i> Active Accommodations:</strong>
                        <ul style="margin: 8px 0; padding-left: 20px; font-size: 0.9em;">
                            ${activeAccommodations.map(a => `<li>${a}</li>`).join('')}
                        </ul>
                    </div>
                `;
            }
        }

        // Build IEP goals display with progress timeline
        let goalsHTML = '';
        if (progress.iepPlan && progress.iepPlan.goals && progress.iepPlan.goals.length > 0) {
            goalsHTML = `
                <div class="iep-goals" style="margin-top: 12px;">
                    <strong><i class="fas fa-bullseye"></i> IEP Goals:</strong>
                    <div style="margin-top: 8px;">
                        ${progress.iepPlan.goals.map(goal => {
                            const statusColor = goal.status === 'completed' ? 'var(--color-success)' :
                                              goal.status === 'on-hold' ? 'var(--color-warning-dark)' : 'var(--color-primary)';
                            const progressPercent = goal.currentProgress || 0;

                            // Calculate trend from history
                            const progressHistory = (goal.history || []).filter(h => h.field === 'currentProgress');
                            const recentUpdates = progressHistory.filter(h => {
                                const d = new Date(h.date);
                                const twoWeeksAgo = new Date();
                                twoWeeksAgo.setDate(twoWeeksAgo.getDate() - 14);
                                return d >= twoWeeksAgo;
                            });
                            const recentGain = recentUpdates.reduce((sum, h) => sum + ((h.to || 0) - (h.from || 0)), 0);

                            let trendIcon = '';
                            let trendText = '';
                            if (recentUpdates.length > 0) {
                                if (recentGain > 0) {
                                    trendIcon = '<i class="fas fa-arrow-up" style="color: var(--color-success);"></i>';
                                    trendText = `+${recentGain}% in the last 2 weeks (${recentUpdates.length} update${recentUpdates.length !== 1 ? 's' : ''})`;
                                } else {
                                    trendIcon = '<i class="fas fa-minus" style="color: var(--color-warning-dark);"></i>';
                                    trendText = `No change in the last 2 weeks`;
                                }
                            } else if (progressHistory.length > 0) {
                                trendText = `${progressHistory.length} total AI-tracked update${progressHistory.length !== 1 ? 's' : ''}`;
                            } else {
                                trendText = 'AI tracking will begin as your child works on this skill';
                            }

                            // Days remaining
                            let deadlineNote = '';
                            if (goal.targetDate && goal.status === 'active') {
                                const daysLeft = Math.ceil((new Date(goal.targetDate) - new Date()) / (1000*60*60*24));
                                if (daysLeft < 0) deadlineNote = `<span style="color: var(--color-danger); font-weight:600;">${Math.abs(daysLeft)} days past target</span>`;
                                else if (daysLeft <= 14) deadlineNote = `<span style="color: var(--color-warning-dark);">${daysLeft} days remaining</span>`;
                            }

                            const statusIcon = goal.status === 'completed' ? 'fa-check-circle' :
                                             goal.status === 'on-hold' ? 'fa-pause-circle' : 'fa-spinner';

                            return `
                                <div style="margin-bottom: 12px; padding: 12px; background: var(--color-bg); border-left: 4px solid ${statusColor}; border-radius: var(--radius-sm);">
                                    <div style="font-weight: 600; margin-bottom: 4px;">${goal.description}</div>
                                    <div style="font-size: 0.85em; color: var(--color-text-secondary); display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
                                        <span><i class="fas ${statusIcon}" style="color:${statusColor};"></i> <strong style="color:${statusColor}; text-transform:capitalize;">${goal.status}</strong></span>
                                        <span>Progress: <strong>${progressPercent}%</strong></span>
                                        ${goal.targetDate ? `<span>Target: <strong>${new Date(goal.targetDate).toLocaleDateString()}</strong></span>` : ''}
                                        ${deadlineNote}
                                    </div>
                                    <div style="width: 100%; height: 8px; background: var(--color-border); border-radius: 4px; margin-top: 8px; overflow: hidden;">
                                        <div style="width: ${progressPercent}%; height: 100%; background: ${statusColor}; transition: width 0.5s; border-radius: 4px;"></div>
                                    </div>
                                    <div style="font-size: 0.8em; color: var(--color-text-muted); margin-top: 6px; display:flex; align-items:center; gap:4px;">
                                        ${trendIcon} ${trendText}
                                    </div>
                                    ${goal.measurementMethod ? `<div style="font-size: 0.75em; color: var(--color-text-disabled); margin-top: 3px;">Measured by: ${goal.measurementMethod}</div>` : ''}
                                </div>
                            `;
                        }).join('')}
                    </div>
                </div>
            `;
        }

        // Build weekly summary
        const weeklySummaryHTML = buildWeeklySummary(progress.weeklyStats);

        // Build skill mastery ring
        const skillRingHTML = buildSkillMasteryRing(progress.skillsSummary);

        // Build growth sparkline
        const growthSparklineHTML = growthData ? buildGrowthSparkline(growthData) : '';

        // Build sessions. The server has already cleaned each summary for a
        // parent (plain-text math, no tutor first person — see
        // utils/parentSessionList.js) and dropped empty sessions into
        // hiddenShortSessions. Summaries are LLM output: escape, never trust.
        const escapeSessionText = (v) => String(v == null ? '' : v)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
        const sessionDurationLabel = (d) => {
            const n = Number(d);
            if (!Number.isFinite(n) || n <= 0) return '';
            return n < 1 ? '<1 min' : `${Math.round(n)} min`;
        };
        const noSessionsHTML = '<p style="color: var(--color-text-muted); font-size: 0.85em;">No recent sessions with summaries.</p>';
        const sessionRows = (progress.recentSessions || [])
            .filter(s => {
                if (!s.date) return false;
                if (!s.summary) return false;
                if (s.summary.includes('--- End Session Transcript ---') ||
                    s.summary.includes('Please provide a summary') ||
                    s.summary.includes('**Concise (1-3 paragraphs)**')) {
                    return false;
                }
                return true;
            })
            .map(s => {
                const sessionDate = new Date(s.date);
                const dateStr = isNaN(sessionDate.getTime()) ? 'Unknown date' : sessionDate.toLocaleDateString();
                const isLive = s.isActive;
                const liveBadge = isLive ? '<span class="live-badge"><span class="live-badge-dot"></span> LIVE</span>' : '';
                const entryClass = isLive ? 'session-entry live-session' : 'session-entry';
                const dur = sessionDurationLabel(s.duration);
                return `
                    <div class="${entryClass}">
                        ${liveBadge}<strong>${escapeSessionText(dateStr)}:</strong> ${escapeSessionText(s.summary)}${dur ? ` <em>(${dur})</em>` : ''}
                    </div>
                `;
            }).join('');
        const hiddenShort = Number(progress.hiddenShortSessions) || 0;
        const hiddenShortHTML = hiddenShort > 0
            ? `<p class="session-entry-hidden" style="color: var(--color-text-muted); font-size: 0.85em; margin: 4px 0 0;">+${hiddenShort} short session${hiddenShort === 1 ? '' : 's'}</p>`
            : '';
        const sessionsHTML = sessionRows
            ? sessionRows + hiddenShortHTML
            : noSessionsHTML + hiddenShortHTML;

        const childAvatarHtml = window.AvatarFullBody
            ? `<div class="child-avatar-fb">${window.AvatarFullBody.html(progress, { size: 'sm', readOnly: true, emptyLabel: 'No character yet' })}</div>`
            : '';

        card.innerHTML = `
            <div class="child-header">
                <div class="child-header-id">
                    ${childAvatarHtml}
                    <div>
                        <h3>${escText(progress.firstName || 'Unknown')} ${escText(progress.lastName || '')}</h3>
                        <span style="font-size: 0.85em; color: var(--color-text-secondary);">${escText(tr('parent.card.level', 'Level {level} — {xp} XP', { level: progress.level || 1, xp: progress.xp || 0 }))}</span>
                    </div>
                </div>
                <div class="child-header-actions">
                    <button class="learning-report-btn btn" data-childid="${progress._id}" data-childname="${progress.firstName || 'Child'}" title="View ${progress.firstName || 'your child'}'s learning report" aria-label="View learning report for ${progress.firstName || 'child'}" style="background: var(--color-primary); color: white; font-size: 0.85em; padding: 8px 14px;">
                        <i class="fas fa-chart-line" aria-hidden="true"></i> ${escText(tr('parent.card.report', 'Report'))}
                    </button>
                    <button class="view-as-child-btn btn" data-childid="${progress._id}" data-childname="${progress.firstName || 'Child'}" title="See what ${progress.firstName || 'your child'} sees" aria-label="View dashboard as ${progress.firstName || 'child'}" style="background: var(--color-purple); color: white; font-size: 0.85em; padding: 8px 14px;">
                        <i class="fas fa-eye" aria-hidden="true"></i> ${escText(tr('parent.card.view', 'View'))}
                    </button>
                </div>
            </div>
            <div style="font-size: 0.85em; color: var(--color-text-muted); margin-bottom: 8px;">
                ${buildProfileLine(progress)}
            </div>

            ${weeklySummaryHTML}
            ${skillRingHTML}
            ${growthSparklineHTML}
            <div class="child-testprep" id="testprep-${escText(progress._id)}" hidden></div>

            <!-- Learning Analytics Section -->
            <div class="child-analytics-section" style="margin-top: 16px; padding: 14px; background: #f0f7ff; border-radius: 10px; border: 1px solid #d6eaf8;">
              <strong style="font-size: 0.9em; color: #21618c;"><i class="fas fa-brain"></i> ${escText(tr('parent.card.analytics', 'Learning Analytics'))}</strong>
              <div id="memory-health-${progress._id}" style="margin-top: 10px;"></div>
              <div style="margin-top: 12px;">
                <canvas id="strength-map-${progress._id}" style="max-height: 180px;"></canvas>
              </div>
            </div>

            <!-- Practice Pack for this child -->
            <details class="parent-practice-pack" id="practice-pack-${progress._id}">
              <summary>Print Practice Pack for ${progress.firstName || 'Child'}</summary>
              <div class="parent-pp-controls">
                <select class="pp-count-select" data-child-id="${progress._id}">
                  <option value="5">5 problems</option>
                  <option value="8" selected>8 problems</option>
                  <option value="12">12 problems</option>
                </select>
                <label style="font-size:0.85em;display:flex;align-items:center;gap:4px;cursor:pointer;">
                  <input type="checkbox" class="pp-answer-key-cb" data-child-id="${progress._id}" />
                  Answer key
                </label>
                <button class="btn btn-sm btn-primary pp-generate-btn" data-child-id="${progress._id}" data-child-name="${progress.firstName || 'Student'}">
                  🖨️ Print
                </button>
              </div>
              <div class="parent-pp-status" id="pp-status-${progress._id}"></div>
            </details>

            ${accommodationsHTML}
            ${goalsHTML}

            <div style="margin-top: 12px;">
                <strong style="font-size: 0.9em;"><i class="fas fa-history"></i> ${escText(tr('parent.card.recentSessions', 'Recent Sessions:'))}</strong>
                <div style="margin-top: 8px;">
                    ${sessionsHTML}
                </div>
            </div>
        `;
        childrenListContainer.appendChild(card);

        // Wire up Practice Pack generate button for this child
        const ppBtn = card.querySelector('.pp-generate-btn');
        if (ppBtn) {
            ppBtn.addEventListener('click', async (e) => {
                const childId = e.currentTarget.dataset.childId;
                const childName = e.currentTarget.dataset.childName;
                const countSelect = card.querySelector('.pp-count-select');
                const answerKeyCb = card.querySelector('.pp-answer-key-cb');
                const statusEl = document.getElementById(`pp-status-${childId}`);
                const count = parseInt(countSelect?.value) || 8;
                const answerKey = answerKeyCb?.checked || false;

                e.currentTarget.disabled = true;
                e.currentTarget.textContent = 'Generating...';
                if (statusEl) { statusEl.textContent = 'Creating personalized worksheet...'; statusEl.style.color = '#4a6cf7'; }

                try {
                    const params = new URLSearchParams({ childId, count });
                    if (answerKey) params.set('answerKey', 'true');
                    const resp = await fetch(`/api/practice-pack/generate-for-child?${params}`, { credentials: 'include' });
                    if (!resp.ok) { const err = await resp.json().catch(() => ({})); throw new Error(err.error || 'Generation failed'); }
                    const blob = await resp.blob();
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `practice-pack-${childName}-${Date.now()}.pdf`;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    URL.revokeObjectURL(url);
                    if (statusEl) { statusEl.textContent = 'PDF downloaded! Print it for ' + childName + '.'; statusEl.style.color = '#2e7d32'; }
                } catch (err) {
                    console.error('[PracticePack] Parent generation failed:', err);
                    if (statusEl) { statusEl.textContent = err.message || 'Something went wrong.'; statusEl.style.color = '#d32f2f'; }
                } finally {
                    e.currentTarget.disabled = false;
                    e.currentTarget.textContent = '🖨️ Print';
                }
            });
        }

        // Practice-test results (fills the slot only when there are attempts)
        loadChildTestPrep(card, progress._id, `${progress.firstName || ''} ${progress.lastName || ''}`.trim());

        // Fetch and render learning analytics for this child
        if (window.AnalyticsCharts) {
            fetchChildAnalytics(progress._id);
        }

        // Add event listener for View as Child button
        const viewAsChildBtn = card.querySelector('.view-as-child-btn');
        if (viewAsChildBtn) {
            viewAsChildBtn.addEventListener('click', async (e) => {
                const childId = e.currentTarget.dataset.childid;
                const childName = e.currentTarget.dataset.childname;

                const ok = await confirmDialog({
                    title: tr('parent.viewAs.title', 'View the app as {name}?', { name: childName }),
                    message: tr('parent.viewAs.message', "You'll see exactly what {name} sees. It's look-only: nothing you do there changes {name}'s account.", { name: childName }),
                    confirmText: tr('parent.viewAs.confirm', 'View as {name}', { name: childName }),
                    cancelText: tr('parent.common.cancel', 'Cancel'),
                });
                if (!ok) return;

                try {
                    viewAsChildBtn.disabled = true;
                    viewAsChildBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Loading...';

                    await window.ImpersonationBanner.start(childId, { readOnly: true });
                } catch (error) {
                    console.error('Failed to start child view:', error);
                    showToast(error.message || 'Failed to start child view. Please try again.', 'error');
                    viewAsChildBtn.disabled = false;
                    viewAsChildBtn.innerHTML = `<i class="fas fa-eye" aria-hidden="true"></i> ${escText(tr('parent.card.view', 'View'))}`;
                }
            });
        }

        // Add event listener for Learning Report button
        const reportBtn = card.querySelector('.learning-report-btn');
        if (reportBtn) {
            reportBtn.addEventListener('click', async (e) => {
                const childId = e.currentTarget.dataset.childid;
                openLearningReport(childId);
            });
        }
    }

    // ============================================
    // TEST PREP CARD — PreACT / PSAT / SAT / ACT practice-test results
    // Server: GET /api/parent/child/:childId/test-prep (routes/parent.js), the
    // same numbers and Rushed / Unfinished rules as the teacher's Test Prep tab.
    // Rendering of flags, bars and the printable report is shared with the
    // teacher page (js/test-prep-report.js). Silent when there are no attempts.
    // ============================================

    const TP_LOCALES = { English: 'en-US', Spanish: 'es', Russian: 'ru', Chinese: 'zh-CN', Vietnamese: 'vi', Arabic: 'ar', Somali: 'so', French: 'fr', German: 'de' };
    const testPrepByChild = new Map();

    function testPrepRenderer() {
        const lang = (window.MathmatixI18n && window.MathmatixI18n.getLanguage()) || 'English';
        return window.TestPrepReport.create({
            t: (key, english) => t('parent.testPrep.' + key, english),
            locale: TP_LOCALES[lang] || 'en-US',
            dir: lang === 'Arabic' ? 'rtl' : 'ltr'
        });
    }

    function buildTestPrepCard(childId, exams) {
        const R = testPrepRenderer();
        const headingId = `ptp-h-${escText(childId)}`;
        const rows = exams.map(e => {
            const a = e.latest || {};
            const change = e.change != null && e.change !== 0
                ? `<span class="ptp-change ${e.change > 0 ? 'up' : 'down'}" title="${escText(t('parent.testPrep.changeHelp', 'Compares only attempts that were not rushed or unfinished.'))}">${escText(window.TestPrepReport.fill(t('parent.testPrep.changeSince', '{change} since first full attempt'), { change: (e.change > 0 ? '+' : '−') + Math.abs(e.change) }))}</span>`
                : '';
            const meta = [
                R.fmtDate(a.completedAt),
                e.attemptCount > 1
                    ? window.TestPrepReport.fill(t('parent.testPrep.attempts', '{n} attempts'), { n: e.attemptCount })
                    : ''
            ].filter(Boolean).join(' · ');
            const flags = (a.flags || []).length
                ? `<ul class="tp-flag-list">${a.flags.map(f => `<li>${R.flagChip(f)} ${escText(R.flagHelp(f))}</li>`).join('')}</ul>`
                : '';
            const bars = R.barsList(a);
            return `
                <div class="ptp-exam">
                    <div class="ptp-row">
                        <span class="ptp-label">${escText(e.label)}</span>
                        <span class="ptp-score">${a.scaledScore != null ? escText(a.scaledScore) : '—'}</span>
                        ${a.range ? `<span class="tp-range">${escText(R.s('likelyRange', { low: a.range.low, high: a.range.high }))}</span>` : ''}
                        ${change}
                    </div>
                    <div class="ptp-meta">${escText(t('parent.testPrep.latest', 'Latest'))} · ${escText(meta)}</div>
                    ${flags}
                    ${bars ? `<div class="ptp-bars-h">${escText(R.s('byArea'))}</div>${bars}` : ''}
                    <button type="button" class="btn btn-tertiary ptp-print" data-child-id="${escText(childId)}" data-test-id="${escText(e.testId)}">
                        <i class="fas fa-print" aria-hidden="true"></i> ${escText(t('parent.testPrep.printReport', 'Print report'))}
                    </button>
                </div>`;
        }).join('');
        return `
            <section class="ptp" aria-labelledby="${headingId}">
                <strong class="ptp-title" id="${headingId}"><i class="fas fa-clipboard-check" aria-hidden="true"></i> ${escText(t('parent.testPrep.title', 'Practice tests'))}</strong>
                ${rows}
                <p class="ptp-foot">${escText(t('parent.testPrep.footnote', 'Rushed or unfinished attempts are shown but not used to measure change.'))}</p>
            </section>`;
    }

    async function loadChildTestPrep(card, childId, childName) {
        const slot = card.querySelector('.child-testprep');
        if (!slot || !window.TestPrepReport) return;
        try {
            const res = await fetch(`/api/parent/child/${encodeURIComponent(childId)}/test-prep`, { credentials: 'include' });
            if (!res.ok) return;
            const body = await res.json();
            const exams = (body && body.exams) || [];
            if (!exams.length) return; // no attempts → stay quiet
            testPrepByChild.set(String(childId), { name: childName, exams });
            slot.innerHTML = buildTestPrepCard(childId, exams);
            slot.hidden = false;
        } catch (err) {
            console.warn('[test-prep] could not load practice-test results:', err);
        }
    }

    document.addEventListener('click', (e) => {
        const btn = e.target.closest && e.target.closest('.ptp-print');
        if (!btn) return;
        const entry = testPrepByChild.get(btn.dataset.childId);
        const exam = entry && entry.exams.find(x => x.testId === btn.dataset.testId);
        if (!exam) return;
        if (!testPrepRenderer().printReport(entry.name, exam.label, exam)) {
            showToast(t('parent.testPrep.popupBlocked', 'Allow pop-ups to print the report'), 'error');
        }
    });

    // ============================================
    // LEARNING REPORT MODAL
    // ============================================

    const lrModal = document.getElementById('learning-report-modal');
    const lrModalContent = document.getElementById('lr-modal-content');
    const lrModalCloseBtn = document.getElementById('lr-modal-close-btn');

    if (lrModalCloseBtn) {
        lrModalCloseBtn.addEventListener('click', closeLearningReport);
    }
    if (lrModal) {
        lrModal.addEventListener('click', (e) => {
            if (e.target === lrModal) closeLearningReport();
        });
    }
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && lrModal && lrModal.classList.contains('is-visible')) {
            closeLearningReport();
        }
    });

    function closeLearningReport() {
        if (lrModal) lrModal.classList.remove('is-visible');
    }

    async function openLearningReport(childId) {
        if (!lrModal || !lrModalContent) return;

        // Show modal with loading state
        lrModalContent.innerHTML = `
            <div class="lr-loading">
                <i class="fas fa-spinner fa-spin"></i>
                <p>${escText(tr('parent.report.loading', 'Generating learning report...'))}</p>
            </div>
        `;
        lrModal.classList.add('is-visible');

        try {
            const res = await fetch(`/api/parent/child/${childId}/learning-report`, { credentials: 'include' });
            if (!res.ok) throw new Error('Failed to load report');
            const report = await res.json();
            lrModalContent.innerHTML = renderReportActions(childId) + renderLearningReport(report);
        } catch (err) {
            console.error('Learning report error:', err);
            lrModalContent.innerHTML = `
                <div class="lr-loading">
                    <i class="fas fa-exclamation-triangle" style="color: var(--color-danger);"></i>
                    <p>${escText(tr('parent.report.loadError', 'Could not load the learning report. Please try again.'))}</p>
                </div>
            `;
        }
    }

    // Print / Email-me bar on the report. Email goes through the same send-now
    // endpoint as Settings, which now sends this exact report (utils/parentReport).
    function renderReportActions(childId) {
        return `
            <div class="lr-actions" role="toolbar" aria-label="${escText(tr('parent.report.actions', 'Report actions'))}">
                <button type="button" class="btn lr-action-btn" data-lr-action="print">
                    <i class="fas fa-print" aria-hidden="true"></i> ${escText(tr('parent.report.print', 'Print / Save as PDF'))}
                </button>
                <button type="button" class="btn lr-action-btn" data-lr-action="email" data-childid="${escText(childId)}">
                    <i class="fas fa-envelope" aria-hidden="true"></i> ${escText(tr('parent.report.emailMe', 'Email to me'))}
                </button>
            </div>`;
    }

    if (lrModalContent) {
        lrModalContent.addEventListener('click', async (e) => {
            const btn = e.target.closest('[data-lr-action]');
            if (!btn) return;
            if (btn.dataset.lrAction === 'print') {
                // Print only the report (see the @media print block in the page CSS).
                document.body.classList.add('lr-printing');
                const done = () => { document.body.classList.remove('lr-printing'); window.removeEventListener('afterprint', done); };
                window.addEventListener('afterprint', done);
                window.print();
                return;
            }
            if (btn.dataset.lrAction === 'email') {
                btn.disabled = true;
                try {
                    const res = await csrfFetch('/api/email/weekly-report', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        credentials: 'include',
                        body: JSON.stringify({ studentId: btn.dataset.childid })
                    });
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok || !data.success) throw new Error(data.message || 'send failed');
                    showToast(tr('parent.report.emailSent', 'Sent! Check your inbox.'), 'success', 4000);
                } catch (err) {
                    console.error('Email report error:', err);
                    showToast(tr('parent.report.emailFailed', "Couldn't send the email. Please try again later."), 'error', 5000);
                } finally {
                    btn.disabled = false;
                }
            }
        });
    }

    function formatPeriod(period) {
        const opts = { month: 'short', day: 'numeric' };
        return `${new Date(period.from).toLocaleDateString(undefined, opts)} – ${new Date(period.to).toLocaleDateString(undefined, opts)}`;
    }

    function renderLearningReport(r) {
        const toneClass = `lr-tone-${r.headline.tone}`;
        const toneLabels = {
            excellent: tr('parent.report.tone.excellent', 'Excellent'),
            good: tr('parent.report.tone.good', 'On Track'),
            growing: tr('parent.report.tone.growing', 'Growing'),
            building: tr('parent.report.tone.building', 'Building'),
            'needs-attention': tr('parent.report.tone.attention', 'Needs Attention'),
            neutral: ''
        };

        // --- Insights ---
        const insightsHTML = r.insights.map(i => {
            const toneMap = { positive: 'lr-insight-positive', concern: 'lr-insight-concern', actionable: 'lr-insight-actionable', neutral: 'lr-insight-neutral' };
            return `<div class="lr-insight ${toneMap[i.tone] || 'lr-insight-neutral'}">${escText(i.message)}</div>`;
        }).join('');

        // --- Weekly Snapshot ---
        const tw = r.weeklySnapshot.thisWeek;
        const trends = r.weeklySnapshot.trends;

        function deltaHTML(val, suffix = '') {
            if (val === null || val === undefined) return '';
            if (val > 0) return `<div class="lr-stat-delta lr-delta-positive">+${val}${suffix}</div>`;
            if (val < 0) return `<div class="lr-stat-delta lr-delta-negative">${val}${suffix}</div>`;
            return `<div class="lr-stat-delta lr-delta-neutral">—</div>`;
        }

        const snapshotHTML = `
            <div class="lr-stat-grid">
                <div class="lr-stat-card">
                    <div class="lr-stat-value">${tw.sessions}</div>
                    <div class="lr-stat-label">${escText(tr('parent.stat.sessions', 'Sessions'))}</div>
                    ${deltaHTML(trends.sessionsDelta)}
                </div>
                <div class="lr-stat-card">
                    <div class="lr-stat-value">${tw.minutes}</div>
                    <div class="lr-stat-label">${escText(tr('parent.stat.minutes', 'Minutes'))}</div>
                    ${deltaHTML(trends.minutesDelta)}
                </div>
                <div class="lr-stat-card">
                    <div class="lr-stat-value">${tw.problemsAttempted}</div>
                    <div class="lr-stat-label">${escText(tr('parent.stat.problems', 'Problems'))}</div>
                    ${deltaHTML(trends.problemsDelta)}
                </div>
                <div class="lr-stat-card">
                    <div class="lr-stat-value">${tw.accuracy !== null ? tw.accuracy + '%' : '—'}</div>
                    <div class="lr-stat-label">${escText(tr('parent.stat.accuracy', 'Accuracy'))}</div>
                    ${deltaHTML(trends.accuracyDelta, '%')}
                </div>
            </div>
        `;

        // --- Mastery --- (practiced skills only; placement stated separately)
        const m = r.mastery.counts;
        const practiced = m.practiced || 0;
        const inProgress = Math.max(0, practiced - m.practicedMastered - m.needsReview);
        const pct = (n) => (practiced ? (n / practiced * 100).toFixed(1) : 0);
        const placedNote = m.placedOut > 0
            ? `<p style="font-size: var(--text-xs); color: var(--color-text-muted); margin-top: 6px;">${escText(tr('parent.report.placedNote', 'Plus {n} skills placed out of by the placement test.', { n: m.placedOut }, m.placedOut))}</p>`
            : '';
        const masteryBarHTML = practiced > 0 ? `
            <div class="lr-mastery-bar" role="img" aria-label="${escText(tr('parent.ring.summary', '{total} practiced skills: {mastered} mastered, {inProgress} in progress, {review} need review', { total: practiced, mastered: m.practicedMastered, inProgress, review: m.needsReview }))}">
                <div class="lr-mastery-bar-segment" style="width: ${pct(m.practicedMastered)}%; background: var(--color-success);"></div>
                <div class="lr-mastery-bar-segment" style="width: ${pct(inProgress)}%; background: #3498db;"></div>
                <div class="lr-mastery-bar-segment" style="width: ${pct(m.needsReview)}%; background: var(--color-danger);"></div>
            </div>
            <div class="lr-mastery-legend">
                <span class="lr-legend-mastered">${escText(tr('parent.report.legendMastered', 'Mastered ({n})', { n: m.practicedMastered }))}</span>
                <span class="lr-legend-practicing">${escText(tr('parent.report.legendInProgress', 'In progress ({n})', { n: inProgress }))}</span>
                <span class="lr-legend-needs-review">${escText(tr('parent.report.legendReview', 'Needs review ({n})', { n: m.needsReview }))}</span>
            </div>
            ${placedNote}
        ` : `<p style="font-size: var(--text-sm); color: var(--color-text-muted);">${escText(tr('parent.report.noneYet', 'No skills practiced yet.'))}</p>${placedNote}`;

        const strengthsHTML = r.mastery.topStrengths.length > 0
            ? r.mastery.topStrengths.map(s => `<span class="lr-skill-tag lr-skill-strength"><i class="fas fa-star" style="font-size: 0.8em;"></i> ${escText(s.displayName)}</span>`).join('')
            : '';

        const growthAreasHTML = r.mastery.growthAreas.length > 0
            ? r.mastery.growthAreas.map(s => `<span class="lr-skill-tag lr-skill-growth"><i class="fas fa-seedling" style="font-size: 0.8em;"></i> ${escText(s.displayName)}</span>`).join('')
            : '';

        // --- Memory Health ---
        const mem = r.memoryHealth;
        const memoryHTML = mem.totalTracked > 0 ? `
            <p style="font-size: var(--text-xs); color: var(--color-text-muted); margin: 0 0 6px;">${escText(tr('parent.report.memoryScope', 'How well {name} remembers the {n} skills with review data.', { name: r.child.firstName, n: mem.totalTracked }, mem.totalTracked))}</p>
            <div class="lr-memory-bar" role="img" aria-label="${escText(tr('parent.report.memoryAria', '{strong} strong, {fading} fading, {review} need review', { strong: mem.strong, fading: mem.fading, review: mem.needsReview }))}">
                ${Array(mem.strong).fill('<div class="lr-memory-segment lr-memory-strong"></div>').join('')}
                ${Array(mem.fading).fill('<div class="lr-memory-segment lr-memory-fading"></div>').join('')}
                ${Array(mem.needsReview).fill('<div class="lr-memory-segment lr-memory-weak"></div>').join('')}
            </div>
            <div style="display: flex; gap: 16px; font-size: var(--text-xs); color: var(--color-text-secondary);">
                <span><span style="color: var(--color-success); font-weight: 700;">${mem.strong}</span> ${escText(tr('parent.report.strong', 'Strong'))}</span>
                <span><span style="color: var(--color-warning); font-weight: 700;">${mem.fading}</span> ${escText(tr('parent.report.fading', 'Fading'))}</span>
                <span><span style="color: var(--color-danger); font-weight: 700;">${mem.needsReview}</span> ${escText(tr('parent.report.needsReview', 'Needs Review'))}</span>
            </div>
            ${(mem.skills || []).some(s => s.status !== 'strong') ? `
                <div style="margin-top: 8px;">
                    ${mem.skills.filter(s => s.status !== 'strong').map(s => `<span class="lr-skill-tag lr-skill-fading" title="${escText(tr('parent.report.recallTip', 'Estimated chance of recalling it today'))}">${escText(s.displayName)} (${escText(tr('parent.report.recall', '{p}% recall', { p: s.retrievability }))})</span>`).join('')}
                </div>
            ` : ''}
        ` : `<p style="font-size: var(--text-sm); color: var(--color-text-muted);">${escText(tr('parent.report.noMemory', 'No memory data yet — it builds as your child practices.'))}</p>`;

        // --- Cognitive Load ---
        const cogTrendClass = { improving: 'lr-cog-improving', rising: 'lr-cog-rising', stable: 'lr-cog-stable', 'no-data': 'lr-cog-no-data' };
        const cogLabels = {
            improving: tr('parent.report.cog.improving', 'Getting easier'),
            rising: tr('parent.report.cog.rising', 'Working harder'),
            stable: tr('parent.report.cog.stable', 'Steady effort'),
            'no-data': tr('parent.report.cog.none', 'Not enough data yet'),
        };
        const cogHTML = `<span class="lr-cog-label ${cogTrendClass[r.cognitiveLoad.trend] || 'lr-cog-no-data'}">${escText(cogLabels[r.cognitiveLoad.trend] || r.cognitiveLoad.label)}</span>`;

        // --- Milestones ---
        const allBadges = [...(r.milestones.badges || []), ...(r.milestones.strategyBadges || [])];
        const milestonesHTML = allBadges.length > 0 || r.milestones.skillsMasteredThisWeek > 0
            ? `<div class="lr-badge-list">
                ${r.milestones.skillsMasteredThisWeek > 0 ? `<span class="lr-badge-item"><i class="fas fa-trophy"></i> ${escText(tr('parent.report.skillsMastered', '{n} skills mastered', { n: r.milestones.skillsMasteredThisWeek }, r.milestones.skillsMasteredThisWeek))}</span>` : ''}
                ${allBadges.map(b => `<span class="lr-badge-item"><i class="fas fa-medal"></i> ${b.badgeName || b.key || b.badgeId}</span>`).join('')}
              </div>`
            : `<p style="font-size: var(--text-sm); color: var(--color-text-muted);">${escText(tr('parent.report.noMilestones', "No new milestones this week — they'll come!"))}</p>`;

        // --- Engagement ---
        const eng = r.engagement;
        const engagementHTML = `
            <div class="lr-engagement-row">
                <div class="lr-engagement-item"><i class="fas fa-fire"></i> <strong>${eng.currentStreak}</strong> ${escText(tr('parent.report.dayStreak', 'day streak'))}</div>
                <div class="lr-engagement-item"><i class="fas fa-clock"></i> <strong>${eng.totalTutoringMinutes}</strong> ${escText(tr('parent.report.minLifetime', 'min lifetime'))}</div>
                <div class="lr-engagement-item"><i class="fas fa-scroll"></i> <strong>${eng.questsCompleted}</strong> ${escText(tr('parent.report.quests', 'quests done'))}</div>
                <div class="lr-engagement-item"><i class="fas fa-shield-alt"></i> <strong>${eng.challengesCompleted}</strong> ${escText(tr('parent.report.challenges', 'challenges'))}</div>
            </div>
        `;

        // --- Fact Fluency ---
        const ff = r.factFluency;
        const fluencyHTML = ff.total > 0 ? `
            <div style="display: flex; gap: 16px; font-size: var(--text-sm); color: var(--color-text-secondary);">
                <span>${escText(tr('parent.report.factFamilies', '{m} of {t} fact families mastered', { m: ff.mastered, t: ff.total }))}</span>
                ${ff.overallAccuracy ? `<span>${escText(tr('parent.stat.accuracy', 'Accuracy'))}: <strong>${ff.overallAccuracy}%</strong></span>` : ''}
                <span>${escText(tr('parent.report.practiceSessions', '{n} practice sessions', { n: ff.totalSessions }, ff.totalSessions))}</span>
            </div>
        ` : '';

        // --- Growth ---
        const growthSection = r.growth.thetaGrowthThisMonth !== null ? `
            <div style="font-size: var(--text-sm); color: var(--color-text-secondary);">
                ${escText(tr('parent.report.thetaGrowth', 'Math ability growth this month:'))}
                <strong style="color: ${r.growth.thetaGrowthThisMonth > 0 ? 'var(--color-success)' : r.growth.thetaGrowthThisMonth < 0 ? 'var(--color-danger)' : 'var(--color-text)'}">${r.growth.thetaGrowthThisMonth > 0 ? '+' : ''}${r.growth.thetaGrowthThisMonth}</strong>
            </div>
        ` : '';

        // --- Assemble ---
        return `
            <div class="lr-header">
                <div class="lr-headline">
                    ${escText(r.headline.text)}
                    ${toneLabels[r.headline.tone] ? `<span class="lr-headline-tone ${toneClass}">${toneLabels[r.headline.tone]}</span>` : ''}
                </div>
                <div class="lr-child-info">
                    ${escText(r.child.firstName)} ${escText(r.child.lastName)} · ${buildProfileLine({ profile: r.child.profile, totalActiveTutoringMinutes: r.engagement.totalTutoringMinutes })}
                </div>
            </div>
            <div class="lr-body">
                ${insightsHTML ? `
                    <div class="lr-section">
                        <div class="lr-section-title"><i class="fas fa-lightbulb"></i> ${escText(tr('parent.report.section.insights', 'Key Insights'))}</div>
                        ${insightsHTML}
                    </div>
                ` : ''}

                <div class="lr-section">
                    <div class="lr-section-title"><i class="fas fa-chart-bar"></i> ${escText(tr('parent.week.last7', 'Last 7 days'))}${r.period ? ` <span style="font-weight: 400; color: var(--color-text-muted);">(${escText(formatPeriod(r.period))})</span>` : ''}</div>
                    ${snapshotHTML}
                </div>

                <div class="lr-section">
                    <div class="lr-section-title"><i class="fas fa-puzzle-piece"></i> ${escText(tr('parent.report.section.mastery', 'Skill Mastery'))}</div>
                    ${masteryBarHTML}
                    ${strengthsHTML ? `<div style="margin-top: 12px;"><strong style="font-size: var(--text-xs); color: var(--color-text-muted);">${escText(tr('parent.report.strengths', 'Top Strengths'))}</strong><div style="margin-top: 4px;">${strengthsHTML}</div></div>` : ''}
                    ${growthAreasHTML ? `<div style="margin-top: 10px;"><strong style="font-size: var(--text-xs); color: var(--color-text-muted);">${escText(tr('parent.report.needsPractice', 'Needs Practice'))}</strong><div style="margin-top: 4px;">${growthAreasHTML}</div></div>` : ''}
                </div>

                <div class="lr-section">
                    <div class="lr-section-title"><i class="fas fa-brain"></i> ${escText(tr('parent.report.section.memory', 'Memory Health'))}</div>
                    ${memoryHTML}
                </div>

                <div class="lr-section">
                    <div class="lr-section-title"><i class="fas fa-battery-half"></i> ${escText(tr('parent.report.section.effort', 'Mental Effort'))}</div>
                    ${cogHTML}
                    ${growthSection}
                </div>

                <div class="lr-section">
                    <div class="lr-section-title"><i class="fas fa-trophy"></i> ${escText(tr('parent.report.section.milestones', 'Milestones This Week'))}</div>
                    ${milestonesHTML}
                </div>

                <div class="lr-section">
                    <div class="lr-section-title"><i class="fas fa-gamepad"></i> ${escText(tr('parent.report.section.engagement', 'Engagement'))}</div>
                    ${engagementHTML}
                </div>

                ${fluencyHTML ? `
                    <div class="lr-section">
                        <div class="lr-section-title"><i class="fas fa-bolt"></i> ${escText(tr('parent.report.section.fluency', 'Fact Fluency'))}</div>
                        ${fluencyHTML}
                    </div>
                ` : ''}
            </div>
        `;
    }

    // --- Email Reports card copy ---
    // The card describes the cadence the parent actually chose (and where the
    // reports go), not a hard-coded "weekly". i18n keys carry the wording so the
    // language setting still applies; MathmatixI18n.apply re-renders them.
    let reportDestinationEmail = '';
    function updateEmailReportsCopy(frequency) {
        const known = ['daily', 'weekly', 'biweekly', 'monthly', 'never'];
        const freq = known.includes(frequency) ? frequency : 'weekly';
        const key = freq === 'weekly' ? 'parent.emailReportsDesc' : `parent.emailReportsDesc.${freq}`;
        document.querySelectorAll('.js-email-reports-desc').forEach(el => {
            el.setAttribute('data-i18n', key);
            if (window.MathmatixI18n && typeof window.MathmatixI18n.apply === 'function') {
                window.MathmatixI18n.apply(el.parentNode || document);
            }
        });
        document.querySelectorAll('.js-email-reports-dest').forEach(el => {
            if (reportDestinationEmail && freq !== 'never') {
                el.textContent = `Reports are sent to ${reportDestinationEmail}`;
                el.style.display = '';
            } else if (reportDestinationEmail) {
                el.textContent = `"Send report now" emails ${reportDestinationEmail}`;
                el.style.display = '';
            } else {
                el.textContent = '';
                el.style.display = 'none';
            }
        });
    }

    // Lets the mobile settings drawer (inline script in parent-dashboard.html)
    // report the server's real answer instead of assuming success.
    function announceSettingsSaved(ok, message) {
        document.dispatchEvent(new CustomEvent('mm:parent-settings-saved', { detail: { ok, message } }));
    }

    // Show the "email unavailable" note only when the server says email can't
    // go out. Non-admins get just { configured } from this endpoint.
    async function loadEmailStatus() {
        try {
            const res = await fetch('/api/email/status', { credentials: 'include' });
            if (!res.ok) return;
            const status = await res.json();
            const unavailable = status && status.configured === false;
            document.querySelectorAll('.js-email-unavailable').forEach(el => {
                el.style.display = unavailable ? '' : 'none';
            });
        } catch (error) {
            console.warn('Could not check email status:', error);
        }
    }

    // --- Load Parent Settings ---
    async function loadParentSettings() {
        try {
            const res = await fetch("/api/parent/settings", { credentials: 'include' });
            if (!res.ok) {
                throw new Error("Failed to load settings");
            }
            const settings = await res.json();

            // Populate form fields
            if (document.getElementById('reportFrequency')) {
                document.getElementById('reportFrequency').value = settings.reportFrequency || 'weekly';
            }
            if (settings.email) reportDestinationEmail = settings.email;
            updateEmailReportsCopy(settings.reportFrequency || 'weekly');
            if (document.getElementById('goalViewPreference')) {
                document.getElementById('goalViewPreference').value = settings.goalViewPreference || 'progress';
            }
            if (document.getElementById('parentTone')) {
                document.getElementById('parentTone').value = settings.parentTone || '';
            }
            if (document.getElementById('parentLanguage')) {
                document.getElementById('parentLanguage').value = settings.parentLanguage || 'English';
            }

            // parentLanguage is this page's language (i18n.js reads it on parent pages
            // too); applying it here as well covers the first paint before /user returns.
            if (window.MathmatixI18n && settings.parentLanguage &&
                settings.parentLanguage !== window.MathmatixI18n.getLanguage()) {
                window.MathmatixI18n.setLanguage(settings.parentLanguage);
            }
        } catch (error) {
            console.error("ERROR: Failed to load parent settings:", error);
        }
    }

    // --- Event Listeners ---
    if (childSelector) {
        childSelector.addEventListener("change", () => {
            selectedChild = children.find(c => c._id === childSelector.value);
            setChatPlaceholder('parent.chatAboutProgress', 'Chat about your child\'s progress.');
            updateTutorAvatar(selectedChild);
        });
    }

    if (parentSendButton) {
        if (parentUserInput) {
            parentUserInput.addEventListener('input', () => {
                if (parentUserInput.value.length > PARENT_CHAT_MAX_MESSAGE_LENGTH) {
                    parentUserInput.value = parentUserInput.value.substring(0, PARENT_CHAT_MAX_MESSAGE_LENGTH);
                }
            });
        }

        parentSendButton.addEventListener("click", async () => {
            const message = parentUserInput.value.trim();
            if (!message || !selectedChild || !currentParentId) {
                showToast("Please select a child and type a message.", "warning");
                return;
            }
            if (message.length > PARENT_CHAT_MAX_MESSAGE_LENGTH) {
                showToast(`Message too long. Please shorten to under ${PARENT_CHAT_MAX_MESSAGE_LENGTH} characters.`, "warning");
                return;
            }

            appendParentMessage("user", message);
            parentUserInput.value = "";
            if (parentThinkingIndicator) parentThinkingIndicator.style.display = "flex";

            try {
                const res = await csrfFetch("/api/chat", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    credentials: 'include',
                    body: JSON.stringify({
                        userId: currentParentId,
                        message,
                        role: "parent",
                        childId: selectedChild._id,
                    })
                });

                if (!res.ok) {
                    const errorText = await res.text();
                    throw new Error(`Chat error: ${res.status} - ${errorText}`);
                }
                const data = await res.json();
                appendParentMessage("ai", data.text || t('parent.noResponse', 'No response from tutor.'), {
                    tutorName: data.tutorName,
                    tutorImage: data.tutorImage
                });
            } catch (err) {
                console.error("Parent chat error:", err);
                appendParentMessage("ai", t('parent.chatError', 'Error connecting to the tutor. Please try again.'));
            } finally {
                if (parentThinkingIndicator) parentThinkingIndicator.style.display = "none";
            }
        });

        if (parentUserInput) {
            parentUserInput.addEventListener("keydown", (e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    parentSendButton.click();
                }
            });
        }
    }

    // --- Helper Button Click Handlers ---
    const helperButtons = document.querySelectorAll('.helper-btn');
    helperButtons.forEach(btn => {
        btn.addEventListener('click', async () => {
            const message = btn.getAttribute('data-message');
            if (!message || !selectedChild || !currentParentId) {
                showToast("Please select a child first.", "warning");
                return;
            }

            appendParentMessage("user", message);
            if (parentThinkingIndicator) parentThinkingIndicator.style.display = "flex";

            try {
                const res = await csrfFetch("/api/chat", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    credentials: 'include',
                    body: JSON.stringify({
                        userId: currentParentId,
                        message,
                        role: "parent",
                        childId: selectedChild._id,
                    })
                });

                if (!res.ok) {
                    const errorText = await res.text();
                    throw new Error(`Chat error: ${res.status} - ${errorText}`);
                }
                const data = await res.json();
                appendParentMessage("ai", data.text || t('parent.noResponse', 'No response from tutor.'), {
                    tutorName: data.tutorName,
                    tutorImage: data.tutorImage
                });
            } catch (err) {
                console.error("Parent chat error:", err);
                appendParentMessage("ai", t('parent.chatError', 'Error connecting to the tutor. Please try again.'));
            } finally {
                if (parentThinkingIndicator) parentThinkingIndicator.style.display = "none";
            }
        });
    });

    if (generateCodeBtn) {
        generateCodeBtn.addEventListener('click', async () => {
            generateCodeBtn.disabled = true;
            generateCodeBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Generating...';
            try {
                const res = await csrfFetch("/api/parent/generate-invite-code", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    credentials: 'include'
                });
                const data = await res.json();
                if (data.success) {
                    generatedCodeValue.textContent = data.code;
                    codeExpiresAt.textContent = new Date(data.expiresAt).toLocaleDateString();
                    inviteCodeOutput.style.display = 'block';

                    // Also update mobile code display
                    const mobileCodeEl = document.getElementById('mobile-generated-code-value');
                    if (mobileCodeEl) mobileCodeEl.textContent = data.code;

                    // A sign-up link with the code pre-filled (signup-form.js
                    // prefillParentCode) — the "my child has no account yet" path,
                    // including a parent signing a younger child up themselves.
                    const signupUrl = `${window.location.origin}/signup.html?parentCode=${encodeURIComponent(data.code)}`;
                    document.querySelectorAll('.js-signup-link').forEach((wrap) => {
                        const a = wrap.querySelector('a');
                        if (a) { a.href = signupUrl; a.textContent = signupUrl.replace(/^https?:\/\//, ''); }
                        wrap.hidden = false;
                    });

                    showToast("Invite code generated! Share it with your child.", "success");
                } else {
                    showToast("Failed to generate code: " + data.message, "error");
                }
            } catch (error) {
                console.error("ERROR: Generate code error:", error);
                showToast("An error occurred while generating code.", "error");
            } finally {
                generateCodeBtn.disabled = false;
                generateCodeBtn.innerHTML = '<i class="fas fa-key"></i> Generate Invite Code';
            }
        });
    }

    if (linkStudentForm) {
        linkStudentForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const studentLinkCode = studentLinkCodeInput.value.trim();
            linkStudentMessage.textContent = '';
            try {
                const res = await csrfFetch("/api/parent/link-to-student", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    credentials: 'include',
                    body: JSON.stringify({ studentLinkCode })
                });
                const data = await res.json();
                if (data.success) {
                    linkStudentMessage.className = "mt-2 text-sm text-green-600";
                    linkStudentMessage.textContent = data.message;
                    studentLinkCodeInput.value = '';
                    showToast(data.message, "success");
                    loadChildren(); // Reload children list after successful link
                    // A newly linked child has no supports yet — put the setup
                    // prompt in front of the parent while they are still here,
                    // instead of leaving it to be discovered later.
                    if (window.MMLearningSupports) window.MMLearningSupports.focusSetup();
                } else {
                    linkStudentMessage.className = "mt-2 text-sm text-red-600";
                    linkStudentMessage.textContent = data.message;
                    showToast(data.message, "error");
                }
            } catch (error) {
                console.error("ERROR: Link student error:", error);
                linkStudentMessage.className = "mt-2 text-sm text-red-600";
                linkStudentMessage.textContent = "An error occurred while linking the student.";
                showToast("An error occurred while linking the student.", "error");
            }
        });
    }

    // --- Parent Settings Form Handler ---
    if (parentSettingsForm) {
        parentSettingsForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            settingsSaveMessage.textContent = '';

            const selectedLang = document.getElementById('parentLanguage').value;
            const formData = {
                reportFrequency: document.getElementById('reportFrequency').value,
                goalViewPreference: document.getElementById('goalViewPreference').value,
                parentTone: document.getElementById('parentTone').value,
                parentLanguage: selectedLang
            };

            try {
                const res = await csrfFetch("/api/parent/settings", {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    credentials: 'include',
                    body: JSON.stringify(formData)
                });

                // parentLanguage is the parent's own setting; it is NOT copied to
                // preferredLanguage any more — that field is the child-side tutoring
                // language, and on a multi-role account the copy switched the
                // account's tutor too. i18n.js reads parentLanguage on parent pages.

                const data = await res.json();
                if (data.success) {
                    // Update UI language in real time
                    if (window.MathmatixI18n) {
                        window.MathmatixI18n.setLanguage(selectedLang);
                    }
                    settingsSaveMessage.className = "mt-2 text-sm text-green-600";
                    settingsSaveMessage.textContent = data.message;
                    showToast("Settings saved!", "success", 3500);
                    updateEmailReportsCopy((data.settings && data.settings.reportFrequency) || formData.reportFrequency);
                    announceSettingsSaved(true, data.message);
                    setTimeout(() => {
                        settingsSaveMessage.textContent = '';
                    }, 3000);
                } else {
                    settingsSaveMessage.className = "mt-2 text-sm text-red-600";
                    settingsSaveMessage.textContent = data.message || 'Failed to save settings';
                    showToast("Failed to save settings.", "error");
                    announceSettingsSaved(false, data.message || 'Failed to save settings');
                }
            } catch (error) {
                console.error("ERROR: Save settings error:", error);
                settingsSaveMessage.className = "mt-2 text-sm text-red-600";
                settingsSaveMessage.textContent = "An error occurred while saving settings.";
                showToast("An error occurred while saving settings.", "error");
                announceSettingsSaved(false, "An error occurred while saving settings.");
            }
        });
    }

    // --- Email Report Handlers ---
    const testEmailBtn = document.getElementById("test-email-btn");
    const sendWeeklyReportBtn = document.getElementById("send-weekly-report-btn");
    const emailStatusMessage = document.getElementById("email-status-message");

    if (testEmailBtn) {
        testEmailBtn.addEventListener("click", async () => {
            try {
                emailStatusMessage.textContent = "Sending test email...";
                emailStatusMessage.style.color = "var(--color-text-muted)";
                testEmailBtn.disabled = true;

                const response = await csrfFetch('/api/email/test', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({})
                });

                const data = await response.json();

                if (data.success) {
                    emailStatusMessage.textContent = "Test email sent! Check your inbox.";
                    emailStatusMessage.style.color = "var(--color-success)";
                    showToast("Test email sent! Check your inbox.", "success");
                } else {
                    emailStatusMessage.textContent = data.message;
                    emailStatusMessage.style.color = "var(--color-danger)";
                    showToast(data.message, "error");
                }

                testEmailBtn.disabled = false;
                setTimeout(() => {
                    emailStatusMessage.textContent = '';
                }, 5000);
            } catch (error) {
                console.error("Error sending test email:", error);
                emailStatusMessage.textContent = "Could not send the email. Please try again.";
                emailStatusMessage.style.color = "var(--color-danger)";
                showToast("Could not send the email.", "error");
                testEmailBtn.disabled = false;
            }
        });
    }

    if (sendWeeklyReportBtn) {
        sendWeeklyReportBtn.addEventListener("click", async () => {
            if (!selectedChild) {
                showToast("Please select a child first.", "warning");
                return;
            }

            try {
                emailStatusMessage.textContent = "Generating and sending report...";
                emailStatusMessage.style.color = "var(--color-text-muted)";
                sendWeeklyReportBtn.disabled = true;

                const response = await csrfFetch('/api/email/weekly-report', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ studentId: selectedChild._id })
                });

                const data = await response.json();

                if (data.success) {
                    emailStatusMessage.textContent = "Report sent! Check your inbox.";
                    emailStatusMessage.style.color = "var(--color-success)";
                    showToast("Report sent!", "success");
                } else {
                    emailStatusMessage.textContent = data.message;
                    emailStatusMessage.style.color = "var(--color-danger)";
                    showToast(data.message, "error");
                }

                sendWeeklyReportBtn.disabled = false;
                setTimeout(() => {
                    emailStatusMessage.textContent = '';
                }, 5000);
            } catch (error) {
                console.error("Error sending report:", error);
                emailStatusMessage.textContent = "Could not send the email. Please try again.";
                emailStatusMessage.style.color = "var(--color-danger)";
                showToast("Could not send the email.", "error");
                sendWeeklyReportBtn.disabled = false;
            }
        });
    }

    // ============================================
    // PARENT LEARNING CENTER - Mini-Courses
    // ============================================

    async function loadParentCourses() {
        const container = document.getElementById('parent-courses-list');
        const mobileContainer = document.getElementById('mobile-parent-courses-list');
        if (!container) return;

        try {
            const [catalogRes, sessionsRes] = await Promise.all([
                csrfFetch('/api/course-sessions/catalog?audience=parent', { credentials: 'include' }),
                csrfFetch('/api/course-sessions', { credentials: 'include' })
            ]);

            const catalogData = catalogRes.ok ? await catalogRes.json() : { catalog: [] };
            const sessionsData = sessionsRes.ok ? await sessionsRes.json() : { sessions: [] };
            const courses = catalogData.catalog || [];
            const sessions = sessionsData.sessions || [];

            const enrolledMap = {};
            sessions.forEach(s => {
                if (s.status === 'active' || s.status === 'paused') {
                    enrolledMap[s.courseId] = s;
                }
            });

            if (courses.length === 0) {
                container.innerHTML = '<p class="text-sm text-gray-500 text-center">Parent courses coming soon!</p>';
                if (mobileContainer) mobileContainer.innerHTML = container.innerHTML;
                return;
            }

            // Guides that fit a linked child's grade come first, badged
            // "For Jason (grade 9)" (js/parentGuideBands.js — pure, unit-tested).
            const bands = window.ParentGuideBands;
            const ranked = bands
                ? bands.rankGuides(courses, children)
                : { courses, badges: {} };
            const forChildTemplate = (window.MathmatixI18n && MathmatixI18n.t('parent.guides.forChild')) || 'For {name} (grade {grade})';

            const html = ranked.courses.map(course => {
                const gradeBand = course.gradeBand || '';
                const childBadges = (ranked.badges[course.courseId] || []).map(b =>
                    `<span class="parent-course-badge badge-grade badge-for-child">${bands.escapeHtml(bands.badgeText(forChildTemplate, b))}</span>`
                ).join('');
                const desc = course.description || course.tagline || '';
                const truncatedDesc = desc.length > 100 ? desc.substring(0, 100) + '...' : desc;
                const enrolled = enrolledMap[course.courseId];
                const progress = enrolled ? (enrolled.overallProgress || 0) : 0;

                let buttonHtml;
                if (enrolled) {
                    buttonHtml = `
                        <div class="parent-course-progress-bar">
                            <div class="parent-course-progress-fill" style="width: ${progress}%"></div>
                        </div>
                        <button class="parent-course-enroll-btn enrolled" onclick="window.location.href='/parent-course.html?sessionId=${enrolled._id}&courseId=${course.courseId}'">
                            <i class="fas fa-arrow-right"></i> Continue (${progress}%)
                        </button>
                    `;
                } else {
                    buttonHtml = `
                        <button class="parent-course-enroll-btn" onclick="enrollParentCourse('${course.courseId}', this)">
                            <i class="fas fa-play-circle"></i> Start Course
                        </button>
                    `;
                }

                return `
                    <div class="parent-course-card${enrolled ? ' enrolled' : ''}" data-course-id="${course.courseId}">
                        <div class="parent-course-card-title">
                            <i class="fas fa-book-reader"></i>
                            ${course.title}
                        </div>
                        <div class="parent-course-card-desc">${truncatedDesc}</div>
                        <div class="parent-course-card-meta">
                            ${childBadges}
                            ${gradeBand ? `<span class="parent-course-badge badge-grade">${gradeBand}</span>` : ''}
                            <span class="parent-course-badge badge-units">${course.moduleCount || 4} topics</span>
                        </div>
                        ${buttonHtml}
                    </div>
                `;
            }).join('');

            container.innerHTML = html;
            if (mobileContainer) mobileContainer.innerHTML = html;
        } catch (error) {
            console.error('Error loading parent courses:', error);
            container.innerHTML = '<p class="text-sm text-gray-500 text-center">Could not load courses.</p>';
            if (mobileContainer) mobileContainer.innerHTML = container.innerHTML;
        }
    }

    // Enroll in a parent course
    function escHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    const START_COURSE_LABEL = '<i class="fas fa-play-circle"></i> Start Course';

    // Enrollment errors render IN THE CARD and stay until the next attempt —
    // not inside the button and not on a timer (a 3-second flash was the only
    // place the course-cap message ever appeared). When the server says the
    // cap is reached, the card also lists the open courses it counted, each
    // with a Drop control, so the parent can resolve it without leaving.
    function clearEnrollError(btnElement) {
        const card = btnElement && btnElement.closest('.parent-course-card');
        const box = card && card.querySelector('.parent-course-error');
        if (box) box.remove();
    }

    function showEnrollError(btnElement, data) {
        const card = btnElement && btnElement.closest('.parent-course-card');
        if (!card) return;
        clearEnrollError(btnElement);
        const box = document.createElement('div');
        box.className = 'parent-course-error';
        box.setAttribute('role', 'alert');
        const message = (data && data.message) || 'Enrollment failed. Please try again.';
        let manageHtml = '';
        const open = (data && Array.isArray(data.activeCourses)) ? data.activeCourses : [];
        if (data && data.code === 'COURSE_CAP_REACHED' && open.length) {
            manageHtml = `
                <div class="parent-course-error-manage">
                    <div class="parent-course-error-manage-title">Manage courses</div>
                    <ul>
                        ${open.map(c => `
                            <li>
                                <span>${escHtml(c.courseName || c.courseId)}</span>
                                ${c.sessionId ? `<button type="button" class="parent-course-drop-btn" data-session-id="${escHtml(c.sessionId)}">Drop</button>` : ''}
                            </li>`).join('')}
                    </ul>
                </div>`;
        }
        box.innerHTML = `<div><i class="fas fa-exclamation-circle" aria-hidden="true"></i> ${escHtml(message)}</div>${manageHtml}`;
        box.querySelectorAll('.parent-course-drop-btn').forEach(dropBtn => {
            dropBtn.addEventListener('click', async () => {
                // Two-step: first click arms, second click drops (a dropped course
                // starts fresh if re-enrolled, so make it deliberate).
                if (dropBtn.dataset.armed !== '1') {
                    dropBtn.dataset.armed = '1';
                    dropBtn.textContent = 'Confirm drop';
                    return;
                }
                dropBtn.disabled = true;
                try {
                    const res = await csrfFetch(`/api/course-sessions/${encodeURIComponent(dropBtn.dataset.sessionId)}/drop`, {
                        method: 'POST', credentials: 'include'
                    });
                    const out = await res.json().catch(() => ({}));
                    if (!res.ok || !out.success) throw new Error(out.message || 'Could not drop course');
                    showToast('Course dropped. You can start a new one now.', 'success');
                    loadParentCourses();
                } catch (err) {
                    dropBtn.disabled = false;
                    dropBtn.dataset.armed = '';
                    dropBtn.textContent = 'Drop';
                    showToast(err.message || 'Could not drop course.', 'error');
                }
            });
        });
        btnElement.insertAdjacentElement('afterend', box);
    }

    window.enrollParentCourse = async function(courseId, btnElement) {
        clearEnrollError(btnElement);
        try {
            btnElement.disabled = true;
            btnElement.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Enrolling...';

            const res = await csrfFetch('/api/course-sessions/enroll', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ courseId })
            });

            const data = await res.json();

            if (data.success) {
                btnElement.innerHTML = '<i class="fas fa-check-circle"></i> Enrolled!';
                btnElement.classList.add('enrolled');
                showToast("Course enrolled! Redirecting...", "success");
                const sessionId = data.session?._id || '';
                setTimeout(() => {
                    window.location.href = `/parent-course.html?sessionId=${sessionId}&courseId=${courseId}`;
                }, 800);
            } else {
                if (data.message && data.message.includes('Already enrolled')) {
                    btnElement.innerHTML = '<i class="fas fa-arrow-right"></i> Continue Course';
                    btnElement.classList.add('enrolled');
                    btnElement.disabled = false;
                    btnElement.onclick = () => { window.location.href = `/parent-course.html?courseId=${courseId}`; };
                } else {
                    btnElement.innerHTML = START_COURSE_LABEL;
                    btnElement.disabled = false;
                    showEnrollError(btnElement, data);
                }
            }
        } catch (error) {
            console.error('Error enrolling in course:', error);
            btnElement.innerHTML = START_COURSE_LABEL;
            btnElement.disabled = false;
            showEnrollError(btnElement, { message: 'Could not reach the server. Please try again.' });
        }
    };

    // ============================================
    // INITIAL LOAD
    // ============================================

    setupCopyButtons();

    const parentUser = await loadParentUser();
    if (parentUser) {
        // Must await: the real-time polling bootstrap below reads children.length
        // synchronously, so without awaiting, children is still [] and the
        // "LIVE NOW" indicator + session notifications never start on load.
        await loadChildren();
        loadParentSettings();
        loadEmailStatus();
        loadParentCourses();

        // If we arrived from a student's invite email (?acceptInvite=<token>),
        // link this parent to that child, then refresh the dashboard.
        const acceptToken = new URLSearchParams(window.location.search).get('acceptInvite');
        if (acceptToken) {
            try {
                const res = await csrfFetch('/api/parent/accept-invite', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ token: acceptToken }),
                    credentials: 'include'
                });
                const data = await res.json().catch(() => ({}));
                alert(data.message || (res.ok ? "You're now following your child's progress!" : "Couldn't accept this invite."));
                window.history.replaceState({}, '', window.location.pathname);
                if (res.ok) await loadChildren();
            } catch (e) {
                console.error('Accept invite failed:', e);
            }
        }
    }

    // ============================================
    // REAL-TIME UPDATES
    // ============================================

    let parentPollingInterval = null;
    let lastLiveSessionCount = 0;

    function startParentPolling() {
        if (parentPollingInterval) return; // Prevent duplicate intervals
        parentPollingInterval = setInterval(async () => {
            if (children.length === 0) return;

            try {
                let currentLiveSessions = 0;

                // Parallel polling for all children
                const pollResults = await Promise.all(
                    children.map(async (child) => {
                        try {
                            const res = await fetch(`/api/parent/child/${child._id}/progress`, { credentials: 'include' });
                            if (res.ok) {
                                const progress = await res.json();
                                const liveSessions = progress.recentSessions?.filter(s => s.isActive) || [];
                                return { childId: child._id, isLive: liveSessions.length > 0, liveCount: liveSessions.length };
                            }
                        } catch (err) {
                            console.log(`[Polling] Failed to check ${child.firstName}'s status`);
                        }
                        return { childId: child._id, isLive: false, liveCount: 0 };
                    })
                );

                pollResults.forEach(result => {
                    currentLiveSessions += result.liveCount;
                    updateChildLiveStatus(result.childId, result.isLive);
                });

                if (currentLiveSessions > lastLiveSessionCount && lastLiveSessionCount >= 0) {
                    showLiveSessionNotification(currentLiveSessions - lastLiveSessionCount);
                }
                lastLiveSessionCount = currentLiveSessions;

            } catch (error) {
                console.log('[Parent Polling] Error:', error.message);
            }
        }, 60000);
    }

    function stopParentPolling() {
        if (parentPollingInterval) {
            clearInterval(parentPollingInterval);
            parentPollingInterval = null;
        }
    }

    function updateChildLiveStatus(childId, isLive) {
        const cards = document.querySelectorAll('.child-card');
        cards.forEach(card => {
            if (card.dataset.childId !== childId) return;

            const cardHeader = card.querySelector('h3');
            if (!cardHeader) return;

            let liveIndicator = card.querySelector('.live-indicator');

            if (isLive && !liveIndicator) {
                liveIndicator = document.createElement('span');
                liveIndicator.className = 'live-indicator';
                liveIndicator.innerHTML = `<span class="live-badge-dot"></span> ${escText(tr('parent.card.liveNow', 'LIVE NOW'))}`;
                liveIndicator.style.cssText = 'display: inline-flex; align-items: center; gap: 6px; background: var(--color-success); color: white; padding: 4px 10px; border-radius: 12px; font-size: 0.75em; font-weight: bold; margin-left: 10px; vertical-align: middle; white-space: nowrap;';
                cardHeader.appendChild(liveIndicator);

                card.style.borderLeft = '4px solid var(--color-success)';
                card.style.boxShadow = '0 0 20px rgba(39, 174, 96, 0.2)';
            } else if (!isLive && liveIndicator) {
                liveIndicator.remove();
                card.style.borderLeft = '';
                card.style.boxShadow = '';
            }
        });
    }

    function showLiveSessionNotification(count) {
        showToast(
            count === 1
                ? 'Your child just started a learning session!'
                : `${count} children are now learning!`,
            'success',
            8000
        );

        // Play notification sound
        try {
            const audio = new Audio('/sounds/notification.mp3');
            audio.volume = 0.3;
            audio.play().catch(() => {});
        } catch (e) {}
    }

    // Start polling if we have children
    if (children.length > 0) {
        startParentPolling();
    }

    // Handle visibility changes
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            stopParentPolling();
        } else {
            startParentPolling();
        }
    });

    window.addEventListener('beforeunload', stopParentPolling);
});
