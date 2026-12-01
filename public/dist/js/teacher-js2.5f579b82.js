/* --- /js/idle-dialog.js --- */
/**
 * idle-dialog.js — the session-timeout dialog, as a real dialog.
 *
 * The idle warning used to be a native confirm() ("⚠️ Inactivity Detected …
 * Click OK to stay logged in, or Cancel to logout now") and the timeout notice
 * a native alert(). Both look like a browser error on an otherwise fully
 * styled product, and both are BLOCKING: confirm() freezes the event loop, so
 * the countdown the copy promises cannot tick, and a student who walks away
 * comes back to a frozen page whose logout fires the instant they dismiss it.
 *
 * This is the shared replacement. Two callers use it — auto-logout.js (the
 * 30-minute timer, the one chat runs) and sessionManager.js (the 20-minute
 * timer on pages auto-logout is not loaded on) — so the same event never shows
 * a student two different dialogs.
 *
 * Self-contained on purpose: it injects its own stylesheet and depends on no
 * page CSS, because it has to render identically on the seven pages that load
 * design-system.css and the eight that don't. Where the --cr-* tokens DO
 * exist it adopts them, so it follows the page's theme instead of fighting it.
 *
 *   MMIdleDialog.warn({ msRemaining, onStay, onSignOut })  -> live countdown
 *   MMIdleDialog.notice({ title, body, actionLabel, onAction, autoMs })
 *   MMIdleDialog.close()
 */
(function (root) {
  'use strict';

  var STYLE_ID = 'mm-idle-dialog-css';
  var CSS = [
    '.mm-idle{',
    // Adopt the page's design tokens when it has them; the fallbacks are the
    // light palette, which is what the token-less pages render in.
    '  --mmi-panel: var(--cr-bg-panel, #ffffff);',
    '  --mmi-ink: var(--cr-text, #18202b);',
    '  --mmi-dim: var(--cr-text-dim, #5b6876);',
    '  --mmi-accent: var(--cr-accent, #6c5ce7);',
    '  --mmi-accent-strong: var(--cr-accent-strong, #4d3dd1);',
    '  --mmi-warn: var(--cr-warning, #d97706);',
    '  --mmi-border: var(--cr-border-strong, rgba(16,24,40,.12));',
    '  position: fixed; inset: 0; z-index: 2147483000;',
    '  display: flex; align-items: center; justify-content: center;',
    '  padding: 20px;',
    '  background: rgba(11,15,26,.55); -webkit-backdrop-filter: blur(3px); backdrop-filter: blur(3px);',
    '  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;',
    '  animation: mm-idle-fade .18s ease both;',
    '}',
    '@keyframes mm-idle-fade{from{opacity:0}to{opacity:1}}',
    '@keyframes mm-idle-rise{from{opacity:0;transform:translateY(10px) scale(.985)}to{opacity:1;transform:none}}',
    '.mm-idle-card{',
    '  width: 100%; max-width: 420px; box-sizing: border-box;',
    '  background: var(--mmi-panel); color: var(--mmi-ink);',
    '  border: 1px solid var(--mmi-border); border-radius: 18px;',
    '  padding: 26px 26px 22px; text-align: center;',
    '  box-shadow: 0 18px 48px rgba(0,0,0,.28);',
    '  animation: mm-idle-rise .22s cubic-bezier(.2,1,.3,1) both;',
    '}',
    '.mm-idle-ic{',
    '  width: 46px; height: 46px; margin: 0 auto 14px; border-radius: 50%;',
    '  display: flex; align-items: center; justify-content: center; font-size: 22px;',
    '  background: color-mix(in srgb, var(--mmi-warn) 16%, transparent);',
    '}',
    '.mm-idle-t{ margin: 0 0 8px; font-size: 19px; font-weight: 700; letter-spacing: -.01em; }',
    '.mm-idle-b{ margin: 0; font-size: 14.5px; line-height: 1.55; color: var(--mmi-dim); }',
    '.mm-idle-count{',
    '  display: block; margin: 16px auto 4px;',
    '  font-size: 30px; font-weight: 700; font-variant-numeric: tabular-nums;',
    '  color: var(--mmi-ink); letter-spacing: .01em;',
    '}',
    '.mm-idle-acts{ display: flex; flex-direction: column; gap: 9px; margin-top: 20px; }',
    '.mm-idle-btn{',
    '  width: 100%; padding: 12px 18px; border-radius: 12px; cursor: pointer;',
    '  font: 600 14.5px/1 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;',
    '  border: 1px solid transparent; transition: filter .15s ease, background .15s ease;',
    '}',
    '.mm-idle-btn:focus-visible{ outline: 2px solid var(--mmi-accent); outline-offset: 2px; }',
    '.mm-idle-btn.is-primary{ background: var(--mmi-accent); color: #fff; }',
    '.mm-idle-btn.is-primary:hover{ background: var(--mmi-accent-strong); }',
    '.mm-idle-btn.is-ghost{ background: transparent; color: var(--mmi-dim); border-color: var(--mmi-border); }',
    '.mm-idle-btn.is-ghost:hover{ color: var(--mmi-ink); background: color-mix(in srgb, var(--mmi-ink) 6%, transparent); }',
    '.mm-idle-sr{ position:absolute; width:1px; height:1px; margin:-1px; padding:0; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; border:0; }',
    '@media (prefers-reduced-motion: reduce){ .mm-idle, .mm-idle-card{ animation: none; } }',
    '@media (max-width: 420px){ .mm-idle-card{ padding: 22px 18px 18px; } .mm-idle-count{ font-size: 26px; } }',
  ].join('\n');

  function injectCss(doc) {
    if (doc.getElementById(STYLE_ID)) return;
    var st = doc.createElement('style');
    st.id = STYLE_ID;
    st.textContent = CSS;
    (doc.head || doc.documentElement).appendChild(st);
  }

  var open = null;   // { el, tick, restoreFocus, onEscape }

  function close() {
    if (!open) return;
    if (open.tick) clearInterval(open.tick);
    if (open.autoTimer) clearTimeout(open.autoTimer);
    document.removeEventListener('keydown', open.onKeydown, true);
    if (open.el.parentNode) open.el.parentNode.removeChild(open.el);
    var restore = open.restoreFocus;
    open = null;
    // Give focus back to whatever the student was on, so a keyboard user is
    // not dumped at the top of the document.
    try { if (restore && restore.focus) restore.focus(); } catch (_) { /* gone */ }
  }

  function mmss(ms) {
    var total = Math.max(0, Math.round(ms / 1000));
    var m = Math.floor(total / 60);
    var s = total % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  /**
   * Build the shell. `buttons` is [{ label, kind, onClick }] in visual order;
   * the first is the one focus lands on, so it must always be the safe choice.
   */
  function build(opts) {
    close();
    var doc = document;
    injectCss(doc);

    var el = doc.createElement('div');
    el.className = 'mm-idle';
    el.setAttribute('role', 'alertdialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-labelledby', 'mm-idle-t');
    el.setAttribute('aria-describedby', 'mm-idle-b');

    var card = doc.createElement('div');
    card.className = 'mm-idle-card';

    var ic = doc.createElement('div');
    ic.className = 'mm-idle-ic';
    ic.setAttribute('aria-hidden', 'true');
    ic.textContent = opts.icon || '⏳';

    var h = doc.createElement('h2');
    h.className = 'mm-idle-t'; h.id = 'mm-idle-t';
    h.textContent = opts.title;

    var p = doc.createElement('p');
    p.className = 'mm-idle-b'; p.id = 'mm-idle-b';
    p.textContent = opts.body;

    card.appendChild(ic); card.appendChild(h); card.appendChild(p);

    var count = null;
    var live = null;
    if (opts.countdown) {
      count = doc.createElement('strong');
      count.className = 'mm-idle-count';
      // The seconds tick once a second — announcing that would flood a screen
      // reader. The visual number is hidden from AT and a polite region below
      // carries the same information at whole-minute granularity instead.
      count.setAttribute('aria-hidden', 'true');
      live = doc.createElement('span');
      live.className = 'mm-idle-sr';
      live.setAttribute('aria-live', 'polite');
      card.appendChild(count); card.appendChild(live);
    }

    var acts = doc.createElement('div');
    acts.className = 'mm-idle-acts';
    var first = null;
    (opts.buttons || []).forEach(function (b) {
      var btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'mm-idle-btn is-' + (b.kind || 'ghost');
      btn.textContent = b.label;
      btn.addEventListener('click', function (ev) {
        // Never let the click reach the document-level activity listeners that
        // reset the very timer this dialog is asking about — the caller
        // decides what the answer means, not the click.
        ev.stopPropagation();
        var fn = b.onClick;
        close();
        if (fn) fn();
      });
      acts.appendChild(btn);
      if (!first) first = btn;
    });
    card.appendChild(acts);
    el.appendChild(card);

    // The scrim swallows clicks: dismissing by missing the card is not an
    // answer to "are you still there?".
    el.addEventListener('click', function (ev) { ev.stopPropagation(); });

    open = {
      el: el,
      restoreFocus: doc.activeElement,
      count: count,
      live: live,
      onKeydown: function (ev) {
        if (!open) return;
        if (ev.key === 'Escape') {
          // Escape takes the safe branch (stay signed in), never the
          // destructive one.
          ev.preventDefault(); ev.stopPropagation();
          if (first) first.click();
          return;
        }
        if (ev.key !== 'Tab') return;
        // Trap focus: the dialog is the only thing on the page that matters.
        var f = el.querySelectorAll('button');
        if (!f.length) return;
        var lo = f[0], hi = f[f.length - 1];
        if (ev.shiftKey && doc.activeElement === lo) { ev.preventDefault(); hi.focus(); }
        else if (!ev.shiftKey && doc.activeElement === hi) { ev.preventDefault(); lo.focus(); }
      },
    };

    doc.addEventListener('keydown', open.onKeydown, true);
    (doc.body || doc.documentElement).appendChild(el);
    if (first) first.focus();
    return open;
  }

  var api = {
    /**
     * The idle warning, with a countdown that actually counts down.
     * `msRemaining` is re-read from `getRemaining()` every second when the
     * caller supplies one, so the number stays honest if the page was
     * throttled in a background tab.
     */
    warn: function (opts) {
      opts = opts || {};
      var getRemaining = opts.getRemaining || function () { return opts.msRemaining || 0; };
      var state = build({
        icon: '⏳',
        title: opts.title || 'Still there?',
        body: opts.body || 'You’ve been idle for a while, so we’ll sign you out to keep your account safe.',
        countdown: true,
        buttons: [
          { label: opts.stayLabel || 'I’m still here', kind: 'primary', onClick: opts.onStay },
          { label: opts.signOutLabel || 'Sign out now', kind: 'ghost', onClick: opts.onSignOut },
        ],
      });

      var lastMinute = -1;
      function paint() {
        if (!open || open !== state) return;
        var ms = getRemaining();
        state.count.textContent = mmss(ms);
        var mins = Math.ceil(ms / 60000);
        if (mins !== lastMinute) {
          lastMinute = mins;
          state.live.textContent = mins > 1
            ? 'Signing out in about ' + mins + ' minutes.'
            : 'Signing out in less than a minute.';
        }
        if (ms <= 0) { clearInterval(state.tick); state.tick = null; }
      }
      paint();
      state.tick = setInterval(paint, 1000);
      return state;
    },

    /** A one-button notice — what alert() was doing, without blocking. */
    notice: function (opts) {
      opts = opts || {};
      var state = build({
        icon: opts.icon || '👋',
        title: opts.title || 'You’ve been signed out',
        body: opts.body || 'We signed you out after a long stretch of inactivity.',
        buttons: [{ label: opts.actionLabel || 'Sign in again', kind: 'primary', onClick: opts.onAction }],
      });
      // Don't strand someone who never clicks — the page behind them is dead.
      if (opts.autoMs && opts.onAction) {
        state.autoTimer = setTimeout(function () { close(); opts.onAction(); }, opts.autoMs);
      }
      return state;
    },

    close: close,
    isOpen: function () { return !!open; },
  };

  root.MMIdleDialog = api;
})(window);

;
/* --- /js/auto-logout.js --- */
/**
 * AUTO-LOGOUT MANAGER
 *
 * Handles automatic logout in two scenarios:
 * 1. Inactivity timeout (30 minutes default)
 * 2. Manual logout button (handled elsewhere)
 *
 * The idle timeout continues to count even when the tab is hidden/minimized.
 * When the tab becomes visible again, we check if the timeout has already
 * elapsed and immediately log out if so.
 *
 * The warning and the timed-out notice render through MMIdleDialog
 * (js/idle-dialog.js), NOT confirm()/alert(). Beyond looking like the product,
 * that matters behaviourally: confirm() blocks the event loop, so the "2
 * minutes" the copy promised could never tick down, and the logout timer fired
 * the instant a returning student dismissed it. The styled dialog is
 * non-blocking, so the countdown is real and the grace period is real.
 */

(function() {
  'use strict';

  // Configuration
  const INACTIVITY_TIMEOUT = 30 * 60 * 1000; // 30 minutes in milliseconds
  const WARNING_BEFORE_LOGOUT = 2 * 60 * 1000; // Warn 2 minutes before logout
  const SESSION_KEY = 'mathmatix_tab_session_active';

  let inactivityTimer = null;
  let warningTimer = null;
  let warningShown = false;
  let lastActivityTime = Date.now(); // Track the actual wall-clock time of last activity

  /**
   * Perform logout - destroys server session via the CSRF-exempt endpoint
   */
  function performLogout() {
    // Clear ALL session storage (including tab session flag)
    if (window.StorageUtils) {
      StorageUtils.session.clear();
    } else {
      try {
        sessionStorage.clear();
      } catch (e) {
        console.warn('[Auto-Logout] Could not clear sessionStorage:', e);
      }
    }

    // Clear UI language cache so next user on shared device gets a clean state.
    // Guarded like the block above it: this line was bare, so on any page that
    // ever loads auto-logout.js without storage-utils.js it throws a
    // ReferenceError, the rest of performLogout never runs, and the timeout
    // silently does nothing at all — no beacon, no redirect. Every page
    // currently loads both; this just stops that being load-bearing.
    if (window.StorageUtils) StorageUtils.local.removeItem('mathmatix_ui_lang');

    // Use the CSRF-exempt /api/session/end endpoint (sendBeacon can't send CSRF headers).
    // This endpoint destroys the express session on the server side.
    const payload = JSON.stringify({ reason: 'auto_logout', destroySession: true });
    const blob = new Blob([payload], { type: 'application/json' });
    navigator.sendBeacon('/api/session/end', blob);
  }

  /**
   * Log out and tell the student why, without a blocking alert() sitting
   * between them and the login page.
   */
  function logoutWithNotice() {
    performLogout();
    const go = () => { window.location.href = '/login.html'; };
    if (!window.MMIdleDialog) { go(); return; }
    window.MMIdleDialog.notice({
      title: 'You’ve been signed out',
      body: 'We signed you out after a long stretch of inactivity. Your work is saved.',
      actionLabel: 'Sign in again',
      onAction: go,
      autoMs: 8000,
    });
  }

  /**
   * Show inactivity warning.
   *
   * While it is up, `resetInactivityTimer` ignores activity events — answering
   * "are you still there?" is what the buttons are for. The native confirm()
   * this replaced got that for free by freezing the event loop; without the
   * guard, any stray click would silently re-arm the timer and leave the
   * dialog on screen with nothing behind it.
   */
  function showInactivityWarning() {
    if (warningShown) return;
    warningShown = true;

    const deadline = lastActivityTime + INACTIVITY_TIMEOUT;

    const stay = () => {
      warningShown = false;          // must clear BEFORE the reset guard runs
      lastActivityTime = Date.now();
      resetInactivityTimer();
    };
    const signOut = () => {
      performLogout();
      window.location.href = '/login.html';
    };

    if (!window.MMIdleDialog) {
      // idle-dialog.js missing (page didn't load it) — keep the old prompt
      // rather than silently dropping the warning entirely.
      const mins = Math.ceil(WARNING_BEFORE_LOGOUT / 60000);
      if (confirm(`You will be signed out in ${mins} minutes due to inactivity.\n\nOK to stay signed in, Cancel to sign out now.`)) stay();
      else signOut();
      return;
    }

    window.MMIdleDialog.warn({
      // Read the deadline live so the number stays honest even if the tab was
      // throttled while hidden.
      getRemaining: () => deadline - Date.now(),
      onStay: stay,
      onSignOut: signOut,
    });
  }

  /**
   * Reset inactivity timer
   */
  function resetInactivityTimer() {
    // The warning dialog is a question. Until it is answered, a stray click or
    // keypress must not answer it for the student.
    if (warningShown) return;

    // Clear existing timers
    if (inactivityTimer) clearTimeout(inactivityTimer);
    if (warningTimer) clearTimeout(warningTimer);
    warningShown = false;
    lastActivityTime = Date.now();

    // Set warning timer (fires before logout)
    warningTimer = setTimeout(() => {
      showInactivityWarning();
    }, INACTIVITY_TIMEOUT - WARNING_BEFORE_LOGOUT);

    // Set logout timer (fires after full timeout)
    inactivityTimer = setTimeout(() => {
      console.log('[Auto-Logout] Session timed out due to inactivity');
      logoutWithNotice();
    }, INACTIVITY_TIMEOUT);
  }

  /**
   * Mark tab session as active (set on every protected page load)
   */
  function activateTabSession() {
    if (window.StorageUtils) {
      StorageUtils.session.setItem(SESSION_KEY, 'true');
    } else {
      try {
        sessionStorage.setItem(SESSION_KEY, 'true');
      } catch (e) {
        console.warn('[Auto-Logout] Could not set sessionStorage:', e);
      }
    }
    console.log('[Auto-Logout] Tab session activated');
  }

  /**
   * Initialize auto-logout
   */
  function initialize() {
    // Skip if on login/signup pages (user not authenticated yet)
    const publicPages = ['/login.html', '/signup.html', '/index.html', '/privacy.html', '/terms.html'];
    const currentPage = window.location.pathname;

    if (publicPages.some(page => currentPage.endsWith(page))) {
      console.log('[Auto-Logout] Skipping - public page');
      return;
    }

    // Activate tab session (set flag in sessionStorage)
    activateTabSession();

    console.log('[Auto-Logout] Initialized with inactivity timeout');

    // 1. INACTIVITY TIMEOUT
    // Listen for user activity events
    const activityEvents = ['mousedown', 'keydown', 'scroll', 'touchstart', 'click'];
    activityEvents.forEach(event => {
      document.addEventListener(event, resetInactivityTimer, { passive: true });
    });

    // Start the timer
    resetInactivityTimer();

    // 2. VISIBILITY CHANGE - check elapsed idle time when tab becomes visible again.
    // Timers are NOT paused when the tab is hidden; they continue running.
    // However, browsers may throttle setTimeout in background tabs, so when the
    // tab becomes visible we check if the timeout has already elapsed.
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        // Tab just became visible - check how long user was actually idle
        const idleMs = Date.now() - lastActivityTime;

        if (idleMs >= INACTIVITY_TIMEOUT) {
          // Already past timeout - log out immediately
          console.log('[Auto-Logout] Tab returned after idle timeout elapsed');
          performLogout();
          window.location.href = '/login.html';
        } else if (idleMs >= INACTIVITY_TIMEOUT - WARNING_BEFORE_LOGOUT) {
          // In the warning window - show warning and restart timer for remaining time
          if (inactivityTimer) clearTimeout(inactivityTimer);
          if (warningTimer) clearTimeout(warningTimer);

          const remaining = INACTIVITY_TIMEOUT - idleMs;
          inactivityTimer = setTimeout(() => {
            console.log('[Auto-Logout] Session timed out due to inactivity');
            logoutWithNotice();
          }, remaining);

          showInactivityWarning();
        }
        // If less than warning threshold, timers are still running correctly
      }
    });

    // 3. STORAGE EVENT (for cross-tab logout sync)
    // If user logs out in one tab, logout in all tabs
    window.addEventListener('storage', (event) => {
      if (event.key === 'logout-event') {
        console.log('[Auto-Logout] Logout detected in another tab');
        // Clear all session data
        if (window.StorageUtils) {
          StorageUtils.session.clear();
        } else {
          try {
            sessionStorage.clear();
          } catch (e) {
            console.warn('[Auto-Logout] Could not clear sessionStorage:', e);
          }
        }
        window.location.href = '/login.html';
      }
    });
  }

  // Initialize when DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize);
  } else {
    initialize();
  }

  // Expose logout function globally for manual logout buttons
  window.triggerLogout = function() {
    // Set storage event to logout all tabs
    if (window.StorageUtils) {
      StorageUtils.local.setItem('logout-event', Date.now().toString());
      StorageUtils.local.removeItem('logout-event'); // Clean up
    } else {
      try {
        localStorage.setItem('logout-event', Date.now().toString());
        localStorage.removeItem('logout-event'); // Clean up
      } catch (e) {
        console.warn('[Auto-Logout] Could not access localStorage for cross-tab logout:', e);
      }
    }

    performLogout(); // This clears sessionStorage
    window.location.href = '/login.html';
  };

  // Expose session activation for login page
  window.activateTabSession = activateTabSession;

})();

;
/* --- /js/teacher-live-feed.js --- */
// public/js/teacher-live-feed.js
// Live Activity Feed for Teacher Dashboard

class TeacherLiveFeed {
    constructor() {
        this.activityFeedDiv = document.getElementById("activity-feed");
        this.refreshBtn = document.getElementById("refresh-feed-btn");
        this.pauseBtn = document.getElementById("pause-feed-btn");
        this.filterButtons = document.querySelectorAll('.filter-btn');

        this.isPaused = false;
        this.currentFilter = 'all';
        this.pollInterval = null;
        this.POLL_INTERVAL_MS = 30000; // 30 seconds

        this.init();
    }

    init() {
        this.setupEventListeners();
        this.startPolling();
        this.fetchLiveFeed(); // Initial load
    }

    setupEventListeners() {
        // Refresh button
        if (this.refreshBtn) {
            this.refreshBtn.addEventListener('click', () => {
                const icon = this.refreshBtn.querySelector('i');
                if (icon) icon.classList.add('fa-spin');
                this.fetchLiveFeed().finally(() => {
                    const icon = this.refreshBtn.querySelector('i');
                    if (icon) icon.classList.remove('fa-spin');
                });
            });
        }

        // Pause/Resume button
        if (this.pauseBtn) {
            this.pauseBtn.addEventListener('click', () => this.togglePause());
        }

        // Filter buttons
        this.filterButtons.forEach(btn => {
            btn.addEventListener('click', () => {
                this.filterButtons.forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                this.currentFilter = btn.dataset.filter;
                this.renderFeed(this.cachedFeed);
            });
        });
    }

    togglePause() {
        this.isPaused = !this.isPaused;
        const icon = this.pauseBtn.querySelector('i');

        if (this.isPaused) {
            this.stopPolling();
            if (icon) {
                icon.classList.remove('fa-pause');
                icon.classList.add('fa-play');
            }
            this.pauseBtn.title = 'Resume Updates';
            this.pauseBtn.classList.add('active');
        } else {
            this.startPolling();
            if (icon) {
                icon.classList.remove('fa-play');
                icon.classList.add('fa-pause');
            }
            this.pauseBtn.title = 'Pause Updates';
            this.pauseBtn.classList.remove('active');
        }
    }

    startPolling() {
        if (this.pollInterval) return;
        this.pollInterval = setInterval(() => {
            if (!this.isPaused) {
                this.fetchLiveFeed();
            }
        }, this.POLL_INTERVAL_MS);
    }

    stopPolling() {
        if (this.pollInterval) {
            clearInterval(this.pollInterval);
            this.pollInterval = null;
        }
    }

    async fetchLiveFeed() {
        try {
            const response = await fetch('/api/teacher/live-feed', {
                credentials: 'include'
            });

            if (!response.ok) {
                if (response.status === 401 || response.status === 403) {
                    window.location.href = '/login.html';
                    return;
                }
                throw new Error('Failed to fetch live feed');
            }

            const feed = await response.json();
            this.cachedFeed = feed;
            this.renderFeed(feed);
            // The Today view reads the same poll instead of running its own.
            document.dispatchEvent(new CustomEvent('mm:live-feed', { detail: { feed } }));
        } catch (error) {
            console.error('Error fetching live feed:', error);
            this.showError('Unable to load activity feed. Retrying...');
        }
    }

    renderFeed(feed) {
        if (!feed || feed.length === 0) {
            this.showEmptyState();
            return;
        }

        // Apply filter
        let filteredFeed = feed;
        if (this.currentFilter === 'struggling') {
            filteredFeed = feed.filter(item => item.isStruggling);
        } else if (this.currentFilter === 'milestones') {
            filteredFeed = feed.filter(item =>
                item.alerts && item.alerts.some(a => a.type === 'milestone')
            );
        }

        if (filteredFeed.length === 0) {
            this.showEmptyState(`No ${this.currentFilter} activity`);
            return;
        }

        this.activityFeedDiv.innerHTML = filteredFeed.map(item => this.renderActivityItem(item)).join('');

        // Add click handlers for expanding alerts
        this.activityFeedDiv.querySelectorAll('.activity-item').forEach(el => {
            el.addEventListener('click', (e) => {
                // Don't expand if clicking on acknowledge button
                if (e.target.classList.contains('acknowledge-btn') || e.target.closest('.acknowledge-btn')) {
                    return;
                }
                this.toggleAlertDetails(el);
            });
        });

        // Add acknowledge button handlers
        this.activityFeedDiv.querySelectorAll('.acknowledge-btn').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const conversationId = btn.dataset.conversationId;
                const alertIndex = btn.dataset.alertIndex;
                await this.acknowledgeAlert(conversationId, alertIndex);
            });
        });
    }

    renderActivityItem(item) {
        const duration = Math.floor(item.duration || 0);
        // Accuracy is first-try: each problem once, scored on the first
        // attempt. problemsAttempted counts retries and skips too, which
        // made 64% read as 73% across 62 prod sessions (2026-11-17).
        const ftAttempted = item.firstTryAttempted || 0;
        const accuracy = ftAttempted > 0
            ? Math.round(((item.firstTryCorrect || 0) / ftAttempted) * 100)
            : 0;

        // Determine alert class
        let alertClass = '';
        if (item.severity === 'high') {
            alertClass = 'alert-high';
        } else if (item.isStruggling) {
            alertClass = 'struggling';
        } else if (item.alerts && item.alerts.some(a => a.type === 'milestone')) {
            alertClass = 'milestone';
        }

        // Time ago
        const timeAgo = this.formatTimeAgo(new Date(item.lastActivity));

        // Unacknowledged alerts
        const unacknowledgedAlerts = item.alerts
            ? item.alerts.filter(a => !a.acknowledged).length
            : 0;

        return `
            <div class="activity-item ${alertClass}" data-student-id="${item.studentId}" data-conversation-id="${item.conversationId}">
                <div class="activity-header">
                    <div>
                        <span class="status-dot active"></span>
                        <span class="student-name">${item.studentName}</span>
                        ${unacknowledgedAlerts > 0 ? `<span class="alert-badge">${unacknowledgedAlerts}</span>` : ''}
                    </div>
                    <span class="activity-time">${timeAgo}</span>
                </div>

                <div class="activity-summary">
                    ${item.liveSummary || 'Active session in progress...'}
                </div>

                <div class="activity-meta">
                    ${item.currentTopic ? `<span class="meta-badge topic"><i class="fas fa-book"></i> ${item.currentTopic}</span>` : ''}
                    ${ftAttempted > 0 ? `<span class="meta-badge problems" title="Problems right on the first try">${item.firstTryCorrect || 0}/${ftAttempted} first try</span>` : ''}
                    ${ftAttempted > 0 ? `<span class="meta-badge accuracy" title="First-try accuracy"><i class="fas fa-check-circle"></i> ${accuracy}%</span>` : ''}
                    ${item.problemsAttempted > ftAttempted ? `<span class="meta-badge" title="Every attempt, retries and skips included">${item.problemsAttempted} attempts</span>` : ''}
                    ${item.isStruggling && item.strugglingWith ? `<span class="meta-badge struggling"><i class="fas fa-exclamation-triangle"></i> ${item.strugglingWith}</span>` : ''}
                    <span class="meta-badge"><i class="fas fa-clock"></i> ${duration} min</span>
                </div>

                ${this.renderAlertDetails(item)}
            </div>
        `;
    }

    renderAlertDetails(item) {
        if (!item.alerts || item.alerts.length === 0) {
            return '';
        }

        const alertsHTML = item.alerts.map((alert, index) => {
            const alertTypeIcon = alert.type === 'struggle' ? 'fa-exclamation-triangle' :
                                 alert.type === 'milestone' ? 'fa-trophy' :
                                 alert.type === 'extended-session' ? 'fa-clock' :
                                 'fa-info-circle';

            const alertTypeClass = alert.type === 'struggle' ? 'alert-struggle' :
                                   alert.type === 'milestone' ? 'alert-milestone' :
                                   'alert-info';

            return `
                <div class="alert-detail-item ${alertTypeClass} ${alert.acknowledged ? 'acknowledged' : ''}">
                    <div class="alert-content">
                        <i class="fas ${alertTypeIcon}"></i>
                        <span>${alert.message}</span>
                    </div>
                    ${!alert.acknowledged ? `
                        <button class="acknowledge-btn btn btn-sm btn-secondary"
                                data-conversation-id="${item.conversationId}"
                                data-alert-index="${index}">
                            <i class="fas fa-check"></i> Acknowledge
                        </button>
                    ` : `
                        <span class="acknowledged-label"><i class="fas fa-check-circle"></i> Acknowledged</span>
                    `}
                </div>
            `;
        }).join('');

        return `
            <div class="alert-details" style="display: none;">
                <div class="alert-details-header">
                    <strong><i class="fas fa-bell"></i> Alerts</strong>
                </div>
                ${alertsHTML}
            </div>
        `;
    }

    toggleAlertDetails(activityElement) {
        const alertDetails = activityElement.querySelector('.alert-details');
        if (!alertDetails) return;

        const isExpanded = alertDetails.style.display !== 'none';
        alertDetails.style.display = isExpanded ? 'none' : 'block';
        activityElement.classList.toggle('expanded', !isExpanded);
    }

    async acknowledgeAlert(conversationId, alertIndex) {
        try {
            const response = await fetch(`/api/teacher/alerts/${conversationId}/${alertIndex}/acknowledge`, {
                method: 'POST',
                credentials: 'include'
            });

            if (!response.ok) {
                throw new Error('Failed to acknowledge alert');
            }

            // Refresh the feed to show updated acknowledgment status
            await this.fetchLiveFeed();

        } catch (error) {
            console.error('Error acknowledging alert:', error);
            alert('Failed to acknowledge alert. Please try again.');
        }
    }

    formatTimeAgo(date) {
        const seconds = Math.floor((new Date() - date) / 1000);

        if (seconds < 60) return 'just now';
        if (seconds < 120) return '1 min ago';
        if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
        if (seconds < 7200) return '1 hour ago';
        return `${Math.floor(seconds / 3600)} hours ago`;
    }

    showEmptyState(message = 'No active sessions') {
        this.activityFeedDiv.innerHTML = `
            <div class="feed-empty-state">
                <i class="fas fa-inbox"></i>
                <p>${message}</p>
            </div>
        `;
    }

    showError(message) {
        this.activityFeedDiv.innerHTML = `
            <div class="feed-empty-state">
                <i class="fas fa-exclamation-circle"></i>
                <p>${message}</p>
            </div>
        `;
    }

    showStudentDetails(studentId) {
        // Trigger the existing "View History" functionality
        const viewHistoryBtn = document.querySelector(`[data-student-id="${studentId}"].view-history-btn`);
        if (viewHistoryBtn) {
            viewHistoryBtn.click();
        }
    }

    destroy() {
        this.stopPolling();
    }
}

// Initialize when DOM is ready
let liveFeed;
document.addEventListener('DOMContentLoaded', () => {
    liveFeed = new TeacherLiveFeed();
    // Published deliberately: the mobile alerts drawer mirrors this feed's
    // markup and needs the instance to expand an item or acknowledge an alert.
    // The drawer could otherwise only reach `liveFeed` through the shared
    // classic-script scope, which happens to work but silently depends on
    // these files staying non-modules and in their current bundle order.
    window.teacherLiveFeed = liveFeed;
});

// Clean up on page unload
window.addEventListener('beforeunload', () => {
    if (liveFeed) {
        liveFeed.destroy();
    }
});

;
/* --- /js/teacher-live-monitor.js --- */
// public/js/teacher-live-monitor.js
// Teacher dashboard module for the Live Class Monitor tab.
// Renders a real-time grid of student statuses, violation badges,
// and a "spy" modal for observing individual students.

(function () {
  'use strict';

  let monitorState = {
    eventSource: null,
    currentClassId: null,
    isLocked: false,
    sessionId: null,
    students: [],
    spyModal: null,
    spyInterval: null,
    selectedStudentId: null
  };

  // ─── INITIALIZATION ─────────────────────────────────────────────────────────

  function initMonitorTab() {
    const monitorTab = document.getElementById('monitor-tab');
    if (!monitorTab) return;

    // Populate class selector
    populateClassSelector();

    // Bind control buttons
    const activateBtn = document.getElementById('monitor-activate-btn');
    const deactivateBtn = document.getElementById('monitor-deactivate-btn');
    const classSelect = document.getElementById('monitor-class-select');

    if (activateBtn) activateBtn.addEventListener('click', activateLock);
    if (deactivateBtn) deactivateBtn.addEventListener('click', deactivateLock);
    if (classSelect) classSelect.addEventListener('change', onClassChange);
  }

  async function populateClassSelector() {
    const select = document.getElementById('monitor-class-select');
    if (!select) return;

    try {
      const res = await csrfFetch('/api/teacher/classes');
      if (!res.ok) return;

      // /api/teacher/classes answers { success, classes } — iterating the
      // envelope threw "classes is not iterable" and left this picker empty.
      const body = await res.json();
      const classes = Array.isArray(body) ? body : (body.classes || []);
      select.innerHTML = classes.length
        ? '<option value="">-- Select a class --</option>'
        : '<option value="">Create a class first (Classes tab)</option>';

      for (const cls of classes) {
        const opt = document.createElement('option');
        opt.value = cls._id;
        opt.textContent = `${cls.className}${cls.period ? ` · ${cls.period}` : ""} (${cls.studentCount ?? cls.enrolledStudents?.length ?? 0} students)`;
        select.appendChild(opt);
      }
    } catch (e) {
      console.error('[Monitor] Failed to load classes:', e);
    }
  }

  async function onClassChange() {
    const classId = document.getElementById('monitor-class-select')?.value;
    if (!classId) {
      stopStream();
      renderEmptyGrid();
      return;
    }

    monitorState.currentClassId = classId;

    // Check if there's an active lock session
    try {
      const res = await csrfFetch(`/api/browser-lock/status/${classId}`);
      const data = await res.json();
      monitorState.isLocked = data.locked;
      monitorState.sessionId = data.sessionId || null;
      updateLockControls();
    } catch (e) {
      console.error('[Monitor] Failed to check status:', e);
    }

    // Start live stream
    startStream(classId);
  }

  // ─── LOCK CONTROLS ────────────────────────────────────────────────────────

  async function activateLock() {
    const classId = monitorState.currentClassId;
    if (!classId) {
      showMonitorToast('Please select a class first.', 'warning');
      return;
    }

    // Gather settings from the UI
    const settings = {
      enforceFullscreen: document.getElementById('lock-enforce-fullscreen')?.checked || false,
      blockNavigation: document.getElementById('lock-block-navigation')?.checked !== false,
      trackTabSwitches: document.getElementById('lock-track-tabs')?.checked !== false,
      showWarningOnViolation: true,
      maxViolationsBeforeAlert: parseInt(document.getElementById('lock-max-violations')?.value) || 3,
      lockMessage: document.getElementById('lock-message')?.value || 'Your teacher has enabled focus mode. Please stay on this page.'
    };

    const sessionName = document.getElementById('lock-session-name')?.value || '';

    try {
      const res = await csrfFetch('/api/browser-lock/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ classId, sessionName, settings })
      });

      const data = await res.json();
      if (data.success) {
        monitorState.isLocked = true;
        monitorState.sessionId = data.sessionId;
        updateLockControls();
        showMonitorToast(`Focus mode activated! ${data.studentCount} students affected.`, 'success');
      } else {
        showMonitorToast(data.message || 'Failed to activate.', 'error');
      }
    } catch (e) {
      showMonitorToast('Failed to activate focus mode.', 'error');
    }
  }

  async function deactivateLock() {
    try {
      const res = await csrfFetch('/api/browser-lock/deactivate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          classId: monitorState.currentClassId,
          sessionId: monitorState.sessionId
        })
      });

      const data = await res.json();
      if (data.success) {
        monitorState.isLocked = false;
        monitorState.sessionId = null;
        updateLockControls();

        const summary = data.summary;
        showMonitorToast(
          `Focus mode ended. Duration: ${summary.duration}min, Violations: ${summary.totalViolations}`,
          'info'
        );
      }
    } catch (e) {
      showMonitorToast('Failed to deactivate.', 'error');
    }
  }

  function updateLockControls() {
    const activateBtn = document.getElementById('monitor-activate-btn');
    const deactivateBtn = document.getElementById('monitor-deactivate-btn');
    const lockStatus = document.getElementById('monitor-lock-status');
    const settingsPanel = document.getElementById('lock-settings-panel');

    if (activateBtn) activateBtn.style.display = monitorState.isLocked ? 'none' : '';
    if (deactivateBtn) deactivateBtn.style.display = monitorState.isLocked ? '' : 'none';
    if (lockStatus) {
      lockStatus.textContent = monitorState.isLocked ? 'FOCUS MODE ACTIVE' : 'Focus mode off';
      lockStatus.className = monitorState.isLocked
        ? 'monitor-lock-status active'
        : 'monitor-lock-status inactive';
    }
    if (settingsPanel) {
      settingsPanel.style.display = monitorState.isLocked ? 'none' : '';
    }
  }

  // ─── SSE LIVE STREAM ──────────────────────────────────────────────────────

  function startStream(classId) {
    stopStream();

    monitorState.eventSource = new EventSource(
      `/api/browser-lock/monitor/stream?classId=${encodeURIComponent(classId)}`
    );

    monitorState.eventSource.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        monitorState.students = data.students || [];
        monitorState.isLocked = data.locked;
        monitorState.sessionId = data.sessionId || null;
        updateLockControls();
        renderStudentGrid(data);
      } catch (e) {
        console.error('[Monitor] Failed to parse SSE data:', e);
      }
    };

    monitorState.eventSource.onerror = () => {
      console.warn('[Monitor] SSE connection lost, will retry...');
    };
  }

  function stopStream() {
    if (monitorState.eventSource) {
      monitorState.eventSource.close();
      monitorState.eventSource = null;
    }
  }

  // ─── STUDENT GRID RENDERING ────────────────────────────────────────────────

  function renderStudentGrid(data) {
    const grid = document.getElementById('monitor-student-grid');
    if (!grid) return;

    const students = data.students || [];

    if (students.length === 0) {
      grid.innerHTML = `
        <div class="monitor-empty">
          <i class="fas fa-users-slash"></i>
          <p>No students enrolled in this class.</p>
        </div>
      `;
      return;
    }

    // Sort: active first, then by name
    const statusOrder = { active: 0, idle: 1, 'tab-away': 2, 'off-task': 3, disconnected: 4, offline: 5 };
    students.sort((a, b) => (statusOrder[a.status] || 5) - (statusOrder[b.status] || 5)
      || a.name.localeCompare(b.name));

    grid.innerHTML = students.map(s => renderStudentCard(s)).join('');

    // Bind click handlers for spy mode
    grid.querySelectorAll('.monitor-student-card').forEach(card => {
      card.addEventListener('click', () => {
        const studentId = card.dataset.studentId;
        openSpyModal(studentId);
      });
    });

    // Update summary counters
    const activeCount = students.filter(s => s.status === 'active').length;
    const awayCount = students.filter(s => ['tab-away', 'off-task', 'window-blur'].includes(s.status)).length;
    const offlineCount = students.filter(s => ['disconnected', 'offline'].includes(s.status)).length;

    const counterEl = document.getElementById('monitor-counters');
    if (counterEl) {
      counterEl.innerHTML = `
        <span class="counter-chip active"><i class="fas fa-circle"></i> ${activeCount} Active</span>
        <span class="counter-chip away"><i class="fas fa-eye-slash"></i> ${awayCount} Away</span>
        <span class="counter-chip offline"><i class="fas fa-plug"></i> ${offlineCount} Offline</span>
        <span class="counter-chip violations"><i class="fas fa-exclamation-triangle"></i> ${data.totalViolations || 0} Violations</span>
      `;
    }
  }

  function renderStudentCard(student) {
    const statusIcons = {
      active: '<i class="fas fa-circle" style="color:#16C86D"></i>',
      idle: '<i class="fas fa-circle" style="color:#f39c12"></i>',
      'tab-away': '<i class="fas fa-eye-slash" style="color:#e74c3c"></i>',
      'off-task': '<i class="fas fa-exclamation-circle" style="color:#e74c3c"></i>',
      disconnected: '<i class="fas fa-plug" style="color:#95a5a6"></i>',
      offline: '<i class="fas fa-circle" style="color:#bdc3c7"></i>'
    };

    const statusLabels = {
      active: 'Active',
      idle: 'Idle',
      'tab-away': 'Tab Away',
      'off-task': 'Off Task',
      disconnected: 'Disconnected',
      offline: 'Offline'
    };

    const violationBadge = student.violationCount > 0
      ? `<span class="violation-badge ${student.violationCount >= 3 ? 'critical' : ''}">${student.violationCount}</span>`
      : '';

    const fullscreenIcon = student.isFullscreen
      ? '<i class="fas fa-expand" title="In fullscreen" style="color:#16C86D; margin-left:4px;"></i>'
      : '';

    const initials = student.name.split(' ').map(n => n[0]).join('').toUpperCase().substring(0, 2);

    return `
      <div class="monitor-student-card status-${student.status}" data-student-id="${student.studentId}" title="Click to view details">
        <div class="card-header">
          <div class="student-avatar">${initials}</div>
          <div class="student-info">
            <div class="student-name">${escapeHtml(student.name)} ${violationBadge} ${fullscreenIcon}</div>
            <div class="student-status">${statusIcons[student.status] || ''} ${statusLabels[student.status] || student.status}</div>
          </div>
        </div>
        <div class="card-body">
          ${student.currentActivity
            ? `<div class="activity-label"><i class="fas fa-book-open"></i> ${escapeHtml(student.currentActivity)}</div>`
            : '<div class="activity-label muted">No activity detected</div>'}
          ${student.lastMessagePreview
            ? `<div class="message-preview"><i class="fas fa-comment"></i> "${escapeHtml(student.lastMessagePreview.substring(0, 60))}${student.lastMessagePreview.length > 60 ? '...' : ''}"</div>`
            : ''}
          ${student.problemsAttempted > 0
            ? `<div class="progress-label"><i class="fas fa-check-circle"></i> ${student.problemsCorrect}/${student.problemsAttempted} problems</div>`
            : ''}
        </div>
        ${student.lastViolation
          ? `<div class="card-violation"><i class="fas fa-exclamation-triangle"></i> ${escapeHtml(student.lastViolation.type)} - ${timeAgo(student.lastViolation.timestamp)}</div>`
          : ''}
      </div>
    `;
  }

  function renderEmptyGrid() {
    const grid = document.getElementById('monitor-student-grid');
    if (grid) {
      grid.innerHTML = `
        <div class="monitor-empty">
          <i class="fas fa-desktop"></i>
          <p>Select a class to start monitoring.</p>
        </div>
      `;
    }
  }

  // ─── SPY MODAL ─────────────────────────────────────────────────────────────

  async function openSpyModal(studentId) {
    monitorState.selectedStudentId = studentId;

    const modal = document.getElementById('spy-modal');
    if (!modal) return;

    modal.style.display = 'flex';
    modal.querySelector('.spy-content').innerHTML = '<div class="spy-loading"><i class="fas fa-spinner fa-spin"></i> Loading student view...</div>';

    await refreshSpyData(studentId);

    // Auto-refresh every 5 seconds
    monitorState.spyInterval = setInterval(() => refreshSpyData(studentId), 5000);

    // Close button
    modal.querySelector('.spy-close')?.addEventListener('click', closeSpyModal);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeSpyModal();
    });
  }

  function closeSpyModal() {
    const modal = document.getElementById('spy-modal');
    if (modal) modal.style.display = 'none';

    if (monitorState.spyInterval) {
      clearInterval(monitorState.spyInterval);
      monitorState.spyInterval = null;
    }
    monitorState.selectedStudentId = null;
  }

  async function refreshSpyData(studentId) {
    try {
      const res = await csrfFetch(`/api/browser-lock/monitor/spy/${studentId}`);
      if (!res.ok) return;

      const data = await res.json();
      renderSpyModal(data);
    } catch (e) {
      console.error('[Monitor] Failed to fetch spy data:', e);
    }
  }

  function renderSpyModal(data) {
    const content = document.querySelector('#spy-modal .spy-content');
    if (!content) return;

    const student = data.student;
    const status = data.status;
    const convo = data.conversation;
    const messages = data.recentMessages || [];
    const violations = data.violations || [];

    content.innerHTML = `
      <div class="spy-header">
        <div class="spy-student-info">
          <h3><i class="fas fa-user-graduate"></i> ${escapeHtml(student.firstName)} ${escapeHtml(student.lastName || '')}</h3>
          <div class="spy-meta">
            <span><i class="fas fa-graduation-cap"></i> Grade ${escapeHtml(student.gradeLevel || 'N/A')}</span>
            <span><i class="fas fa-book"></i> ${escapeHtml(student.mathCourse || 'N/A')}</span>
            <span><i class="fas fa-star"></i> Level ${student.level || 1}</span>
          </div>
        </div>
        <div class="spy-status-badge status-${status.status || 'offline'}">
          ${status.status || 'offline'}
        </div>
      </div>

      ${convo ? `
        <div class="spy-session-info">
          <h4><i class="fas fa-comments"></i> Active Session</h4>
          <div class="spy-session-meta">
            <span><strong>Topic:</strong> ${escapeHtml(convo.topic || 'General')}</span>
            <span><strong>Duration:</strong> ${convo.duration || 0} min</span>
            <span><strong>Problems:</strong> ${convo.problemsCorrect || 0}/${convo.problemsAttempted || 0}</span>
          </div>
          ${convo.summary ? `<div class="spy-summary">${escapeHtml(convo.summary)}</div>` : ''}
        </div>
      ` : '<div class="spy-no-session"><i class="fas fa-info-circle"></i> No active tutoring session</div>'}

      <div class="spy-chat-feed">
        <h4><i class="fas fa-stream"></i> Live Chat Feed</h4>
        <div class="spy-messages">
          ${messages.length > 0 ? messages.map(m => `
            <div class="spy-message ${m.role}">
              <span class="spy-message-role">${m.role === 'user' ? '<i class="fas fa-user"></i> Student' : '<i class="fas fa-robot"></i> Tutor'}</span>
              <span class="spy-message-time">${formatTime(m.timestamp)}</span>
              <div class="spy-message-text">${escapeHtml(m.content)}</div>
            </div>
          `).join('') : '<div class="spy-empty">No messages yet in this session.</div>'}
        </div>
      </div>

      ${violations.length > 0 ? `
        <div class="spy-violations">
          <h4><i class="fas fa-exclamation-triangle"></i> Violations (${violations.length})</h4>
          <div class="spy-violations-list">
            ${violations.map(v => `
              <div class="spy-violation-item">
                <span class="violation-type">${escapeHtml(v.type)}</span>
                <span class="violation-time">${formatTime(v.timestamp)}</span>
                ${v.details ? `<span class="violation-detail">${escapeHtml(v.details)}</span>` : ''}
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}
    `;
  }

  // ─── HELPERS ───────────────────────────────────────────────────────────────

  function escapeHtml(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  function timeAgo(dateStr) {
    if (!dateStr) return '';
    const seconds = Math.round((Date.now() - new Date(dateStr).getTime()) / 1000);
    if (seconds < 60) return `${seconds}s ago`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    return `${Math.floor(seconds / 3600)}h ago`;
  }

  function formatTime(dateStr) {
    if (!dateStr) return '';
    return new Date(dateStr).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function showMonitorToast(message, type) {
    const container = document.getElementById('monitor-toast-container') || document.body;
    const toast = document.createElement('div');
    toast.className = `monitor-toast ${type}`;
    toast.innerHTML = `<i class="fas fa-${type === 'success' ? 'check-circle' : type === 'error' ? 'times-circle' : type === 'warning' ? 'exclamation-triangle' : 'info-circle'}"></i> ${escapeHtml(message)}`;
    container.appendChild(toast);
    setTimeout(() => {
      toast.classList.add('fade-out');
      setTimeout(() => toast.remove(), 300);
    }, 4000);
  }

  // ─── INIT ON TAB ACTIVATION ────────────────────────────────────────────────

  // Lazy-load when the monitor tab is first clicked
  let monitorInitialized = false;

  document.addEventListener('DOMContentLoaded', () => {
    const tabBtns = document.querySelectorAll('.tab-btn');
    tabBtns.forEach(btn => {
      if (btn.dataset.tab === 'monitor') {
        btn.addEventListener('click', () => {
          if (!monitorInitialized) {
            monitorInitialized = true;
            initMonitorTab();
          }
        });
      }
    });
  });

  // Cleanup on page unload
  window.addEventListener('beforeunload', () => {
    stopStream();
    if (monitorState.spyInterval) clearInterval(monitorState.spyInterval);
  });
})();

;
/* --- /js/teacher-metrics.js --- */
/* ============================================================
   teacher-metrics.js — every number on the teacher dashboard, defined ONCE.

   Before this file, three panels each computed "active", "need help" and
   "minutes" their own way and disagreed on screen (Active Today 5 vs 7;
   Need Help 100 vs a list of 6), and the week-over-week trends were
   Math.random(). Now every tile, list, alert and export reads these pure
   functions, which read only what the server sends:
     • student.activity      — utils/studentActivity.js (real per-week minutes
                               from conversations, real lastActiveAt)
     • student.skillSummary  — utils/skillSummary.js (evidence-based struggle)

   "Active" means WORK, not presence. The activity block carries two clocks:
   lastActiveAt / weeklyMinutes (the chat page was open — a login and a
   greeting count) and lastWorkedAt / workByWeek (a message to the tutor, a
   test module, an activity check, a drill). Measured on prod 2026-11-17, 42
   "active" students were 4 who had talked to the tutor, 21 with a few minutes
   of page time and no message, and 17 who opened it and left. Status, the
   active tile, its trend and the lapsed/not-started queue read the work
   clock; presence is only ever shown as "opened the tutor, no work yet".

   Loaded as a plain script in the teacher bundle (window.TeacherMetrics) and
   required directly by jest (module.exports) — no DOM in here, ever.
   ============================================================ */
(function (root) {
  'use strict';

  var DAY_MS = 24 * 60 * 60 * 1000;
  var INACTIVE_DAYS = 7;

  function time(d) {
    if (!d) return 0;
    var t = new Date(d).getTime();
    return isFinite(t) ? t : 0;
  }

  function startOfLocalDay(now) {
    var d = new Date(now);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  /** Last time the student was SEEN (activity block first, lastLogin as fallback). Presence. */
  function lastActiveAt(student) {
    var a = student && student.activity;
    var t = Math.max(time(a && a.lastActiveAt), time(student && student.lastLogin));
    return t > 0 ? t : null;
  }

  /** True when the server sent the work clock (payloads before it fall back to presence). */
  function hasWorkClock(student) {
    var a = student && student.activity;
    return !!(a && Array.isArray(a.workByWeek));
  }

  /** Last time the student DID WORK: a message, a test, an activity, a drill. */
  function lastWorkedAt(student) {
    if (!hasWorkClock(student)) return lastActiveAt(student);
    var t = time(student.activity.lastWorkedAt);
    return t > 0 ? t : null;
  }

  /** Minutes in rolling week i (0 = last 7 days). Presence. */
  function weekMinutes(student, i) {
    var w = student && student.activity && student.activity.weeklyMinutes;
    if (Array.isArray(w)) return Math.max(0, Number(w[i || 0]) || 0);
    // Old payload (no activity block): only "this week" is knowable.
    return (i || 0) === 0 ? Math.max(0, Number(student && student.weeklyActiveTutoringMinutes) || 0) : 0;
  }

  /** Work events in rolling week i (0 = last 7 days). */
  function workEvents(student, i) {
    if (!hasWorkClock(student)) return weekMinutes(student, i) > 0 ? 1 : 0;
    return Math.max(0, Number(student.activity.workByWeek[i || 0]) || 0);
  }

  function strugglingSkills(student) {
    var s = student && student.skillSummary;
    return (s && Array.isArray(s.struggling)) ? s.struggling : [];
  }

  /**
   * 'inactive'   — no WORK in 7 days (or never). Opening the tutor is not work.
   * 'struggling' — active, with recent evidence of struggle on a skill
   *                (string kept for the existing filter/CSS; shown as "Needs help")
   * 'active'     — everyone else
   * Low minutes alone is NOT "needs help": a student who did 8 focused
   * minutes and nailed it is fine. Engagement is its own column.
   */
  function studentStatus(student, now) {
    now = now || Date.now();
    var last = lastWorkedAt(student);
    if (!last || now - last > INACTIVE_DAYS * DAY_MS) return 'inactive';
    if (strugglingSkills(student).length > 0) return 'struggling';
    return 'active';
  }

  /** Seen in the last 7 days without doing any work: opened the tutor and left. */
  function openedOnly(student, now) {
    now = now || Date.now();
    if (studentStatus(student, now) !== 'inactive') return false;
    var seen = lastActiveAt(student);
    return !!seen && now - seen <= INACTIVE_DAYS * DAY_MS;
  }

  function isActiveToday(student, now) {
    var last = lastWorkedAt(student);
    return !!last && last >= startOfLocalDay(now || Date.now());
  }

  /** "Just now", "5m ago", "Yesterday", "3d ago", "Mar 5". */
  function formatAgo(last, now) {
    var today = startOfLocalDay(now);
    if (last >= today) {
      var mins = Math.floor((now - last) / 60000);
      if (mins < 1) return 'Just now';
      if (mins < 60) return mins + 'm ago';
      return Math.floor(mins / 60) + 'h ago';
    }
    if (last >= today - DAY_MS) return 'Yesterday';
    var days = Math.floor((today - last) / DAY_MS) + 1;
    if (days < 7) return days + 'd ago';
    return new Date(last).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: (now - last > 300 * DAY_MS) ? 'numeric' : undefined });
  }

  /**
   * When the student last WORKED: "Today", "Yesterday", "3d ago", "Mar 5".
   * A student who has only opened the tutor reads "Opened 2d ago, no work yet",
   * never "Never" (they were there) and never "2d ago" (they did nothing).
   */
  function formatLastActive(student, now) {
    now = now || Date.now();
    var worked = lastWorkedAt(student);
    if (worked) return formatAgo(worked, now);
    var seen = lastActiveAt(student);
    if (!seen) return 'Never';
    var ago = formatAgo(seen, now);
    if (ago === 'Yesterday' || ago === 'Just now') ago = ago.toLowerCase();
    return 'Opened ' + ago + ', no work yet';
  }

  /** Days since the student last WORKED; null if never. */
  function daysSinceActive(student, now) {
    var last = lastWorkedAt(student);
    return last ? Math.floor(((now || Date.now()) - last) / DAY_MS) : null;
  }

  /** Normalize a raw masteryScore (legacy 0-1 or canonical 0-100) to 0-100. */
  function normalizeMastery(raw) {
    var n = Number(raw);
    if (!isFinite(n) || n < 0) return 0;
    return Math.round(Math.min(100, n <= 1 ? n * 100 : n));
  }

  /**
   * Class-level figures. Every tile reads this one object.
   * minutesByWeek/activeByWeek are REAL history (conversation-backed), so
   * week-over-week comparisons need no invention. activeByWeek[i] counts
   * students who did WORK in week i — the same rule as activeThisWeek, so
   * the tile and its trend agree (activeThisWeek === activeByWeek[0]).
   */
  function classMetrics(students, now) {
    now = now || Date.now();
    students = students || [];
    var m = {
      total: students.length,
      activeToday: 0,
      activeThisWeek: 0,
      openedOnly: 0,
      needHelp: 0,
      inactive: 0,
      neverActive: 0,
      minutesByWeek: [0, 0, 0, 0],
      activeByWeek: [0, 0, 0, 0],
      avgLevel: null,
      avgMastery: null,
      skills: { mastered: 0, placedOut: 0, inProgress: 0, slipping: 0, studentsWithData: 0 }
    };
    var levelSum = 0;
    var masterySum = 0;
    var masteryN = 0;
    students.forEach(function (s) {
      var status = studentStatus(s, now);
      if (status === 'inactive') {
        m.inactive++;
        if (openedOnly(s, now)) m.openedOnly++;
      } else {
        m.activeThisWeek++;
        if (status === 'struggling') m.needHelp++;
      }
      if (!lastActiveAt(s) && !lastWorkedAt(s)) m.neverActive++;
      if (isActiveToday(s, now)) m.activeToday++;
      for (var i = 0; i < 4; i++) {
        m.minutesByWeek[i] += weekMinutes(s, i);
        if (workEvents(s, i) > 0) m.activeByWeek[i]++;
      }
      levelSum += Number(s.level) || 1;
      var sum = s.skillSummary;
      if (sum && (sum.total > 0 || sum.placedOut > 0)) {
        m.skills.studentsWithData++;
        m.skills.mastered += sum.mastered || 0;
        m.skills.placedOut += sum.placedOut || 0;
        m.skills.inProgress += sum.inProgress || 0;
        m.skills.slipping += sum.slipping || 0;
        if (typeof sum.avgMastery === 'number') { masterySum += sum.avgMastery; masteryN++; }
      } else if (s.skillMastery) {
        // Full payload without a summary (old server): average the raw map, normalized.
        Object.keys(s.skillMastery).forEach(function (k) {
          var d = s.skillMastery[k];
          if (d && typeof d.masteryScore === 'number') { masterySum += normalizeMastery(d.masteryScore); masteryN++; }
        });
      }
    });
    m.minutesByWeek = m.minutesByWeek.map(Math.round);
    if (students.length) m.avgLevel = Math.round((levelSum / students.length) * 10) / 10;
    if (masteryN) m.avgMastery = Math.round(masterySum / masteryN);
    return m;
  }

  /**
   * LaTeX in tutor-written summaries → readable plain text for teacher views.
   * "\\( M(2,1) \\)" showed up raw in session history. No KaTeX on this page,
   * and a summary is prose, so plain math reads better than typeset islands.
   */
  function plainMath(text) {
    if (text == null) return '';
    var s = String(text);
    s = s.replace(/\\[()\[\]]/g, '').replace(/\$\$?/g, '');
    for (var i = 0; i < 3; i++) {
      s = s.replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '($1)/($2)')
           .replace(/\\sqrt\s*\{([^{}]*)\}/g, '√($1)');
    }
    var sym = { cdot: '·', times: '×', div: '÷', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', pm: '±', pi: 'π',
      theta: 'θ', alpha: 'α', beta: 'β', infty: '∞', approx: '≈', degree: '°', circ: '°', left: '', right: '' };
    s = s.replace(/\\([a-zA-Z]+)/g, function (m, name) { return Object.prototype.hasOwnProperty.call(sym, name) ? sym[name] : name; });
    s = s.replace(/\^\{([^{}]*)\}/g, '^$1').replace(/_\{([^{}]*)\}/g, '_$1').replace(/[{}]/g, '');
    s = s.replace(/\(\(([^()]*)\)\)/g, '($1)').replace(/\(([A-Za-z0-9.]+)\)\/\(([A-Za-z0-9.]+)\)/g, '$1/$2');
    s = s.replace(/√\(([A-Za-z0-9.]+)\)/g, '√$1');
    return s.replace(/[ \t]{2,}/g, ' ').replace(/ ([,.;:])/g, '$1').trim();
  }

  function fullName(s) {
    return ((s.firstName || '') + ' ' + (s.lastName || '')).trim() || s.username || 'Student';
  }

  var REASON_TEXT = {
    'tutor-flagged': function (sk) { return sk.detail ? 'tutor noticed: ' + sk.detail : 'the tutor flagged it'; },
    'missed-on-check': function () { return 'missed it on a direct check'; },
    'low-accuracy': function (sk) { return (sk.detail || 'low accuracy') + ' correct'; }
  };

  /**
   * "Needs you" — the ranked to-do list a teacher opens the dashboard for.
   * Every item says WHO, WHY (evidence, in teacher words) and offers the next
   * action. Order: struggling right now (live) → stuck on a skill → lapsed
   * after working → slipping on review → new and never started. Nothing
   * here is generated for students the teacher can't act on (last year's
   * long tail lives in the archive, not the to-do list).
   *
   * @param live  /api/teacher/live-feed rows (optional)
   * @param snoozed  { [itemKey]: untilMs } — teacher's "not now"s
   */
  function buildActionQueue(students, live, now, snoozed) {
    now = now || Date.now();
    snoozed = snoozed || {};
    var items = [];
    var liveById = {};
    (live || []).forEach(function (l) { if (l && l.studentId) liveById[String(l.studentId)] = l; });

    (students || []).forEach(function (s) {
      var id = String(s._id);
      var name = fullName(s);
      var l = liveById[id];
      var liveAlerts = l ? (l.alerts || []).filter(function (a) { return a && !a.acknowledged; }) : [];
      if (l && (l.isStruggling || liveAlerts.length)) {
        items.push({ kind: 'live', priority: 0, studentId: id, name: name,
          title: 'is struggling right now',
          detail: l.strugglingWith ? 'with ' + l.strugglingWith : (liveAlerts[0] && liveAlerts[0].message) || l.currentTopic || 'in an active session',
          at: time(l.lastActivity) || now, conversationId: l.conversationId || null });
        return;
      }
      var status = studentStatus(s, now);
      if (status === 'struggling') {
        var sk = strugglingSkills(s)[0];
        var more = strugglingSkills(s).length - 1;
        items.push({ kind: 'stuck', priority: 1, studentId: id, name: name,
          title: 'is stuck on ' + (sk.name || sk.skillId),
          detail: (REASON_TEXT[sk.reason] ? REASON_TEXT[sk.reason](sk) : '') + (more > 0 ? ' · +' + more + ' more skill' + (more > 1 ? 's' : '') : ''),
          at: time(sk.lastPracticed) || lastActiveAt(s) || now, skill: sk.name || sk.skillId });
        return;
      }
      if (status === 'inactive') {
        var days = daysSinceActive(s, now);
        var createdAgo = s.createdAt ? (now - time(s.createdAt)) / DAY_MS : Infinity;
        var seen = lastActiveAt(s);
        var seenRecently = !!seen && now - seen <= 30 * DAY_MS;
        if (days !== null && days <= 30) {
          items.push({ kind: 'lapsed', priority: 2, studentId: id, name: name,
            title: "hasn't worked in " + days + ' days',
            detail: 'last worked ' + formatAgo(lastWorkedAt(s), now)
              + (seen && seen > lastWorkedAt(s) + DAY_MS ? ' · opened the tutor ' + formatAgo(seen, now).toLowerCase() + ', no work' : '')
              + (workEvents(s, 1) + workEvents(s, 2) + workEvents(s, 3) > 0 ? ' · was working before' : ''),
            at: lastWorkedAt(s) });
        } else if (days === null && (createdAgo <= 30 || seenRecently)) {
          items.push({ kind: 'not-started', priority: 4, studentId: id, name: name,
            title: "hasn't started yet",
            detail: seenRecently
              ? 'opened the tutor ' + formatAgo(seen, now).toLowerCase() + ', no work yet'
              : 'joined ' + Math.max(0, Math.round(createdAgo)) + ' day' + (Math.round(createdAgo) === 1 ? '' : 's') + ' ago',
            at: seenRecently ? seen : time(s.createdAt) });
        }
        return;
      }
      var sum = s.skillSummary;
      if (sum && sum.slipping > 0) {
        items.push({ kind: 'slipping', priority: 3, studentId: id, name: name,
          title: 'is due for review', detail: sum.slipping + ' skill' + (sum.slipping > 1 ? 's' : '') + ' slipping since they were learned',
          at: lastActiveAt(s) || now });
      }
    });

    return items
      .map(function (it) { it.key = it.kind + ':' + it.studentId; return it; })
      .filter(function (it) { return !(snoozed[it.key] > now); })
      .sort(function (a, b) { return a.priority - b.priority || (b.at || 0) - (a.at || 0); });
  }

  /**
   * "Teach this next": skills where several current students are stuck right
   * now — worth a whole-class or small-group moment rather than N separate
   * nudges. Counts only recent, evidence-backed struggle (skillSummary).
   */
  function teachNext(students, now, limit) {
    now = now || Date.now();
    var bySkill = {};
    (students || []).forEach(function (s) {
      if (studentStatus(s, now) === 'inactive') return;
      strugglingSkills(s).forEach(function (sk) {
        var k = sk.skillId;
        if (!bySkill[k]) bySkill[k] = { skillId: k, name: sk.name || k, students: [], reasons: [] };
        bySkill[k].students.push({ id: String(s._id), name: fullName(s) });
        if (sk.reason === 'tutor-flagged' && sk.detail) bySkill[k].reasons.push(sk.detail);
      });
    });
    // A "group" is two or more — one stuck student is a queue item, not a lesson.
    return Object.keys(bySkill).map(function (k) { return bySkill[k]; })
      .filter(function (g) { return g.students.length >= 2; })
      .sort(function (a, b) { return b.students.length - a.students.length || a.name.localeCompare(b.name); })
      .slice(0, limit || 3);
  }

  /** Skills mastered in the window, newest first. */
  function recentWins(students, now, days) {
    now = now || Date.now();
    var cutoff = now - (days || 30) * DAY_MS;
    var wins = [];
    (students || []).forEach(function (s) {
      ((s.skillSummary && s.skillSummary.recentlyMastered) || []).forEach(function (r) {
        var t = time(r.masteredDate);
        if (t >= cutoff) wins.push({ studentId: String(s._id), name: fullName(s), skill: r.name || r.skillId, at: t });
      });
    });
    return wins.sort(function (a, b) { return b.at - a.at; });
  }

  /** {current, previous, pct} — pct null when there is no baseline to compare to. */
  function trend(current, previous) {
    current = Number(current) || 0;
    previous = Number(previous) || 0;
    return { current: current, previous: previous, pct: previous > 0 ? Math.round(((current - previous) / previous) * 100) : null };
  }

  var api = {
    INACTIVE_DAYS: INACTIVE_DAYS,
    lastActiveAt: lastActiveAt,
    lastWorkedAt: lastWorkedAt,
    weekMinutes: weekMinutes,
    workEvents: workEvents,
    strugglingSkills: strugglingSkills,
    studentStatus: studentStatus,
    openedOnly: openedOnly,
    isActiveToday: isActiveToday,
    formatLastActive: formatLastActive,
    daysSinceActive: daysSinceActive,
    normalizeMastery: normalizeMastery,
    classMetrics: classMetrics,
    trend: trend,
    plainMath: plainMath,
    fullName: fullName,
    buildActionQueue: buildActionQueue,
    teachNext: teachNext,
    recentWins: recentWins
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.TeacherMetrics = api;
})(typeof window !== 'undefined' ? window : null);

;
/* --- /js/teacher-school-year.js --- */
/* ============================================================
   teacher-school-year.js — the year a teacher is looking at, and the
   once-a-year job of rolling the roster over.

   Server: routes/teacherRoster.js (/api/teacher/roster/*). Archiving is a
   VIEW change — students keep their accounts, history and link; the
   current-year roster, tiles, alerts and recipients stop counting them, and
   anyone who signs in again comes back on their own.

   Surfaces (all self-mounted, no edits to the dashboard's render code):
     • year bar above the stats: "2026-27 ▾" switcher + archived count
     • new-year banner (Aug→Jun, no class for this year, last year's
       students still on the roster) → the 3-step wizard
     • wizard: review who rolls off → create this year's classes → codes
     • archive manager: restore anyone, any time
   Exposes window.TeacherSchoolYear for the dashboard (scope(), currentYear(),
   fillYearSelect()).
   ============================================================ */
(function () {
  'use strict';

  var state = { scope: 'current', info: null, wizard: null };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function toast(msg, type) {
    if (typeof window.showToast === 'function') return window.showToast(msg, type);
    var t = document.createElement('div');
    t.className = 'ty-toast ty-toast-' + (type || 'info');
    t.setAttribute('role', 'status');
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 3500);
  }
  function api(url, opts) {
    var f = typeof window.csrfFetch === 'function' ? window.csrfFetch : fetch;
    return f(url, Object.assign({ credentials: 'same-origin', headers: { 'Content-Type': 'application/json' } }, opts || {}))
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (b) { if (!r.ok) throw new Error(b.message || 'Request failed'); return b; }); });
  }
  function yearLabel(y) { return y ? y.replace('-', '–') : ''; }
  function nextYear(y) {
    var m = /^(\d{4})-/.exec(y || '');
    if (!m) return null;
    var n = Number(m[1]) + 1;
    return n + '-' + String((n + 1) % 100).padStart(2, '0');
  }
  function fmtDate(d) {
    if (!d) return 'never';
    return new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  // ---------- year bar ----------
  function mountBar() {
    var anchor = document.getElementById('weekly-comparison');
    if (!anchor || document.getElementById('ty-bar')) return;
    var bar = document.createElement('div');
    bar.id = 'ty-bar';
    bar.className = 'ty-bar';
    anchor.parentNode.insertBefore(bar, anchor);
  }

  function renderBar() {
    var bar = document.getElementById('ty-bar');
    var info = state.info;
    if (!bar || !info) return;
    var archived = info.counts.archived;
    var viewingArchive = state.scope === 'archived';
    var html = '<div class="ty-bar-row">' +
      '<label class="ty-year"><i class="fas fa-calendar-alt" aria-hidden="true"></i>' +
      '<span class="ty-visually-hidden">School year view</span>' +
      '<select id="ty-scope" aria-label="School year view">' +
        '<option value="current"' + (state.scope === 'current' ? ' selected' : '') + '>' + esc(yearLabel(info.currentYear)) + ' · this year (' + info.counts.current + ')</option>' +
        '<option value="archived"' + (viewingArchive ? ' selected' : '') + (archived ? '' : ' disabled') + '>Archived (' + archived + ')</option>' +
        '<option value="all"' + (state.scope === 'all' ? ' selected' : '') + '>Everyone (' + (info.counts.current + archived) + ')</option>' +
      '</select></label>' +
      '<div class="ty-bar-actions">' +
        (info.counts.lastYearCandidates > 0 && !viewingArchive
          ? '<button type="button" class="ty-btn ty-btn-ghost" data-ty="wizard"><i class="fas fa-box-archive" aria-hidden="true"></i> Roll over last year (' + info.counts.lastYearCandidates + ')</button>' : '') +
        (info.hasCurrentYearClass && info.counts.unplaced > 0 && !viewingArchive
          ? '<button type="button" class="ty-btn ty-btn-ghost" data-ty="carry"><i class="fas fa-arrow-up-right-dots" aria-hidden="true"></i> Carry students forward (' + info.counts.unplaced + ')</button>' : '') +
        (archived ? '<button type="button" class="ty-btn ty-btn-ghost" data-ty="manage"><i class="fas fa-rotate-left" aria-hidden="true"></i> Manage archived</button>' : '') +
      '</div></div>';

    if (info.promptNewYear && !viewingArchive && !sessionDismissed()) {
      html += '<div class="ty-banner" role="region" aria-label="New school year">' +
        '<div class="ty-banner-text"><strong>Welcome to ' + esc(yearLabel(info.currentYear)) + '.</strong> ' +
        info.counts.lastYearCandidates + ' student' + (info.counts.lastYearCandidates === 1 ? ' hasn\'t' : 's haven\'t') +
        ' been active since ' + esc(fmtDate(info.currentYearStartsAt)) + '. Set up this year\'s classes and move last year\'s roster to the archive — nothing is deleted.</div>' +
        '<div class="ty-banner-actions"><button type="button" class="ty-btn ty-btn-primary" data-ty="wizard">Start ' + esc(yearLabel(info.currentYear)) + '</button>' +
        '<button type="button" class="ty-btn ty-btn-link" data-ty="dismiss">Not now</button></div></div>';
    }
    if (viewingArchive) {
      html += '<div class="ty-banner ty-banner-muted" role="status">You\'re viewing archived students. Their history is all here; tiles and alerts reflect this view only. ' +
        '<button type="button" class="ty-btn ty-btn-link" data-ty="back">Back to this year</button></div>';
    }
    bar.innerHTML = html;
    var sel = document.getElementById('ty-scope');
    if (sel) sel.addEventListener('change', function () { setScope(sel.value); });
  }

  function sessionDismissed() {
    try { return sessionStorage.getItem('ty-dismiss-' + (state.info && state.info.currentYear)) === '1'; } catch (e) { return false; }
  }

  function setScope(scope) {
    state.scope = scope;
    try { sessionStorage.setItem('ty-scope', scope); } catch (e) { /* private mode */ }
    renderBar();
    if (window.TeacherDashboard && window.TeacherDashboard.reloadRoster) window.TeacherDashboard.reloadRoster();
  }

  function refresh() {
    return api('/api/teacher/roster/year').then(function (info) {
      state.info = info;
      renderBar();
      return info;
    }).catch(function (err) { console.warn('[SchoolYear] info unavailable:', err.message); });
  }

  // ---------- modal shell ----------
  function openModal(title, bodyHtml, footHtml) {
    closeModal();
    var wrap = document.createElement('div');
    wrap.id = 'ty-modal';
    wrap.className = 'ty-modal-overlay';
    wrap.innerHTML = '<div class="ty-modal" role="dialog" aria-modal="true" aria-labelledby="ty-modal-title">' +
      '<div class="ty-modal-head"><h3 id="ty-modal-title">' + title + '</h3>' +
      '<button type="button" class="ty-close" data-ty="close" aria-label="Close">&times;</button></div>' +
      '<div class="ty-modal-body">' + bodyHtml + '</div>' +
      '<div class="ty-modal-foot">' + (footHtml || '') + '</div></div>';
    document.body.appendChild(wrap);
    wrap.addEventListener('click', function (e) { if (e.target === wrap) closeModal(); });
    var focusable = wrap.querySelector('input, button.ty-btn-primary, button');
    if (focusable) focusable.focus();
    return wrap;
  }
  function closeModal() {
    var m = document.getElementById('ty-modal');
    if (m) m.remove();
  }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && document.getElementById('ty-modal')) closeModal(); });

  // ---------- wizard ----------
  function steps(active) {
    var names = ['Last year\'s students', 'This year\'s classes', 'Continuing students', 'Share codes'];
    return '<ol class="ty-steps">' + names.map(function (n, i) {
      return '<li class="' + (i === active ? 'is-active' : (i < active ? 'is-done' : '')) + '"' + (i === active ? ' aria-current="step"' : '') + '><span>' + (i + 1) + '</span>' + n + '</li>';
    }).join('') + '</ol>';
  }

  function startWizard() {
    state.wizard = { candidates: [], keep: 0, created: [] };
    openModal('Start ' + esc(yearLabel(state.info.currentYear)), steps(0) + '<div class="ty-loading">Finding last year\'s students…</div>');
    api('/api/teacher/roster/archive-candidates').then(function (data) {
      state.wizard.candidates = data.students || [];
      state.wizard.keep = data.keep || 0;
      state.wizard.cutoff = data.cutoff;
      wizardStep1();
    }).catch(function (err) { toast(err.message, 'error'); closeModal(); });
  }

  function wizardStep1() {
    var w = state.wizard;
    var list = w.candidates.length
      ? '<div class="ty-checklist-head"><label><input type="checkbox" id="ty-all" checked> Select all (' + w.candidates.length + ')</label></div>' +
        '<ul class="ty-checklist">' + w.candidates.map(function (s) {
          return '<li><label><input type="checkbox" class="ty-pick" value="' + esc(s._id) + '" checked> <span class="ty-name">' + esc(s.name) + '</span>' +
            '<span class="ty-meta">last active ' + esc(fmtDate(s.lastActiveAt)) + '</span></label></li>';
        }).join('') + '</ul>'
      : '<p class="ty-empty">Everyone on your roster has been active since ' + esc(fmtDate(w.cutoff)) + '. Nothing to archive.</p>';
    var body = steps(0) +
      '<p class="ty-lead">These students haven\'t been active since <strong>' + esc(fmtDate(w.cutoff)) + '</strong>. Archive them to start the year with a clean roster. ' +
      '<span class="ty-reassure">Nothing is deleted — their history stays under Archived, you can restore anyone, and a student who signs back in returns automatically.</span></p>' +
      list + (w.keep ? '<p class="ty-keep"><i class="fas fa-user-check" aria-hidden="true"></i> ' + w.keep + ' active student' + (w.keep === 1 ? '' : 's') + ' stay on your roster.</p>' : '');
    var foot = '<button type="button" class="ty-btn ty-btn-link" data-ty="close">Cancel</button>' +
      (w.candidates.length ? '<button type="button" class="ty-btn ty-btn-ghost" data-ty="skip1">Keep everyone</button>' : '') +
      '<button type="button" class="ty-btn ty-btn-primary" data-ty="next1">' + (w.candidates.length ? 'Archive selected & continue' : 'Continue') + '</button>';
    openModal('Start ' + esc(yearLabel(state.info.currentYear)), body, foot);
    var all = document.getElementById('ty-all');
    if (all) all.addEventListener('change', function () {
      document.querySelectorAll('.ty-pick').forEach(function (c) { c.checked = all.checked; });
      syncNext1();
    });
    document.querySelectorAll('.ty-pick').forEach(function (c) { c.addEventListener('change', syncNext1); });
    syncNext1();
  }
  function syncNext1() {
    var n = document.querySelectorAll('.ty-pick:checked').length;
    var btn = document.querySelector('[data-ty="next1"]');
    if (btn) btn.textContent = n ? 'Archive ' + n + ' & continue' : 'Continue';
  }

  function doArchive() {
    var ids = Array.prototype.map.call(document.querySelectorAll('.ty-pick:checked'), function (c) { return c.value; });
    if (!ids.length) return Promise.resolve(0);
    return api('/api/teacher/roster/archive', { method: 'POST', body: JSON.stringify({ studentIds: ids }) })
      .then(function (r) { state.wizard.archived = r.archived; return r.archived; });
  }

  function classRow(i) {
    return '<div class="ty-class-row" data-row="' + i + '">' +
      '<input type="text" class="ty-in ty-cname" placeholder="Class name, e.g. Algebra 1" maxlength="100" aria-label="Class name">' +
      '<input type="text" class="ty-in ty-cperiod" placeholder="Period" maxlength="20" aria-label="Period">' +
      '<select class="ty-in ty-cgrade" aria-label="Grade"><option value="">Grade</option>' +
        ['K', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'].map(function (g) { return '<option value="' + g + '">' + (g === 'K' ? 'K' : g) + '</option>'; }).join('') +
      '</select></div>';
  }

  function wizardStep2() {
    var body = steps(1) +
      (state.wizard.archived ? '<p class="ty-success"><i class="fas fa-check-circle" aria-hidden="true"></i> Archived ' + state.wizard.archived + ' student' + (state.wizard.archived === 1 ? '' : 's') + '.</p>' : '') +
      '<p class="ty-lead">Add the classes you\'re teaching in ' + esc(yearLabel(state.info.currentYear)) + '. Each one gets its own join code.</p>' +
      '<div id="ty-class-rows">' + classRow(0) + '</div>' +
      '<button type="button" class="ty-btn ty-btn-link" data-ty="addrow"><i class="fas fa-plus" aria-hidden="true"></i> Add another class</button>';
    var foot = '<button type="button" class="ty-btn ty-btn-link" data-ty="skip2">Skip for now</button>' +
      '<button type="button" class="ty-btn ty-btn-primary" data-ty="next2">Create classes</button>';
    openModal('Start ' + esc(yearLabel(state.info.currentYear)), body, foot);
    var first = document.querySelector('.ty-cname');
    if (first) first.focus();
  }

  function doCreateClasses() {
    var rows = Array.prototype.slice.call(document.querySelectorAll('.ty-class-row'))
      .map(function (r) {
        return { className: r.querySelector('.ty-cname').value.trim(), period: r.querySelector('.ty-cperiod').value.trim(), gradeLevel: r.querySelector('.ty-cgrade').value };
      })
      .filter(function (r) { return r.className; });
    if (!rows.length) { toast('Add a class name, or choose "Skip for now".', 'error'); return Promise.reject(new Error('empty')); }
    var year = state.info.currentYear;
    return rows.reduce(function (p, r) {
      return p.then(function () {
        return api('/api/teacher/classes', { method: 'POST', body: JSON.stringify({ className: r.className, period: r.period || undefined, gradeLevel: r.gradeLevel || undefined, schoolYear: year }) })
          .then(function (res) { state.wizard.created.push(res.class); document.dispatchEvent(new CustomEvent('mm:class-created', { detail: res.class })); });
      });
    }, Promise.resolve());
  }

  function wizardStep3() {
    var created = state.wizard.created;
    // /join/CODE works whether the student is new, signed out, or already signed in.
    var joinBase = window.location.origin + '/join/';
    var body = steps(3) + (created.length
      ? '<p class="ty-lead">Share the link (or the code) with each class. New students land on sign-up with the code filled in; students who already have an account join in one tap.</p>' +
        '<ul class="ty-codes">' + created.map(function (c) {
          return '<li><div><div class="ty-name">' + esc(c.className) + (c.period ? ' · ' + esc(c.period) : '') + '</div>' +
            '<button type="button" class="ty-btn ty-btn-link ty-linkcopy" data-copy="' + esc(joinBase + encodeURIComponent(c.code)) + '"><i class="fas fa-link" aria-hidden="true"></i> Copy join link</button></div>' +
            '<button type="button" class="ty-code" data-copy="' + esc(c.code) + '" aria-label="Copy code ' + esc(c.code) + '">' + esc(c.code) + ' <i class="fas fa-copy" aria-hidden="true"></i></button></li>';
        }).join('') + '</ul>'
      : '<p class="ty-lead">You\'re set. Create classes any time from the Classes tab — each one gets a join code.</p>');
    openModal('You\'re ready for ' + esc(yearLabel(state.info.currentYear)), body,
      '<button type="button" class="ty-btn ty-btn-primary" data-ty="finish">Done</button>');
  }

  // ---------- continuing students (carry forward) ----------
  var GRADE_NOTE = {
    graduating: 'graduating — grade left as is',
    unrecognized: 'grade not recognized — left as is',
    'no-grade': 'no grade on file',
    'already-promoted': 'already moved up this year'
  };

  function wizardCarry(standalone) {
    state.wizard = state.wizard || { created: [] };
    state.wizard.standalone = !!standalone;
    openModal(standalone ? 'Carry students forward' : 'Start ' + esc(yearLabel(state.info.currentYear)),
      (standalone ? '' : steps(2)) + '<div class="ty-loading">Finding your continuing students…</div>');
    api('/api/teacher/roster/continuing').then(function (data) {
      var students = data.students || [];
      if (!students.length) {
        if (standalone) { toast('Everyone is already in one of this year\'s classes.', 'success'); closeModal(); return; }
        return wizardStep3();
      }
      var classes = data.classes || [];
      var promotable = students.filter(function (s) { return s.nextGrade; }).length;
      var body = (standalone ? '' : steps(2)) +
        '<p class="ty-lead">These students are staying with you. Put them in one of this year\'s classes' +
        (promotable ? ', and move them up a grade' : '') + '. You can do this per class — run it again for the next group.</p>' +
        '<div class="ty-carry-controls">' +
          '<label class="ty-field"><span>Put them in</span><select id="ty-carry-class" class="ty-in">' +
            (classes.length ? classes.map(function (c) { return '<option value="' + esc(c._id) + '">' + esc(c.className) + (c.period ? ' · ' + esc(c.period) : '') + ' (' + c.studentCount + ')</option>'; }).join('') : '') +
            '<option value="">Don\'t change classes</option></select></label>' +
          (promotable ? '<label class="ty-check"><input type="checkbox" id="ty-carry-grade" checked> Move each up one grade</label>' : '') +
        '</div>' +
        '<div class="ty-checklist-head"><label><input type="checkbox" id="ty-all" checked> Select all (' + students.length + ')</label></div>' +
        '<ul class="ty-checklist">' + students.map(function (s) {
          var grade = s.nextGrade
            ? '<span class="ty-grade">' + esc(s.gradeLevel) + ' <i class="fas fa-arrow-right" aria-hidden="true"></i> <strong>' + esc(s.nextGrade) + '</strong></span>'
            : '<span class="ty-meta">' + esc(GRADE_NOTE[s.gradeNote] || '') + '</span>';
          return '<li><label><input type="checkbox" class="ty-pick" value="' + esc(s._id) + '" checked> <span class="ty-name">' + esc(s.name) + '</span>' + grade + '</label></li>';
        }).join('') + '</ul>';
      var foot = (standalone ? '<button type="button" class="ty-btn ty-btn-link" data-ty="close">Cancel</button>'
        : '<button type="button" class="ty-btn ty-btn-link" data-ty="skip3">Skip</button>') +
        '<button type="button" class="ty-btn ty-btn-primary" data-ty="carrygo">Apply</button>';
      openModal(standalone ? 'Carry students forward' : 'Start ' + esc(yearLabel(state.info.currentYear)), body, foot);
      var all = document.getElementById('ty-all');
      all.addEventListener('change', function () { document.querySelectorAll('.ty-pick').forEach(function (c) { c.checked = all.checked; }); });
    }).catch(function (err) { toast(err.message, 'error'); closeModal(); });
  }

  function doCarry() {
    var ids = Array.prototype.map.call(document.querySelectorAll('.ty-pick:checked'), function (c) { return c.value; });
    var classSel = document.getElementById('ty-carry-class');
    var gradeBox = document.getElementById('ty-carry-grade');
    var payload = { studentIds: ids, classId: classSel && classSel.value ? classSel.value : undefined, advanceGrade: !!(gradeBox && gradeBox.checked) };
    if (!ids.length) { toast('Choose at least one student.', 'error'); return Promise.reject(new Error('empty')); }
    if (!payload.classId && !payload.advanceGrade) { toast('Pick a class or "Move each up one grade".', 'error'); return Promise.reject(new Error('empty')); }
    return api('/api/teacher/roster/carry-forward', { method: 'POST', body: JSON.stringify(payload) }).then(function (r) {
      var parts = [];
      if (r.placed) parts.push('added ' + r.placed + ' to the class');
      if (r.promoted && r.promoted.length) parts.push('moved ' + r.promoted.length + ' up a grade');
      toast(parts.length ? 'Done — ' + parts.join(' and ') + '.' : 'Nothing to change.', 'success');
      return r;
    });
  }

  // ---------- archive manager ----------
  function openManager() {
    openModal('Archived students', '<div class="ty-loading">Loading…</div>');
    fetch('/api/teacher/students?fields=roster&scope=archived', { credentials: 'same-origin' })
      .then(function (r) { return r.json(); })
      .then(function (students) {
        students = Array.isArray(students) ? students : [];
        students.sort(function (a, b) { return ((a.firstName || '') + a.lastName).localeCompare((b.firstName || '') + b.lastName); });
        var body = students.length
          ? '<p class="ty-lead">Restore anyone to this year\'s roster. Students who sign in again come back automatically.</p>' +
            '<div class="ty-checklist-head"><label><input type="checkbox" id="ty-all"> Select all (' + students.length + ')</label></div>' +
            '<ul class="ty-checklist">' + students.map(function (s) {
              var name = ((s.firstName || '') + ' ' + (s.lastName || '')).trim() || s.username;
              var last = s.activity && s.activity.lastActiveAt;
              return '<li><label><input type="checkbox" class="ty-pick" value="' + esc(s._id) + '"> <span class="ty-name">' + esc(name) + '</span>' +
                '<span class="ty-meta">last active ' + esc(fmtDate(last)) + '</span></label></li>';
            }).join('') + '</ul>'
          : '<p class="ty-empty">No archived students.</p>';
        openModal('Archived students', body,
          '<button type="button" class="ty-btn ty-btn-link" data-ty="close">Close</button>' +
          (students.length ? '<button type="button" class="ty-btn ty-btn-primary" data-ty="restore">Restore selected</button>' : ''));
        var all = document.getElementById('ty-all');
        if (all) all.addEventListener('change', function () { document.querySelectorAll('.ty-pick').forEach(function (c) { c.checked = all.checked; }); });
      })
      .catch(function () { toast('Could not load archived students', 'error'); closeModal(); });
  }

  function doRestore() {
    var ids = Array.prototype.map.call(document.querySelectorAll('.ty-pick:checked'), function (c) { return c.value; });
    if (!ids.length) { toast('Choose at least one student.', 'error'); return; }
    api('/api/teacher/roster/restore', { method: 'POST', body: JSON.stringify({ studentIds: ids }) })
      .then(function (r) {
        toast('Restored ' + r.restored + ' student' + (r.restored === 1 ? '' : 's') + '.', 'success');
        closeModal();
        afterRosterChange();
      })
      .catch(function (err) { toast(err.message, 'error'); });
  }

  function afterRosterChange() {
    refresh().then(function () {
      if (window.TeacherDashboard && window.TeacherDashboard.reloadRoster) window.TeacherDashboard.reloadRoster();
    });
  }

  // ---------- one delegated handler ----------
  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-ty], [data-copy]');
    if (!t) return;
    if (t.hasAttribute('data-copy')) {
      var code = t.getAttribute('data-copy');
      (navigator.clipboard ? navigator.clipboard.writeText(code) : Promise.reject())
        .then(function () { toast(/^https?:/.test(code) ? 'Join link copied' : 'Copied ' + code, 'success'); })
        .catch(function () { toast('Code: ' + code, 'info'); });
      return;
    }
    var act = t.getAttribute('data-ty');
    var busy = function (on) { t.disabled = on; };
    switch (act) {
      case 'wizard': startWizard(); break;
      case 'manage': openManager(); break;
      case 'close': closeModal(); break;
      case 'back': setScope('current'); break;
      case 'dismiss':
        try { sessionStorage.setItem('ty-dismiss-' + state.info.currentYear, '1'); } catch (err) { /* private mode */ }
        renderBar();
        break;
      case 'skip1': wizardStep2(); break;
      case 'next1':
        busy(true);
        doArchive().then(function () { afterRosterChange(); wizardStep2(); })
          .catch(function (err) { busy(false); toast(err.message, 'error'); });
        break;
      case 'addrow': {
        var rows = document.getElementById('ty-class-rows');
        rows.insertAdjacentHTML('beforeend', classRow(rows.children.length));
        rows.lastElementChild.querySelector('.ty-cname').focus();
        break;
      }
      case 'skip2': wizardCarry(false); break;
      case 'skip3': wizardStep3(); break;
      case 'carry': state.wizard = { created: [] }; wizardCarry(true); break;
      case 'carrygo':
        busy(true);
        doCarry().then(function () {
          afterRosterChange();
          if (state.wizard && state.wizard.standalone) closeModal(); else wizardCarry(false);
        }).catch(function (err) { busy(false); if (err.message !== 'empty') toast(err.message, 'error'); });
        break;
      case 'next2':
        busy(true);
        doCreateClasses().then(function () { afterRosterChange(); wizardCarry(false); })
          .catch(function (err) { busy(false); if (err.message !== 'empty') toast(err.message, 'error'); });
        break;
      case 'finish': closeModal(); break;
      case 'restore': doRestore(); break;
    }
  });

  // ---------- public API ----------
  window.TeacherSchoolYear = {
    scope: function () { return state.scope; },
    currentYear: function () { return state.info && state.info.currentYear; },
    refresh: refresh,
    startWizard: function () { if (state.info) startWizard(); },
    fillYearSelect: function (select) {
      if (!select) return;
      var cur = state.info && state.info.currentYear;
      if (!cur) { select.innerHTML = '<option value="">This year</option>'; return; }
      var nxt = nextYear(cur);
      select.innerHTML = '<option value="' + esc(cur) + '">' + esc(yearLabel(cur)) + '</option>' +
        (nxt ? '<option value="' + esc(nxt) + '">' + esc(yearLabel(nxt)) + '</option>' : '');
      select.value = cur;
    }
  };

  function init() {
    try {
      var saved = sessionStorage.getItem('ty-scope');
      if (saved === 'archived' || saved === 'all') state.scope = saved;
    } catch (e) { /* private mode */ }
    mountBar();
    refresh();
    document.addEventListener('mm:class-created', function () { refresh(); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

;
/* --- /js/teacher-home.js --- */
/* ============================================================
   teacher-home.js — the teacher dashboard, organized around one question:
   "Who needs me today, and what do I do about it?"

   What it changes (html.td-v2):
     • TODAY is the landing view: a 4-tile class pulse with real 4-week
       trends, a ranked "Needs you" queue (who · why, in teacher words ·
       one-click next step · snooze), Live now, Teach this next (skills
       several students are stuck on → a mini-lesson), and Wins.
     • STUDENTS is a dense, sortable table instead of 100 identical cards;
       the risky/rare actions (view-as, reset screener) live in a ⋯ menu.
     • Navigation: 11 tabs → Today · Students · Classes · Insights · Assign ·
       Messages, with the rest under More. The two sidebars fold into Today,
       so the page is one uncrowded column.

   It owns no data and no business rules. Numbers come from
   js/teacher-metrics.js (tested, one definition each); data from the
   dashboard's own fetch (mm:roster-updated / mm:roster-rendered) and the
   live-feed poll (mm:live-feed); actions call window.TeacherDashboard, which
   wraps the existing handlers. The classic panels stay in the DOM, hidden —
   `?ui=classic` brings them back for anyone who needs the old layout.
   ============================================================ */
(function () {
  'use strict';

  var TM = window.TeacherMetrics;
  var CLASSIC_KEY = 'mm-teacher-ui';
  var SNOOZE_KEY = 'mm-teacher-snoozed';
  var SNOOZE_MS = 3 * 24 * 60 * 60 * 1000;
  var state = { students: [], rendered: null, live: [], sort: { key: null, dir: 1 }, firstName: '' };

  // ---------- opt-out ----------
  function classicMode() {
    var q = new URLSearchParams(window.location.search).get('ui');
    try {
      if (q === 'classic') localStorage.setItem(CLASSIC_KEY, 'classic');
      if (q === 'new') localStorage.removeItem(CLASSIC_KEY);
      return localStorage.getItem(CLASSIC_KEY) === 'classic';
    } catch (e) { return q === 'classic'; }
  }

  // ---------- tiny helpers ----------
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function initials(name) {
    var p = String(name || '?').trim().split(/\s+/);
    return ((p[0] || '')[0] || '').toUpperCase() + ((p.length > 1 ? p[p.length - 1][0] : '') || '').toUpperCase();
  }
  // FNV-1a over the name: ObjectIds share long prefixes, so hashing them put
  // every avatar in the same green band.
  function hue(key) {
    var h = 2166136261; key = String(key);
    for (var i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return h % 360;
  }
  function avatar(id, name) {
    return '<span class="td-avatar" style="--h:' + hue(name || id) + '" aria-hidden="true">' + esc(initials(name)) + '</span>';
  }
  function ago(ms) {
    if (!ms) return '';
    var m = Math.floor((Date.now() - ms) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return m + 'm ago';
    var h = Math.floor(m / 60);
    if (h < 24) return h + 'h ago';
    var d = Math.floor(h / 24);
    return d === 1 ? 'yesterday' : d + 'd ago';
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }
  function D() { return window.TeacherDashboard || {}; }

  function sparkline(values, opts) {
    opts = opts || {};
    var w = opts.w || 84, h = opts.h || 26, gap = 4;
    var n = values.length, max = Math.max.apply(null, values.concat([1]));
    var bw = (w - gap * (n - 1)) / n;
    var bars = values.map(function (v, i) {
      var bh = Math.max(2, Math.round((v / max) * (h - 2)));
      return '<rect x="' + (i * (bw + gap)).toFixed(1) + '" y="' + (h - bh) + '" width="' + bw.toFixed(1) + '" height="' + bh + '" rx="2" class="' + (i === n - 1 ? 'is-now' : '') + '"/>';
    }).join('');
    return '<svg class="td-spark" viewBox="0 0 ' + w + ' ' + h + '" width="' + w + '" height="' + h + '" role="img" aria-label="' + esc(opts.label || '') + '">' + bars + '</svg>';
  }

  // ---------- snooze ----------
  function snoozed() {
    try { return JSON.parse(localStorage.getItem(SNOOZE_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function snooze(key) {
    var s = snoozed(), now = Date.now();
    Object.keys(s).forEach(function (k) { if (s[k] < now) delete s[k]; });
    s[key] = now + SNOOZE_MS;
    try { localStorage.setItem(SNOOZE_KEY, JSON.stringify(s)); } catch (e) { /* private mode */ }
  }

  // ============================================================
  // LAYOUT: nav, hero, Today container, table container
  // ============================================================
  // Classes is a primary tab again (owner, 2026-10-22: "want to see classes easily, and their
  // join codes") — and Today opens with a My classes strip, so the codes are one glance away.
  var PRIMARY = ['today', 'students', 'classes', 'testprep', 'insights', 'activities', 'messages'];
  var LABELS = { today: 'Today', activities: 'Assign', insights: 'Insights', classes: 'Classes', students: 'Students', messages: 'Messages' };

  function restructureNav() {
    var tabs = document.getElementById('dashboard-tabs');
    if (!tabs) return;
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Dashboard sections');

    // Today, first and active.
    var todayBtn = document.createElement('button');
    todayBtn.className = 'tab-btn active';
    todayBtn.dataset.tab = 'today';
    todayBtn.innerHTML = '<i class="fas fa-sun" aria-hidden="true"></i> Today <span class="td-tab-badge" id="td-today-badge" hidden></span>';
    tabs.insertBefore(todayBtn, tabs.firstChild);

    // Rename in place so existing listeners and counters keep working.
    Array.prototype.forEach.call(tabs.querySelectorAll('.tab-btn'), function (b) {
      var t = b.dataset.tab;
      if (t === 'students') {
        var count = b.querySelector('#tab-student-count');
        var ic = b.querySelector('i');
        b.innerHTML = (ic ? ic.outerHTML + ' ' : '') + 'Students ';
        if (count) b.appendChild(count);
      }
      if (t === 'activities') {
        var icon = b.querySelector('i');
        b.innerHTML = (icon ? icon.outerHTML + ' ' : '') + 'Assign';
      }
      if (t !== 'today') b.classList.remove('active');
    });

    // Secondary tabs → a More menu (they stay .tab-btn, so the dashboard's
    // own tab handler still drives them).
    var more = document.createElement('div');
    more.className = 'td-more';
    more.innerHTML = '<button type="button" class="tab-btn td-more-btn" aria-haspopup="true" aria-expanded="false" id="td-more-btn">More <i class="fas fa-chevron-down" aria-hidden="true"></i></button>' +
      '<div class="td-more-menu" id="td-more-menu" role="menu" hidden></div>';
    tabs.appendChild(more);
    var menu = more.querySelector('#td-more-menu');
    Array.prototype.slice.call(tabs.querySelectorAll('.tab-btn[data-tab]')).forEach(function (b) {
      if (PRIMARY.indexOf(b.dataset.tab) === -1) {
        b.setAttribute('role', 'menuitem');
        menu.appendChild(b);
      } else {
        b.setAttribute('role', 'tab');
      }
    });
    var moreBtn = more.querySelector('#td-more-btn');
    function setMenu(open) {
      menu.hidden = !open;
      moreBtn.setAttribute('aria-expanded', String(open));
      if (open) { var first = menu.querySelector('.tab-btn'); if (first) first.focus(); }
    }
    moreBtn.addEventListener('click', function (e) { e.stopPropagation(); setMenu(menu.hidden); });
    menu.addEventListener('click', function () { setMenu(false); });
    document.addEventListener('click', function (e) { if (!more.contains(e.target)) setMenu(false); });
    menu.addEventListener('keydown', function (e) {
      var items = Array.prototype.slice.call(menu.querySelectorAll('.tab-btn'));
      var i = items.indexOf(document.activeElement);
      if (e.key === 'Escape') { setMenu(false); moreBtn.focus(); }
      if (e.key === 'ArrowDown') { e.preventDefault(); (items[i + 1] || items[0]).focus(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); (items[i - 1] || items[items.length - 1]).focus(); }
    });

    // Keep aria-selected and the More button's "active" in sync.
    tabs.addEventListener('click', function (e) {
      var b = e.target.closest('.tab-btn[data-tab]');
      if (!b) return;
      setTimeout(syncTabState, 0);
    });
    syncTabState();
  }

  function syncTabState() {
    var tabs = document.getElementById('dashboard-tabs');
    if (!tabs) return;
    Array.prototype.forEach.call(tabs.querySelectorAll('.tab-btn[data-tab]'), function (b) {
      b.setAttribute('aria-selected', String(b.classList.contains('active')));
    });
    var inMenu = !!tabs.querySelector('#td-more-menu .tab-btn.active');
    var moreBtn = document.getElementById('td-more-btn');
    if (moreBtn) moreBtn.classList.toggle('active', inMenu);
  }

  function mountToday() {
    var students = document.getElementById('students-tab');
    if (!students) return;
    students.classList.remove('active');
    var today = document.createElement('div');
    today.className = 'tab-content active';
    today.id = 'today-tab';
    today.setAttribute('role', 'tabpanel');
    today.innerHTML =
      '<section class="td-card td-games" id="td-games" aria-labelledby="td-games-h" aria-live="polite" hidden></section>' +
      '<section class="td-pulse" id="td-pulse" aria-label="Class pulse"></section>' +
      '<section class="td-card td-classes" id="td-classes" aria-labelledby="td-classes-h">' +
        '<header class="td-card-head"><h2 id="td-classes-h"><i class="fas fa-chalkboard" aria-hidden="true"></i> My classes</h2><span class="td-count" id="td-classes-count"></span></header>' +
        '<div class="td-class-grid" id="td-class-grid"><div class="td-skeleton"></div><div class="td-skeleton"></div></div>' +
      '</section>' +
      '<div class="td-grid">' +
        '<section class="td-card td-queue" aria-labelledby="td-queue-h">' +
          '<header class="td-card-head"><h2 id="td-queue-h">Needs you</h2><span class="td-count" id="td-queue-count"></span></header>' +
          '<ol class="td-queue-list" id="td-queue-list"><li class="td-skeleton"></li><li class="td-skeleton"></li><li class="td-skeleton"></li></ol>' +
          '<footer class="td-card-foot" id="td-queue-foot"></footer>' +
        '</section>' +
        '<div class="td-side">' +
          '<section class="td-card" aria-labelledby="td-live-h"><header class="td-card-head"><h2 id="td-live-h"><span class="td-live-dot" aria-hidden="true"></span>Live now</h2></header><div id="td-live" class="td-live"></div></section>' +
          '<section class="td-card" aria-labelledby="td-assigned-h"><header class="td-card-head"><h2 id="td-assigned-h"><i class="fas fa-robot" aria-hidden="true"></i> With the tutor</h2></header><div id="td-assigned"></div></section>' +
          '<section class="td-card" aria-labelledby="td-teach-h"><header class="td-card-head"><h2 id="td-teach-h">Teach this next</h2></header><div id="td-teach"></div></section>' +
          '<section class="td-card" aria-labelledby="td-wins-h"><header class="td-card-head"><h2 id="td-wins-h">Wins this month</h2></header><div id="td-wins"></div></section>' +
        '</div>' +
      '</div>';
    students.parentNode.insertBefore(today, students);
  }

  function mountHero() {
    var center = document.querySelector('.center-content');
    if (!center || document.getElementById('td-hero')) return;
    var hero = document.createElement('div');
    hero.id = 'td-hero';
    hero.className = 'td-hero';
    var now = new Date();
    var part = now.getHours() < 12 ? 'morning' : (now.getHours() < 17 ? 'afternoon' : 'evening');
    hero.innerHTML =
      '<div class="td-hero-text"><h1 class="td-hello">Good ' + part + '<span id="td-hello-name"></span></h1>' +
      '<p class="td-date">' + esc(now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })) + ' · <span id="td-summary">Loading your class…</span></p></div>' +
      '<div class="td-hero-actions">' +
        '<button type="button" class="td-btn td-btn-quiet" data-td-act="ai-settings"><i class="fas fa-sliders" aria-hidden="true"></i> AI settings</button>' +
        '<button type="button" class="td-btn td-btn-quiet" data-td-act="practice-packs"><i class="fas fa-print" aria-hidden="true"></i> Practice packs</button>' +
        '<button type="button" class="td-btn td-btn-quiet" data-td-act="export"><i class="fas fa-download" aria-hidden="true"></i> Export</button>' +
        '<button type="button" class="td-btn td-btn-primary" data-open-create-class><i class="fas fa-plus" aria-hidden="true"></i> New class</button>' +
      '</div>';
    center.insertBefore(hero, center.firstChild);
    loadName();
  }

  function loadName() {
    var u = window.currentUser;
    if (u && u.firstName) return setName(u.firstName);
    fetch('/user', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : {}; })
      .then(function (b) { var user = b.user || b; if (user && user.firstName) setName(user.firstName); })
      .catch(function () { /* greeting without a name is fine */ });
  }
  function setName(n) {
    state.firstName = n;
    var el = document.getElementById('td-hello-name');
    if (el) el.textContent = ', ' + n;
  }

  function mountTable() {
    var list = document.getElementById('student-list');
    if (!list || document.getElementById('td-roster')) return;
    var tools = document.querySelector('#students-tab .student-search-container');
    if (tools && !document.getElementById('td-setgrades')) {
      var b = document.createElement('button');
      b.type = 'button';
      b.id = 'td-setgrades';
      b.className = 'td-btn td-btn-quiet';
      b.hidden = true;
      b.setAttribute('data-td-do', 'set-grades');
      tools.appendChild(b);
    }
    var wrap = document.createElement('div');
    wrap.id = 'td-roster';
    wrap.className = 'td-roster';
    list.parentNode.insertBefore(wrap, list);
    // Honest labels on the existing filter (it filters by the shared status).
    var filter = document.getElementById('student-filter');
    if (filter) {
      filter.setAttribute('aria-label', 'Filter students');
      var labels = { all: 'All students', active: 'Active this week', struggling: 'Needs help', inactive: 'Inactive' };
      Array.prototype.forEach.call(filter.options, function (o) { if (labels[o.value]) o.textContent = labels[o.value]; });
    }
    var search = document.getElementById('student-search');
    if (search) search.setAttribute('aria-label', 'Search students');
  }

  // ============================================================
  // TODAY
  // ============================================================
  function renderPulse() {
    var el = document.getElementById('td-pulse');
    if (!el) return;
    var m = TM.classMetrics(state.students);
    var wins = TM.recentWins(state.students);
    var mins = TM.trend(m.minutesByWeek[0], m.minutesByWeek[1]);
    var act = TM.trend(m.activeByWeek[0], m.activeByWeek[1]);
    function delta(t, unit) {
      if (t.pct === null) return t.current > 0 ? '<span class="td-delta">new this week</span>' : '<span class="td-delta">—</span>';
      var cls = t.pct > 0 ? 'up' : (t.pct < 0 ? 'down' : 'flat');
      var sign = t.pct > 0 ? '+' : '';
      return '<span class="td-delta td-' + cls + '">' + (cls === 'up' ? '▲' : cls === 'down' ? '▼' : '■') + ' ' + sign + t.pct + '% <span class="td-vs">vs ' + t.previous + (unit || '') + '</span></span>';
    }
    var hist = function (arr) { return arr.slice().reverse(); }; // oldest → newest
    el.innerHTML =
      tile('active', 'Active this week', m.activeThisWeek + '<span class="td-of"> of ' + m.total + '</span>',
        delta(act) + (m.openedOnly ? '<span class="td-delta td-opened"> · ' + m.openedOnly + ' opened the tutor, no work</span>' : ''),
        sparkline(hist(m.activeByWeek), { label: 'Students who did work, last 4 weeks: ' + hist(m.activeByWeek).join(', ') }), 'active') +
      tile('minutes', 'Minutes this week', m.minutesByWeek[0].toLocaleString(), delta(mins, 'm'), sparkline(hist(m.minutesByWeek), { label: 'Minutes, last 4 weeks: ' + hist(m.minutesByWeek).join(', ') }), null) +
      tile('help', 'Need help', String(m.needHelp), m.needHelp ? '<span class="td-delta">stuck on a skill, with evidence</span>' : '<span class="td-delta td-up">nobody stuck</span>', '', 'struggling') +
      tile('wins', 'Skills mastered', String(wins.length), '<span class="td-delta">last 30 days</span>', '', null);
    var sum = document.getElementById('td-summary');
    if (sum) {
      sum.textContent = m.total === 0 ? 'No students yet'
        : plural(m.activeToday, 'student') + ' on today · ' + plural(m.needHelp, 'needs', 'need') + ' help';
    }
  }
  function tile(kind, label, value, delta, spark, filter) {
    var tag = filter ? 'button type="button" data-td-filter="' + filter + '"' : 'div';
    var close = filter ? 'button' : 'div';
    return '<' + tag + ' class="td-tile td-tile-' + kind + '"' + (filter ? ' aria-label="' + esc(label) + ': show these students"' : '') + '>' +
      '<span class="td-tile-label">' + esc(label) + '</span>' +
      '<span class="td-tile-value">' + value + '</span>' +
      '<span class="td-tile-foot">' + delta + spark + '</span></' + close + '>';
  }

  var KIND_META = {
    live: { label: 'Right now', icon: 'fa-bolt', primary: ['profile', 'Open session'] },
    stuck: { label: 'Stuck', icon: 'fa-life-ring', primary: ['history', 'See their work'], secondary: ['encourage', 'Message'] },
    lapsed: { label: 'Missing', icon: 'fa-user-clock', primary: ['remind', 'Nudge'], secondary: ['profile', 'Profile'] },
    slipping: { label: 'Review', icon: 'fa-rotate', primary: ['profile', 'Profile'], secondary: ['encourage', 'Message'] },
    'not-started': { label: 'New', icon: 'fa-seedling', primary: ['start', 'Send a welcome'] }
  };

  function renderQueue() {
    var list = document.getElementById('td-queue-list');
    if (!list) return;
    var items = TM.buildActionQueue(state.students, state.live, Date.now(), snoozed());
    var count = document.getElementById('td-queue-count');
    if (count) count.textContent = items.length ? String(items.length) : '';
    var badge = document.getElementById('td-today-badge');
    if (badge) { badge.textContent = String(items.length); badge.hidden = !items.length; }
    var foot = document.getElementById('td-queue-foot');

    if (!state.students.length) {
      list.innerHTML = '<li class="td-empty"><strong>No students yet.</strong> Create a class and share its join link — this list fills in as they start working.' +
        '<div><button type="button" class="td-btn td-btn-primary" data-open-create-class><i class="fas fa-plus" aria-hidden="true"></i> Create a class</button></div></li>';
      if (foot) foot.innerHTML = '';
      return;
    }
    if (!items.length) {
      list.innerHTML = '<li class="td-empty td-allclear"><i class="fas fa-circle-check" aria-hidden="true"></i><div><strong>All clear.</strong> No one is stuck, missing, or due for review. ' +
        'Check <button type="button" class="td-link" data-td-tab="insights">Insights</button> for what to teach next.</div></li>';
      if (foot) foot.innerHTML = '';
      return;
    }
    var SHOW = 7;
    var expanded = list.dataset.expanded === '1';
    list.innerHTML = items.slice(0, expanded ? items.length : SHOW).map(function (it) {
      var meta = KIND_META[it.kind];
      var btn = function (pair, cls) {
        return pair ? '<button type="button" class="td-btn ' + cls + '" data-td-do="' + pair[0] + '" data-id="' + esc(it.studentId) + '" data-name="' + esc(it.name) + '">' + esc(pair[1]) + '</button>' : '';
      };
      return '<li class="td-item td-k-' + it.kind + '">' +
        avatar(it.studentId, it.name) +
        '<div class="td-item-main">' +
          '<div class="td-item-title"><button type="button" class="td-name" data-td-do="profile" data-id="' + esc(it.studentId) + '">' + esc(it.name) + '</button> ' + esc(it.title) + '</div>' +
          '<div class="td-item-detail"><span class="td-chip td-chip-' + it.kind + '"><i class="fas ' + meta.icon + '" aria-hidden="true"></i> ' + meta.label + '</span>' + esc(it.detail || '') + (it.at && it.kind !== 'lapsed' ? '<span class="td-when"> · ' + esc(ago(it.at)) + '</span>' : '') + '</div>' +
        '</div>' +
        '<div class="td-item-actions">' + btn(meta.secondary, 'td-btn-quiet') + btn(meta.primary, 'td-btn-soft') +
          '<button type="button" class="td-icon-btn td-snooze" data-td-do="snooze" data-key="' + esc(it.key) + '" aria-label="Not now — hide for 3 days" title="Not now (3 days)"><i class="fas fa-xmark" aria-hidden="true"></i></button>' +
        '</div></li>';
    }).join('');
    if (foot) {
      foot.innerHTML = items.length > SHOW
        ? '<button type="button" class="td-link" data-td-do="expand">' + (expanded ? 'Show fewer' : 'Show all ' + items.length) + '</button>'
        : '';
    }
  }

  function renderLive() {
    var el = document.getElementById('td-live');
    if (!el) return;
    var live = (state.live || []).slice(0, 5);
    if (!live.length) {
      var last = state.students.map(function (s) { return { s: s, t: TM.lastActiveAt(s) }; })
        .filter(function (x) { return x.t; }).sort(function (a, b) { return b.t - a.t; })[0];
      el.innerHTML = '<p class="td-muted">No one is in a session right now.' +
        (last ? ' Last: <button type="button" class="td-link" data-td-do="profile" data-id="' + esc(last.s._id) + '">' + esc(TM.fullName(last.s)) + '</button>, ' + esc(ago(last.t)) + '.' : '') + '</p>';
      return;
    }
    el.innerHTML = '<ul class="td-live-list">' + live.map(function (l) {
      // First-try accuracy (each problem once); the raw attempt count includes retries and skips.
      var acc = l.firstTryAttempted ? Math.round(((l.firstTryCorrect || 0) / l.firstTryAttempted) * 100) + '% first try on ' + l.firstTryAttempted
        : (l.problemsAttempted ? l.problemsAttempted + ' attempt' + (l.problemsAttempted === 1 ? '' : 's') : '');
      return '<li>' + avatar(l.studentId, l.studentName) +
        '<div><button type="button" class="td-name" data-td-do="profile" data-id="' + esc(l.studentId) + '">' + esc(l.studentName) + '</button>' +
        (l.isStruggling ? ' <span class="td-chip td-chip-stuck">needs a hand</span>' : '') +
        '<div class="td-muted">' + esc(l.currentTopic || 'In a session') + (l.duration ? ' · ' + l.duration + ' min' : '') + (acc ? ' · ' + acc : '') + '</div></div></li>';
    }).join('') + '</ul>';
  }

  function renderTeach() {
    var el = document.getElementById('td-teach');
    if (!el) return;
    var groups = TM.teachNext(state.students, Date.now(), 3);
    if (!groups.length) {
      el.innerHTML = '<p class="td-muted">When two or more students get stuck on the same skill, it shows up here, ready for a small-group lesson.</p>';
      return;
    }
    el.innerHTML = '<ul class="td-teach-list">' + groups.map(function (g, i) {
      var names = g.students.map(function (s) { return s.name.split(' ')[0]; });
      var who = names.length <= 3 ? names.join(', ') : names.slice(0, 3).join(', ') + ' +' + (names.length - 3);
      return '<li><div class="td-teach-skill">' + esc(g.name) + '</div>' +
        '<div class="td-muted">' + plural(g.students.length, 'student') + ' · ' + esc(who) + '</div>' +
        (g.reasons.length ? '<div class="td-teach-why">“' + esc(g.reasons[0]) + '”</div>' : '') +
        '<button type="button" class="td-btn td-btn-soft td-btn-sm" data-td-do="plan" data-i="' + i + '"><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i> Plan a mini-lesson</button></li>';
    }).join('') + '</ul>';
    el.dataset.groups = JSON.stringify(groups.map(function (g) { return { name: g.name, n: g.students.length, why: g.reasons[0] || '' }; }));
  }

  function renderWins() {
    var el = document.getElementById('td-wins');
    if (!el) return;
    var wins = TM.recentWins(state.students).slice(0, 5);
    if (!wins.length) {
      el.innerHTML = '<p class="td-muted">Skills your students master show up here — a good list to celebrate out loud.</p>';
      return;
    }
    el.innerHTML = '<ul class="td-wins-list">' + wins.map(function (w) {
      return '<li><span class="td-trophy" aria-hidden="true">★</span><div><button type="button" class="td-name" data-td-do="profile" data-id="' + esc(w.studentId) + '">' + esc(w.name) + '</button>' +
        '<div class="td-muted">' + esc(w.skill) + ' · ' + esc(ago(w.at)) + '</div></div>' +
        '<button type="button" class="td-icon-btn" data-td-do="celebrate" data-id="' + esc(w.studentId) + '" data-name="' + esc(w.name) + '" aria-label="Congratulate ' + esc(w.name) + '" title="Congratulate"><i class="fas fa-hands-clapping" aria-hidden="true"></i></button></li>';
    }).join('') + '</ul>';
  }

  // Work pushed to the tutor (js/teacher-resources.js announces mm:resources).
  function renderAssigned() {
    var el = document.getElementById('td-assigned');
    if (!el) return;
    var live = (state.resources || []).filter(function (r) { return r.tutorAssignment && r.tutorAssignment.active; });
    if (!live.length) {
      el.innerHTML = '<p class="td-muted">Push a worksheet from Resources and the tutor offers it when students start a session, then works from it with them.</p>' +
        '<button type="button" class="td-btn td-btn-soft td-btn-sm" data-td-tab="resources"><i class="fas fa-upload" aria-hidden="true"></i> Go to Resources</button>';
      return;
    }
    el.innerHTML = '<ul class="td-assigned-list">' + live.map(function (r) {
      var a = r.tutorAssignment;
      var pct = a.audienceCount ? Math.round((a.startedCount / a.audienceCount) * 100) : 0;
      var until = a.endsAt ? new Date(a.endsAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
      return '<li><div class="td-assigned-name">' + esc(r.displayName) + '</div>' +
        '<div class="td-progress" role="img" aria-label="' + a.startedCount + ' of ' + a.audienceCount + ' students started"><span style="width:' + pct + '%"></span></div>' +
        '<div class="td-muted">' + a.startedCount + ' of ' + a.audienceCount + ' started' + (until ? ' · until ' + esc(until) : '') + '</div></li>';
    }).join('') + '</ul>';
  }

  // ------------------------------------------------------------ My classes
  // Each class the teacher runs, with the one thing they hand out most: the join code. The code
  // and its link (/join/CODE, routes/joinLink.js) copy with a tap; Host a game opens the Live Drill
  // host with that class preselected; Assign and Manage open the tabs that already do those jobs.
  function renderClasses() {
    var grid = document.getElementById('td-class-grid');
    var count = document.getElementById('td-classes-count');
    if (!grid) return;
    var classes = (D().classes && D().classes()) || [];
    if (!D().classes) return; // the dashboard hasn't loaded them yet; keep the skeleton
    classes = classes.filter(function (c) { return c.isActive !== false; });
    if (count) count.textContent = classes.length ? String(classes.length) : '';
    if (!classes.length) {
      grid.innerHTML = '<p class="td-muted td-classes-empty">No classes yet. A class gives your students a join code, and groups them for assignments and live games. ' +
        '<button type="button" class="td-link" data-open-create-class>Create a class</button></p>';
      return;
    }
    grid.innerHTML = classes.map(function (c) {
      var code = String(c.code || '').toUpperCase();
      var link = location.origin + '/join/' + encodeURIComponent(code);
      var n = c.studentCount || 0; var a = c.activeCount || 0;
      return '<article class="td-class" data-class-id="' + esc(c._id) + '">' +
        '<div class="td-class-top"><h3 class="td-class-name">' + esc(c.className) + '</h3>' +
          (c.period ? '<span class="td-class-period">' + esc(c.period) + '</span>' : '') + '</div>' +
        '<p class="td-class-meta">' + n + (n === 1 ? ' student' : ' students') + (n ? ' · ' + a + ' active this week' : '') +
          (c.mathCourse ? ' · ' + esc(c.mathCourse) : '') + '</p>' +
        '<div class="td-class-code">' +
          '<button type="button" class="td-code" data-td-copy="' + esc(code) + '" title="Copy the join code" aria-label="Join code ' + esc(code) + ', copy">' +
            '<span class="td-code-label">Join code</span><span class="td-code-value">' + esc(code) + '</span><i class="fas fa-copy" aria-hidden="true"></i></button>' +
          '<button type="button" class="td-icon-btn" data-td-copy="' + esc(link) + '" title="Copy the join link" aria-label="Copy the join link for ' + esc(c.className) + '"><i class="fas fa-link" aria-hidden="true"></i></button>' +
        '</div>' +
        '<div class="td-class-actions">' +
          '<a class="td-btn td-btn-soft td-btn-sm" href="/live-drill?class=' + encodeURIComponent(c._id) + '" target="_blank" rel="noopener"><i class="fas fa-play" aria-hidden="true"></i> Host a game</a>' +
          '<button type="button" class="td-btn td-btn-quiet td-btn-sm" data-td-tab="activities"><i class="fas fa-clipboard-check" aria-hidden="true"></i> Assign</button>' +
          '<button type="button" class="td-btn td-btn-quiet td-btn-sm" data-td-tab="classes" data-class-id="' + esc(c._id) + '">Manage</button>' +
        '</div></article>';
    }).join('');
  }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy') ? resolve() : reject(new Error('copy failed')); } catch (e) { reject(e); }
      document.body.removeChild(ta);
    });
  }
  function wireClasses() {
    document.addEventListener('click', function (e) {
      var copy = e.target.closest('[data-td-copy]');
      if (copy) {
        var text = copy.getAttribute('data-td-copy');
        copyText(text).then(function () {
          copy.classList.add('copied');
          var live = document.getElementById('td-copy-live');
          if (live) live.textContent = (text.indexOf('/join/') >= 0 ? 'Join link' : 'Join code') + ' copied';
          setTimeout(function () { copy.classList.remove('copied'); }, 1500);
        }).catch(function () { window.prompt('Copy this:', text); });
        return;
      }
      var tab = e.target.closest('[data-td-tab]');
      if (tab && tab.closest('#td-classes') && D().openTab) D().openTab(tab.getAttribute('data-td-tab'));
    });
    document.addEventListener('mm:classes-loaded', renderClasses);
    document.addEventListener('mm:class-created', function () { setTimeout(renderClasses, 50); });
    if (!document.getElementById('td-copy-live')) {
      var live = document.createElement('div'); live.id = 'td-copy-live'; live.className = 'td-sr'; live.setAttribute('aria-live', 'polite');
      document.body.appendChild(live);
    }
  }

  // ------------------------------------------------------------ Game in progress
  // A Live Drill game this teacher is running (closed the projector by accident?) — or one that just
  // finished — with one button back to it. /api/live-drill/host/games lists lobby and live games, then
  // any finished in the last half hour; the host page reopens one from ?code=.
  var GAME_MODES = { drive: 'Team Drive', huddle: 'Huddle', hill: 'King of the Hill', heist: 'Heist', knockout: 'Knockout Arena' };
  function renderGames(list) {
    var el = document.getElementById('td-games');
    if (!el) return;
    if (!list || !list.length) { el.hidden = true; el.innerHTML = ''; return; }
    var live = list.filter(function (g) { return g.phase !== 'over'; }).length;
    el.hidden = false;
    el.innerHTML = '<header class="td-card-head"><h2 id="td-games-h">' + (live ? '<span class="td-live-dot" aria-hidden="true"></span>Game in progress' : '<i class="fas fa-flag-checkered" aria-hidden="true"></i> Game just finished') + '</h2></header>' +
      '<ul class="td-games-list">' + list.map(function (g) {
        var on = g.phase !== 'over';
        var what = [GAME_MODES[g.mode] || g.mode, g.drillTitle, g.playbookName].filter(Boolean).map(esc).join(' · ');
        var state = g.phase === 'lobby' ? 'In the lobby' : g.phase === 'live' ? 'Playing now' : 'Finished';
        return '<li class="td-game' + (on ? ' on' : '') + '"><div class="td-game-text"><span class="td-game-what">' + what + '</span>' +
          '<span class="td-muted">' + state + ' · code <b>' + esc(g.code) + '</b> · ' + g.players + (g.players === 1 ? ' player' : ' players') + (g.className ? ' · ' + esc(g.className) : '') + '</span></div>' +
          '<a class="td-btn ' + (on ? 'td-btn-primary' : 'td-btn-soft') + ' td-btn-sm" href="/live-drill?code=' + encodeURIComponent(g.code) + '" target="_blank" rel="noopener">' +
            (on ? '<i class="fas fa-tv" aria-hidden="true"></i> Return to game' : 'See the results') + '</a></li>';
      }).join('') + '</ul>';
  }
  var gamesTimer = null;
  function loadGames() {
    fetch('/api/live-drill/host/games', { credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : { games: [] }; })
      .then(function (b) { renderGames(b.games || []); })
      .catch(function () { /* the card just stays away */ });
  }
  function wireGames() {
    loadGames();
    clearInterval(gamesTimer);
    gamesTimer = setInterval(function () { if (!document.hidden) loadGames(); }, 30000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) loadGames(); });
  }

  function renderToday() {
    renderClasses();
    renderAssigned();
    renderPulse();
    renderQueue();
    renderLive();
    renderTeach();
    renderWins();
  }

  // ============================================================
  // STUDENTS TABLE
  // ============================================================
  var COLS = [
    { key: 'name', label: 'Student', sort: function (s) { return TM.fullName(s).toLowerCase(); } },
    { key: 'status', label: 'Status', sort: function (s) { return { struggling: 0, active: 1, inactive: 2 }[TM.studentStatus(s)]; } },
    { key: 'last', label: 'Last worked', sort: function (s) { return -(TM.lastWorkedAt(s) || 0); } },
    { key: 'week', label: 'Last 4 weeks', sort: function (s) { return -TM.weekMinutes(s, 0); } },
    { key: 'skills', label: 'Skills', sort: function (s) { return -((s.skillSummary && s.skillSummary.mastered) || 0); } },
    { key: 'focus', label: 'Needs help with', sort: function (s) { var k = TM.strugglingSkills(s)[0]; return k ? (k.name || k.skillId).toLowerCase() : '~'; } }
  ];
  var STATUS_LABEL = { active: 'Active', struggling: 'Needs help', inactive: 'Inactive' };

  function classNamesById() {
    var map = {};
    ((D().classes && D().classes()) || []).forEach(function (c) {
      (c.studentIds || []).forEach(function (id) { (map[id] = map[id] || []).push(c.className + (c.period ? ' · ' + c.period : '')); });
    });
    return map;
  }

  function renderTable() {
    var wrap = document.getElementById('td-roster');
    if (!wrap || !state.rendered) return;
    var rows = state.rendered.students.slice();
    if (state.sort.key) {
      var col = COLS.filter(function (c) { return c.key === state.sort.key; })[0];
      rows.sort(function (a, b) { var x = col.sort(a), y = col.sort(b); return (x > y ? 1 : x < y ? -1 : 0) * state.sort.dir; });
    }
    if (!rows.length) { wrap.innerHTML = ''; return; }
    var cls = classNamesById();
    var head = COLS.map(function (c) {
      var on = state.sort.key === c.key;
      var aria = on ? (state.sort.dir === 1 ? 'ascending' : 'descending') : 'none';
      return '<th scope="col" aria-sort="' + aria + '"><button type="button" class="td-th" data-td-sort="' + c.key + '">' + esc(c.label) +
        '<i class="fas ' + (on ? (state.sort.dir === 1 ? 'fa-sort-up' : 'fa-sort-down') : 'fa-sort') + '" aria-hidden="true"></i></button></th>';
    }).join('') + '<th scope="col"><span class="td-visually-hidden">Actions</span></th>';
    var body = rows.map(function (s) {
      var id = String(s._id), name = TM.fullName(s), status = TM.studentStatus(s);
      var weeks = [3, 2, 1, 0].map(function (i) { return TM.weekMinutes(s, i); });
      var sum = s.skillSummary || {};
      var focus = TM.strugglingSkills(s)[0];
      var iep = s.iepPlan && s.iepPlan.accommodations && Object.keys(s.iepPlan.accommodations).some(function (k) { return s.iepPlan.accommodations[k] === true; });
      var gradeBit = s.gradeLevel
        ? 'Grade ' + esc(s.gradeLevel)
        : '<button type="button" class="td-addgrade" data-td-grade="' + esc(id) + '" aria-label="Add grade for ' + esc(name) + '">+ Add grade</button>';
      var sub = [gradeBit, (cls[id] || []).map(esc).join(', ')].filter(Boolean).join(' · ');
      return '<tr data-id="' + esc(id) + '" tabindex="0" aria-label="' + esc(name) + ', ' + STATUS_LABEL[status] + '">' +
        '<td class="td-c-name">' + avatar(id, name) + '<div><span class="td-row-name">' + esc(name) + '</span>' + (iep ? ' <span class="td-iep" title="Has IEP accommodations">IEP</span>' : '') +
          (sub ? '<div class="td-muted">' + sub + '</div>' : '') + '</div></td>' +
        '<td><span class="td-status td-s-' + status + '">' + STATUS_LABEL[status] + '</span></td>' +
        '<td class="td-c-last">' + esc(TM.formatLastActive(s)) + '</td>' +
        '<td class="td-c-week">' + sparkline(weeks, { w: 64, h: 22, label: 'Minutes per week: ' + weeks.join(', ') }) + '<span class="td-mins">' + weeks[3] + 'm</span></td>' +
        '<td class="td-c-skills"><span title="Mastered">' + (sum.mastered || 0) + ' ✓</span><span class="td-muted" title="In progress"> · ' + ((sum.inProgress || 0) + (sum.slipping || 0)) + ' in progress</span></td>' +
        '<td class="td-c-focus">' + (focus ? '<span class="td-focus">' + esc(focus.name || focus.skillId) + '</span>' : '<span class="td-muted">—</span>') + '</td>' +
        '<td class="td-c-menu"><button type="button" class="td-icon-btn" data-td-menu="' + esc(id) + '" data-name="' + esc(name) + '" aria-haspopup="true" aria-label="More actions for ' + esc(name) + '"><i class="fas fa-ellipsis" aria-hidden="true"></i></button></td>' +
        '</tr>';
    }).join('');
    wrap.innerHTML = '<div class="td-table-meta">' + plural(rows.length, 'student') + (state.rendered.total !== rows.length ? ' of ' + state.rendered.total : '') + '</div>' +
      '<div class="td-table-scroll"><table class="td-table"><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table></div>';
  }

  // ---- school grade: inline + bulk ----------------------------------------
  var GRADES = ['K', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', 'College'];
  function gradeOptions(selected) {
    return GRADES.map(function (g) { return '<option value="' + g + '"' + (g === selected ? ' selected' : '') + '>' + (g === 'K' || g === 'College' ? g : 'Grade ' + g) + '</option>'; }).join('');
  }
  function saveGrades(ids, grade) {
    var f = window.csrfFetch || fetch;
    return f('/api/teacher/roster/grade', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ studentIds: ids, gradeLevel: grade }) })
      .then(function (r) { return r.json().then(function (b) { if (!r.ok) throw new Error(b.message || 'Failed'); return b; }); })
      .then(function (b) {
        var set = new Set(ids.map(String));
        ((D().students && D().students()) || []).forEach(function (st) { if (set.has(String(st._id))) st.gradeLevel = grade; });
        renderTable();
        updateGradeButton();
        if (D().toast) D().toast('Grade saved for ' + b.updated + ' student' + (b.updated === 1 ? '' : 's'), 'success');
      });
  }
  function inlineGrade(btn) {
    var id = btn.getAttribute('data-td-grade');
    var sel = document.createElement('select');
    sel.className = 'td-gradesel';
    sel.setAttribute('aria-label', 'Grade');
    sel.innerHTML = '<option value="">Pick a grade…</option>' + gradeOptions('');
    btn.replaceWith(sel);
    sel.focus();
    sel.addEventListener('click', function (e) { e.stopPropagation(); });
    sel.addEventListener('change', function () { if (sel.value) saveGrades([id], sel.value).catch(function (err) { if (D().toast) D().toast(err.message, 'error'); }); });
    sel.addEventListener('blur', function () { if (!sel.value) renderTable(); });
  }
  function missingGrade() {
    return ((D().students && D().students()) || []).filter(function (st) { return !st.gradeLevel; });
  }
  function updateGradeButton() {
    var b = document.getElementById('td-setgrades');
    if (!b) return;
    var n = missingGrade().length;
    b.hidden = n === 0;
    b.innerHTML = '<i class="fas fa-graduation-cap" aria-hidden="true"></i> Set grades (' + n + ' missing)';
  }
  function openGradeDialog() {
    var list = missingGrade().sort(function (a, b) { return TM.fullName(a).localeCompare(TM.fullName(b)); });
    if (!list.length) return;
    var w = document.createElement('div');
    w.id = 'td-grade-dialog';
    w.className = 'td-overlay';
    w.innerHTML = '<div class="td-dialog" role="dialog" aria-modal="true" aria-labelledby="td-grade-h">' +
      '<h3 id="td-grade-h">Set school grades</h3>' +
      '<p class="td-muted">' + list.length + ' student' + (list.length === 1 ? ' has' : 's have') + ' no grade on file. It sets reading level and IEP templates — the tutor still meets them at their own math level.</p>' +
      '<label class="td-dlabel">Grade <select id="td-grade-pick">' + gradeOptions('9') + '</select></label>' +
      '<label class="td-dcheck"><input type="checkbox" id="td-grade-all" checked> Select all</label>' +
      '<ul class="td-dlist">' + list.map(function (st) {
        return '<li><label><input type="checkbox" class="td-grade-cb" value="' + esc(st._id) + '" checked> ' + esc(TM.fullName(st)) + '</label></li>';
      }).join('') + '</ul>' +
      '<div class="td-dactions"><button type="button" class="td-btn td-btn-quiet" data-td-gclose>Cancel</button><button type="button" class="td-btn td-btn-primary" data-td-gsave>Save grades</button></div></div>';
    document.body.appendChild(w);
    w.querySelector('#td-grade-pick').focus();
    w.querySelector('#td-grade-all').addEventListener('change', function (e) {
      w.querySelectorAll('.td-grade-cb').forEach(function (c) { c.checked = e.target.checked; });
    });
    w.addEventListener('click', function (e) {
      if (e.target === w || e.target.closest('[data-td-gclose]')) return w.remove();
      var save = e.target.closest('[data-td-gsave]');
      if (!save) return;
      var ids = Array.prototype.map.call(w.querySelectorAll('.td-grade-cb:checked'), function (c) { return c.value; });
      if (!ids.length) return;
      save.disabled = true;
      saveGrades(ids, w.querySelector('#td-grade-pick').value).then(function () { w.remove(); })
        .catch(function (err) { save.disabled = false; if (D().toast) D().toast(err.message, 'error'); });
    });
    w.addEventListener('keydown', function (e) { if (e.key === 'Escape') w.remove(); });
  }

  // ⋯ menu for a row: frequent first, risky last and separated.
  function openRowMenu(btn) {
    closeRowMenu();
    var id = btn.getAttribute('data-td-menu'), name = btn.getAttribute('data-name');
    var m = document.createElement('div');
    m.className = 'td-row-menu';
    m.id = 'td-row-menu';
    m.setAttribute('role', 'menu');
    m.innerHTML =
      item('profile', 'fa-user', 'Open profile') + item('history', 'fa-clock-rotate-left', 'Session history') +
      item('iep', 'fa-universal-access', 'IEP & accommodations') + item('encourage', 'fa-paper-plane', 'Message') +
      '<hr>' + item('view-as', 'fa-eye', 'View as student') + item('reset', 'fa-rotate-left', 'Reset placement screener…', 'td-danger');
    function item(act, icon, label, extra) {
      return '<button type="button" role="menuitem" class="' + (extra || '') + '" data-td-do="' + act + '" data-id="' + esc(id) + '" data-name="' + esc(name) + '"><i class="fas ' + icon + '" aria-hidden="true"></i> ' + esc(label) + '</button>';
    }
    document.body.appendChild(m);
    var r = btn.getBoundingClientRect();
    var top = r.bottom + window.scrollY + 4, left = Math.max(8, r.right + window.scrollX - m.offsetWidth);
    if (r.bottom + m.offsetHeight > window.innerHeight - 8) top = r.top + window.scrollY - m.offsetHeight - 4;
    m.style.top = top + 'px';
    m.style.left = left + 'px';
    m.querySelector('button').focus();
    m.addEventListener('keydown', function (e) {
      var items = Array.prototype.slice.call(m.querySelectorAll('button'));
      var i = items.indexOf(document.activeElement);
      if (e.key === 'Escape') { closeRowMenu(); btn.focus(); }
      if (e.key === 'ArrowDown') { e.preventDefault(); (items[i + 1] || items[0]).focus(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); (items[i - 1] || items[items.length - 1]).focus(); }
    });
  }
  function closeRowMenu() { var m = document.getElementById('td-row-menu'); if (m) m.remove(); }

  // ============================================================
  // ACTIONS (one delegated handler)
  // ============================================================
  function act(kind, id, name, el) {
    var d = D();
    switch (kind) {
      case 'profile': return d.openProfile && d.openProfile(id);
      case 'history': return d.openHistory && d.openHistory(id, name);
      case 'iep': return d.openIep && d.openIep(id, name);
      case 'view-as': return d.viewAsStudent && d.viewAsStudent(id, name);
      case 'reset': return d.resetScreener && d.resetScreener(id, name);
      case 'encourage': case 'remind': case 'celebrate': case 'start':
        return d.draftMessage && d.draftMessage(id, name, kind);
      case 'snooze':
        snooze(el.getAttribute('data-key'));
        if (d.toast) d.toast('Hidden for 3 days', 'info');
        return renderQueue();
      case 'expand': {
        var list = document.getElementById('td-queue-list');
        list.dataset.expanded = list.dataset.expanded === '1' ? '' : '1';
        return renderQueue();
      }
      case 'plan': return planMiniLesson(Number(el.getAttribute('data-i')));
      case 'set-grades': return openGradeDialog();
    }
  }

  function planMiniLesson(i) {
    var groups = [];
    try { groups = JSON.parse(document.getElementById('td-teach').dataset.groups || '[]'); } catch (e) { /* none */ }
    var g = groups[i];
    if (!g) return;
    D().openTab && D().openTab('insights');
    setTimeout(function () {
      var input = document.getElementById('planner-input');
      if (!input) return;
      input.value = 'Plan a 10-minute small-group mini-lesson on ' + g.name + ' for ' + plural(g.n, 'student') + ' who are stuck' +
        (g.why ? ' (the tutor noticed: ' + g.why + ')' : '') + '. Include one worked example and three quick checks.';
      input.focus();
      input.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 150);
  }

  function onClick(e) {
    var sortBtn = e.target.closest('[data-td-sort]');
    if (sortBtn) {
      var key = sortBtn.getAttribute('data-td-sort');
      state.sort = { key: key, dir: state.sort.key === key ? -state.sort.dir : 1 };
      return renderTable();
    }
    var gradeBtn = e.target.closest('[data-td-grade]');
    if (gradeBtn) { e.stopPropagation(); return inlineGrade(gradeBtn); }
    var menuBtn = e.target.closest('[data-td-menu]');
    if (menuBtn) { e.stopPropagation(); return openRowMenu(menuBtn); }
    var doBtn = e.target.closest('[data-td-do]');
    if (doBtn) {
      closeRowMenu();
      return act(doBtn.getAttribute('data-td-do'), doBtn.getAttribute('data-id'), doBtn.getAttribute('data-name'), doBtn);
    }
    var filterBtn = e.target.closest('[data-td-filter]');
    if (filterBtn) {
      var sel = document.getElementById('student-filter');
      if (sel) { sel.value = filterBtn.getAttribute('data-td-filter'); sel.dispatchEvent(new Event('change')); }
      return D().openTab && D().openTab('students');
    }
    var tabLink = e.target.closest('[data-td-tab]');
    if (tabLink) return D().openTab && D().openTab(tabLink.getAttribute('data-td-tab'));
    var heroAct = e.target.closest('[data-td-act]');
    if (heroAct) {
      var map = { 'ai-settings': 'qa-ai-settings', 'practice-packs': 'qa-practice-packs', 'export': 'qa-export-progress' };
      var target = document.getElementById(map[heroAct.getAttribute('data-td-act')]);
      if (target) target.click();
      return;
    }
    var row = e.target.closest('.td-table tbody tr');
    if (row && !e.target.closest('button, a, input')) return D().openProfile && D().openProfile(row.getAttribute('data-id'));
    if (!e.target.closest('#td-row-menu')) closeRowMenu();
  }

  function onKey(e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var row = e.target.closest && e.target.closest('.td-table tbody tr');
    if (row && e.target === row) { e.preventDefault(); D().openProfile && D().openProfile(row.getAttribute('data-id')); }
  }

  // ============================================================
  // MOBILE: Today · Students · Insights · More
  // ============================================================
  function rewireMobileNav() {
    var nav = document.getElementById('mobile-bottom-nav');
    if (!nav) return;
    var spec = [
      ['today', 'fa-sun', 'Today', function () { D().openTab('today'); }],
      ['students', 'fa-users', 'Students', function () { D().openTab('students'); }],
      ['insights', 'fa-lightbulb', 'Insights', function () { D().openTab('insights'); }],
      ['more', 'fa-ellipsis', 'More', function () { document.getElementById('mobile-actions-drawer') ? openMobileMore() : D().openTab('classes'); }]
    ];
    nav.innerHTML = spec.map(function (s, i) {
      return '<button class="mobile-nav-btn' + (i === 0 ? ' active' : '') + '" data-td-mobile="' + s[0] + '" aria-label="' + s[2] + '">' +
        '<i class="fas ' + s[1] + '" aria-hidden="true"></i><span>' + s[2] + '</span>' + (s[0] === 'today' ? '<span class="mobile-badge" id="td-mobile-badge" hidden></span>' : '') + '</button>';
    }).join('');
    nav.addEventListener('click', function (e) {
      var b = e.target.closest('[data-td-mobile]');
      if (!b) return;
      var s = spec.filter(function (x) { return x[0] === b.getAttribute('data-td-mobile'); })[0];
      Array.prototype.forEach.call(nav.querySelectorAll('.mobile-nav-btn'), function (x) { x.classList.toggle('active', x === b); });
      s[3]();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }
  function openMobileMore() {
    var drawer = document.getElementById('mobile-actions-drawer');
    if (!drawer) return;
    if (!drawer.querySelector('.td-mobile-tabs')) {
      var box = document.createElement('div');
      box.className = 'td-mobile-tabs';
      box.innerHTML = ['testprep', 'classes', 'activities', 'messages', 'announcements', 'curriculum', 'resources', 'schedule', 'analytics', 'monitor'].map(function (t) {
        var b = document.querySelector('.tab-btn[data-tab="' + t + '"]');
        return b ? '<button type="button" data-td-goto="' + t + '">' + esc(b.textContent.trim().replace(/\s+\d+$/, '').replace(/\s*\(\d+\)$/, '')) + '</button>' : '';
      }).join('');
      drawer.insertBefore(box, drawer.children[1] || null);
      box.addEventListener('click', function (e) {
        var b = e.target.closest('[data-td-goto]');
        if (!b) return;
        drawer.classList.remove('open', 'is-open', 'active');
        D().openTab(b.getAttribute('data-td-goto'));
      });
    }
    drawer.classList.add('open', 'is-open', 'active');
  }

  // ============================================================
  // WIRING
  // ============================================================
  function onRoster(e) {
    state.students = (e.detail && e.detail.students) || [];
    renderToday();
    updateGradeButton();
    var badge = document.getElementById('td-mobile-badge');
    if (badge) { var n = TM.buildActionQueue(state.students, state.live, Date.now(), snoozed()).length; badge.textContent = String(n); badge.hidden = !n; }
  }
  function onRendered(e) {
    state.rendered = e.detail;
    renderTable();
  }
  function onLive(e) {
    state.live = (e.detail && e.detail.feed) || [];
    renderLive();
    renderQueue();
  }

  function init() {
    if (!TM || classicMode()) return;
    document.documentElement.classList.add('td-v2');
    mountHero();
    restructureNav();
    wireClasses();
    mountToday();
    wireGames();
    mountTable();
    document.addEventListener('mm:roster-updated', onRoster);
    document.addEventListener('mm:roster-rendered', onRendered);
    document.addEventListener('mm:live-feed', onLive);
    document.addEventListener('mm:resources', function (e) { state.resources = (e.detail && e.detail.resources) || []; renderAssigned(); });
    document.addEventListener('click', onClick);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', closeRowMenu, { passive: true });
    // After the dashboard has bound its own mobile handlers.
    window.addEventListener('load', rewireMobileNav);
  }

  window.TeacherHome = { classic: function () { try { localStorage.setItem(CLASSIC_KEY, 'classic'); } catch (e) { /* */ } location.reload(); } };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

;
/* --- /js/test-prep-report.js --- */
/* ============================================================
   test-prep-report.js — the pieces of a practice-test read that the teacher's
   Test Prep tab (js/teacher-testprep.js) and the parent dashboard
   (js/parent-dashboard.js) both draw: flag labels, the per-attempt block with
   per-area bars, the attempt history, and the one-page printable report.

   Pure string builders — no fetching, no page state. The numbers and the
   Rushed / Unfinished rules are decided server-side (utils/testPrepScores.js);
   this only renders them, so the two dashboards can never word a flag
   differently.

   Language: every string has an English default in STRINGS. A page that
   translates passes `t(key, english)`; the parent dashboard routes it through
   MathmatixI18n under `parent.testPrep.<key>`. The teacher page passes
   nothing and gets English. Placeholders are {name}-style.

   Loaded as a classic script (window.TestPrepReport) and require()-able from
   jest (module.exports) — tests/unit/testPrepReport.test.js.
   ============================================================ */
(function (root) {
  'use strict';

  var STRINGS = {
    flagRushed: 'Rushed',
    flagUnfinished: 'Unfinished',
    flagEasierRoute: 'Easier route',
    flagRushedHelp: 'Finished in under a quarter of the time limit — not a reliable estimate.',
    flagUnfinishedHelp: 'Left 5+ questions blank or ran out of time while away.',
    flagEasierRouteHelp: 'Took the easier second module, which caps the top score.',
    latestAttempt: 'Latest attempt',
    likelyRange: 'likely {low}–{high}',
    correct: 'Correct',
    nOfM: '{n} of {m}',
    timeUsed: 'Time used',
    minutes: '{n} min',
    ofLimit: 'of {n}',
    leftBlank: 'Left blank',
    module2: 'Module 2',
    easier: 'Easier',
    harder: 'Harder',
    byArea: 'By area (weakest first)',
    barAria: '{label}: {correct} of {total} correct ({pct}%)',
    everyAttempt: 'Every attempt',
    scoresOverTime: 'Scores over time: {scores}',
    changeSinceFirst: 'Change since the first fair attempt: {change}',
    reportTitle: '{name} — {exam} practice',
    reportSubtitle: '{exam} practice tests · report printed {date}',
    reportFooter: 'Practice tests on MATHMATIX.AI estimate the real exam; the "likely" range reflects how much a single attempt can vary. Rushed or unfinished attempts are marked and are not used to judge growth.',
  };
  var FLAG_KEYS = { rushed: 'flagRushed', unfinished: 'flagUnfinished', 'easier-route': 'flagEasierRoute' };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fill(str, vars) {
    return String(str).replace(/\{(\w+)\}/g, function (m, k) { return vars && vars[k] != null ? String(vars[k]) : m; });
  }

  /** Per-area rows for one attempt, weakest first ('unknown' dropped). */
  function categoryRows(attempt) {
    var by = (attempt && attempt.byCategory) || {};
    return Object.keys(by).filter(function (k) { return k !== 'unknown'; }).map(function (k) {
      var v = by[k];
      return { key: k, label: v.label || k, correct: v.correct, total: v.total, pct: Math.round((v.correct / Math.max(1, v.total)) * 100) };
    }).sort(function (x, y) { return x.pct - y.pct; });
  }

  /**
   * A renderer bound to one language. opts.t(key, english) → string;
   * opts.locale → date formatting (default en-US).
   */
  function create(opts) {
    opts = opts || {};
    var locale = opts.locale || 'en-US';
    function s(key, vars) {
      var en = STRINGS[key];
      var out = (opts.t && opts.t(key, en)) || en;
      return fill(out, vars);
    }
    function fmtDate(d) {
      if (!d) return '';
      try { return new Date(d).toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' }); } catch { return new Date(d).toLocaleDateString('en-US'); }
    }
    function flagText(f) { return FLAG_KEYS[f] ? s(FLAG_KEYS[f]) : f; }
    function flagHelp(f) { return FLAG_KEYS[f] ? s(FLAG_KEYS[f] + 'Help') : ''; }
    function flagChip(f, withTitle) {
      return '<span class="tp-flag tp-flag-' + esc(f) + '"' + (withTitle ? ' title="' + esc(flagHelp(f)) + '"' : '') + '>' + esc(flagText(f)) + '</span>';
    }

    function barsList(attempt) {
      var cats = categoryRows(attempt);
      if (!cats.length) return '';
      return '<ul class="tp-bars">' + cats.map(function (c) {
        return '<li><span class="tp-bar-label">' + esc(c.label) + '</span>' +
          '<span class="tp-bar" role="img" aria-label="' + esc(s('barAria', { label: c.label, correct: c.correct, total: c.total, pct: c.pct })) + '"><span style="width:' + c.pct + '%"></span></span>' +
          '<span class="tp-bar-num" aria-hidden="true">' + c.correct + '/' + c.total + '</span></li>';
      }).join('') + '</ul>';
    }

    function attemptBlock(a, title) {
      var bars = barsList(a);
      return '<section class="tp-attempt"><h4>' + esc(title || s('latestAttempt')) + ' · ' + esc(fmtDate(a.completedAt)) + '</h4>' +
        '<div class="tp-bigscore"><span>' + (a.scaledScore != null ? esc(a.scaledScore) : '—') + '</span>' +
          (a.range ? '<span class="tp-range">' + esc(s('likelyRange', { low: a.range.low, high: a.range.high })) + '</span>' : '') + '</div>' +
        (a.flags && a.flags.length ? '<ul class="tp-flag-list">' + a.flags.map(function (f) { return '<li>' + flagChip(f) + ' ' + esc(flagHelp(f)) + '</li>'; }).join('') + '</ul>' : '') +
        '<dl class="tp-facts">' +
          '<div><dt>' + esc(s('correct')) + '</dt><dd>' + esc(s('nOfM', { n: a.rawScore != null ? a.rawScore : '—', m: a.totalItems })) + '</dd></div>' +
          '<div><dt>' + esc(s('timeUsed')) + '</dt><dd>' + (a.durationMinutes != null ? esc(s('minutes', { n: a.durationMinutes })) : '—') + (a.timeLimitMinutes ? ' ' + esc(s('ofLimit', { n: a.timeLimitMinutes })) : '') + '</dd></div>' +
          '<div><dt>' + esc(s('leftBlank')) + '</dt><dd>' + esc(a.skippedCount) + '</dd></div>' +
          (a.moduleRoute ? '<div><dt>' + esc(s('module2')) + '</dt><dd>' + esc(a.moduleRoute === 'easier' ? s('easier') : s('harder')) + '</dd></div>' : '') +
        '</dl>' +
        (bars ? '<h5>' + esc(s('byArea')) + '</h5>' + bars : '') +
        '</section>';
    }

    function history(e) {
      var pts = e.attempts.map(function (a) { return a.scaledScore || 0; });
      var max = Math.max.apply(null, pts), min = Math.min.apply(null, pts);
      var W = 280, H = 60, n = pts.length;
      var x = function (i) { return n === 1 ? W / 2 : 8 + (i * (W - 16)) / (n - 1); };
      var y = function (v) { return max === min ? H / 2 : 8 + (H - 16) * (1 - (v - min) / (max - min)); };
      var fair = e.attempts.map(function (a, i) { return a.countsTowardAverage ? [x(i), y(pts[i])] : null; }).filter(Boolean);
      var line = fair.length > 1 ? '<polyline points="' + fair.map(function (p) { return p.join(','); }).join(' ') + '" />' : '';
      var dots = e.attempts.map(function (a, i) { return '<circle cx="' + x(i) + '" cy="' + y(pts[i]) + '" r="4" class="' + (a.countsTowardAverage ? 'fair' : 'flagged') + '"><title>' + esc(fmtDate(a.completedAt)) + ': ' + pts[i] + '</title></circle>'; }).join('');
      return '<section class="tp-history"><h4>' + esc(s('everyAttempt')) + '</h4>' +
        '<svg viewBox="0 0 ' + W + ' ' + H + '" class="tp-spark" role="img" aria-label="' + esc(s('scoresOverTime', { scores: pts.join(', ') })) + '">' + line + dots + '</svg>' +
        '<ol class="tp-attempts">' + e.attempts.slice().reverse().map(function (a) {
          return '<li><span>' + esc(fmtDate(a.completedAt)) + '</span><strong>' + (a.scaledScore != null ? esc(a.scaledScore) : '—') + '</strong>' +
            (a.flags || []).map(function (f) { return flagChip(f); }).join('') + '</li>';
        }).join('') + '</ol>' +
        (e.change != null ? '<p class="tp-muted">' + esc(s('changeSinceFirst', { change: (e.change > 0 ? '+' : '') + e.change })) + '</p>' : '') +
        '</section>';
    }

    var PRINT_CSS = 'body{font:14px/1.45 -apple-system,Segoe UI,Roboto,sans-serif;color:#0F172A;margin:32px}h1{font-size:22px;margin:0}h4{margin:18px 0 6px}' +
      '.tp-muted{color:#64748B}.tp-bigscore{font-size:40px;font-weight:800}.tp-range{font-size:14px;color:#475569;margin-left:10px}' +
      '.tp-facts{display:flex;gap:24px;margin:8px 0}.tp-facts dt{color:#64748B;font-size:12px}.tp-facts dd{margin:0;font-weight:700}' +
      '.tp-bars{list-style:none;padding:0}.tp-bars li{display:grid;grid-template-columns:220px 1fr 50px;gap:8px;align-items:center;margin:4px 0}' +
      '.tp-bar{height:10px;background:#E2E8F0;border-radius:6px;overflow:hidden}.tp-bar span{display:block;height:100%;background:#059669}' +
      '.tp-flag{font-size:11px;font-weight:700;padding:1px 6px;border-radius:6px;background:#FEF3C7;color:#92400E;margin-right:6px}' +
      '.tp-attempts{padding-left:18px}.tp-attempts li span{margin-right:10px}.tp-flag-list{padding-left:18px}' +
      'svg polyline{fill:none;stroke:#059669;stroke-width:2}svg circle.fair{fill:#059669}svg circle.flagged{fill:#CBD5E1}footer{margin-top:28px;font-size:12px;color:#64748B}' +
      '[dir=rtl] .tp-range{margin-left:0;margin-right:10px}';

    /** The whole printable page for one student × one exam (e = buildStudentExams entry). */
    function reportHtml(name, examLabel, e) {
      var dir = opts.dir === 'rtl' ? ' dir="rtl"' : '';
      return '<!doctype html><html' + dir + '><head><meta charset="utf-8"><title>' + esc(s('reportTitle', { name: name, exam: examLabel })) + '</title><style>' + PRINT_CSS + '</style></head><body>' +
        '<h1>' + esc(name) + '</h1><p class="tp-muted">' + esc(s('reportSubtitle', { exam: examLabel, date: fmtDate(new Date()) })) + '</p>' +
        attemptBlock(e.latest) + (e.attempts.length > 1 ? history(e) : '') +
        '<footer>' + esc(s('reportFooter')) + '</footer></body></html>';
    }

    /** Open + print the report. Returns false when the pop-up was blocked. */
    function printReport(name, examLabel, e) {
      var w = window.open('', '_blank');
      if (!w) return false;
      w.document.write(reportHtml(name, examLabel, e));
      w.document.close();
      w.focus();
      setTimeout(function () { w.print(); }, 250);
      return true;
    }

    return {
      s: s, fmtDate: fmtDate, flagText: flagText, flagHelp: flagHelp, flagChip: flagChip,
      barsList: barsList, attemptBlock: attemptBlock, history: history, reportHtml: reportHtml, printReport: printReport,
    };
  }

  var api = { STRINGS: STRINGS, FLAG_KEYS: FLAG_KEYS, esc: esc, fill: fill, categoryRows: categoryRows, create: create };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TestPrepReport = api;
})(typeof window !== 'undefined' ? window : this);

;
/* --- /js/teacher-testprep.js --- */
/* ============================================================
   teacher-testprep.js — the Test Prep tab: PreACT / PSAT / SAT / ACT
   practice-test results for a teacher's current students.

   One screen, zero setup, plain language:
     • a summary per exam: who has tested, class average, weakest area
     • a grid of students × exams: latest score, change since their first
       fair attempt, and plain flags (Rushed / Unfinished / Easier route)
     • click a cell → a drawer with the attempt: likely range, time used,
       per-area bars, every attempt, and next steps (message, practice,
       one-page printable report for a parent conference)
   Data: GET /api/teacher/test-prep/scores (routes/teacherTestPrep.js); all
   flag and average rules live server-side in utils/testPrepScores.js.
   ============================================================ */
(function () {
  'use strict';

  var state = { exam: '', classId: '', from: '', to: '', data: null, assigned: [], openAssignment: null, sort: { key: 'name', dir: 1 }, showUntested: false };
  var STATUS_TEXT = { done: 'Done', 'in-progress': 'In progress', 'not-started': 'Not started' };
  // Junior tests first — the order students take them (utils/testPrepScores EXAM_ORDER).
  var ALL_EXAMS = [{ testId: '', label: 'All tests' }, { testId: 'preact-math', label: 'PreACT' }, { testId: 'psat-math', label: 'PSAT' }, { testId: 'sat-math', label: 'SAT' }, { testId: 'act-math', label: 'ACT' }];
  // Flag wording, the attempt block, history and the printable report are
  // shared with the parent dashboard (js/test-prep-report.js).
  var R = window.TestPrepReport.create();

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtDate(d) { return d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : ''; }
  function D() { return window.TeacherDashboard || {}; }
  function toast(m, t) { if (D().toast) D().toast(m, t || 'success'); }
  function qs() {
    var p = new URLSearchParams();
    if (state.exam) p.set('exam', state.exam);
    if (state.classId) p.set('classId', state.classId);
    if (state.from) p.set('from', state.from);
    if (state.to) p.set('to', state.to);
    return p.toString();
  }

  function root() { return document.getElementById('testprep-content'); }

  function load() {
    var el = root();
    if (!el) return;
    if (!state.data) el.innerHTML = '<div class="tp-loading">Loading practice-test results…</div>';
    var json = function (r) { return r.json().then(function (b) { if (!r.ok) throw new Error(b.message || 'Failed'); return b; }); };
    Promise.all([
      fetch('/api/teacher/test-prep/scores?' + qs(), { credentials: 'same-origin' }).then(json),
      fetch('/api/teacher/test-prep/assignments', { credentials: 'same-origin' }).then(json).catch(function () { return { assignments: [] }; }),
    ])
      .then(function (r) { state.data = r[0]; state.assigned = r[1].assignments || []; render(); })
      .catch(function (err) { el.innerHTML = '<div class="tp-error">Couldn\'t load practice-test results. ' + esc(err.message) + '</div>'; });
  }

  // ---------- rendering ----------
  function render() {
    var el = root();
    var d = state.data;
    if (!el || !d) return;
    var anyAttempts = d.students.some(function (s) { return Object.keys(s.exams).length; });
    el.innerHTML = toolbar(d) + assignedPanel() + summaries(d) + (anyAttempts ? grid(d) : emptyState()) +
      '<p class="tp-foot">Flagged attempts (<strong>Rushed</strong>, <strong>Unfinished</strong>) are shown but left out of class averages and growth. ' +
      '<strong>Easier route</strong> scores count — the student just couldn\'t reach the top of the scale on that attempt.</p>';
  }

  function toolbar(d) {
    var exams = ALL_EXAMS;
    return '<div class="tp-toolbar">' +
      '<div class="tp-seg" role="group" aria-label="Which test">' + exams.map(function (e) {
        var on = (state.exam || '') === e.testId;
        return '<button type="button" class="tp-seg-btn' + (on ? ' is-on' : '') + '" aria-pressed="' + on + '" data-tp-exam="' + esc(e.testId) + '">' + esc(e.label) + '</button>';
      }).join('') + '</div>' +
      '<div class="tp-filters">' +
        '<label><span class="tp-visually-hidden">Class</span><select id="tp-class" aria-label="Class"><option value="">All my students</option>' +
          d.classes.map(function (c) { return '<option value="' + esc(c._id) + '"' + (String(c._id) === state.classId ? ' selected' : '') + '>' + esc(c.className) + (c.period ? ' · ' + esc(c.period) : '') + '</option>'; }).join('') +
        '</select></label>' +
        '<label class="tp-date">From <input type="date" id="tp-from" value="' + esc(state.from) + '"></label>' +
        '<label class="tp-date">To <input type="date" id="tp-to" value="' + esc(state.to) + '"></label>' +
        '<a class="tp-btn tp-btn-quiet" href="/api/teacher/test-prep/export.csv?' + esc(qs()) + '" download><i class="fas fa-download" aria-hidden="true"></i> Export CSV</a>' +
        '<button type="button" class="tp-btn tp-btn-primary" data-tp-assign><i class="fas fa-plus" aria-hidden="true"></i> Assign a test</button>' +
      '</div></div>';
  }

  // ---------- assigned practice tests ----------
  function assignedPanel() {
    if (!state.assigned.length) return '';
    return '<section class="tp-assigned" aria-label="Assigned practice tests"><h3>Assigned</h3><ul>' + state.assigned.map(function (a) {
      var open = state.openAssignment === String(a._id);
      var total = a.students.length;
      var pct = total ? Math.round((a.counts.done / total) * 100) : 0;
      var due = a.dueDate ? 'due ' + fmtDate(a.dueDate) : 'no due date';
      return '<li class="tp-asg' + (open ? ' is-open' : '') + '">' +
        '<div class="tp-asg-row">' +
          '<button type="button" class="tp-asg-main" data-tp-asg="' + esc(a._id) + '" aria-expanded="' + open + '">' +
            '<span class="tp-asg-title">' + esc(a.label) + ' · ' + esc(a.className) + '</span>' +
            '<span class="tp-muted">' + esc(due) + '</span>' +
            '<span class="tp-progress" role="img" aria-label="' + a.counts.done + ' of ' + total + ' done"><span style="width:' + pct + '%"></span></span>' +
            '<span class="tp-asg-counts"><strong>' + a.counts.done + '</strong> done · ' + a.counts['in-progress'] + ' in progress · ' + a.counts['not-started'] + ' not started</span>' +
          '</button>' +
          '<button type="button" class="tp-x tp-asg-remove" data-tp-unassign="' + esc(a._id) + '" aria-label="Remove assignment ' + esc(a.label + ' for ' + a.className) + '" title="Remove (attempts are kept)">&times;</button>' +
        '</div>' +
        (open ? '<ul class="tp-asg-students">' + a.students.map(function (st) {
          return '<li><span>' + esc(st.name) + '</span><span class="tp-status tp-st-' + st.status + '">' + STATUS_TEXT[st.status] +
            (st.status === 'done' && st.scaledScore != null ? ' · ' + st.scaledScore : '') + '</span></li>';
        }).join('') + (a.note ? '<li class="tp-muted">Note to students: “' + esc(a.note) + '”</li>' : '') + '</ul>' : '') +
      '</li>';
    }).join('') + '</ul></section>';
  }

  function inDaysYmd(days) {
    var d = new Date(Date.now() + days * 86400000);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function openAssignDialog() {
    closeDrawer();
    var classes = (state.data && state.data.classes) || [];
    var w = document.createElement('div');
    w.id = 'tp-drawer';
    w.className = 'tp-drawer-overlay tp-center';
    w.innerHTML = '<div class="tp-dialog" role="dialog" aria-modal="true" aria-labelledby="tp-assign-h">' +
      '<header><h3 id="tp-assign-h">Assign a practice test</h3><button type="button" class="tp-x" data-tp-close aria-label="Close">&times;</button></header>' +
      (classes.length
        ? '<p class="tp-muted">Students see it with their class activities and take it signed in, so every result lands here.</p>' +
          '<label>Test<select id="tp-a-test">' + ALL_EXAMS.filter(function (e) { return e.testId; }).map(function (e) {
            return '<option value="' + e.testId + '"' + (e.testId === (state.exam || 'act-math') ? ' selected' : '') + '>' + esc(e.label) + '</option>';
          }).join('') + '</select></label>' +
          '<label>Class<select id="tp-a-class">' + classes.map(function (c) {
            return '<option value="' + esc(c._id) + '"' + (String(c._id) === state.classId ? ' selected' : '') + '>' + esc(c.className) + (c.period ? ' · ' + esc(c.period) : '') + ' (' + c.studentCount + ')</option>';
          }).join('') + '</select></label>' +
          '<label>Due date (optional)<input type="date" id="tp-a-due" min="' + inDaysYmd(0) + '" value="' + inDaysYmd(7) + '"></label>' +
          '<label>Note to students (optional)<textarea id="tp-a-note" rows="2" maxlength="500" placeholder="e.g., Take it in one sitting — it\'s timed, just like the real one."></textarea></label>' +
          '<div class="tp-actions"><button type="button" class="tp-btn tp-btn-quiet" data-tp-close>Cancel</button><button type="button" class="tp-btn tp-btn-primary" data-tp-assign-go>Assign</button></div>'
        : '<p>Practice tests are assigned to a class. Create one first — it takes a few seconds.</p><div class="tp-actions"><button type="button" class="tp-btn tp-btn-primary" data-open-create-class data-tp-close>Create a class</button></div>') +
      '</div>';
    document.body.appendChild(w);
    var first = w.querySelector('select, button');
    if (first) first.focus();
  }

  function submitAssign(btn) {
    btn.disabled = true;
    var f = window.csrfFetch || fetch;
    f('/api/teacher/test-prep/assignments', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ testId: document.getElementById('tp-a-test').value, classId: document.getElementById('tp-a-class').value,
        dueDate: document.getElementById('tp-a-due').value || null, note: document.getElementById('tp-a-note').value })
    }).then(function (r) { return r.json().then(function (b) { if (!r.ok) throw new Error(b.message || 'Failed'); return b; }); })
      .then(function (b) { closeDrawer(); toast(b.assignment.label + ' assigned to ' + b.assignment.className); load(); })
      .catch(function (err) { btn.disabled = false; toast(err.message, 'error'); });
  }

  function summaries(d) {
    return '<div class="tp-summaries">' + d.summaries.map(function (s) {
      var tested = s.studentsTested;
      var on = state.exam === s.testId;
      return '<button type="button" class="tp-sum' + (on ? ' is-on' : '') + (tested ? '' : ' is-empty') + '" data-tp-exam="' + esc(s.testId) + '" aria-label="' + esc(s.label) + ': show only this test">' +
        '<span class="tp-sum-label">' + esc(s.label) + '</span>' +
        '<span class="tp-sum-avg">' + (s.classAverage != null ? s.classAverage : '—') + '<span class="tp-sum-unit">class average</span></span>' +
        '<span class="tp-sum-meta">' + tested + ' student' + (tested === 1 ? '' : 's') + ' tested' +
          (s.excludedFlagged ? ' · ' + s.excludedFlagged + ' flagged only' : '') + '</span>' +
        (s.weakestCategory
          ? '<span class="tp-sum-weak">Weakest: <strong>' + esc(s.weakestCategory.label) + '</strong> — ' + s.weakestCategory.pct + '% correct</span>'
          : '<span class="tp-sum-weak tp-muted">' + (tested ? 'Not enough questions yet to name a weak area' : 'No attempts yet') + '</span>') +
      '</button>';
    }).join('') + '</div>';
  }

  function cellValue(s, testId) {
    var e = s.exams[testId];
    return e && e.latest ? (e.latest.scaledScore || 0) : -1;
  }

  function grid(d) {
    var cols = state.exam ? d.exams : d.exams.filter(function (e) { return d.students.some(function (s) { return s.exams[e.testId]; }); });
    // Tested students are the grid; the rest are one line, not 20 rows of dashes.
    var hasCol = function (s) { return cols.some(function (c) { return s.exams[c.testId]; }); };
    var untested = d.students.filter(function (s) { return !hasCol(s); });
    var rows = d.students.filter(hasCol).concat(state.showUntested ? untested : []);
    var k = state.sort.key, dir = state.sort.dir;
    rows.sort(function (a, b) {
      var ta = hasCol(a), tb = hasCol(b);
      if (ta !== tb) return ta ? -1 : 1;
      if (k === 'name') return a.name.localeCompare(b.name) * dir;
      return (cellValue(b, k) - cellValue(a, k)) * dir || a.name.localeCompare(b.name);
    });
    var head = '<th scope="col" aria-sort="' + (k === 'name' ? (dir === 1 ? 'ascending' : 'descending') : 'none') + '"><button type="button" class="tp-th" data-tp-sort="name">Student</button></th>' +
      cols.map(function (c) {
        var on = k === c.testId;
        return '<th scope="col" aria-sort="' + (on ? (dir === 1 ? 'descending' : 'ascending') : 'none') + '"><button type="button" class="tp-th" data-tp-sort="' + esc(c.testId) + '">' + esc(c.label) + '</button></th>';
      }).join('');
    var body = rows.map(function (s) {
      return '<tr><th scope="row" class="tp-name"><span>' + esc(s.name) + '</span>' +
        (s.classes.length ? '<span class="tp-muted">' + esc(s.classes.join(', ')) + '</span>' : (s.gradeLevel ? '<span class="tp-muted">Grade ' + esc(s.gradeLevel) + '</span>' : '')) + '</th>' +
        cols.map(function (c) { return '<td>' + cell(s, c) + '</td>'; }).join('') + '</tr>';
    }).join('');
    var more = untested.length
      ? '<div class="tp-untested"><span>' + untested.length + ' student' + (untested.length === 1 ? ' hasn\'t' : 's haven\'t') + ' taken ' + (state.exam ? 'this' : 'a') + ' practice test yet.</span>' +
        '<button type="button" class="tp-btn tp-btn-quiet" data-tp-untested>' + (state.showUntested ? 'Hide them' : 'Show them') + '</button>' +
        '<button type="button" class="tp-btn tp-btn-quiet" data-tp-copy="' + esc(window.location.origin + '/testprep') + '"><i class="fas fa-link" aria-hidden="true"></i> Copy test link</button></div>'
      : '';
    return '<div class="tp-grid-wrap"><table class="tp-grid"><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table></div>' + more;
  }

  function cell(s, c) {
    var e = s.exams[c.testId];
    if (!e) return '<span class="tp-none" aria-label="No attempts">—</span>';
    var a = e.latest;
    var change = e.change != null && e.change !== 0
      ? '<span class="tp-change ' + (e.change > 0 ? 'up' : 'down') + '">' + (e.change > 0 ? '↑' : '↓') + Math.abs(e.change) + '</span>' : '';
    var flags = a.flags.map(function (f) { return R.flagChip(f, true); }).join('');
    return '<button type="button" class="tp-cell' + (a.countsTowardAverage ? '' : ' is-flagged') + '" data-tp-open="' + esc(s._id) + '|' + esc(c.testId) + '" aria-label="' +
      esc(s.name + ', ' + c.label + ': ' + a.scaledScore + (a.flags.length ? ' (' + a.flags.map(R.flagText).join(', ') + ')' : '') + '. Open details') + '">' +
      '<span class="tp-score">' + (a.scaledScore != null ? a.scaledScore : '—') + '</span>' + change +
      (e.attemptCount > 1 ? '<span class="tp-count">' + e.attemptCount + ' tries</span>' : '') +
      (flags ? '<span class="tp-flags">' + flags + '</span>' : '') + '</button>';
  }

  function emptyState() {
    var link = window.location.origin + '/testprep';
    return '<div class="tp-empty"><i class="fas fa-clipboard-check" aria-hidden="true"></i>' +
      '<h3>No practice tests yet</h3>' +
      '<p>Scores appear here when your students take a PreACT, PSAT, SAT or ACT practice test while logged in. Share the practice-test page with them:</p>' +
      '<div class="tp-copy"><code>' + esc(link) + '</code><button type="button" class="tp-btn tp-btn-primary" data-tp-copy="' + esc(link) + '"><i class="fas fa-link" aria-hidden="true"></i> Copy link</button></div></div>';
  }

  // ---------- drawer ----------
  function openDrawer(studentId, testId) {
    var s = state.data.students.find(function (x) { return String(x._id) === studentId; });
    var e = s && s.exams[testId];
    if (!e) return;
    var label = (state.data.exams.find(function (x) { return x.testId === testId; }) || {}).label || testId;
    var a = e.latest;
    closeDrawer();
    var w = document.createElement('div');
    w.id = 'tp-drawer';
    w.className = 'tp-drawer-overlay';
    w.innerHTML = '<aside class="tp-drawer" role="dialog" aria-modal="true" aria-labelledby="tp-drawer-h">' +
      '<header><div><h3 id="tp-drawer-h">' + esc(s.name) + '</h3><p class="tp-muted">' + esc(label) + ' practice test · ' + e.attemptCount + ' attempt' + (e.attemptCount === 1 ? '' : 's') + '</p></div>' +
      '<button type="button" class="tp-x" data-tp-close aria-label="Close">&times;</button></header>' +
      R.attemptBlock(a) +
      (e.attempts.length > 1 ? R.history(e) : '') +
      '<div class="tp-actions">' +
        '<button type="button" class="tp-btn tp-btn-primary" data-tp-print="' + esc(studentId) + '|' + esc(testId) + '"><i class="fas fa-print" aria-hidden="true"></i> One-page report</button>' +
        '<button type="button" class="tp-btn tp-btn-quiet" data-tp-message="' + esc(studentId) + '" data-name="' + esc(s.name) + '"><i class="fas fa-paper-plane" aria-hidden="true"></i> Message</button>' +
        '<button type="button" class="tp-btn tp-btn-quiet" data-tp-practice><i class="fas fa-dumbbell" aria-hidden="true"></i> Practice these skills</button>' +
      '</div></aside>';
    document.body.appendChild(w);
    w.querySelector('.tp-x').focus();
  }
  function closeDrawer() { var d = document.getElementById('tp-drawer'); if (d) d.remove(); }

  // ---------- printable one-page report ----------
  function printReport(studentId, testId) {
    var s = state.data.students.find(function (x) { return String(x._id) === studentId; });
    var e = s && s.exams[testId];
    if (!e) return;
    var label = (state.data.exams.find(function (x) { return x.testId === testId; }) || {}).label || testId;
    if (!R.printReport(s.name, label, e)) toast('Allow pop-ups to print the report', 'error');
  }

  // ---------- events ----------
  document.addEventListener('click', function (e) {
    var t;
    if ((t = e.target.closest('[data-tp-exam]'))) { state.exam = t.getAttribute('data-tp-exam'); return load(); }
    if ((t = e.target.closest('[data-tp-sort]'))) {
      var k = t.getAttribute('data-tp-sort');
      state.sort = { key: k, dir: state.sort.key === k ? -state.sort.dir : 1 };
      return render();
    }
    if (e.target.closest('[data-tp-assign]')) return openAssignDialog();
    if ((t = e.target.closest('[data-tp-assign-go]'))) return submitAssign(t);
    if ((t = e.target.closest('[data-tp-asg]'))) {
      var id = t.getAttribute('data-tp-asg');
      state.openAssignment = state.openAssignment === id ? null : id;
      return render();
    }
    if ((t = e.target.closest('[data-tp-unassign]'))) {
      var aid = t.getAttribute('data-tp-unassign');
      var go = function () {
        (window.csrfFetch || fetch)('/api/teacher/test-prep/assignments/' + encodeURIComponent(aid), { method: 'DELETE', credentials: 'same-origin' })
          .then(function (r) { if (!r.ok) throw new Error('Failed'); toast('Assignment removed — attempts are kept'); load(); })
          .catch(function () { toast('Could not remove it', 'error'); });
      };
      if (typeof window.showConfirmDialog === 'function') {
        window.showConfirmDialog({ title: 'Remove this assignment?', message: 'Students stop seeing it. Any attempts they made stay in Test Prep.', confirmText: 'Remove', type: 'warning' })
          .then(function (ok) { if (ok) go(); });
      } else go();
      return;
    }
    if (e.target.closest('[data-tp-untested]')) { state.showUntested = !state.showUntested; return render(); }
    if ((t = e.target.closest('[data-tp-open]'))) { var p = t.getAttribute('data-tp-open').split('|'); return openDrawer(p[0], p[1]); }
    if (e.target.closest('[data-tp-close]') || e.target.id === 'tp-drawer') return closeDrawer();
    if ((t = e.target.closest('[data-tp-print]'))) { var q = t.getAttribute('data-tp-print').split('|'); return printReport(q[0], q[1]); }
    if ((t = e.target.closest('[data-tp-message]'))) {
      closeDrawer();
      return D().draftMessage && D().draftMessage(t.getAttribute('data-tp-message'), t.getAttribute('data-name'), 'encourage');
    }
    if (e.target.closest('[data-tp-practice]')) {
      closeDrawer();
      var packs = document.getElementById('qa-practice-packs');
      if (packs) packs.click();
      return;
    }
    if ((t = e.target.closest('[data-tp-copy]'))) {
      var link = t.getAttribute('data-tp-copy');
      (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject())
        .then(function () { toast('Link copied'); }).catch(function () { toast(link, 'info'); });
    }
  });
  document.addEventListener('change', function (e) {
    if (e.target.id === 'tp-class') { state.classId = e.target.value; load(); }
    if (e.target.id === 'tp-from') { state.from = e.target.value; load(); }
    if (e.target.id === 'tp-to') { state.to = e.target.value; load(); }
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeDrawer(); });

  function init() {
    var btn = document.querySelector('.tab-btn[data-tab="testprep"]');
    if (!btn) return;
    btn.addEventListener('click', function () { load(); });
    document.addEventListener('mm:class-created', function () { if (state.data) load(); });
  }
  window.TeacherTestPrep = { reload: load };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

;
/* --- /js/class-editor.js --- */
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

;
/* --- /js/teacher-dashboard.js?v=2.3 --- */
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
;
/* --- /js/teacher-transcripts.js --- */
/**
 * teacher-transcripts.js
 *
 * Opens a read-only, Messages-app-style transcript viewer for a single
 * conversation. Teachers can audit tutor turns turn-by-turn. Each tutor turn
 * can render an adjacent "reasoning trace" column once the permission
 * architecture populates conversation.reasoningTrace[]. Until then, the column
 * renders a placeholder.
 *
 * Entry point: window.TranscriptViewer.open(studentId, conversationId, opts)
 *
 * Wire-up: the module auto-delegates clicks from any element with
 * data-conversation-id + data-student-id to open the modal.
 */
(function () {
  'use strict';

  const STATE = {
    modal: null,
    lastTrigger: null,
    showReasoning: false,
    escHandler: null,
    // Flagging context. currentConversationId / currentStudentId are set per
    // open() so the delegated flag handler has what it needs. flaggedTurns
    // tracks turns the reviewer has already flagged in this session so the
    // button reflects state after a successful POST.
    currentConversationId: null,
    currentStudentId: null,
    flaggedTurns: new Set(),
  };

  function h(tag, attrs, children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'className') el.className = v;
        else if (k === 'dataset' && typeof v === 'object') Object.assign(el.dataset, v);
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k === 'html') el.innerHTML = v;
        else el.setAttribute(k, v);
      }
    }
    if (children != null) {
      (Array.isArray(children) ? children : [children]).forEach(c => {
        if (c == null) return;
        el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
      });
    }
    return el;
  }

  function ensureModal() {
    if (STATE.modal) return STATE.modal;

    const modal = h('div', {
      id: 'transcript-viewer-modal',
      className: 'modal-overlay transcript-viewer-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'transcript-viewer-title',
    });

    const content = h('div', { className: 'modal-content' }, [
      h('span', {
        id: 'transcript-close-btn',
        className: 'modal-close-button',
        role: 'button',
        'aria-label': 'Close transcript viewer',
        tabindex: '0',
      }, '×'),
      h('div', { className: 'transcript-viewer-header' }, [
        h('h2', { id: 'transcript-viewer-title' }, [
          h('i', { className: 'fas fa-comments' }),
          h('span', { id: 'transcript-viewer-title-text' }, 'Transcript'),
        ]),
        h('div', { className: 'transcript-viewer-meta', id: 'transcript-viewer-meta' }),
      ]),
      h('div', { className: 'transcript-viewer-toolbar' }, [
        h('label', { className: 'transcript-toggle' }, [
          h('input', {
            type: 'checkbox',
            id: 'transcript-reasoning-toggle',
            'aria-label': 'Show reasoning trace',
          }),
          h('span', null, 'Show reasoning trace'),
        ]),
        h('span', { id: 'transcript-count' }, ''),
      ]),
      h('div', { className: 'transcript-viewer-body', id: 'transcript-viewer-body' }, [
        h('div', { className: 'transcript-loading' }, [
          h('i', { className: 'fas fa-spinner fa-spin' }),
          h('span', null, 'Loading transcript…'),
        ]),
      ]),
    ]);

    modal.appendChild(content);
    document.body.appendChild(modal);

    // Close interactions
    const close = () => closeModal();
    content.querySelector('#transcript-close-btn').addEventListener('click', close);
    content.querySelector('#transcript-close-btn').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); close(); }
    });
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });

    // Reasoning toggle
    content.querySelector('#transcript-reasoning-toggle').addEventListener('change', (e) => {
      STATE.showReasoning = e.target.checked;
      renderBodyFromCache();
    });

    // Flag clicks (delegated inside the modal body)
    content.querySelector('#transcript-viewer-body').addEventListener('click', (e) => {
      const btn = e.target.closest('.transcript-flag-btn');
      if (!btn || btn.disabled) return;
      e.preventDefault();
      handleFlagClick(btn);
    });

    STATE.modal = modal;
    return modal;
  }

  async function handleFlagClick(btn) {
    const turnIndex = Number(btn.dataset.turnIndex);
    if (!Number.isFinite(turnIndex) || turnIndex < 0) return;
    if (!STATE.currentConversationId) return;

    const reason = window.prompt(
      "Flag this tutor turn. What looks off? (This gets routed to admin review.)",
      ''
    );
    // prompt() returns null if the reviewer cancelled. Empty string is fine —
    // a no-reason flag is still signal.
    if (reason === null) return;

    btn.disabled = true;
    btn.classList.add('is-submitting');
    const label = btn.querySelector('.transcript-flag-label');
    if (label) label.textContent = 'Flagging…';

    try {
      const res = await fetch('/api/transcript-flags', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: STATE.currentConversationId,
          turnIndex,
          reason: (reason || '').trim(),
        }),
      });
      if (!res.ok) {
        let body = null;
        try { body = await res.json(); } catch { /* ignore */ }
        throw new Error(body?.message || `Flag failed (${res.status})`);
      }
      STATE.flaggedTurns.add(turnIndex);
      btn.classList.remove('is-submitting');
      btn.classList.add('is-flagged');
      btn.title = 'You already flagged this turn';
      btn.setAttribute('aria-label', 'Turn flagged');
      const icon = btn.querySelector('i');
      if (icon) icon.className = 'fas fa-flag-checkered';
      if (label) label.textContent = 'Flagged';
    } catch (err) {
      console.error('[TranscriptViewer] flag failed', err);
      btn.disabled = false;
      btn.classList.remove('is-submitting');
      if (label) label.textContent = 'Flag';
      window.alert(err.message || 'Could not flag this turn.');
    }
  }

  function closeModal() {
    if (!STATE.modal) return;
    STATE.modal.classList.remove('is-visible');
    if (STATE.escHandler) {
      document.removeEventListener('keydown', STATE.escHandler);
      STATE.escHandler = null;
    }
    if (STATE.lastTrigger && typeof STATE.lastTrigger.focus === 'function') {
      STATE.lastTrigger.focus();
    }
  }

  function openModal(triggerEl) {
    const modal = ensureModal();
    STATE.lastTrigger = triggerEl || null;
    modal.classList.add('is-visible');
    STATE.escHandler = (e) => { if (e.key === 'Escape') closeModal(); };
    document.addEventListener('keydown', STATE.escHandler);
    // Focus the close button so Esc/Enter works immediately for keyboard users.
    const closeBtn = modal.querySelector('#transcript-close-btn');
    if (closeBtn) closeBtn.focus();
  }

  function setBody(nodeOrHtml) {
    const body = STATE.modal.querySelector('#transcript-viewer-body');
    body.innerHTML = '';
    if (typeof nodeOrHtml === 'string') body.innerHTML = nodeOrHtml;
    else if (nodeOrHtml instanceof Node) body.appendChild(nodeOrHtml);
  }

  let CACHED_PAYLOAD = null;

  function renderBodyFromCache() {
    if (!CACHED_PAYLOAD) return;
    renderPayload(CACHED_PAYLOAD);
  }

  function formatTimestamp(ts) {
    if (!ts) return '';
    try {
      const d = new Date(ts);
      return d.toLocaleString(undefined, {
        month: 'short', day: 'numeric',
        hour: 'numeric', minute: '2-digit',
      });
    } catch { return ''; }
  }

  function formatDateOnly(ts) {
    if (!ts) return '';
    try { return new Date(ts).toLocaleDateString(); } catch { return ''; }
  }

  function renderHeader(student, conversation) {
    const titleText = STATE.modal.querySelector('#transcript-viewer-title-text');
    const meta = STATE.modal.querySelector('#transcript-viewer-meta');
    const count = STATE.modal.querySelector('#transcript-count');

    const name = student
      ? [student.firstName, student.lastName].filter(Boolean).join(' ') || student.username || 'Student'
      : 'Student';
    const convoName = conversation.customName || conversation.conversationName || conversation.topic || 'Math session';
    titleText.textContent = `${name} — ${convoName}`;

    meta.innerHTML = '';
    const date = conversation.startDate ? formatDateOnly(conversation.startDate) : '';
    if (date) {
      meta.appendChild(h('span', null, [h('i', { className: 'fas fa-calendar' }), ` ${date}`]));
    }
    if (conversation.activeMinutes != null) {
      meta.appendChild(h('span', null, [h('i', { className: 'fas fa-clock' }), ` ${conversation.activeMinutes} min`]));
    }
    if (conversation.topic) {
      meta.appendChild(h('span', null, [
        h('i', { className: 'fas fa-tag' }),
        ` ${conversation.topicEmoji || ''} ${conversation.topic}`.trim(),
      ]));
    }
    if (conversation.conversationType) {
      meta.appendChild(h('span', null, [h('i', { className: 'fas fa-layer-group' }), ` ${conversation.conversationType}`]));
    }

    const msgs = Array.isArray(conversation.messages) ? conversation.messages : [];
    count.textContent = msgs.length
      ? `${msgs.length} turn${msgs.length === 1 ? '' : 's'}`
      : '';
  }

  function problemResultChip(result) {
    if (!result) return null;
    const label = result === 'correct' ? 'Correct'
      : result === 'incorrect' ? 'Incorrect'
      : result === 'skipped' ? 'Skipped' : result;
    const icon = result === 'correct' ? 'fa-check'
      : result === 'incorrect' ? 'fa-xmark' : 'fa-forward';
    return h('span', { className: `transcript-chip ${result}` }, [
      h('i', { className: `fas ${icon}` }),
      ` ${label}`,
    ]);
  }

  function reactionChip(reaction) {
    if (!reaction) return null;
    return h('span', { className: 'transcript-chip reaction', title: 'Student reaction' }, reaction);
  }

  function renderBubble(msg, idx) {
    // Role → bubble class. The schema allows 'user' | 'assistant' | 'system'.
    // We surface 'system' in a muted style; it's rare but can occur in older
    // conversations (e.g. proactive nudges stored as system messages).
    const role = msg.role === 'user' ? 'student'
      : msg.role === 'assistant' ? 'tutor'
      : 'system';
    const bubble = h('div', { className: `transcript-bubble ${role}` });
    bubble.appendChild(document.createTextNode(msg.content || ''));

    const metaRow = h('div', { className: 'transcript-bubble-meta' });
    const chips = [];
    if (role === 'tutor' && msg.problemResult) chips.push(problemResultChip(msg.problemResult));
    if (msg.reaction) chips.push(reactionChip(msg.reaction));
    chips.filter(Boolean).forEach(c => metaRow.appendChild(c));
    if (msg.timestamp) {
      metaRow.appendChild(h('span', { title: new Date(msg.timestamp).toISOString() }, formatTimestamp(msg.timestamp)));
    }
    // Flag affordance — tutor turns only. The backend enforces that too, but
    // hiding the button on student turns matches the product intent: the
    // reviewer is auditing what the tutor said, not the student.
    if (role === 'tutor') {
      const already = STATE.flaggedTurns.has(idx);
      const flagBtn = h('button', {
        type: 'button',
        className: `transcript-flag-btn${already ? ' is-flagged' : ''}`,
        'data-turn-index': String(idx),
        'aria-label': already ? 'Turn flagged' : 'Flag this moment',
        title: already ? 'You already flagged this turn' : 'Flag this moment',
        disabled: already,
      }, [
        h('i', { className: `fas ${already ? 'fa-flag-checkered' : 'fa-flag'}` }),
        h('span', { className: 'transcript-flag-label' }, already ? 'Flagged' : 'Flag'),
      ]);
      metaRow.appendChild(flagBtn);
    }
    if (metaRow.childNodes.length > 0) bubble.appendChild(metaRow);
    return bubble;
  }

  function renderReasoningCell(msg, trace) {
    // Reasoning is a tutor-turn concept; no reasoning for student turns.
    if (msg.role !== 'assistant') return h('div');

    const cell = h('div', { className: 'transcript-reasoning' }, [
      h('div', { className: 'transcript-reasoning-header' }, [
        h('i', { className: 'fas fa-diagram-project' }),
        h('span', null, 'Pipeline rationale'),
      ]),
    ]);

    if (!trace || (!trace.rationale && !trace.state && !trace.action)) {
      cell.appendChild(h('div', { className: 'transcript-reasoning-placeholder' },
        'Reasoning data coming soon — this column will show the pipeline state, chosen action, and rationale once the permission architecture ships.'));
      return cell;
    }

    const rows = [
      ['State', trace.state],
      ['Action', trace.action],
      ['Pattern', trace.utterance_pattern || trace.pattern],
      ['Goal', trace.goal_link || trace.goalLink],
      ['Rationale', trace.rationale],
    ];
    rows.forEach(([label, value]) => {
      if (!value) return;
      cell.appendChild(h('div', { className: 'transcript-reasoning-row' }, [
        h('strong', null, `${label}:`),
        h('span', null, String(value)),
      ]));
    });

    return cell;
  }

  function indexReasoningByTurn(traceArray) {
    const map = new Map();
    if (!Array.isArray(traceArray)) return map;
    traceArray.forEach((t) => {
      if (typeof t?.turn === 'number') map.set(t.turn, t);
    });
    return map;
  }

  function renderPayload(payload) {
    const { student, conversation } = payload;
    renderHeader(student, conversation);

    const messages = Array.isArray(conversation.messages) ? conversation.messages : [];
    if (messages.length === 0) {
      setBody(h('div', { className: 'transcript-empty' }, 'This conversation has no messages.'));
      return;
    }

    const reasoningByTurn = indexReasoningByTurn(conversation.reasoningTrace);
    const container = h('div', { className: 'transcript-timeline' });

    // assistantTurnCounter: reasoningTrace is written once per tutor turn
    // (per spec §6), not per message, so trace[n] maps to the n-th assistant
    // message. We also tolerate trace entries keyed by absolute message index
    // via indexReasoningByTurn (whichever the pipeline ends up using).
    let assistantTurnCounter = -1;

    messages.forEach((msg, idx) => {
      if (msg.role === 'assistant') assistantTurnCounter += 1;

      const showReasoningForTurn = STATE.showReasoning && msg.role === 'assistant';
      const turnRow = h('div', {
        className: `transcript-turn${showReasoningForTurn ? ' with-reasoning' : ''}`,
        role: 'listitem',
        'data-turn-index': String(idx),
      });
      turnRow.appendChild(renderBubble(msg, idx));
      if (showReasoningForTurn) {
        const trace = reasoningByTurn.get(idx) || reasoningByTurn.get(assistantTurnCounter);
        turnRow.appendChild(renderReasoningCell(msg, trace));
      }
      container.appendChild(turnRow);
    });

    setBody(container);

    // If the caller asked us to focus a specific turn (e.g. admin opened this
    // transcript from a flag), scroll it into view and briefly highlight so
    // the reviewer's eye lands on the right place.
    if (STATE.pendingScrollTurnIndex != null) {
      const idx = STATE.pendingScrollTurnIndex;
      STATE.pendingScrollTurnIndex = null;
      // Defer to the next frame so the body has laid out before we scroll.
      requestAnimationFrame(() => {
        const target = container.querySelector(`.transcript-turn[data-turn-index="${idx}"]`);
        if (!target) return;
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.add('transcript-turn-highlight');
        setTimeout(() => target.classList.remove('transcript-turn-highlight'), 2200);
      });
    }
  }

  async function fetchTranscript(studentId, conversationId, { role } = {}) {
    // Admin users share the same viewer but hit the admin endpoint so that
    // access is logged under administrative_oversight rather than
    // teaching_instruction. role is detected from window.currentUser.role in
    // the auto-wiring path below.
    const base = role === 'admin' ? '/api/admin' : '/api/teacher';
    const url = `${base}/students/${encodeURIComponent(studentId)}/conversations/${encodeURIComponent(conversationId)}`;
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) {
      let body = null;
      try { body = await res.json(); } catch { /* ignore */ }
      const err = new Error(body?.message || `Request failed (${res.status})`);
      err.status = res.status;
      err.body = body;
      throw err;
    }
    return res.json();
  }

  async function open(studentId, conversationId, opts = {}) {
    if (!studentId || !conversationId) {
      console.warn('[TranscriptViewer] open() requires studentId and conversationId');
      return;
    }

    openModal(opts.triggerEl || null);
    setBody(h('div', { className: 'transcript-loading' }, [
      h('i', { className: 'fas fa-spinner fa-spin' }),
      h('span', null, 'Loading transcript…'),
    ]));

    // Reset per-open state
    STATE.showReasoning = false;
    STATE.currentConversationId = conversationId;
    STATE.currentStudentId = studentId;
    STATE.flaggedTurns = new Set();
    STATE.pendingScrollTurnIndex =
      typeof opts.scrollToTurnIndex === 'number' && opts.scrollToTurnIndex >= 0
        ? opts.scrollToTurnIndex
        : null;
    const toggle = STATE.modal.querySelector('#transcript-reasoning-toggle');
    if (toggle) toggle.checked = false;

    try {
      const payload = await fetchTranscript(studentId, conversationId, { role: opts.role });
      CACHED_PAYLOAD = payload;
      renderPayload(payload);
    } catch (err) {
      console.error('[TranscriptViewer] fetch failed', err);
      const msg = err.status === 403
        ? (err.body?.message || 'You are not authorized to view this transcript.')
        : err.status === 404
        ? 'Conversation not found.'
        : 'We couldn\'t load this transcript. Please try again.';
      setBody(h('div', { className: 'transcript-error' }, msg));
    }
  }

  // Auto-delegate clicks from conversation cards. Any element with both
  // data-student-id and data-conversation-id opens the viewer. This keeps the
  // wire-up out of teacher-dashboard.js so the two files stay decoupled.
  document.addEventListener('click', (e) => {
    const trigger = e.target.closest('[data-conversation-id][data-student-id]');
    if (!trigger) return;
    e.preventDefault();
    const role = (window.currentUser && window.currentUser.role === 'admin') ? 'admin' : 'teacher';
    open(trigger.dataset.studentId, trigger.dataset.conversationId, { role, triggerEl: trigger });
  });

  // Keyboard: allow Enter/Space on focusable conversation cards.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const trigger = e.target.closest && e.target.closest('[data-conversation-id][data-student-id]');
    if (!trigger) return;
    // Don't hijack keystrokes inside actual inputs.
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
    e.preventDefault();
    trigger.click();
  });

  window.TranscriptViewer = { open, close: closeModal };
})();

;
/* --- /js/teacher-curriculum.js --- */
// teacher-curriculum.js
// Curriculum management for teacher dashboard

document.addEventListener('DOMContentLoaded', () => {
    // Elements
    const curriculumTab = document.querySelector('[data-tab="curriculum"]');
    const curriculumContent = document.getElementById('curriculum-content');
    const syncCommonBtn = document.getElementById('sync-common-curriculum-btn');
    const uploadCurriculumBtn = document.getElementById('upload-curriculum-btn');

    // Sync Common Curriculum Modal
    const syncModal = document.getElementById('sync-curriculum-modal');
    const syncModalCloseBtn = document.getElementById('syncCurriculumModalCloseBtn');
    const syncForm = document.getElementById('sync-curriculum-form');
    const cancelSyncBtn = document.getElementById('cancel-sync-btn');

    // Upload CSV Modal
    const uploadModal = document.getElementById('upload-curriculum-modal');
    const uploadModalCloseBtn = document.getElementById('uploadCurriculumModalCloseBtn');
    const uploadForm = document.getElementById('upload-curriculum-form');
    const cancelUploadBtn = document.getElementById('cancel-upload-btn');

    // Load curriculum when tab is clicked
    if (curriculumTab) {
        curriculumTab.addEventListener('click', () => {
            loadCurriculum();
        });
    }

    // Schedule tab: THIS teacher's synced Common Curriculum page. It used to
    // be one school's hard-coded 2025-26 URL for every teacher on the platform.
    const scheduleTab = document.querySelector('[data-tab="schedule"]');
    if (scheduleTab) {
        scheduleTab.addEventListener('click', async () => {
            const wrap = document.getElementById('schedule-frame-wrap');
            const frame = document.getElementById('schedule-iframe');
            const empty = document.getElementById('schedule-empty');
            const title = document.getElementById('schedule-title');
            try {
                const res = await fetch('/api/curriculum/teacher/curriculum', { credentials: 'same-origin' });
                const data = res.ok ? await res.json() : {};
                const url = data.curriculum && data.curriculum.scheduleUrl;
                const safe = url && /^https:\/\/www\.commoncurriculum\.com\//.test(url);
                if (safe) {
                    if (frame.getAttribute('src') !== url) frame.setAttribute('src', url);
                    if (title) title.textContent = data.curriculum.name ? `${data.curriculum.name} schedule` : 'Schedule';
                }
                wrap.hidden = !safe;
                empty.hidden = !!safe;
            } catch (err) {
                wrap.hidden = true;
                empty.hidden = false;
            }
        });
    }
    const scheduleConnectBtn = document.getElementById('schedule-connect-btn');
    if (scheduleConnectBtn && curriculumTab) {
        scheduleConnectBtn.addEventListener('click', () => curriculumTab.click());
    }

    // Open sync modal
    if (syncCommonBtn) {
        syncCommonBtn.addEventListener('click', () => {
            if (!syncModal) {
                console.error('Sync modal not found');
                alert('Error: Modal not loaded. Please refresh the page.');
                return;
            }
            syncModal.classList.add('is-visible');
            // Pre-fill with current year
            const currentYear = new Date().getFullYear();
            const nextYear = currentYear + 1;
            const schoolYearInput = document.getElementById('cc-school-year');
            if (schoolYearInput) {
                schoolYearInput.value = `${currentYear}-${nextYear}`;
            }
        });
    }

    // Close sync modal
    function closeSyncModal() {
        if (syncModal) syncModal.classList.remove('is-visible');
        if (syncForm) syncForm.reset();
    }

    if (syncModalCloseBtn) syncModalCloseBtn.addEventListener('click', closeSyncModal);
    if (cancelSyncBtn) cancelSyncBtn.addEventListener('click', closeSyncModal);

    // Open upload modal
    if (uploadCurriculumBtn) {
        uploadCurriculumBtn.addEventListener('click', () => {
            if (!uploadModal) {
                console.error('Upload modal not found');
                alert('Error: Modal not loaded. Please refresh the page.');
                return;
            }
            uploadModal.classList.add('is-visible');
            // Pre-fill with current year
            const currentYear = new Date().getFullYear();
            const nextYear = currentYear + 1;
            const schoolYearInput = document.getElementById('csv-school-year');
            if (schoolYearInput) {
                schoolYearInput.value = `${currentYear}-${nextYear}`;
            }
        });
    }

    // Close upload modal
    function closeUploadModal() {
        if (uploadModal) uploadModal.classList.remove('is-visible');
        if (uploadForm) uploadForm.reset();
    }

    if (uploadModalCloseBtn) uploadModalCloseBtn.addEventListener('click', closeUploadModal);
    if (cancelUploadBtn) cancelUploadBtn.addEventListener('click', closeUploadModal);

    // Submit sync form
    if (syncForm) {
        syncForm.addEventListener('submit', async (e) => {
            e.preventDefault();

            const submitBtn = syncForm.querySelector('button[type="submit"]');
            const originalText = submitBtn.innerHTML;
            submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Importing...';
            submitBtn.disabled = true;

            try {
                const res = await csrfFetch('/api/curriculum/teacher/curriculum/sync-common', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify({
                        url: document.getElementById('cc-url').value,
                        name: document.getElementById('cc-name').value,
                        courseLevel: document.getElementById('cc-course-level').value,
                        gradeLevel: document.getElementById('cc-grade-level').value,
                        schoolYear: document.getElementById('cc-school-year').value
                    })
                });

                const data = await res.json();

                if (data.success) {
                    alert(`Success! Imported ${data.lessonsCount} lessons with ${data.resourcesCount} resources.`);
                    closeSyncModal();
                    loadCurriculum();
                } else {
                    alert('Error: ' + (data.message || 'Failed to sync curriculum'));
                }
            } catch (error) {
                console.error('Error syncing curriculum:', error);
                alert('Failed to sync curriculum. Please try again.');
            } finally {
                submitBtn.innerHTML = originalText;
                submitBtn.disabled = false;
            }
        });
    }

    // Submit upload form
    if (uploadForm) {
        uploadForm.addEventListener('submit', async (e) => {
            e.preventDefault();

            const submitBtn = uploadForm.querySelector('button[type="submit"]');
            const originalText = submitBtn.innerHTML;
            submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Uploading...';
            submitBtn.disabled = true;

            try {
                const formData = new FormData();
                formData.append('file', document.getElementById('csv-file').files[0]);
                formData.append('name', document.getElementById('csv-name').value);
                formData.append('courseLevel', document.getElementById('csv-course-level').value);
                formData.append('gradeLevel', document.getElementById('csv-grade-level').value);
                formData.append('schoolYear', document.getElementById('csv-school-year').value);

                const res = await csrfFetch('/api/curriculum/teacher/curriculum/parse', {
                    method: 'POST',
                    credentials: 'include',
                    body: formData
                });

                const data = await res.json();

                if (data.success) {
                    alert(`Success! Imported ${data.lessonsCount} lessons from CSV.`);
                    closeUploadModal();
                    loadCurriculum();
                } else {
                    alert('Error: ' + (data.message || 'Failed to upload curriculum'));
                }
            } catch (error) {
                console.error('Error uploading curriculum:', error);
                alert('Failed to upload curriculum. Please try again.');
            } finally {
                submitBtn.innerHTML = originalText;
                submitBtn.disabled = false;
            }
        });
    }

    // Load curriculum
    async function loadCurriculum() {
        if (!curriculumContent) return;

        curriculumContent.innerHTML = '<div style="padding: 20px; text-align: center;">Loading curriculum...</div>';

        try {
            const res = await fetch('/api/curriculum/teacher/curriculum', { credentials: 'include' });
            if (!res.ok) throw new Error('Failed to load curriculum');
            const data = await res.json();

            if (!data.hasCurriculum) {
                curriculumContent.innerHTML = `
                    <div style="padding: 40px; text-align: center; color: #666;">
                        <i class="fas fa-book" style="font-size: 48px; color: #ddd; margin-bottom: 15px;"></i>
                        <p>No curriculum schedule imported yet.</p>
                        <p style="font-size: 0.9em; margin-top: 10px;">
                            Import your schedule from Common Curriculum or upload a CSV file to get started.
                        </p>
                    </div>
                `;
                return;
            }

            const curriculum = data.curriculum;
            const currentLesson = curriculum.currentLesson;

            // Display curriculum with resources
            let html = `
                <div style="padding: 20px;">
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 20px;">
                        <div>
                            <h3 style="margin: 0;">${curriculum.name}</h3>
                            <p style="margin: 5px 0; color: #666;">
                                ${curriculum.courseLevel || ''} ${curriculum.gradeLevel ? '| ' + curriculum.gradeLevel : ''} ${curriculum.schoolYear ? '| ' + curriculum.schoolYear : ''}
                            </p>
                            <p style="margin: 5px 0; font-size: 0.9em; color: #888;">
                                ${curriculum.lessonsCount} lessons |
                                Auto-sync with AI: ${curriculum.autoSyncWithAI ? '<span style="color: #12B3B3;">✓ Enabled</span>' : '<span style="color: #999;">○ Disabled</span>'}
                            </p>
                        </div>
                        <div>
                            <button id="edit-ai-preferences-btn" class="btn btn-secondary" style="margin-right: 10px;">
                                <i class="fas fa-robot"></i> AI Preferences
                            </button>
                            <button id="delete-curriculum-btn" class="btn btn-tertiary" style="background: #ff4e4e; color: white;">
                                <i class="fas fa-trash"></i> Delete
                            </button>
                        </div>
                    </div>

                    ${currentLesson ? `
                        <div style="background: #e8f9f8; border-left: 4px solid #12B3B3; padding: 15px; margin-bottom: 20px; border-radius: 4px;">
                            <h4 style="margin: 0 0 10px 0; color: #12B3B3;">
                                <i class="fas fa-calendar-check"></i> Current Week (Week ${currentLesson.weekNumber})
                            </h4>
                            <p style="margin: 5px 0;"><strong>Topic:</strong> ${currentLesson.topic}</p>
                            ${currentLesson.standards && currentLesson.standards.length > 0 ?
                                `<p style="margin: 5px 0;"><strong>Standards:</strong> ${currentLesson.standards.join(', ')}</p>` : ''}
                            ${currentLesson.objectives && currentLesson.objectives.length > 0 ?
                                `<p style="margin: 5px 0;"><strong>Objectives:</strong> ${currentLesson.objectives.join('; ')}</p>` : ''}
                            ${currentLesson.resources && currentLesson.resources.length > 0 ?
                                `<div style="margin-top: 10px;">
                                    <strong>Resources:</strong>
                                    <div style="margin-top: 5px;">
                                        ${currentLesson.resources.map(resource => {
                                            const fileName = resource.split('/').pop();
                                            const fileType = getFileType(resource);
                                            return `<a href="${resource}" target="_blank" style="display: block; padding: 5px 0; color: #12B3B3;">
                                                <i class="${fileType.icon}"></i> ${fileName}
                                            </a>`;
                                        }).join('')}
                                    </div>
                                </div>` : ''}
                        </div>
                    ` : ''}

                    <h4 style="margin: 20px 0 10px 0;">All Lessons</h4>
                    <table class="data-table">
                        <thead>
                            <tr>
                                <th>Week</th>
                                <th>Topic</th>
                                <th>Dates</th>
                                <th>Standards</th>
                                <th>Resources</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${curriculum.lessons.map(lesson => `
                                <tr ${lesson._id === currentLesson?._id ? 'style="background: #f0fffe;"' : ''}>
                                    <td><strong>${lesson.weekNumber}</strong></td>
                                    <td>${lesson.topic}</td>
                                    <td style="font-size: 0.85em;">
                                        ${lesson.startDate && lesson.endDate ?
                                            `${new Date(lesson.startDate).toLocaleDateString()} - ${new Date(lesson.endDate).toLocaleDateString()}` :
                                            'No dates'}
                                    </td>
                                    <td style="font-size: 0.85em;">${lesson.standards && lesson.standards.length > 0 ? lesson.standards.join(', ') : '—'}</td>
                                    <td>
                                        <div style="display: flex; gap: 5px; align-items: center;">
                                            ${lesson.resources && lesson.resources.length > 0 ?
                                                `<button class="btn btn-sm btn-secondary view-resources-btn" data-lesson-id="${lesson._id}">
                                                    <i class="fas fa-link"></i> ${lesson.resources.length}
                                                </button>` :
                                                '<span style="color: #999; font-size: 0.85em;">None</span>'}
                                            <button class="btn btn-sm btn-primary add-resource-btn" data-lesson-id="${lesson._id}" data-lesson-topic="${lesson.topic}" title="Add Resource">
                                                <i class="fas fa-plus"></i>
                                            </button>
                                        </div>
                                    </td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                </div>
            `;

            curriculumContent.innerHTML = html;

            // Add AI preferences handler
            document.getElementById('edit-ai-preferences-btn')?.addEventListener('click', () => {
                showAIPreferencesModal(curriculum);
            });

            // Add delete handler
            document.getElementById('delete-curriculum-btn')?.addEventListener('click', async () => {
                if (!confirm('Are you sure you want to delete this curriculum? This cannot be undone.')) return;

                try {
                    const res = await csrfFetch(`/api/curriculum/teacher/curriculum/${curriculum._id}`, {
                        method: 'DELETE',
                        credentials: 'include'
                    });

                    const data = await res.json();
                    if (data.success) {
                        alert('Curriculum deleted successfully');
                        loadCurriculum();
                    } else {
                        alert('Error: ' + (data.message || 'Failed to delete curriculum'));
                    }
                } catch (error) {
                    console.error('Error deleting curriculum:', error);
                    alert('Failed to delete curriculum');
                }
            });

            // Add view resources handlers
            document.querySelectorAll('.view-resources-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    const lessonId = btn.dataset.lessonId;
                    const lesson = curriculum.lessons.find(l => l._id === lessonId);
                    if (lesson) {
                        showResourcesModal(lesson, curriculum._id);
                    }
                });
            });

            // Add resource handlers
            document.querySelectorAll('.add-resource-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    const lessonId = btn.dataset.lessonId;
                    const lessonTopic = btn.dataset.lessonTopic;
                    showAddResourceModal(curriculum._id, lessonId, lessonTopic);
                });
            });

        } catch (error) {
            console.error('Error loading curriculum:', error);
            curriculumContent.innerHTML = '<div style="padding: 20px; text-align: center; color: #ff4e4e;">Failed to load curriculum</div>';
        }
    }

    // Get file type icon and color
    function getFileType(url) {
        if (url.includes('.pdf')) {
            return { icon: 'fas fa-file-pdf', color: '#ff4e4e' };
        } else if (url.includes('.mp4') || url.includes('youtube.com') || url.includes('vimeo.com')) {
            return { icon: 'fas fa-video', color: '#9b51e0' };
        } else if (url.includes('.docx') || url.includes('.doc')) {
            return { icon: 'fas fa-file-word', color: '#2b7cd3' };
        } else if (url.includes('.pptx') || url.includes('.ppt')) {
            return { icon: 'fas fa-file-powerpoint', color: '#d24726' };
        } else if (url.includes('drive.google.com')) {
            return { icon: 'fab fa-google-drive', color: '#12B3B3' };
        } else {
            return { icon: 'fas fa-link', color: '#666' };
        }
    }

    // Show AI preferences modal
    function showAIPreferencesModal(curriculum) {
        const prefs = curriculum.teacherPreferences || {};

        const modalHtml = `
            <div id="ai-preferences-modal" class="modal-overlay" style="display: flex;">
                <div class="modal-content" style="max-width: 700px;">
                    <span class="modal-close-button" id="closeAIPrefsModal">&times;</span>
                    <h2><i class="fas fa-robot"></i> AI Tutor Preferences</h2>
                    <p style="color: #666; margin-bottom: 20px;">
                        Customize how the AI tutor interacts with your students. These preferences will be applied during all tutoring sessions.
                    </p>

                    <form id="ai-preferences-form">
                        <label for="ai-terminology">Terminology Preferences</label>
                        <textarea id="ai-terminology" rows="2" placeholder="e.g., Use 'slope' instead of 'gradient', always say 'parentheses' not 'brackets'">${prefs.terminology || ''}</textarea>
                        <p style="font-size: 0.85em; color: #666; margin-top: -10px;">
                            Specify preferred mathematical terms and vocabulary
                        </p>

                        <label for="ai-solution-methods">Preferred Solution Methods</label>
                        <textarea id="ai-solution-methods" rows="3" placeholder="e.g., Always factor before using quadratic formula, Show graphical representation first for linear equations">${prefs.solutionMethods || ''}</textarea>
                        <p style="font-size: 0.85em; color: #666; margin-top: -10px;">
                            Describe the solution approaches you want the AI to prioritize
                        </p>

                        <label for="ai-scaffolding">Scaffolding Approach</label>
                        <textarea id="ai-scaffolding" rows="3" placeholder="e.g., Break multi-step problems into smaller parts, Always ask students to draw diagrams first">${prefs.scaffolding || ''}</textarea>
                        <p style="font-size: 0.85em; color: #666; margin-top: -10px;">
                            How should the AI break down complex problems?
                        </p>

                        <label for="ai-common-mistakes">Common Mistakes to Watch For</label>
                        <textarea id="ai-common-mistakes" rows="3" placeholder="e.g., Students often forget to distribute negative signs, Watch for sign errors in integer operations">${prefs.commonMistakes || ''}</textarea>
                        <p style="font-size: 0.85em; color: #666; margin-top: -10px;">
                            Alert the AI to common errors your students make
                        </p>

                        <label for="ai-additional-guidance">Additional Guidance</label>
                        <textarea id="ai-additional-guidance" rows="3" placeholder="e.g., Always encourage students to check their work, Use real-world examples when possible">${prefs.additionalGuidance || ''}</textarea>
                        <p style="font-size: 0.85em; color: #666; margin-top: -10px;">
                            Any other instructions for the AI tutor
                        </p>

                        <div class="form-buttons" style="margin-top: 20px;">
                            <button type="submit" class="submit-btn btn-primary">
                                <i class="fas fa-save"></i> Save Preferences
                            </button>
                            <button type="button" id="cancel-ai-prefs-btn" class="submit-btn cancel-btn btn-tertiary">Cancel</button>
                        </div>
                    </form>
                </div>
            </div>
        `;

        // Add modal to body
        const modalContainer = document.createElement('div');
        modalContainer.innerHTML = modalHtml;
        document.body.appendChild(modalContainer);

        const modal = document.getElementById('ai-preferences-modal');
        const closeBtn = document.getElementById('closeAIPrefsModal');
        const cancelBtn = document.getElementById('cancel-ai-prefs-btn');
        const form = document.getElementById('ai-preferences-form');

        // Close handlers
        const closeModal = () => {
            modal.remove();
        };

        closeBtn.addEventListener('click', closeModal);
        cancelBtn.addEventListener('click', closeModal);

        // Submit handler
        form.addEventListener('submit', async (e) => {
            e.preventDefault();

            const submitBtn = form.querySelector('button[type="submit"]');
            const originalText = submitBtn.innerHTML;
            submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Saving...';
            submitBtn.disabled = true;

            try {
                const res = await csrfFetch(`/api/curriculum/teacher/curriculum/${curriculum._id}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify({
                        teacherPreferences: {
                            terminology: document.getElementById('ai-terminology').value,
                            solutionMethods: document.getElementById('ai-solution-methods').value,
                            scaffolding: document.getElementById('ai-scaffolding').value,
                            commonMistakes: document.getElementById('ai-common-mistakes').value,
                            additionalGuidance: document.getElementById('ai-additional-guidance').value
                        }
                    })
                });

                const data = await res.json();
                if (data.success) {
                    alert('AI preferences saved successfully!');
                    closeModal();
                    loadCurriculum();
                } else {
                    alert('Error: ' + (data.message || 'Failed to save preferences'));
                }
            } catch (error) {
                console.error('Error saving AI preferences:', error);
                alert('Failed to save preferences. Please try again.');
            } finally {
                submitBtn.innerHTML = originalText;
                submitBtn.disabled = false;
            }
        });
    }

    // Show Add Resource Modal (make it global for onclick handlers)
    window.showAddResourceModal = function(curriculumId, lessonId, lessonTopic) {
        const modal = document.createElement('div');
        modal.className = 'modal-overlay is-visible';
        modal.innerHTML = `
            <div class="modal-content" style="max-width: 600px;">
                <span class="modal-close-button" onclick="this.closest('.modal-overlay').remove()">&times;</span>
                <h2><i class="fas fa-plus-circle"></i> Add Resource</h2>
                <p style="color: #666; margin-bottom: 20px;">
                    Add a resource link for: <strong>${lessonTopic}</strong>
                </p>
                <form id="add-resource-form">
                    <div style="margin-bottom: 20px;">
                        <label style="display: block; margin-bottom: 8px; font-weight: 500;">
                            Resource URL <span style="color: #ff4e4e;">*</span>
                        </label>
                        <input
                            type="url"
                            id="resource-url"
                            placeholder="https://example.com/worksheet.pdf"
                            required
                            style="width: 100%; padding: 10px; border: 1px solid #ddd; border-radius: 4px; font-size: 14px;"
                        />
                        <p style="font-size: 0.85em; color: #666; margin-top: 5px;">
                            Enter a link to a PDF, video, Google Doc, or any other resource
                        </p>
                    </div>
                    <div style="display: flex; gap: 10px; justify-content: flex-end;">
                        <button type="button" class="btn btn-secondary" onclick="this.closest('.modal-overlay').remove()">
                            Cancel
                        </button>
                        <button type="submit" class="btn btn-primary">
                            <i class="fas fa-plus"></i> Add Resource
                        </button>
                    </div>
                </form>
            </div>
        `;
        document.body.appendChild(modal);

        // Handle form submission
        const form = modal.querySelector('#add-resource-form');
        form.addEventListener('submit', async (e) => {
            e.preventDefault();

            const submitBtn = form.querySelector('button[type="submit"]');
            const originalText = submitBtn.innerHTML;
            submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Adding...';
            submitBtn.disabled = true;

            const resourceUrl = document.getElementById('resource-url').value.trim();

            try {
                const res = await csrfFetch(`/api/curriculum/teacher/curriculum/${curriculumId}/lesson/${lessonId}/resource`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify({ resourceUrl })
                });

                const data = await res.json();
                if (data.success) {
                    alert('✅ Resource added successfully!');
                    modal.remove();
                    loadCurriculum();
                } else {
                    alert('Error: ' + (data.message || 'Failed to add resource'));
                }
            } catch (error) {
                console.error('Error adding resource:', error);
                alert('Failed to add resource. Please try again.');
            } finally {
                submitBtn.innerHTML = originalText;
                submitBtn.disabled = false;
            }
        });
    }

    // Update showResourcesModal to allow deletion
    function showResourcesModal(lesson, curriculumId) {
        const modal = document.createElement('div');
        modal.className = 'modal-overlay is-visible';
        modal.innerHTML = `
            <div class="modal-content" style="max-width: 700px;">
                <span class="modal-close-button" onclick="this.closest('.modal-overlay').remove()">&times;</span>
                <h2><i class="fas fa-link"></i> Resources</h2>
                <h3 style="margin: 10px 0; color: #666;">${lesson.topic}</h3>
                <p style="color: #888; margin-bottom: 20px;">Week ${lesson.weekNumber}</p>
                <div id="resources-list">
                    ${lesson.resources && lesson.resources.length > 0 ?
                        lesson.resources.map(resource => {
                            const fileName = resource.split('/').pop();
                            const fileType = getFileType(resource);
                            return `
                                <div class="resource-item" style="padding: 15px; border: 1px solid #ddd; border-radius: 6px; margin-bottom: 10px; display: flex; justify-content: space-between; align-items: center;">
                                    <a href="${resource}" target="_blank" style="color: #12B3B3; font-weight: 500; display: flex; align-items: center; gap: 10px; flex: 1;">
                                        <i class="${fileType.icon}" style="font-size: 20px; color: ${fileType.color};"></i>
                                        <span>${fileName}</span>
                                        <i class="fas fa-external-link-alt" style="font-size: 12px; color: #999;"></i>
                                    </a>
                                    <button class="btn btn-sm" style="background: #ff4e4e; color: white;" onclick="deleteResource('${curriculumId}', '${lesson._id}', '${resource}')">
                                        <i class="fas fa-trash"></i>
                                    </button>
                                </div>
                            `;
                        }).join('')
                    : '<p style="color: #999; padding: 20px; text-align: center;">No resources added yet</p>'}
                </div>
                <div style="margin-top: 20px; padding-top: 20px; border-top: 1px solid #eee;">
                    <button class="btn btn-primary" onclick="this.closest('.modal-overlay').remove(); showAddResourceModal('${curriculumId}', '${lesson._id}', '${lesson.topic}')">
                        <i class="fas fa-plus"></i> Add Another Resource
                    </button>
                </div>
            </div>
        `;
        document.body.appendChild(modal);
    }

    // Delete resource function (global scope for onclick)
    window.deleteResource = async function(curriculumId, lessonId, resourceUrl) {
        if (!confirm('Are you sure you want to remove this resource?')) return;

        try {
            const res = await csrfFetch(`/api/curriculum/teacher/curriculum/${curriculumId}/lesson/${lessonId}/resource`, {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ resourceUrl })
            });

            const data = await res.json();
            if (data.success) {
                alert('✅ Resource removed successfully!');
                document.querySelector('.modal-overlay')?.remove();
                loadCurriculum();
            } else {
                alert('Error: ' + (data.message || 'Failed to remove resource'));
            }
        } catch (error) {
            console.error('Error removing resource:', error);
            alert('Failed to remove resource. Please try again.');
        }
    };

    // Initial load if on curriculum tab
    if (document.querySelector('[data-tab="curriculum"]')?.classList.contains('active')) {
        loadCurriculum();
    }
});

;
/* --- /js/teacher-resources.js --- */
// public/js/teacher-resources.js
// Teacher resource upload and management

document.addEventListener('DOMContentLoaded', () => {
    // Modal elements
    const uploadModal = document.getElementById('upload-resource-modal');
    const uploadBtn = document.getElementById('upload-resource-btn');
    const closeUploadModal = document.getElementById('close-upload-resource-modal');
    const uploadForm = document.getElementById('upload-resource-form');
    const resourcesList = document.getElementById('resources-list');

    // Classes available for targeting, refreshed whenever the list loads.
    let teacherClasses = [];

    // Open upload modal
    if (uploadBtn) {
        uploadBtn.addEventListener('click', () => {
            uploadModal.classList.add('is-visible');
            renderClassPicker();
        });
    }

    // --------------------------------------------------
    // Class targeting
    // --------------------------------------------------
    const scopeRadios = () => document.querySelectorAll('input[name="shareScope"]');
    const classListEl = () => document.getElementById('resource-class-list');

    /**
     * Paint the checkbox list of classes. Called on modal open rather than at
     * init because a teacher can create a class and upload in the same sitting,
     * and a picker built once at page load would not know about it.
     */
    function renderClassPicker() {
        const list = classListEl();
        if (!list) return;

        if (teacherClasses.length === 0) {
            list.innerHTML = `<p class="resource-class-empty">
                No classes yet — this will be shared with all your students.
                Create a class in the Classes tab to target one.
            </p>`;
            return;
        }

        list.innerHTML = teacherClasses.map(c => `
            <label class="resource-class-option">
                <input type="checkbox" name="classTarget" value="${c._id}">
                <span>${escapeHtml(c.className)}</span>
            </label>
        `).join('');
    }

    // Reveal the class list only when "specific classes" is chosen, so the
    // default path (all students) stays a single click.
    scopeRadios().forEach(radio => {
        radio.addEventListener('change', () => {
            const list = classListEl();
            if (list) list.hidden = radio.value !== 'classes' || !radio.checked;
        });
    });

    /**
     * The class ids to submit, as a JSON string (multipart sends strings).
     * Returns '[]' — meaning all students — for the "all" scope, and also when
     * "specific classes" is selected but nothing is ticked: silently sharing
     * with everyone is wrong there, so the caller treats that as an error.
     */
    function selectedClassIds() {
        const scope = document.querySelector('input[name="shareScope"]:checked')?.value;
        if (scope !== 'classes') return [];
        return [...document.querySelectorAll('input[name="classTarget"]:checked')].map(cb => cb.value);
    }

    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text == null ? '' : text;
        return div.innerHTML;
    }

    // Close modal
    if (closeUploadModal) {
        closeUploadModal.addEventListener('click', () => {
            uploadModal.classList.remove('is-visible');
            uploadForm.reset();
        });
    }

    // Cancel button
    const cancelBtn = document.getElementById('cancel-resource-upload-btn');
    if (cancelBtn) {
        cancelBtn.addEventListener('click', () => {
            uploadModal.classList.remove('is-visible');
            uploadForm.reset();
        });
    }

    // Close on outside click
    uploadModal?.addEventListener('click', (e) => {
        if (e.target === uploadModal) {
            uploadModal.classList.remove('is-visible');
            uploadForm.reset();
        }
    });

    // Handle file upload
    if (uploadForm) {
        uploadForm.addEventListener('submit', async (e) => {
            e.preventDefault();

            const formData = new FormData(uploadForm);
            const submitBtn = uploadForm.querySelector('button[type="submit"]');
            const originalText = submitBtn.innerHTML;

            const scope = document.querySelector('input[name="shareScope"]:checked')?.value;
            const classIds = selectedClassIds();
            if (scope === 'classes' && classIds.length === 0 && teacherClasses.length > 0) {
                alert('Pick at least one class, or choose "All my students".');
                return;
            }
            // The radios are form inputs too — strip them so only the resolved
            // targeting reaches the server.
            formData.delete('shareScope');
            formData.set('sharedWithClassIds', JSON.stringify(classIds));
            if (formData.get('pushToTutor') === 'true') {
                formData.set('tutorEndsAt', endOfLocalDayIso(formData.get('tutorEndsAt')));
            } else {
                formData.delete('tutorNote');
                formData.delete('tutorEndsAt');
            }

            try {
                submitBtn.disabled = true;
                submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Uploading...';

                const response = await csrfFetch('/api/teacher-resources/upload', {
                    method: 'POST',
                    body: formData
                });

                const result = await response.json();

                if (response.ok && result.success) {
                    alert('✅ Resource uploaded successfully!');
                    uploadModal.classList.remove('is-visible');
                    uploadForm.reset();
                    await loadResources(); // Reload resources list
                } else {
                    alert('❌ Failed to upload: ' + (result.message || 'Unknown error'));
                }

            } catch (error) {
                console.error('Upload error:', error);
                alert('❌ Error uploading resource. Please try again.');
            } finally {
                submitBtn.disabled = false;
                submitBtn.innerHTML = originalText;
            }
        });
    }

    // Load and display resources
    async function loadResources() {
        if (!resourcesList) return;

        resourcesList.innerHTML = '<p style="text-align: center; padding: 20px;"><i class="fas fa-spinner fa-spin"></i> Loading resources...</p>';

        try {
            const response = await fetch('/api/teacher-resources/list');
            const data = await response.json();

            if (!response.ok || !data.success) {
                throw new Error(data.message || 'Failed to load resources');
            }

            const resources = data.resources || [];
            teacherClasses = data.classes || [];

            if (resources.length === 0) {
                document.dispatchEvent(new CustomEvent('mm:resources', { detail: { resources: [] } }));
                resourcesList.innerHTML = `
                    <div style="text-align: center; padding: 40px; color: #666;">
                        <i class="fas fa-folder-open" style="font-size: 48px; color: #ddd; margin-bottom: 15px;"></i>
                        <h3>No Resources Yet</h3>
                        <p>Upload files that your students can reference in chat.</p>
                        <p style="font-size: 0.9em; margin-top: 10px;">Students can say "I'm on Module 6.2 practice" and the AI will automatically fetch and analyze the file!</p>
                    </div>
                `;
                return;
            }

            // Display resources as cards. Everything user-supplied is escaped,
            // and actions use data attributes + one delegated handler — the old
            // inline onclick="deleteResource('${name}')" broke on any name with
            // a quote and was an injection point.
            lastResources = resources;
            document.dispatchEvent(new CustomEvent('mm:resources', { detail: { resources } }));
            resourcesList.innerHTML = `
                <div class="resources-grid">
                    ${resources.map(renderResourceCard).join('')}
                </div>
            `;

        } catch (error) {
            console.error('Error loading resources:', error);
            resourcesList.innerHTML = `
                <div style="text-align: center; padding: 40px; color: #ff4e4e;">
                    <i class="fas fa-exclamation-triangle" style="font-size: 48px; margin-bottom: 15px;"></i>
                    <p>Failed to load resources. Please try again.</p>
                </div>
            `;
        }
    }

    let lastResources = [];

    function tutorStatusHtml(r) {
        const a = r.tutorAssignment;
        if (!a) return '';
        const until = a.endsAt ? new Date(a.endsAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
        if (a.expired) return `<p class="resource-tutor resource-tutor-ended"><i class="fas fa-robot"></i> Tutor offer ended ${escapeHtml(until)} · ${a.startedCount} of ${a.audienceCount} started</p>`;
        if (a.scheduled) return `<p class="resource-tutor"><i class="fas fa-robot"></i> With the tutor from ${escapeHtml(new Date(a.startsAt).toLocaleDateString())}</p>`;
        return `<p class="resource-tutor resource-tutor-on"><i class="fas fa-robot"></i> With the tutor until ${escapeHtml(until)} · <strong>${a.startedCount} of ${a.audienceCount}</strong> started</p>` +
            (a.note ? `<p class="resource-tutor-note">“${escapeHtml(a.note)}”</p>` : '');
    }

    function renderResourceCard(resource) {
        const id = escapeHtml(resource.id);
        const pushedLive = resource.tutorAssignment && resource.tutorAssignment.active;
        return `
            <div class="resource-card ${resource.isPublished ? '' : 'resource-unpublished'}" data-resource-id="${id}">
                <div class="resource-icon"><i class="fas ${getFileIcon(resource.fileType || '')}"></i></div>
                <div class="resource-info">
                    <h4>
                        ${escapeHtml(resource.displayName)}
                        ${resource.isPublished
                            ? '<span class="publish-badge published" title="Visible to students"><i class="fas fa-eye"></i></span>'
                            : '<span class="publish-badge unpublished" title="Hidden from students"><i class="fas fa-eye-slash"></i></span>'}
                        ${resource.category ? `<span class="resource-cat">${escapeHtml(resource.category)}</span>` : ''}
                    </h4>
                    <p class="resource-meta">
                        <span class="resource-type">${escapeHtml(String(resource.fileType || '').toUpperCase())}</span>
                        <span>•</span><span>${formatFileSize(resource.fileSize || 0)}</span>
                        <span>•</span><span>${formatDate(resource.uploadedAt)}</span>
                    </p>
                    ${resource.description ? `<p class="resource-description">${escapeHtml(resource.description)}</p>` : ''}
                    ${tutorStatusHtml(resource)}
                    <p class="resource-audience" title="Who can see this resource">
                        <i class="fas fa-users"></i>
                        ${(resource.sharedWithClassNames || []).length > 0 ? escapeHtml(resource.sharedWithClassNames.join(', ')) : 'All my students'}
                    </p>
                    ${resource.keywords && resource.keywords.length > 0 ? `
                        <div class="resource-keywords">
                            ${resource.keywords.slice(0, 5).map(kw => `<span class="keyword-tag">${escapeHtml(kw)}</span>`).join('')}
                        </div>` : ''}
                </div>
                <div class="resource-actions">
                    <button type="button" class="btn-push ${pushedLive ? 'is-on' : ''}" data-res-act="${pushedLive ? 'unpush' : 'push'}" data-id="${id}">
                        <i class="fas fa-robot"></i> ${pushedLive ? 'Stop' : 'Push to tutor'}
                    </button>
                    <button type="button" class="btn-icon ${resource.isPublished ? 'btn-published' : 'btn-unpublished'}" data-res-act="publish" data-id="${id}"
                        title="${resource.isPublished ? 'Hide from students' : 'Show to students'}" aria-label="${resource.isPublished ? 'Hide from students' : 'Show to students'}">
                        <i class="fas ${resource.isPublished ? 'fa-toggle-on' : 'fa-toggle-off'}"></i>
                    </button>
                    <button type="button" class="btn-icon" data-res-act="download" data-id="${id}" title="Download" aria-label="Download"><i class="fas fa-download"></i></button>
                    <button type="button" class="btn-icon btn-danger" data-res-act="delete" data-id="${id}" title="Delete" aria-label="Delete"><i class="fas fa-trash"></i></button>
                </div>
            </div>`;
    }

    function notify(msg, type) {
        if (window.TeacherDashboard && window.TeacherDashboard.toast) window.TeacherDashboard.toast(msg, type || 'success');
        else if (typeof showToast === 'function') showToast(msg, type || 'success');
    }

    function endOfLocalDayIso(yyyyMmDd) {
        if (!yyyyMmDd) return '';
        const [y, m, d] = yyyyMmDd.split('-').map(Number);
        return new Date(y, m - 1, d, 23, 59, 0).toISOString();
    }
    function inDaysYmd(days) {
        const d = new Date(Date.now() + days * 86400000);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    function openPushDialog(resource) {
        const existing = document.getElementById('push-dialog');
        if (existing) existing.remove();
        const isAssessment = ['test', 'quiz'].includes(resource.category);
        const wrap = document.createElement('div');
        wrap.id = 'push-dialog';
        wrap.className = 'push-overlay';
        wrap.innerHTML = `
            <div class="push-dialog" role="dialog" aria-modal="true" aria-labelledby="push-title">
                <h3 id="push-title"><i class="fas fa-robot"></i> Push “${escapeHtml(resource.displayName)}” to the tutor</h3>
                <p class="push-lead">Students who can see it (${(resource.sharedWithClassNames || []).length ? escapeHtml(resource.sharedWithClassNames.join(', ')) : 'all your students'}) will be offered it when they start a session, and the tutor will work from it with them.</p>
                ${isAssessment ? '<p class="push-warn"><i class="fas fa-shield-halved"></i> This is a ' + escapeHtml(resource.category) + ': the tutor helps with similar problems only and never works the actual items.</p>' : ''}
                <label for="push-note">Note to the tutor (optional)</label>
                <textarea id="push-note" rows="3" maxlength="500" placeholder="e.g., Focus on #1–10. Several kids are mixing up the order of operations.">${escapeHtml((resource.tutorAssignment && resource.tutorAssignment.note) || '')}</textarea>
                <label for="push-until">Offer it until</label>
                <input type="date" id="push-until" value="${inDaysYmd(14)}" min="${inDaysYmd(0)}" max="${inDaysYmd(180)}">
                <div class="push-actions">
                    <button type="button" class="btn cancel-btn" data-push="cancel">Cancel</button>
                    <button type="button" class="btn btn-primary" data-push="go"><i class="fas fa-robot"></i> Push to tutor</button>
                </div>
            </div>`;
        document.body.appendChild(wrap);
        wrap.querySelector('#push-note').focus();
        const close = () => wrap.remove();
        wrap.addEventListener('click', async (e) => {
            if (e.target === wrap || e.target.closest('[data-push="cancel"]')) return close();
            const go = e.target.closest('[data-push="go"]');
            if (!go) return;
            go.disabled = true;
            try {
                const res = await csrfFetch(`/api/teacher-resources/${encodeURIComponent(resource.id)}/assign`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ active: true, note: wrap.querySelector('#push-note').value, endsAt: endOfLocalDayIso(wrap.querySelector('#push-until').value) })
                });
                const data = await res.json();
                if (!res.ok || !data.success) throw new Error(data.message || 'Could not push it');
                notify(data.message);
                close();
                loadResources();
            } catch (err) {
                go.disabled = false;
                notify(err.message, 'error');
            }
        });
        wrap.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    }

    if (resourcesList) {
        resourcesList.addEventListener('click', async (e) => {
            const btn = e.target.closest('[data-res-act]');
            if (!btn) return;
            const id = btn.getAttribute('data-id');
            const resource = lastResources.find(r => String(r.id) === id);
            if (!resource) return;
            switch (btn.getAttribute('data-res-act')) {
                case 'push': return openPushDialog(resource);
                case 'unpush': {
                    const res = await csrfFetch(`/api/teacher-resources/${encodeURIComponent(id)}/assign`, {
                        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ active: false })
                    });
                    if (res.ok) { notify('Removed from the tutor'); loadResources(); } else notify('Could not update', 'error');
                    return;
                }
                case 'publish': return window.togglePublish(id, resource.isPublished);
                case 'download': return window.open(`/api/teacher-resources/download/${encodeURIComponent(id)}`, '_blank');
                case 'delete': return window.deleteResource(id, resource.displayName);
            }
        });
    }

    // Upload form: push-to-tutor fields
    const pushBox = document.getElementById('resource-push');
    const pushFields = document.getElementById('resource-push-fields');
    if (pushBox && pushFields) {
        pushBox.addEventListener('change', () => {
            pushFields.hidden = !pushBox.checked;
            const until = document.getElementById('resource-tutor-until');
            if (pushBox.checked && until && !until.value) until.value = inDaysYmd(14);
        });
    }

    // Toggle publish status
    window.togglePublish = async function(resourceId, currentStatus) {
        try {
            const response = await csrfFetch(`/api/teacher-resources/${resourceId}/toggle-publish`, {
                method: 'PATCH'
            });

            const result = await response.json();

            if (response.ok && result.success) {
                // Show toast notification if available
                if (typeof showToast === 'function') {
                    showToast(result.message, 'success');
                } else {
                    // Fallback: brief visual feedback
                    console.log(result.message);
                }
                await loadResources(); // Reload resources list
            } else {
                alert('Failed to update: ' + (result.message || 'Unknown error'));
            }

        } catch (error) {
            console.error('Toggle publish error:', error);
            alert('Error updating resource. Please try again.');
        }
    };

    // Delete resource
    window.deleteResource = async function(resourceId, resourceName) {
        const ok = typeof window.showConfirmDialog === 'function'
            ? await window.showConfirmDialog({ title: `Delete "${resourceName}"?`, message: 'Students and the tutor will lose access. This cannot be undone.', confirmText: 'Delete', type: 'danger' })
            : window.confirm(`Delete "${resourceName}"? This cannot be undone.`);
        if (!ok) return;

        try {
            const response = await csrfFetch(`/api/teacher-resources/${resourceId}`, {
                method: 'DELETE'
            });

            const result = await response.json();

            if (response.ok && result.success) {
                alert('✅ Resource deleted successfully');
                await loadResources();
            } else {
                alert('❌ Failed to delete: ' + (result.message || 'Unknown error'));
            }

        } catch (error) {
            console.error('Delete error:', error);
            alert('❌ Error deleting resource. Please try again.');
        }
    };

    // Helper functions
    function getFileIcon(fileType) {
        const icons = {
            'pdf': 'fa-file-pdf',
            'doc': 'fa-file-word',
            'docx': 'fa-file-word',
            'ppt': 'fa-file-powerpoint',
            'pptx': 'fa-file-powerpoint',
            'jpg': 'fa-file-image',
            'jpeg': 'fa-file-image',
            'png': 'fa-file-image',
            'webp': 'fa-file-image',
            'heic': 'fa-file-image'
        };
        return icons[fileType.toLowerCase()] || 'fa-file';
    }

    function formatFileSize(bytes) {
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
        return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
    }

    function formatDate(dateStr) {
        const date = new Date(dateStr);
        const now = new Date();
        const diffMs = now - date;
        const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

        if (diffDays === 0) return 'Today';
        if (diffDays === 1) return 'Yesterday';
        if (diffDays < 7) return `${diffDays} days ago`;
        return date.toLocaleDateString();
    }

    // Load resources on page load
    loadResources();
});

;
/* --- /js/teacher-ai-settings.js --- */
// teacher-ai-settings.js
// Class AI Settings modal functionality

document.addEventListener('DOMContentLoaded', () => {
    const aiSettingsBtn = document.getElementById('qa-ai-settings');
    let currentSettings = null;
    // Which settings the modal is editing: null = my defaults (all classes),
    // or a class id (stores only what differs — routes/teacher.js).
    let editingClassId = null;
    let editingMeta = { hasOverride: false, className: '' };

    // Open AI Settings modal
    if (aiSettingsBtn) {
        aiSettingsBtn.addEventListener('click', openAISettingsModal);
    }

    async function openAISettingsModal(arg) {
        editingClassId = typeof arg === 'string' && arg ? arg : null;
        // Fetch current settings (this class's effective settings, or my defaults)
        let classes = [];
        try {
            const [response, classRes] = await Promise.all([
                fetch('/api/teacher/class-ai-settings' + (editingClassId ? '?classId=' + encodeURIComponent(editingClassId) : ''), { credentials: 'include' }),
                fetch('/api/teacher/classes', { credentials: 'include' }),
            ]);
            const data = await response.json();
            currentSettings = data.settings || {};
            editingMeta = { hasOverride: !!data.hasOverride, className: data.className || '' };
            const cbody = classRes.ok ? await classRes.json() : {};
            const thisYear = window.TeacherSchoolYear && window.TeacherSchoolYear.currentYear();
            classes = (cbody.classes || []).filter(c => !thisYear || !c.schoolYear || c.schoolYear === thisYear);
        } catch (error) {
            console.error('Error fetching AI settings:', error);
            currentSettings = {};
        }
        const escAttr = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        const scopeHtml = classes.length ? `
                <div class="ai-scope">
                    <label for="ai-settings-scope"><strong>Settings for</strong></label>
                    <select id="ai-settings-scope">
                        <option value="">All my classes (my defaults)</option>
                        ${classes.map(c => `<option value="${escAttr(c._id)}" ${String(c._id) === editingClassId ? 'selected' : ''}>${escAttr(c.className)}${c.period ? ' · ' + escAttr(c.period) : ''}</option>`).join('')}
                    </select>
                    <span class="ai-scope-note">${editingClassId
                        ? (editingMeta.hasOverride ? 'This class has its own settings. Anything you leave as-is still follows your defaults.' : 'This class follows your defaults. Change anything below to give it its own.')
                        : 'Every class uses these unless you set something different for it.'}</span>
                    ${editingClassId && editingMeta.hasOverride ? '<button type="button" class="btn btn-link" id="ai-reset-class">Reset this class to my defaults</button>' : ''}
                </div>` : '';

        // Create modal
        const modal = document.createElement('div');
        modal.id = 'ai-settings-modal';
        modal.className = 'modal-overlay ai-settings-modal is-visible';
        modal.innerHTML = `
            <div class="modal-content">
                <span class="modal-close-button" id="close-ai-settings">&times;</span>
                <h2><i class="fas fa-robot" style="color: #27ae60;"></i> Class AI Settings</h2>
                <p style="color: #666; margin-bottom: 16px;">Configure how the AI tutor works with your students.</p>
                ${scopeHtml}

                <!-- Calculator Access -->
                <div class="ai-settings-section">
                    <h3><i class="fas fa-calculator"></i> Calculator Access</h3>
                    <div class="setting-row">
                        <div class="setting-group">
                            <label>When can students use calculators?</label>
                            <select id="calculator-access">
                                <option value="skill-based" ${currentSettings.calculatorAccess === 'skill-based' ? 'selected' : ''}>Skill-Based (AI decides per problem)</option>
                                <option value="always" ${currentSettings.calculatorAccess === 'always' ? 'selected' : ''}>Always Available</option>
                                <option value="never" ${currentSettings.calculatorAccess === 'never' ? 'selected' : ''}>Never Available</option>
                                <option value="teacher-discretion" ${currentSettings.calculatorAccess === 'teacher-discretion' ? 'selected' : ''}>Only When I Specify</option>
                            </select>
                            <p class="setting-hint">Skill-based allows calculators for computation-heavy problems but not basic arithmetic practice</p>
                        </div>
                        <div class="setting-group">
                            <label>Additional Notes</label>
                            <input type="text" id="calculator-note" placeholder="e.g., Allow for word problems only" value="${currentSettings.calculatorNote || ''}">
                        </div>
                    </div>
                </div>

                <!-- Scaffolding Level -->
                <div class="ai-settings-section">
                    <h3><i class="fas fa-layer-group"></i> Scaffolding Level</h3>
                    <div class="setting-group">
                        <label>How much support should the AI provide?</label>
                        <div class="scaffolding-slider">
                            <span>Less</span>
                            <input type="range" id="scaffolding-level" min="1" max="5" value="${currentSettings.scaffoldingLevel || 3}">
                            <span>More</span>
                        </div>
                        <div class="scaffolding-labels">
                            <span>Minimal hints</span>
                            <span>Balanced</span>
                            <span>Maximum support</span>
                        </div>
                        <p class="setting-hint">Level <span id="scaffolding-value">${currentSettings.scaffoldingLevel || 3}</span>: ${getScaffoldingDescription(currentSettings.scaffoldingLevel || 3)}</p>
                    </div>
                </div>

                <!-- Vocabulary Preferences -->
                <div class="ai-settings-section">
                    <h3><i class="fas fa-spell-check"></i> Vocabulary & Terminology</h3>
                    <div class="setting-row">
                        <div class="setting-group">
                            <label>Order of Operations</label>
                            <select id="order-of-operations">
                                <option value="GEMS" ${currentSettings.vocabularyPreferences?.orderOfOperations === 'GEMS' ? 'selected' : ''}>GEMS (Grouping, Exponents, Multiply/Divide, Subtract/Add)</option>
                                <option value="PEMDAS" ${currentSettings.vocabularyPreferences?.orderOfOperations === 'PEMDAS' ? 'selected' : ''}>PEMDAS (Parentheses, Exponents...)</option>
                                <option value="BODMAS" ${currentSettings.vocabularyPreferences?.orderOfOperations === 'BODMAS' ? 'selected' : ''}>BODMAS (Brackets, Orders...)</option>
                                <option value="BEDMAS" ${currentSettings.vocabularyPreferences?.orderOfOperations === 'BEDMAS' ? 'selected' : ''}>BEDMAS (Brackets, Exponents...)</option>
                            </select>
                        </div>
                    </div>
                    <div class="setting-group">
                        <label>Custom Vocabulary Rules</label>
                        <div class="vocab-chips" id="vocab-chips">
                            ${(currentSettings.vocabularyPreferences?.customVocabulary || []).map(v =>
                                `<span class="vocab-chip">${v}<span class="remove-chip" onclick="removeVocabChip(this)">&times;</span></span>`
                            ).join('')}
                        </div>
                        <div class="add-vocab-row">
                            <input type="text" id="new-vocab" placeholder="e.g., Use 'rate of change' instead of 'slope'">
                            <button type="button" onclick="addVocabChip()"><i class="fas fa-plus"></i></button>
                        </div>
                        <p class="setting-hint">Add custom terminology preferences the AI should follow</p>
                    </div>
                </div>

                <!-- Solution Approaches -->
                <div class="ai-settings-section">
                    <h3><i class="fas fa-route"></i> Solution Approaches</h3>
                    <div class="setting-row">
                        <div class="setting-group">
                            <label>Solving Equations</label>
                            <select id="equation-solving">
                                <option value="any" ${currentSettings.solutionApproaches?.equationSolving === 'any' ? 'selected' : ''}>Any Method</option>
                                <option value="opposite-operations" ${currentSettings.solutionApproaches?.equationSolving === 'opposite-operations' ? 'selected' : ''}>Opposite Operations</option>
                                <option value="balance-method" ${currentSettings.solutionApproaches?.equationSolving === 'balance-method' ? 'selected' : ''}>Balance Method</option>
                                <option value="algebraic-manipulation" ${currentSettings.solutionApproaches?.equationSolving === 'algebraic-manipulation' ? 'selected' : ''}>Algebraic Manipulation</option>
                            </select>
                        </div>
                        <div class="setting-group">
                            <label>Fraction Operations</label>
                            <select id="fraction-operations">
                                <option value="any" ${currentSettings.solutionApproaches?.fractionOperations === 'any' ? 'selected' : ''}>Any Method</option>
                                <option value="butterfly-method" ${currentSettings.solutionApproaches?.fractionOperations === 'butterfly-method' ? 'selected' : ''}>Butterfly Method</option>
                                <option value="traditional-lcd" ${currentSettings.solutionApproaches?.fractionOperations === 'traditional-lcd' ? 'selected' : ''}>Traditional LCD</option>
                                <option value="visual-models" ${currentSettings.solutionApproaches?.fractionOperations === 'visual-models' ? 'selected' : ''}>Visual Models</option>
                            </select>
                        </div>
                        <div class="setting-group">
                            <label>Word Problems</label>
                            <select id="word-problems">
                                <option value="any" ${currentSettings.solutionApproaches?.wordProblems === 'any' ? 'selected' : ''}>Any Strategy</option>
                                <option value="CUBES" ${currentSettings.solutionApproaches?.wordProblems === 'CUBES' ? 'selected' : ''}>CUBES Strategy</option>
                                <option value="UPS-Check" ${currentSettings.solutionApproaches?.wordProblems === 'UPS-Check' ? 'selected' : ''}>UPS-Check</option>
                                <option value="draw-first" ${currentSettings.solutionApproaches?.wordProblems === 'draw-first' ? 'selected' : ''}>Draw First</option>
                            </select>
                        </div>
                    </div>
                    <div class="setting-group">
                        <label>Other Approach Notes</label>
                        <textarea id="custom-approaches" placeholder="e.g., For systems of equations, always try graphing first before substitution...">${currentSettings.solutionApproaches?.customApproaches || ''}</textarea>
                    </div>
                </div>

                <!-- Manipulatives -->
                <div class="ai-settings-section">
                    <h3><i class="fas fa-cubes"></i> Manipulatives & Visual Aids</h3>
                    <div class="setting-row">
                        <div class="setting-group" style="flex: 0 0 auto;">
                            <label style="display: flex; align-items: center; gap: 8px; cursor: pointer;">
                                <input type="checkbox" id="manipulatives-allowed" ${currentSettings.manipulatives?.allowed !== false ? 'checked' : ''}>
                                Allow virtual manipulatives
                            </label>
                        </div>
                    </div>
                    <div class="setting-group">
                        <label>Preferred Manipulatives</label>
                        <div class="checkbox-grid">
                            <label><input type="checkbox" name="manipulative" value="number-line" ${(currentSettings.manipulatives?.preferred || []).includes('number-line') ? 'checked' : ''}> Number Line</label>
                            <label><input type="checkbox" name="manipulative" value="algebra-tiles" ${(currentSettings.manipulatives?.preferred || []).includes('algebra-tiles') ? 'checked' : ''}> Algebra Tiles</label>
                            <label><input type="checkbox" name="manipulative" value="fraction-bars" ${(currentSettings.manipulatives?.preferred || []).includes('fraction-bars') ? 'checked' : ''}> Fraction Bars</label>
                            <label><input type="checkbox" name="manipulative" value="area-model" ${(currentSettings.manipulatives?.preferred || []).includes('area-model') ? 'checked' : ''}> Area Model</label>
                            <label><input type="checkbox" name="manipulative" value="base-ten-blocks" ${(currentSettings.manipulatives?.preferred || []).includes('base-ten-blocks') ? 'checked' : ''}> Base-Ten Blocks</label>
                            <label><input type="checkbox" name="manipulative" value="coordinate-plane" ${(currentSettings.manipulatives?.preferred || []).includes('coordinate-plane') ? 'checked' : ''}> Coordinate Plane</label>
                        </div>
                    </div>
                </div>

                <!-- Current Teaching Context -->
                <div class="ai-settings-section">
                    <h3><i class="fas fa-chalkboard-teacher"></i> Current Teaching Context</h3>
                    <p style="color: #666; font-size: 0.9em; margin-bottom: 16px;">Tell the AI what you're currently teaching so it can align with your classroom instruction.</p>
                    <div class="setting-row">
                        <div class="setting-group">
                            <label>Current Topic</label>
                            <input type="text" id="current-topic" placeholder="e.g., Solving two-step equations" value="${currentSettings.currentTeaching?.topic || ''}">
                        </div>
                    </div>
                    <div class="setting-group">
                        <label>How I Teach It</label>
                        <textarea id="teaching-approach" placeholder="e.g., I teach balancing equations by showing both sides of a scale. We always draw the scale first before writing algebraic steps...">${currentSettings.currentTeaching?.approach || ''}</textarea>
                    </div>
                    <div class="setting-group">
                        <label>Pacing Notes</label>
                        <textarea id="pacing-notes" placeholder="e.g., We're taking it slow - prioritize understanding over speed. Most students struggle with negative numbers...">${currentSettings.currentTeaching?.pacing || ''}</textarea>
                    </div>
                </div>

                <!-- Response Style -->
                <div class="ai-settings-section">
                    <h3><i class="fas fa-comment-dots"></i> Response Style</h3>
                    <div class="setting-row">
                        <div class="setting-group">
                            <label>Encouragement Level</label>
                            <select id="encouragement-level">
                                <option value="minimal" ${currentSettings.responseStyle?.encouragementLevel === 'minimal' ? 'selected' : ''}>Minimal</option>
                                <option value="moderate" ${currentSettings.responseStyle?.encouragementLevel === 'moderate' || !currentSettings.responseStyle?.encouragementLevel ? 'selected' : ''}>Moderate</option>
                                <option value="high" ${currentSettings.responseStyle?.encouragementLevel === 'high' ? 'selected' : ''}>High</option>
                            </select>
                        </div>
                        <div class="setting-group">
                            <label>Error Correction Style</label>
                            <select id="error-correction">
                                <option value="direct" ${currentSettings.responseStyle?.errorCorrectionStyle === 'direct' ? 'selected' : ''}>Direct (Point out errors clearly)</option>
                                <option value="socratic" ${currentSettings.responseStyle?.errorCorrectionStyle === 'socratic' || !currentSettings.responseStyle?.errorCorrectionStyle ? 'selected' : ''}>Socratic (Guide with questions)</option>
                                <option value="discovery" ${currentSettings.responseStyle?.errorCorrectionStyle === 'discovery' ? 'selected' : ''}>Discovery (Let students find errors)</option>
                            </select>
                        </div>
                        <div class="setting-group">
                            <label>Show Work Requirement</label>
                            <select id="show-work">
                                <option value="always" ${currentSettings.responseStyle?.showWorkRequirement === 'always' || !currentSettings.responseStyle?.showWorkRequirement ? 'selected' : ''}>Always Required</option>
                                <option value="sometimes" ${currentSettings.responseStyle?.showWorkRequirement === 'sometimes' ? 'selected' : ''}>Sometimes</option>
                                <option value="never" ${currentSettings.responseStyle?.showWorkRequirement === 'never' ? 'selected' : ''}>Never Required</option>
                            </select>
                        </div>
                    </div>
                </div>

                <!-- Dashboard Language -->
                <div class="ai-settings-section">
                    <h3><i class="fas fa-language"></i> Dashboard Language</h3>
                    <div class="setting-group">
                        <label>Choose the language for your dashboard interface.</label>
                        <select id="teacher-preferred-language">
                            <option value="English">English</option>
                            <option value="Spanish">Spanish (Español)</option>
                            <option value="Russian">Russian (Русский)</option>
                            <option value="Chinese">Chinese (中文)</option>
                            <option value="Vietnamese">Vietnamese (Tiếng Việt)</option>
                            <option value="Arabic">Arabic (العربية)</option>
                            <option value="Somali">Somali (Soomaali)</option>
                            <option value="French">French (Français)</option>
                            <option value="German">German (Deutsch)</option>
                        </select>
                    </div>
                </div>

                <div class="modal-footer">
                    <button class="btn btn-secondary" id="cancel-ai-settings">Cancel</button>
                    <button class="btn btn-primary" id="save-ai-settings"><i class="fas fa-save"></i> Save Settings</button>
                </div>
            </div>
        `;

        document.body.appendChild(modal);

        // Switching scope reloads the modal for that class (or my defaults).
        const scopeSel = modal.querySelector('#ai-settings-scope');
        if (scopeSel) scopeSel.addEventListener('change', () => { modal.remove(); openAISettingsModal(scopeSel.value || null); });
        const resetBtn = modal.querySelector('#ai-reset-class');
        if (resetBtn) resetBtn.addEventListener('click', async () => {
            const res = await csrfFetch('/api/teacher/class-ai-settings/class/' + encodeURIComponent(editingClassId), { method: 'DELETE' });
            const body = await res.json().catch(() => ({}));
            if (typeof showToast === 'function') showToast(body.message || 'Reset', res.ok ? 'success' : 'error');
            modal.remove();
            openAISettingsModal(editingClassId);
        });

        // Pre-select current dashboard language from the user record
        fetch('/user', { credentials: 'include' })
            .then(r => r.ok ? r.json() : null)
            .then(data => {
                if (data && data.user && data.user.preferredLanguage) {
                    const langSelect = document.getElementById('teacher-preferred-language');
                    if (langSelect) langSelect.value = data.user.preferredLanguage;
                }
            })
            .catch(() => {});

        // Event listeners
        document.getElementById('close-ai-settings').onclick = () => modal.remove();
        document.getElementById('cancel-ai-settings').onclick = () => modal.remove();
        document.getElementById('save-ai-settings').onclick = () => saveAISettings(modal);

        // Scaffolding slider update
        const slider = document.getElementById('scaffolding-level');
        slider.oninput = () => {
            document.getElementById('scaffolding-value').textContent = slider.value;
            document.querySelector('.setting-hint').textContent = `Level ${slider.value}: ${getScaffoldingDescription(parseInt(slider.value))}`;
        };

        // Close on background click
        modal.onclick = (e) => {
            if (e.target === modal) modal.remove();
        };
    }

    function getScaffoldingDescription(level) {
        const descriptions = {
            1: 'Student must work mostly independently. Only hints when really stuck.',
            2: 'Occasional guidance. Let students struggle productively before helping.',
            3: 'Balanced support. Provide hints after reasonable effort.',
            4: 'Supportive approach. Guide students through each step.',
            5: 'Maximum scaffolding. Break everything into small steps with lots of encouragement.'
        };
        return descriptions[level] || descriptions[3];
    }

    // Global functions for vocab chips
    window.addVocabChip = function() {
        const input = document.getElementById('new-vocab');
        const value = input.value.trim();
        if (value) {
            const chipsContainer = document.getElementById('vocab-chips');
            const chip = document.createElement('span');
            chip.className = 'vocab-chip';
            chip.innerHTML = `${value}<span class="remove-chip" onclick="removeVocabChip(this)">&times;</span>`;
            chipsContainer.appendChild(chip);
            input.value = '';
        }
    };

    window.removeVocabChip = function(btn) {
        btn.parentElement.remove();
    };

    async function saveAISettings(modal) {
        const saveBtn = document.getElementById('save-ai-settings');
        saveBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Saving...';
        saveBtn.disabled = true;

        // Gather all settings
        const settings = {
            calculatorAccess: document.getElementById('calculator-access').value,
            calculatorNote: document.getElementById('calculator-note').value,
            scaffoldingLevel: parseInt(document.getElementById('scaffolding-level').value),
            vocabularyPreferences: {
                orderOfOperations: document.getElementById('order-of-operations').value,
                customVocabulary: Array.from(document.querySelectorAll('.vocab-chip')).map(chip =>
                    chip.textContent.replace('×', '').trim()
                )
            },
            solutionApproaches: {
                equationSolving: document.getElementById('equation-solving').value,
                fractionOperations: document.getElementById('fraction-operations').value,
                wordProblems: document.getElementById('word-problems').value,
                customApproaches: document.getElementById('custom-approaches').value
            },
            manipulatives: {
                allowed: document.getElementById('manipulatives-allowed').checked,
                preferred: Array.from(document.querySelectorAll('input[name="manipulative"]:checked')).map(cb => cb.value)
            },
            currentTeaching: {
                topic: document.getElementById('current-topic').value,
                approach: document.getElementById('teaching-approach').value,
                pacing: document.getElementById('pacing-notes').value
            },
            responseStyle: {
                encouragementLevel: document.getElementById('encouragement-level').value,
                errorCorrectionStyle: document.getElementById('error-correction').value,
                showWorkRequirement: document.getElementById('show-work').value
            }
        };

        try {
            const response = await csrfFetch('/api/teacher/class-ai-settings' + (editingClassId ? '?classId=' + encodeURIComponent(editingClassId) : ''), {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(settings)
            });

            const result = await response.json();

            if (result.success) {
                // Save dashboard language preference
                const langSelect = document.getElementById('teacher-preferred-language');
                if (langSelect) {
                    const selectedLang = langSelect.value;
                    try {
                        await csrfFetch('/api/user/settings', {
                            method: 'PATCH',
                            headers: { 'Content-Type': 'application/json' },
                            credentials: 'include',
                            body: JSON.stringify({ preferredLanguage: selectedLang })
                        });
                        if (window.MathmatixI18n) {
                            window.MathmatixI18n.setLanguage(selectedLang);
                        }
                    } catch (langErr) {
                        console.error('Error saving language preference:', langErr);
                    }
                }

                if (typeof showToast === 'function') {
                    showToast(editingClassId ? (result.message || 'Saved for this class') : 'AI Settings saved successfully!', 'success');
                } else {
                    alert('Settings saved successfully!');
                }
                modal.remove();
            } else {
                throw new Error(result.message || 'Failed to save settings');
            }
        } catch (error) {
            console.error('Error saving AI settings:', error);
            if (typeof showToast === 'function') {
                showToast('Failed to save settings: ' + error.message, 'error');
            } else {
                alert('Failed to save settings: ' + error.message);
            }
        } finally {
            saveBtn.innerHTML = '<i class="fas fa-save"></i> Save Settings';
            saveBtn.disabled = false;
        }
    }
});

;
/* --- /js/teacher-announcements.js --- */
/**
 * Teacher Announcements - IM/Announcement Style Messaging
 * Allows teachers to send messages to classes or individual students
 */

document.addEventListener('DOMContentLoaded', () => {
    // Elements
    const announcementForm = document.getElementById('announcement-form');
    const targetSelect = document.getElementById('announcement-target');
    const studentSelectContainer = document.getElementById('student-select-container');
    const studentCheckboxes = document.getElementById('student-checkboxes');
    const sentAnnouncementsList = document.getElementById('sent-announcements-list');
    const announcementStatus = document.getElementById('announcement-status');

    let studentsData = [];

    // Initialize when announcements tab is clicked
    const announcementsTab = document.querySelector('[data-tab="announcements"]');
    if (announcementsTab) {
        announcementsTab.addEventListener('click', () => {
            loadStudentsForSelection();
            loadSentAnnouncements();
            loadRecipientOptions();
        });
    }

    // Recipients default to ONE CLASS from this school year — not the whole
    // roster. "All My Students" as the default sent last year's students
    // this year's reminders.
    let recipientOptionsPromise = null;
    function loadRecipientOptions() {
        if (!targetSelect) return Promise.resolve();
        if (targetSelect.dataset.loaded === '1' && recipientOptionsPromise) return recipientOptionsPromise;
        recipientOptionsPromise = buildRecipientOptions();
        return recipientOptionsPromise;
    }
    async function buildRecipientOptions() {
        try {
            const res = await fetch('/api/teacher/classes', { credentials: 'same-origin' });
            const body = res.ok ? await res.json() : {};
            const classes = Array.isArray(body) ? body : (body.classes || []);
            const thisYear = window.TeacherSchoolYear && window.TeacherSchoolYear.currentYear();
            const current = classes.filter(c => !thisYear || c.schoolYear === thisYear);
            const prior = classes.filter(c => thisYear && c.schoolYear !== thisYear);
            const opt = (value, label) => { const o = document.createElement('option'); o.value = value; o.textContent = label; return o; };
            targetSelect.textContent = '';
            const group = (label, list) => {
                if (!list.length) return;
                const g = document.createElement('optgroup');
                g.label = label;
                list.forEach(c => g.appendChild(opt(`code:${c._id}`, `${c.className}${c.period ? ' · ' + c.period : ''} (${c.studentCount})`)));
                targetSelect.appendChild(g);
            };
            group(thisYear ? `Classes ${thisYear}` : 'Classes', current);
            targetSelect.appendChild(opt('class', 'All my current students'));
            targetSelect.appendChild(opt('individual', 'Select students...'));
            group('Earlier years', prior);
            targetSelect.value = current.length ? `code:${current[0]._id}` : 'class';
            targetSelect.dataset.loaded = '1';
            targetSelect.dispatchEvent(new Event('change'));
        } catch (err) {
            console.error('[Announcements] Could not load classes:', err);
        }
    }
    document.addEventListener('mm:class-created', () => {
        if (targetSelect) { targetSelect.dataset.loaded = ''; recipientOptionsPromise = null; loadRecipientOptions(); }
    });

    // Draft a message to specific students, in order: open the tab, wait for
    // the recipient picker to finish loading (it would otherwise reset the
    // choice), switch to individual, tick the students, fill the text.
    // Everything that says "message this student" goes through here.
    window.TeacherAnnouncements = {
        draftTo: async ({ studentIds = [], title = '', body = '' } = {}) => {
            if (announcementsTab) announcementsTab.click();
            await loadRecipientOptions();
            await loadStudentsForSelection();
            targetSelect.value = 'individual';
            targetSelect.dispatchEvent(new Event('change'));
            await loadStudentsForSelection();
            studentIds.forEach(id => {
                const cb = studentCheckboxes.querySelector(`input[value="${CSS.escape(String(id))}"]`);
                if (cb) cb.checked = true;
            });
            const titleEl = document.getElementById('announcement-title');
            const bodyEl = document.getElementById('announcement-body');
            if (titleEl) titleEl.value = title;
            if (bodyEl) { bodyEl.value = body; bodyEl.focus(); }
        }
    };

    // Target selection change handler
    if (targetSelect) {
        targetSelect.addEventListener('change', (e) => {
            if (e.target.value === 'individual') {
                studentSelectContainer.style.display = 'block';
                loadStudentsForSelection();
            } else {
                studentSelectContainer.style.display = 'none';
            }
        });
    }

    // Load students for checkbox selection
    async function loadStudentsForSelection() {
        if (studentsData.length > 0) {
            renderStudentCheckboxes();
            return;
        }

        try {
            const response = await fetch('/api/announcements/teacher/students');
            if (!response.ok) throw new Error('Failed to load students');

            const data = await response.json();
            studentsData = data.students || [];
            renderStudentCheckboxes();
        } catch (error) {
            console.error('[Announcements] Error loading students:', error);
            studentCheckboxes.innerHTML = '<p style="color: #e74c3c;">Failed to load students</p>';
        }
    }

    // Render student checkboxes
    function renderStudentCheckboxes() {
        if (studentsData.length === 0) {
            studentCheckboxes.innerHTML = '<p style="color: #666; font-style: italic;">No students assigned</p>';
            return;
        }

        studentCheckboxes.innerHTML = `
            <div style="margin-bottom: 8px; padding-bottom: 8px; border-bottom: 1px solid #e0e0e0;">
                <label style="cursor: pointer; font-weight: 600;">
                    <input type="checkbox" id="select-all-students" style="margin-right: 8px;">
                    Select All (${studentsData.length})
                </label>
            </div>
            ${studentsData.map(student => `
                <label style="display: block; padding: 6px 0; cursor: pointer; border-bottom: 1px solid #f0f0f0;">
                    <input type="checkbox" class="student-checkbox" value="${student._id}" style="margin-right: 8px;">
                    ${student.firstName} ${student.lastName}
                    <span style="color: #999; font-size: 0.85em;">(${student.username})</span>
                </label>
            `).join('')}
        `;

        // Select all handler
        const selectAllCheckbox = document.getElementById('select-all-students');
        if (selectAllCheckbox) {
            selectAllCheckbox.addEventListener('change', (e) => {
                document.querySelectorAll('.student-checkbox').forEach(cb => {
                    cb.checked = e.target.checked;
                });
            });
        }
    }

    // Form submission
    if (announcementForm) {
        announcementForm.addEventListener('submit', async (e) => {
            e.preventDefault();

            const targetValue = targetSelect.value;
            const isClassCode = targetValue.startsWith('code:');
            const targetType = isClassCode ? 'enrollment_code' : targetValue;
            const enrollmentCodeId = isClassCode ? targetValue.slice(5) : undefined;
            const title = document.getElementById('announcement-title').value.trim();
            const body = document.getElementById('announcement-body').value.trim();
            const priority = document.getElementById('announcement-priority').value;
            const category = document.getElementById('announcement-category').value;

            // Validate
            if (!title || !body) {
                showStatus('Please fill in all required fields', 'error');
                return;
            }

            // Get selected students if individual
            let recipientIds = [];
            if (targetType === 'individual') {
                recipientIds = Array.from(document.querySelectorAll('.student-checkbox:checked'))
                    .map(cb => cb.value);

                if (recipientIds.length === 0) {
                    showStatus('Please select at least one student', 'error');
                    return;
                }
            }

            // Disable form while sending
            const submitBtn = announcementForm.querySelector('button[type="submit"]');
            submitBtn.disabled = true;
            submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Sending...';

            try {
                const response = await csrfFetch('/api/announcements/teacher/send', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        targetType,
                        enrollmentCodeId,
                        recipientIds: targetType === 'individual' ? recipientIds : undefined,
                        title,
                        body,
                        priority,
                        category
                    })
                });

                const data = await response.json();

                if (data.success) {
                    showStatus(`Announcement sent to ${data.announcement.recipientCount} student(s)!`, 'success');
                    announcementForm.reset();
                    studentSelectContainer.style.display = 'none';
                    loadSentAnnouncements();
                } else {
                    showStatus(data.message || 'Failed to send announcement', 'error');
                }
            } catch (error) {
                console.error('[Announcements] Send error:', error);
                showStatus('Error sending announcement. Please try again.', 'error');
            } finally {
                submitBtn.disabled = false;
                submitBtn.innerHTML = '<i class="fas fa-paper-plane"></i> Send Announcement';
            }
        });
    }

    // Load sent announcements
    async function loadSentAnnouncements() {
        if (!sentAnnouncementsList) return;

        sentAnnouncementsList.innerHTML = '<div style="text-align: center; padding: 20px;"><i class="fas fa-spinner fa-spin"></i> Loading...</div>';

        try {
            const response = await fetch('/api/announcements/teacher');
            if (!response.ok) throw new Error('Failed to load announcements');

            const data = await response.json();
            const announcements = data.announcements || [];

            if (announcements.length === 0) {
                sentAnnouncementsList.innerHTML = `
                    <div style="text-align: center; padding: 40px; color: #666;">
                        <i class="fas fa-inbox" style="font-size: 48px; color: #ddd; margin-bottom: 15px;"></i>
                        <p>No announcements sent yet</p>
                        <p style="font-size: 0.9em;">Send your first announcement to your students!</p>
                    </div>
                `;
                return;
            }

            sentAnnouncementsList.innerHTML = announcements.map(a => {
                const date = new Date(a.createdAt);
                const dateStr = date.toLocaleDateString() + ' ' + date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

                const priorityColors = {
                    normal: '#27ae60',
                    important: '#f39c12',
                    urgent: '#e74c3c'
                };

                const categoryIcons = {
                    general: 'fa-info-circle',
                    assignment: 'fa-book',
                    reminder: 'fa-bell',
                    encouragement: 'fa-heart',
                    achievement: 'fa-trophy',
                    event: 'fa-calendar'
                };

                const readPercent = a.totalRecipients > 0
                    ? Math.round((a.readCount / a.totalRecipients) * 100)
                    : 0;

                return `
                    <div class="announcement-card" style="background: white; border-radius: 8px; padding: 15px; margin-bottom: 12px; border-left: 4px solid ${priorityColors[a.priority] || '#27ae60'}; box-shadow: 0 1px 3px rgba(0,0,0,0.1);">
                        <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 8px;">
                            <div style="display: flex; align-items: center; gap: 8px;">
                                <i class="fas ${categoryIcons[a.category] || 'fa-info-circle'}" style="color: ${priorityColors[a.priority]}"></i>
                                <span style="font-weight: 600; color: #333;">${escapeHtml(a.title)}</span>
                            </div>
                            <span style="font-size: 0.8em; color: #999;">${dateStr}</span>
                        </div>
                        <p style="margin: 0 0 10px 0; color: #555; font-size: 0.9em; line-height: 1.5;">${escapeHtml(a.body).substring(0, 150)}${a.body.length > 150 ? '...' : ''}</p>
                        <div style="display: flex; justify-content: space-between; align-items: center;">
                            <div style="display: flex; align-items: center; gap: 15px;">
                                <span style="font-size: 0.8em; color: #666;">
                                    <i class="fas fa-users"></i> ${a.totalRecipients} recipient${a.totalRecipients !== 1 ? 's' : ''}
                                </span>
                                <span style="font-size: 0.8em; color: ${readPercent >= 50 ? '#27ae60' : '#f39c12'};">
                                    <i class="fas fa-eye"></i> ${readPercent}% read
                                </span>
                            </div>
                            <div style="display: flex; gap: 8px;">
                                <button class="btn-icon view-stats-btn" data-id="${a._id}" title="View read stats" style="background: #f5f5f5; border: none; padding: 6px 10px; border-radius: 4px; cursor: pointer;">
                                    <i class="fas fa-chart-bar"></i>
                                </button>
                                <button class="btn-icon delete-announcement-btn" data-id="${a._id}" title="Delete" style="background: #fff5f5; border: none; padding: 6px 10px; border-radius: 4px; cursor: pointer; color: #e74c3c;">
                                    <i class="fas fa-trash"></i>
                                </button>
                            </div>
                        </div>
                    </div>
                `;
            }).join('');

            // Add event listeners for buttons
            document.querySelectorAll('.view-stats-btn').forEach(btn => {
                btn.addEventListener('click', () => viewAnnouncementStats(btn.dataset.id));
            });

            document.querySelectorAll('.delete-announcement-btn').forEach(btn => {
                btn.addEventListener('click', () => deleteAnnouncement(btn.dataset.id));
            });

        } catch (error) {
            console.error('[Announcements] Load error:', error);
            sentAnnouncementsList.innerHTML = '<p style="color: #e74c3c; text-align: center; padding: 20px;">Error loading announcements</p>';
        }
    }

    // View announcement stats
    async function viewAnnouncementStats(announcementId) {
        try {
            const response = await fetch(`/api/announcements/teacher/${announcementId}/stats`);
            const data = await response.json();

            if (!data.success) {
                alert('Failed to load stats: ' + data.message);
                return;
            }

            const stats = data.stats;

            // Create modal
            const modal = document.createElement('div');
            modal.className = 'modal-overlay is-visible';
            modal.style.cssText = 'position: fixed; top: 0; left: 0; width: 100%; height: 100%; background: rgba(0,0,0,0.5); display: flex; justify-content: center; align-items: center; z-index: 10000;';
            modal.innerHTML = `
                <div style="background: white; border-radius: 12px; max-width: 500px; width: 90%; max-height: 80vh; overflow-y: auto;">
                    <div style="padding: 20px; border-bottom: 1px solid #e0e0e0; display: flex; justify-content: space-between; align-items: center;">
                        <h3 style="margin: 0;">Read Statistics</h3>
                        <button class="close-stats-modal" style="background: none; border: none; font-size: 24px; cursor: pointer;">&times;</button>
                    </div>
                    <div style="padding: 20px;">
                        <div style="display: flex; justify-content: space-around; margin-bottom: 20px; text-align: center;">
                            <div>
                                <div style="font-size: 32px; font-weight: 700; color: #27ae60;">${stats.readCount}</div>
                                <div style="color: #666; font-size: 14px;">Read</div>
                            </div>
                            <div>
                                <div style="font-size: 32px; font-weight: 700; color: #e74c3c;">${stats.totalRecipients - stats.readCount}</div>
                                <div style="color: #666; font-size: 14px;">Unread</div>
                            </div>
                            <div>
                                <div style="font-size: 32px; font-weight: 700; color: #667eea;">${stats.readPercentage}%</div>
                                <div style="color: #666; font-size: 14px;">Read Rate</div>
                            </div>
                        </div>

                        <h4 style="margin: 20px 0 10px; font-size: 14px; color: #333;">Recipients</h4>
                        <div style="max-height: 300px; overflow-y: auto;">
                            ${stats.recipients.map(r => `
                                <div style="display: flex; justify-content: space-between; align-items: center; padding: 10px; border-bottom: 1px solid #f0f0f0;">
                                    <span>${r.firstName} ${r.lastName}</span>
                                    ${r.hasRead
                                        ? `<span style="color: #27ae60; font-size: 12px;"><i class="fas fa-check-circle"></i> Read ${new Date(r.readAt).toLocaleString()}</span>`
                                        : '<span style="color: #999; font-size: 12px;"><i class="fas fa-clock"></i> Not read</span>'
                                    }
                                </div>
                            `).join('')}
                        </div>
                    </div>
                </div>
            `;

            document.body.appendChild(modal);

            modal.querySelector('.close-stats-modal').addEventListener('click', () => modal.remove());
            modal.addEventListener('click', (e) => {
                if (e.target === modal) modal.remove();
            });

        } catch (error) {
            console.error('[Announcements] Stats error:', error);
            alert('Error loading statistics');
        }
    }

    // Delete announcement
    async function deleteAnnouncement(announcementId) {
        if (!confirm('Are you sure you want to delete this announcement?')) return;

        try {
            const response = await csrfFetch(`/api/announcements/teacher/${announcementId}`, {
                method: 'DELETE'
            });

            const data = await response.json();

            if (data.success) {
                loadSentAnnouncements();
            } else {
                alert('Failed to delete: ' + data.message);
            }
        } catch (error) {
            console.error('[Announcements] Delete error:', error);
            alert('Error deleting announcement');
        }
    }

    // Show status message
    function showStatus(message, type) {
        if (!announcementStatus) return;

        announcementStatus.style.display = 'block';
        announcementStatus.style.padding = '12px';
        announcementStatus.style.borderRadius = '6px';
        announcementStatus.style.textAlign = 'center';

        if (type === 'success') {
            announcementStatus.style.background = '#d4edda';
            announcementStatus.style.color = '#155724';
            announcementStatus.innerHTML = `<i class="fas fa-check-circle"></i> ${message}`;
        } else {
            announcementStatus.style.background = '#f8d7da';
            announcementStatus.style.color = '#721c24';
            announcementStatus.innerHTML = `<i class="fas fa-exclamation-circle"></i> ${message}`;
        }

        setTimeout(() => {
            announcementStatus.style.display = 'none';
        }, 5000);
    }

    // HTML escape helper
    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }
});

;
/* --- /js/teacher-messaging.js --- */
/**
 * Teacher Messaging - Parent Communication
 * Handles teacher-parent messaging through the Messages tab
 */

document.addEventListener('DOMContentLoaded', () => {
    const conversationsList = document.getElementById('conversations-list');
    const messageThread = document.getElementById('message-thread');
    const messageThreadHeader = document.getElementById('message-thread-header');
    const messageCompose = document.getElementById('message-compose');
    const messageReplyInput = document.getElementById('message-reply-input');
    const sendReplyBtn = document.getElementById('send-reply-btn');
    const unreadBadge = document.getElementById('unread-messages-badge');

    let currentConversationUserId = null;
    let conversations = [];

    // Initialize when messages tab is clicked
    const messagesTab = document.querySelector('[data-tab="messages"]');
    if (messagesTab) {
        messagesTab.addEventListener('click', () => {
            loadConversations();
            loadUnreadCount();
        });
    }

    // Load unread count on page load
    loadUnreadCount();

    // Load conversations list
    async function loadConversations() {
        if (!conversationsList) return;

        conversationsList.innerHTML = '<div style="text-align: center; padding: 20px;"><i class="fas fa-spinner fa-spin"></i></div>';

        try {
            const response = await fetch('/api/messages/conversations');
            if (!response.ok) throw new Error('Failed to load conversations');

            const data = await response.json();
            conversations = data.conversations || [];

            if (conversations.length === 0) {
                conversationsList.innerHTML = `
                    <div style="text-align: center; padding: 30px; color: #666;">
                        <i class="fas fa-comments" style="font-size: 32px; color: #ddd; margin-bottom: 10px;"></i>
                        <p style="margin: 0;">No conversations yet</p>
                        <p style="font-size: 0.85em; margin-top: 5px;">Messages from parents will appear here</p>
                    </div>
                `;
                return;
            }

            conversationsList.innerHTML = conversations.map(conv => {
                const participant = conv.participant;
                const lastMsg = conv.lastMessage;
                const unread = conv.unreadCount > 0;

                return `
                    <div class="conversation-item ${unread ? 'unread' : ''}" data-user-id="${participant._id}"
                         style="padding: 12px; cursor: pointer; border-bottom: 1px solid #f0f0f0; ${unread ? 'background: #f0f8ff;' : ''} transition: background 0.2s;">
                        <div style="display: flex; justify-content: space-between; align-items: flex-start;">
                            <div>
                                <div style="font-weight: ${unread ? '700' : '500'}; color: #333;">
                                    ${participant.firstName} ${participant.lastName}
                                </div>
                                <div style="font-size: 0.85em; color: #999;">${participant.role}</div>
                            </div>
                            ${unread ? `<span style="background: #e74c3c; color: white; padding: 2px 8px; border-radius: 12px; font-size: 11px; font-weight: 600;">${conv.unreadCount}</span>` : ''}
                        </div>
                        <div style="font-size: 0.9em; color: #666; margin-top: 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                            ${lastMsg.isFromMe ? '<i class="fas fa-reply" style="color: #999; margin-right: 4px;"></i>' : ''}
                            ${escapeHtml(lastMsg.body)}
                        </div>
                        <div style="font-size: 0.75em; color: #999; margin-top: 4px;">
                            ${formatTimeAgo(new Date(lastMsg.createdAt))}
                        </div>
                    </div>
                `;
            }).join('');

            // Add click handlers
            document.querySelectorAll('.conversation-item').forEach(item => {
                item.addEventListener('click', () => {
                    loadMessageThread(item.dataset.userId);
                    document.querySelectorAll('.conversation-item').forEach(i => i.style.background = '');
                    item.style.background = '#e8f4f8';
                });

                item.addEventListener('mouseenter', () => {
                    if (!item.classList.contains('unread')) {
                        item.style.background = '#f5f5f5';
                    }
                });

                item.addEventListener('mouseleave', () => {
                    if (item.dataset.userId !== currentConversationUserId) {
                        item.style.background = item.classList.contains('unread') ? '#f0f8ff' : '';
                    }
                });
            });

        } catch (error) {
            console.error('[Messaging] Load conversations error:', error);
            conversationsList.innerHTML = '<p style="color: #e74c3c; text-align: center;">Error loading conversations</p>';
        }
    }

    // Load message thread
    async function loadMessageThread(userId) {
        if (!messageThread) return;

        currentConversationUserId = userId;
        messageThread.innerHTML = '<div style="text-align: center; padding: 40px;"><i class="fas fa-spinner fa-spin"></i></div>';

        try {
            const response = await fetch(`/api/messages/with/${userId}`);
            if (!response.ok) throw new Error('Failed to load messages');

            const data = await response.json();
            const messages = data.messages || [];
            const otherUser = data.otherUser;

            // Update header
            if (messageThreadHeader) {
                messageThreadHeader.innerHTML = `
                    <i class="fas fa-user"></i> ${otherUser.firstName} ${otherUser.lastName}
                    <span style="font-size: 0.85em; color: #999; margin-left: 10px;">(${otherUser.role})</span>
                `;
            }

            // Render messages
            if (messages.length === 0) {
                messageThread.innerHTML = '<p style="color: #666; text-align: center; padding: 40px;">No messages in this conversation yet.</p>';
            } else {
                messageThread.innerHTML = messages.map(msg => {
                    const isMe = msg.isFromMe;
                    const time = new Date(msg.createdAt).toLocaleString();

                    return `
                        <div style="display: flex; flex-direction: column; align-items: ${isMe ? 'flex-end' : 'flex-start'}; margin-bottom: 16px;">
                            <div style="max-width: 70%; padding: 12px 16px; border-radius: ${isMe ? '18px 18px 4px 18px' : '18px 18px 18px 4px'}; background: ${isMe ? 'linear-gradient(135deg, #27ae60, #16a085)' : '#f5f5f5'}; color: ${isMe ? 'white' : '#333'}; box-shadow: 0 1px 3px rgba(0,0,0,0.1);">
                                ${msg.subject ? `<div style="font-weight: 600; margin-bottom: 6px; font-size: 0.9em;">${escapeHtml(msg.subject)}</div>` : ''}
                                <div style="line-height: 1.5;">${escapeHtml(msg.body)}</div>
                            </div>
                            <div style="font-size: 0.75em; color: #999; margin-top: 4px;">
                                ${time}
                                ${isMe && msg.status === 'read' ? '<i class="fas fa-check-double" style="color: #27ae60; margin-left: 4px;"></i>' : ''}
                            </div>
                        </div>
                    `;
                }).join('');

                // Scroll to bottom
                messageThread.scrollTop = messageThread.scrollHeight;
            }

            // Show compose area
            if (messageCompose) {
                messageCompose.style.display = 'block';
            }

            // Refresh unread count
            loadUnreadCount();
            loadConversations();

        } catch (error) {
            console.error('[Messaging] Load thread error:', error);
            messageThread.innerHTML = '<p style="color: #e74c3c; text-align: center; padding: 40px;">Error loading messages</p>';
        }
    }

    // Send reply
    if (sendReplyBtn && messageReplyInput) {
        sendReplyBtn.addEventListener('click', sendReply);
        messageReplyInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                sendReply();
            }
        });
    }

    async function sendReply() {
        if (!currentConversationUserId) return;

        const body = messageReplyInput.value.trim();
        if (!body) return;

        sendReplyBtn.disabled = true;
        sendReplyBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';

        try {
            const response = await csrfFetch('/api/messages/send', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    recipientId: currentConversationUserId,
                    body
                })
            });

            const data = await response.json();

            if (data.success) {
                messageReplyInput.value = '';
                loadMessageThread(currentConversationUserId);
            } else {
                alert('Failed to send message: ' + data.message);
            }
        } catch (error) {
            console.error('[Messaging] Send error:', error);
            alert('Error sending message');
        } finally {
            sendReplyBtn.disabled = false;
            sendReplyBtn.innerHTML = '<i class="fas fa-paper-plane"></i>';
        }
    }

    // Load unread count
    async function loadUnreadCount() {
        try {
            const response = await fetch('/api/messages/unread-count');
            if (!response.ok) return;

            const data = await response.json();
            const count = data.unreadCount || 0;

            if (unreadBadge) {
                if (count > 0) {
                    unreadBadge.textContent = count > 99 ? '99+' : count;
                    unreadBadge.style.display = 'inline-block';
                } else {
                    unreadBadge.style.display = 'none';
                }
            }
        } catch (error) {
            console.error('[Messaging] Unread count error:', error);
        }
    }

    // Helper: format time ago
    function formatTimeAgo(date) {
        const seconds = Math.floor((Date.now() - date) / 1000);
        if (seconds < 60) return 'Just now';
        const minutes = Math.floor(seconds / 60);
        if (minutes < 60) return `${minutes}m ago`;
        const hours = Math.floor(minutes / 60);
        if (hours < 24) return `${hours}h ago`;
        const days = Math.floor(hours / 24);
        if (days === 1) return 'Yesterday';
        if (days < 7) return `${days}d ago`;
        return date.toLocaleDateString();
    }

    // Helper: escape HTML
    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    // Poll for new messages every 30 seconds
    setInterval(() => {
        loadUnreadCount();
        if (document.querySelector('#messages-tab.active')) {
            loadConversations();
        }
    }, 30000);
});

;
/* --- /js/guided-tour.js?v=20260728 --- */
/**
 * Guided Tour System - Reusable Onboarding Tours for MATHMATIX AI
 *
 * Usage:
 *   const tour = new GuidedTour('teacher-dashboard', teacherTourSteps);
 *   tour.start();
 *
 * Tour steps format:
 *   [{
 *     element: '#element-selector',  // CSS selector for the target element
 *     title: 'Step Title',
 *     content: 'Description of this feature...',
 *     position: 'bottom',  // 'top', 'bottom', 'left', 'right'
 *     highlight: true,     // Whether to spotlight the element
 *     action: () => {}     // Optional callback when step is shown
 *   }]
 */

class GuidedTour {
    constructor(tourId, steps, options = {}) {
        this.tourId = tourId;
        this.steps = steps;
        this.currentStep = 0;
        this.isActive = false;

        // Options
        this.options = {
            onComplete: options.onComplete || null,
            onSkip: options.onSkip || null,
            showProgress: options.showProgress !== false,
            allowSkip: options.allowSkip !== false,
            overlayOpacity: options.overlayOpacity || 0.75,
            primaryColor: options.primaryColor || '#667eea',
            storageKey: options.storageKey || `tour_completed_${tourId}`
        };

        // Elements
        this.overlay = null;
        this.tooltip = null;
        this.spotlight = null;

        // Bind methods
        this.handleKeydown = this.handleKeydown.bind(this);
        this.handleResize = this.handleResize.bind(this);
    }

    // Check if tour has been completed
    hasCompleted() {
        return StorageUtils.local.getItem(this.options.storageKey) === 'true';
    }

    // Mark tour as completed
    markCompleted() {
        StorageUtils.local.setItem(this.options.storageKey, 'true');
    }

    // Reset tour completion status
    reset() {
        StorageUtils.local.removeItem(this.options.storageKey);
    }

    // Start the tour
    start(forceRestart = false) {
        if (this.hasCompleted() && !forceRestart) {
            console.log(`[GuidedTour] Tour "${this.tourId}" already completed. Use start(true) to force restart.`);
            return false;
        }

        if (this.steps.length === 0) {
            console.warn('[GuidedTour] No steps defined for tour');
            return false;
        }

        this.isActive = true;
        this.currentStep = 0;
        this.createOverlay();
        this.createTooltip();
        this.showStep(0);

        // Add event listeners
        document.addEventListener('keydown', this.handleKeydown);
        window.addEventListener('resize', this.handleResize);

        return true;
    }

    // Create the overlay and spotlight
    createOverlay() {
        // Main overlay
        this.overlay = document.createElement('div');
        this.overlay.className = 'guided-tour-overlay';
        this.overlay.innerHTML = `
            <svg class="guided-tour-spotlight-svg" width="100%" height="100%">
                <defs>
                    <mask id="spotlight-mask">
                        <rect width="100%" height="100%" fill="white"/>
                        <rect class="spotlight-cutout" x="0" y="0" width="0" height="0" rx="8" fill="black"/>
                    </mask>
                </defs>
                <rect width="100%" height="100%" fill="rgba(0,0,0,${this.options.overlayOpacity})" mask="url(#spotlight-mask)"/>
            </svg>
        `;
        document.body.appendChild(this.overlay);

        // Add styles if not already present
        if (!document.getElementById('guided-tour-styles')) {
            const styles = document.createElement('style');
            styles.id = 'guided-tour-styles';
            styles.textContent = `
                .guided-tour-overlay {
                    position: fixed;
                    top: 0;
                    left: 0;
                    width: 100%;
                    height: 100%;
                    z-index: 99998;
                    pointer-events: none;
                }

                .guided-tour-spotlight-svg {
                    width: 100%;
                    height: 100%;
                }

                .spotlight-cutout {
                    transition: all 0.3s ease;
                }

                .guided-tour-tooltip {
                    position: fixed;
                    z-index: 99999;
                    background: white;
                    border-radius: 12px;
                    box-shadow: 0 10px 40px rgba(0,0,0,0.2);
                    max-width: 360px;
                    min-width: 280px;
                    pointer-events: auto;
                    animation: tooltipFadeIn 0.3s ease;
                }

                @keyframes tooltipFadeIn {
                    from { opacity: 0; transform: translateY(10px); }
                    to { opacity: 1; transform: translateY(0); }
                }

                .guided-tour-tooltip-header {
                    padding: 16px 20px 12px;
                    border-bottom: 1px solid #f0f0f0;
                }

                .guided-tour-tooltip-title {
                    margin: 0;
                    font-size: 18px;
                    font-weight: 600;
                    color: #2c3e50;
                }

                .guided-tour-tooltip-content {
                    padding: 16px 20px;
                    font-size: 14px;
                    line-height: 1.6;
                    color: #555;
                }

                .guided-tour-tooltip-footer {
                    padding: 12px 20px 16px;
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                    border-top: 1px solid #f0f0f0;
                }

                .guided-tour-progress {
                    font-size: 12px;
                    color: #999;
                }

                .guided-tour-progress-dots {
                    display: flex;
                    gap: 6px;
                    margin-top: 4px;
                }

                .guided-tour-progress-dot {
                    width: 8px;
                    height: 8px;
                    border-radius: 50%;
                    background: #e0e0e0;
                    transition: background 0.2s;
                }

                .guided-tour-progress-dot.active {
                    background: ${this.options.primaryColor};
                }

                .guided-tour-progress-dot.completed {
                    background: #27ae60;
                }

                .guided-tour-buttons {
                    display: flex;
                    gap: 10px;
                }

                .guided-tour-btn {
                    padding: 8px 16px;
                    border-radius: 6px;
                    font-size: 14px;
                    font-weight: 500;
                    cursor: pointer;
                    transition: all 0.2s;
                    border: none;
                }

                .guided-tour-btn-secondary {
                    background: #f5f5f5;
                    color: #666;
                }

                .guided-tour-btn-secondary:hover {
                    background: #e8e8e8;
                }

                .guided-tour-btn-primary {
                    background: ${this.options.primaryColor};
                    color: white;
                }

                .guided-tour-btn-primary:hover {
                    opacity: 0.9;
                }

                .guided-tour-btn-skip {
                    background: transparent;
                    color: #999;
                    padding: 8px 12px;
                }

                .guided-tour-btn-skip:hover {
                    color: #666;
                }

                .guided-tour-tooltip-arrow {
                    position: absolute;
                    width: 16px;
                    height: 16px;
                    background: white;
                    transform: rotate(45deg);
                    box-shadow: -2px -2px 4px rgba(0,0,0,0.05);
                }

                .guided-tour-tooltip-arrow.bottom { top: -8px; }
                .guided-tour-tooltip-arrow.top { bottom: -8px; }
                .guided-tour-tooltip-arrow.left { right: -8px; }
                .guided-tour-tooltip-arrow.right { left: -8px; }

                /* Highlighted element gets higher z-index */
                .guided-tour-highlighted {
                    position: relative;
                    z-index: 99997 !important;
                    pointer-events: auto;
                }

                /* Pulse animation for highlighted elements */
                .guided-tour-pulse {
                    animation: tourPulse 2s infinite;
                }

                @keyframes tourPulse {
                    0%, 100% { box-shadow: 0 0 0 0 rgba(102, 126, 234, 0.4); }
                    50% { box-shadow: 0 0 0 10px rgba(102, 126, 234, 0); }
                }
            `;
            document.head.appendChild(styles);
        }
    }

    // Create the tooltip
    createTooltip() {
        this.tooltip = document.createElement('div');
        this.tooltip.className = 'guided-tour-tooltip';
        document.body.appendChild(this.tooltip);
    }

    // Show a specific step
    showStep(index) {
        if (index < 0 || index >= this.steps.length) return;

        const step = this.steps[index];
        const element = document.querySelector(step.element);

        // Element not found or not visible (e.g. inside collapsed sidebar)
        if (!element || (element.offsetParent === null && getComputedStyle(element).position !== 'fixed')) {
            console.warn(`[GuidedTour] Element not found or hidden: ${step.element}`);
            // Skip this step only — don't chain-complete the entire tour
            this._skipStep(index);
            return;
        }

        this.currentStep = index;

        // Remove highlight from previous element
        document.querySelectorAll('.guided-tour-highlighted, .guided-tour-pulse').forEach(el => {
            el.classList.remove('guided-tour-highlighted', 'guided-tour-pulse');
        });

        // Highlight current element
        if (step.highlight !== false) {
            element.classList.add('guided-tour-highlighted');
            if (step.pulse !== false) {
                element.classList.add('guided-tour-pulse');
            }
        }

        // Scroll element into view
        element.scrollIntoView({ behavior: 'smooth', block: 'center' });

        // Update spotlight
        setTimeout(() => {
            this.updateSpotlight(element);
            this.updateTooltip(step, element);

            // Call step action if defined
            if (step.action && typeof step.action === 'function') {
                step.action(element, this);
            }
        }, 300);
    }

    // Skip a missing/hidden step without chain-completing the tour.
    // Finds the next visible step forward; if none, tries backward; if none at all, completes.
    _skipStep(fromIndex) {
        // Try forward
        for (let i = fromIndex + 1; i < this.steps.length; i++) {
            const el = document.querySelector(this.steps[i].element);
            if (el && (el.offsetParent !== null || getComputedStyle(el).position === 'fixed')) {
                this.showStep(i);
                return;
            }
        }
        // Try backward (wrap around to earlier steps we haven't shown)
        for (let i = fromIndex - 1; i >= 0; i--) {
            if (i === this.currentStep) continue; // don't re-show current
            const el = document.querySelector(this.steps[i].element);
            if (el && (el.offsetParent !== null || getComputedStyle(el).position === 'fixed')) {
                this.showStep(i);
                return;
            }
        }
        // No visible steps at all — complete
        this.complete();
    }

    // Update the spotlight cutout
    updateSpotlight(element) {
        const rect = element.getBoundingClientRect();
        const padding = 8;

        const cutout = this.overlay.querySelector('.spotlight-cutout');
        cutout.setAttribute('x', rect.left - padding);
        cutout.setAttribute('y', rect.top - padding);
        cutout.setAttribute('width', rect.width + padding * 2);
        cutout.setAttribute('height', rect.height + padding * 2);
    }

    // Update the tooltip content and position
    updateTooltip(step, element) {
        const rect = element.getBoundingClientRect();
        const position = step.position || 'bottom';

        // Build progress dots
        let progressHtml = '';
        if (this.options.showProgress) {
            const dots = this.steps.map((_, i) => {
                let cls = 'guided-tour-progress-dot';
                if (i < this.currentStep) cls += ' completed';
                if (i === this.currentStep) cls += ' active';
                return `<div class="${cls}"></div>`;
            }).join('');
            progressHtml = `
                <div class="guided-tour-progress">
                    <span>Step ${this.currentStep + 1} of ${this.steps.length}</span>
                    <div class="guided-tour-progress-dots">${dots}</div>
                </div>
            `;
        }

        // Build buttons
        const isFirst = this.currentStep === 0;
        const isLast = this.currentStep === this.steps.length - 1;

        let buttonsHtml = '<div class="guided-tour-buttons">';
        if (!isFirst) {
            buttonsHtml += '<button class="guided-tour-btn guided-tour-btn-secondary" data-action="prev">Back</button>';
        }
        if (this.options.allowSkip && !isLast) {
            buttonsHtml += '<button class="guided-tour-btn guided-tour-btn-skip" data-action="skip">Skip Tour</button>';
        }
        buttonsHtml += `<button class="guided-tour-btn guided-tour-btn-primary" data-action="${isLast ? 'complete' : 'next'}">${isLast ? 'Finish' : 'Next'}</button>`;
        buttonsHtml += '</div>';

        // Set tooltip content
        this.tooltip.innerHTML = `
            <div class="guided-tour-tooltip-arrow ${position}"></div>
            <div class="guided-tour-tooltip-header">
                <h3 class="guided-tour-tooltip-title">${step.title}</h3>
            </div>
            <div class="guided-tour-tooltip-content">
                ${step.content}
            </div>
            <div class="guided-tour-tooltip-footer">
                ${progressHtml}
                ${buttonsHtml}
            </div>
        `;

        // Add button listeners
        this.tooltip.querySelectorAll('[data-action]').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const button = e.target.closest('[data-action]');
                if (!button) return;
                const action = button.dataset.action;
                if (action === 'next') this.next();
                else if (action === 'prev') this.prev();
                else if (action === 'skip') this.skip();
                else if (action === 'complete') this.complete();
            });
        });

        // Position tooltip
        this.positionTooltip(rect, position);
    }

    // Position the tooltip relative to the target element
    positionTooltip(targetRect, position) {
        const tooltip = this.tooltip;
        const tooltipRect = tooltip.getBoundingClientRect();
        const padding = 16;
        const arrowSize = 8;

        let top, left;

        switch (position) {
            case 'top':
                top = targetRect.top - tooltipRect.height - padding - arrowSize;
                left = targetRect.left + (targetRect.width / 2) - (tooltipRect.width / 2);
                break;
            case 'bottom':
                top = targetRect.bottom + padding + arrowSize;
                left = targetRect.left + (targetRect.width / 2) - (tooltipRect.width / 2);
                break;
            case 'left':
                top = targetRect.top + (targetRect.height / 2) - (tooltipRect.height / 2);
                left = targetRect.left - tooltipRect.width - padding - arrowSize;
                break;
            case 'right':
                top = targetRect.top + (targetRect.height / 2) - (tooltipRect.height / 2);
                left = targetRect.right + padding + arrowSize;
                break;
            default:
                top = targetRect.bottom + padding;
                left = targetRect.left;
        }

        // Keep tooltip on screen
        const viewportWidth = window.innerWidth;
        const viewportHeight = window.innerHeight;

        if (left < padding) left = padding;
        if (left + tooltipRect.width > viewportWidth - padding) {
            left = viewportWidth - tooltipRect.width - padding;
        }
        if (top < padding) top = padding;
        if (top + tooltipRect.height > viewportHeight - padding) {
            top = viewportHeight - tooltipRect.height - padding;
        }

        tooltip.style.top = `${top}px`;
        tooltip.style.left = `${left}px`;

        // Position arrow
        const arrow = tooltip.querySelector('.guided-tour-tooltip-arrow');
        if (arrow) {
            const arrowOffset = Math.min(
                Math.max(20, targetRect.left + targetRect.width / 2 - left),
                tooltipRect.width - 20
            );

            if (position === 'top' || position === 'bottom') {
                arrow.style.left = `${arrowOffset}px`;
            } else {
                arrow.style.top = `${Math.min(Math.max(20, targetRect.top + targetRect.height / 2 - top), tooltipRect.height - 20)}px`;
            }
        }
    }

    // Go to next step (skips hidden elements automatically)
    next() {
        if (this.currentStep < this.steps.length - 1) {
            this.showStep(this.currentStep + 1);
        } else {
            this.complete();
        }
    }

    // Go to previous step (skips hidden elements automatically)
    prev() {
        // Find the nearest previous visible step
        for (let i = this.currentStep - 1; i >= 0; i--) {
            const el = document.querySelector(this.steps[i].element);
            if (el && (el.offsetParent !== null || getComputedStyle(el).position === 'fixed')) {
                this.showStep(i);
                return;
            }
        }
    }

    // Skip the tour
    skip() {
        this.cleanup();
        if (this.options.onSkip) {
            this.options.onSkip(this.currentStep);
        }
    }

    // Complete the tour
    complete() {
        this.markCompleted();
        saveTourOutcome(true);
        this.cleanup();
        if (this.options.onComplete) {
            this.options.onComplete();
        }
    }

    // Clean up tour elements
    cleanup() {
        this.isActive = false;

        // Remove elements
        if (this.overlay) {
            this.overlay.remove();
            this.overlay = null;
        }
        if (this.tooltip) {
            this.tooltip.remove();
            this.tooltip = null;
        }

        // Remove highlights
        document.querySelectorAll('.guided-tour-highlighted, .guided-tour-pulse').forEach(el => {
            el.classList.remove('guided-tour-highlighted', 'guided-tour-pulse');
        });

        // Remove event listeners
        document.removeEventListener('keydown', this.handleKeydown);
        window.removeEventListener('resize', this.handleResize);
    }

    // Handle keyboard navigation
    handleKeydown(e) {
        if (!this.isActive) return;

        switch (e.key) {
            case 'ArrowRight':
            case 'Enter':
                e.preventDefault();
                this.next();
                break;
            case 'ArrowLeft':
                e.preventDefault();
                this.prev();
                break;
            case 'Escape':
                e.preventDefault();
                this.skip();
                break;
        }
    }

    // Handle window resize
    handleResize() {
        if (!this.isActive) return;

        const step = this.steps[this.currentStep];
        const element = document.querySelector(step.element);
        if (element) {
            this.updateSpotlight(element);
            this.positionTooltip(element.getBoundingClientRect(), step.position || 'bottom');
        }
    }
}

// Export for use
window.GuidedTour = GuidedTour;


// ============================================
// PREDEFINED TOUR CONFIGURATIONS
// ============================================

// Teacher Dashboard Tour
window.teacherDashboardTour = [
    {
        element: '.class-overview',
        title: 'Class Overview',
        content: 'See your entire class at a glance. Track active students, those needing attention, and overall progress metrics.',
        position: 'bottom'
    },
    {
        element: '#student-search',
        title: 'Search & Filter',
        content: 'Quickly find students by name or filter by status (active, struggling, inactive).',
        position: 'bottom'
    },
    {
        element: '.student-card',
        title: 'Student Cards',
        content: 'Each card shows key metrics: level, XP, last login, and weekly activity. Click a name for full details.',
        position: 'right'
    },
    {
        element: '.view-as-student-btn',
        title: 'View as Student',
        content: 'See exactly what your students see. Great for troubleshooting or understanding their experience.',
        position: 'top'
    },
    {
        element: '.view-iep-btn',
        title: 'IEP Management',
        content: 'Manage Individualized Education Plans with accommodations, goals, and progress tracking.',
        position: 'top'
    },
    {
        element: '[data-tab="announcements"]',
        title: 'Send Announcements',
        content: 'Send instant messages to your entire class or individual students. They\'ll see them right in their dashboard.',
        position: 'bottom'
    },
    {
        element: '[data-tab="messages"]',
        title: 'Parent Messaging',
        content: 'Communicate directly with parents about their child\'s progress, concerns, or achievements.',
        position: 'bottom'
    },
    {
        element: '#qa-export-progress',
        title: 'Export Data',
        content: 'Download student progress data as a CSV for reports or grade books.',
        position: 'left'
    }
];

// Parent Dashboard Tour
window.parentDashboardTour = [
    {
        element: '.child-card',
        title: 'Your Child\'s Progress',
        content: 'See detailed progress for each linked child, including level, XP, recent sessions, and IEP goals.',
        position: 'right'
    },
    {
        element: '.view-as-child-btn',
        title: 'View as Your Child',
        content: 'Experience exactly what your child sees when they use MATHMATIX AI. Great for understanding their learning journey.',
        position: 'top'
    },
    {
        element: '#childSelector',
        title: 'Ask About Progress',
        content: 'Select a child and ask questions about their math progress. The AI will give you personalized insights.',
        position: 'bottom'
    },
    {
        element: '.helper-btn',
        title: 'Quick Questions',
        content: 'Click these buttons to quickly ask common questions about your child\'s learning.',
        position: 'top'
    },
    {
        element: '#parent-learning-center',
        title: 'Parent Courses',
        content: 'Enroll in free mini-courses designed to help you understand the math your child is learning. Lessons are short, conversational, and built for busy parents.',
        position: 'right'
    },
    {
        element: '#send-weekly-report-btn',
        title: 'Email Reports',
        content: 'Get detailed progress reports sent directly to your email.',
        position: 'left'
    },
    {
        element: '#generate-code-btn',
        title: 'Link More Children',
        content: 'Generate a code to link additional children to your parent account.',
        position: 'bottom'
    }
];

// Student Dashboard Tour
window.studentDashboardTour = [
    {
        element: '#user-input',
        title: 'Your AI Tutor',
        content: 'This is your personal math tutor! Type a question here to get help with homework, practice new skills, or explore math topics.',
        position: 'top'
    },
    {
        element: '#drawer-daily-quests-container',
        title: 'Daily Quests',
        content: 'Complete quests every day to earn XP and build your streak! Consistency is key to mastering math.',
        position: 'right'
    },
    {
        element: '#cr-xp-meter',
        title: 'Your Progress',
        content: 'Track your XP and level here. The more you practice, the higher you\'ll climb!',
        position: 'bottom'
    },
    {
        element: '#drawer-leaderboard-table',
        title: 'Leaderboard',
        content: 'See how you stack up against your classmates! Earn XP to climb the ranks.',
        position: 'right'
    },
    {
        element: '#open-settings-modal-btn',
        title: 'Choose Your Tutor',
        content: 'Open Settings to pick a different AI tutor. Each tutor has its own personality and teaching style!',
        position: 'bottom'
    },
    {
        element: '#camera-button',
        title: 'Show Your Work',
        content: 'Snap a photo or upload a PDF of your handwritten work and get instant feedback and grading. Unlimited with Mathmatix+!',
        position: 'top'
    }
];

// Admin Dashboard Tour
window.adminDashboardTour = [
    {
        element: '.left-sidebar',
        title: 'System Status',
        content: 'Database health, AI service status, and the top-students leaderboard at a glance.',
        position: 'right'
    },
    {
        element: '#userStatCards',
        title: 'User Management',
        content: 'User counts by role, with the full searchable user list below. Edit accounts, assign teachers, and link parents.',
        position: 'bottom'
    },
    {
        element: '#openTeacherSetupBtn',
        title: 'Add Teachers',
        content: 'Create teacher accounts and generate enrollment codes for their classes.',
        position: 'bottom'
    },
    {
        element: '#openRosterImportBtn',
        title: 'Import Rosters',
        content: 'Bulk-import students from a CSV roster and assign them to teachers in one pass.',
        position: 'bottom'
    },
    {
        element: '#openBulkEmailBtn',
        title: 'Bulk Email',
        content: 'Send emails to all students, parents, or teachers. Great for announcements and newsletters.',
        position: 'bottom'
    }
];


// ============================================
// AUTO-START TOUR FOR NEW USERS
// ============================================

document.addEventListener('DOMContentLoaded', () => {
    // Detect which dashboard we're on and offer tour
    const path = window.location.pathname;

    let tourConfig = null;
    let tourId = null;

    if (path.includes('teacher-dashboard')) {
        tourConfig = window.teacherDashboardTour;
        tourId = 'teacher-dashboard';
    } else if (path.includes('parent-dashboard')) {
        tourConfig = window.parentDashboardTour;
        tourId = 'parent-dashboard';
    } else if (path.includes('student-dashboard') || path.includes('chat.html')) {
        tourConfig = window.studentDashboardTour;
        tourId = 'student-dashboard';
    } else if (path.includes('admin-dashboard')) {
        tourConfig = window.adminDashboardTour;
        tourId = 'admin-dashboard';
    }

    if (tourConfig && tourId) {
        const tour = new GuidedTour(tourId, tourConfig, {
            onComplete: () => {
                showTourCompletionMessage();
            }
        });

        // Offer the tour only to someone who has never seen one. "Seen" lives
        // on the SERVER (tourCompleted / tourDismissed on the user): the local
        // flag alone was wiped by logout.js's localStorage.clear(), so the
        // "Welcome! New here?" prompt came back after every sign-in (student
        // audit, 2026-10-15). On the chat page tour.js owns the first-run tour
        // (it reads the same server flags), so this one never auto-prompts
        // there — the two used to stack for a genuinely new student.
        const onChatPage = path.includes('chat.html');
        if (!tour.hasCompleted() && !onChatPage) {
            serverTourSeen().then((seen) => {
                if (seen) { tour.markCompleted(); return; }
                setTimeout(() => showTourPrompt(tour), 1500);
            });
        }

        // Add "Help" button to trigger tour manually
        addTourButton(tour);
    }
});

// Has this user already seen (finished or dismissed) a tour? Fails closed:
// if the status can't be read, don't nag.
function serverTourSeen() {
    return fetch('/api/user/tour-status', { credentials: 'include' })
        .then((r) => (r.ok ? r.json() : { tourDismissed: true }))
        .then((d) => !!(d.tourCompleted || d.tourDismissed))
        .catch(() => true);
}

// Record the outcome server-side so it survives logout (which clears
// localStorage) and follows the user to other devices.
function saveTourOutcome(completed) {
    const f = typeof window.csrfFetch === 'function' ? window.csrfFetch : fetch;
    f('/api/user/tour-complete', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ completed: !!completed, dismissed: !completed })
    }).catch(() => { /* the local flag still holds for this browser */ });
}

// Distance to keep floating tour UI above the bottom edge. On phones the
// dashboards pin a bottom nav (~70px); a fixed `bottom: 20px` put the prompt and
// the Tour button on top of it.
function tourBottomInset() {
    const nav = document.getElementById('mobile-bottom-nav');
    if (nav && nav.offsetHeight > 0 && getComputedStyle(nav).display !== 'none' &&
        getComputedStyle(nav).position === 'fixed') {
        return nav.offsetHeight + 12;
    }
    return 20;
}

// The page's language when it has the translation engine (parent pages follow
// the parent's language); English otherwise.
function tourText(key, english) {
    const I = window.MathmatixI18n;
    return (I && I.t(key)) || english;
}

const escTour = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Show prompt asking if user wants to take the tour
function showTourPrompt(tour) {
    const prompt = document.createElement('div');
    prompt.id = 'tour-prompt';
    prompt.innerHTML = `
        <div role="dialog" aria-labelledby="tour-prompt-title" style="position: fixed; bottom: ${tourBottomInset()}px; right: 16px; left: auto; background: white; border-radius: 12px; box-shadow: 0 4px 20px rgba(0,0,0,0.15); padding: 20px; max-width: min(320px, calc(100vw - 32px)); z-index: 9999; animation: slideUp 0.3s ease;">
            <div style="display: flex; align-items: flex-start; gap: 12px;">
                <div style="font-size: 32px;">👋</div>
                <div>
                    <h3 id="tour-prompt-title" style="margin: 0 0 8px 0; font-size: 16px; color: #2c3e50;">${escTour(tourText('tour.welcomeTitle', 'Welcome! New here?'))}</h3>
                    <p style="margin: 0 0 16px 0; font-size: 14px; color: #666; line-height: 1.5;">${escTour(tourText('tour.welcomeBody', 'Take a quick tour to learn about all the features available to you.'))}</p>
                    <div style="display: flex; gap: 10px;">
                        <button id="tour-start-btn" style="background: linear-gradient(135deg, #667eea, #764ba2); color: white; border: none; padding: 8px 16px; border-radius: 6px; cursor: pointer; font-weight: 500;">${escTour(tourText('tour.take', 'Take Tour'))}</button>
                        <button id="tour-dismiss-btn" style="background: #f5f5f5; color: #666; border: none; padding: 8px 16px; border-radius: 6px; cursor: pointer;">${escTour(tourText('tour.later', 'Maybe Later'))}</button>
                    </div>
                </div>
            </div>
        </div>
    `;

    // Add animation style
    const style = document.createElement('style');
    style.textContent = `
        @keyframes slideUp {
            from { transform: translateY(20px); opacity: 0; }
            to { transform: translateY(0); opacity: 1; }
        }
    `;
    document.head.appendChild(style);

    document.body.appendChild(prompt);

    document.getElementById('tour-start-btn').addEventListener('click', () => {
        prompt.remove();
        tour.start(true);
    });

    document.getElementById('tour-dismiss-btn').addEventListener('click', () => {
        prompt.remove();
        tour.markCompleted(); // Don't show again
        saveTourOutcome(false);
        // "If dismissed, it goes" — the floating Tour pill too, now (it used to
        // linger until the next load, over the phone drawers).
        document.querySelectorAll('.tour-help-btn').forEach((b) => b.remove());
    });

    // Auto-dismiss after 30 seconds. Previously this just removed the
    // element without persisting — so an ignored prompt would pop again
    // on every page load. "If dismissed, it goes" means *any* dismissal
    // (button, timeout, future X close) counts. Mark completed here too.
    setTimeout(() => {
        if (prompt.parentElement) {
            prompt.remove();
            tour.markCompleted();
            saveTourOutcome(false);
        }
    }, 30000);
}

// Add a "Help / Tour" button to the page
function addTourButton(tour) {
    // Check if there's already a help button area
    let helpArea = document.querySelector('.tour-help-btn');
    if (helpArea) return;

    // "If dismissed, it goes" — once the user has dismissed the prompt
    // (Maybe Later, X close, or 30s auto-dismiss), the floating help
    // pill stops auto-injecting on subsequent loads too. The tour can
    // still be re-launched programmatically (e.g. from a hamburger menu
    // "Replay tour" item) via tour.start(true) — that bypasses
    // hasCompleted, so power users aren't permanently locked out.
    if (typeof tour?.hasCompleted === 'function' && tour.hasCompleted()) {
        return;
    }

    const btn = document.createElement('button');
    btn.className = 'tour-help-btn';
    btn.innerHTML = `<i class="fas fa-question-circle" aria-hidden="true"></i> ${escTour(tourText('tour.button', 'Tour'))}`;
    btn.style.cssText = `
        position: fixed;
        bottom: ${tourBottomInset()}px;
        left: 16px;
        background: white;
        border: 1px solid #e0e0e0;
        padding: 10px 16px;
        border-radius: 8px;
        cursor: pointer;
        font-size: 14px;
        color: #666;
        display: flex;
        align-items: center;
        gap: 8px;
        box-shadow: 0 2px 8px rgba(0,0,0,0.1);
        z-index: 9990;
        transition: all 0.2s;
    `;

    btn.addEventListener('mouseenter', () => {
        btn.style.background = '#f5f5f5';
    });

    btn.addEventListener('mouseleave', () => {
        btn.style.background = 'white';
    });

    btn.addEventListener('click', () => {
        tour.start(true);
    });

    document.body.appendChild(btn);
}

// Show completion message
function showTourCompletionMessage() {
    const msg = document.createElement('div');
    msg.innerHTML = `
        <div style="position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%); background: white; border-radius: 16px; box-shadow: 0 10px 40px rgba(0,0,0,0.2); padding: 40px; text-align: center; z-index: 100000; animation: scaleIn 0.3s ease;">
            <div style="font-size: 64px; margin-bottom: 16px;">🎉</div>
            <h2 style="margin: 0 0 12px 0; color: #2c3e50;">Tour Complete!</h2>
            <p style="margin: 0 0 24px 0; color: #666; font-size: 16px;">You're all set. Click "Tour" anytime to revisit.</p>
            <button onclick="this.parentElement.parentElement.remove()" style="background: linear-gradient(135deg, #667eea, #764ba2); color: white; border: none; padding: 12px 32px; border-radius: 8px; cursor: pointer; font-size: 16px; font-weight: 500;">Got it!</button>
        </div>
    `;

    const style = document.createElement('style');
    style.textContent = `
        @keyframes scaleIn {
            from { transform: translate(-50%, -50%) scale(0.8); opacity: 0; }
            to { transform: translate(-50%, -50%) scale(1); opacity: 1; }
        }
    `;
    document.head.appendChild(style);

    document.body.appendChild(msg);

    // Auto-dismiss after 5 seconds
    setTimeout(() => {
        if (msg.parentElement) msg.remove();
    }, 5000);
}

;
/* --- /js/sessionManager.js --- */
/**
 * Session Manager - Handles session lifecycle, idle timeout, and auto-save
 *
 * Features:
 * - 20-minute idle timeout with 2-minute warning
 * - Heartbeat tracking every 30 seconds
 * - Auto-save mastery progress on logout
 * - Session summary generation
 * - Tab/browser close detection
 *
 * The idle warning renders through MMIdleDialog (js/idle-dialog.js), shared
 * with auto-logout.js. On pages that load both, auto-logout owns the timer and
 * this class's idle check stands down (see init) — but both must reach for the
 * same dialog, or the same event shows two different-looking prompts.
 */

// Events that count as answering "are you still there?". mousemove and scroll
// deliberately do not: the warning used to vanish as the pointer travelled
// toward its own buttons.
const DELIBERATE_ACTIVITY = new Set(['mousedown', 'keypress', 'touchstart', 'click']);

class SessionManager {
  constructor() {
    this.IDLE_TIMEOUT = 20 * 60 * 1000; // 20 minutes in milliseconds
    this.WARNING_TIME = 2 * 60 * 1000;  // 2 minutes warning before timeout
    this.HEARTBEAT_INTERVAL = 30 * 1000; // 30 seconds
    this.IDLE_THRESHOLD = 60 * 1000; // Consider idle after 60 seconds of no activity
    this.MAX_BACKOFF = 5 * 60 * 1000; // Cap backoff at 5 minutes

    this.lastActivity = Date.now();
    this.warningShown = false;
    this.heartbeatTimer = null;
    this.currentHeartbeatInterval = this.HEARTBEAT_INTERVAL;
    this.consecutiveFailures = 0;
    this.idleCheckTimer = null;
    this.warningTimer = null;
    this.sessionStartTime = Date.now();

    // IMPROVED: Precise active time tracking
    this.lastActiveTimestamp = Date.now(); // When we last recorded activity
    this.accumulatedActiveSeconds = 0; // Seconds accumulated since last heartbeat
    this.isCurrentlyActive = true; // Whether user is currently active (not idle)

    this.sessionData = {
      problemsAttempted: 0,
      problemsSolved: 0,
      hintsUsed: 0,
      timeSpent: 0,
      masteryProgress: null
    };

    // Only student surfaces accrue TUTORING time. The dashboards load this
    // same class for heartbeats/idle handling; their browsing is not study
    // time (the server enforces this too — utils/tutoringTimeEligibility.js).
    this.tracksTutoringTime = !/\/(teacher|parent|admin)[\w-]*-dashboard(\.html)?$/.test(window.location.pathname);

    this.stopped = false;
    this.init();
  }

  init() {
    // Track user activity
    this.setupActivityTrackers();

    // Start heartbeat
    this.startHeartbeat();

    // Start idle check only if auto-logout.js is NOT loaded (avoid competing timers).
    // auto-logout.js sets window.triggerLogout when initialized.
    // If both scripts are present on a page, auto-logout.js handles the timeout
    // and sessionManager focuses on heartbeats, time tracking, and session end beacons.
    this.idleCheckEnabled = !window.triggerLogout;
    if (this.idleCheckEnabled) {
      this.startIdleCheck();
      console.log('[SessionManager] Initialized with idle timeout (20 min)');
    } else {
      console.log('[SessionManager] Initialized (idle timeout deferred to auto-logout.js)');
    }

    // Stop all timers if session expires (401 detected by csrfFetch)
    window.addEventListener('session-expired', () => this.stop());

    // Handle page unload (tab/browser close)
    this.setupUnloadHandler();
  }

  setupActivityTrackers() {
    // Track mouse movement, keyboard input, clicks, touches
    const activityEvents = ['mousedown', 'mousemove', 'keypress', 'scroll', 'touchstart', 'click'];

    activityEvents.forEach(event => {
      document.addEventListener(event, () => {
        this.recordActivity(event);
      }, { passive: true });
    });
  }

  recordActivity(eventType) {
    const now = Date.now();
    const wasIdle = (now - this.lastActivity) > this.IDLE_TIMEOUT;
    const wasInactive = (now - this.lastActivity) > this.IDLE_THRESHOLD;

    // IMPROVED: Track active time precisely
    // If user was active (not idle), add the time since last activity
    if (this.isCurrentlyActive && !wasInactive) {
      const secondsSinceLastActivity = Math.floor((now - this.lastActiveTimestamp) / 1000);
      // Only count time if it's reasonable (less than idle threshold to avoid counting idle time)
      if (secondsSinceLastActivity > 0 && secondsSinceLastActivity < (this.IDLE_THRESHOLD / 1000)) {
        this.accumulatedActiveSeconds += secondsSinceLastActivity;
      }
    }

    // Update timestamps
    this.lastActivity = now;
    this.lastActiveTimestamp = now;
    this.isCurrentlyActive = true;

    // If user was idle and warning was shown, dismiss it — but only on a
    // DELIBERATE action. A mousemove or a scroll is not an answer to "are you
    // still there?", and dismissing on those meant the dialog vanished as the
    // student moved the pointer toward its own buttons.
    if (this.warningShown && DELIBERATE_ACTIVITY.has(eventType || 'click')) {
      this.dismissWarning();
    }

    // If user came back from being idle, send heartbeat immediately
    if (wasIdle) {
      this.sendHeartbeat();
    }
  }

  // Called periodically to check if user became idle
  checkAndUpdateActiveTime() {
    const now = Date.now();
    const timeSinceLastActivity = now - this.lastActivity;

    if (timeSinceLastActivity > this.IDLE_THRESHOLD) {
      // User is idle - stop counting active time
      this.isCurrentlyActive = false;
    } else if (this.isCurrentlyActive) {
      // User is still active - accumulate time
      const secondsSinceLastRecord = Math.floor((now - this.lastActiveTimestamp) / 1000);
      if (secondsSinceLastRecord > 0 && secondsSinceLastRecord < (this.IDLE_THRESHOLD / 1000)) {
        this.accumulatedActiveSeconds += secondsSinceLastRecord;
        this.lastActiveTimestamp = now;
      }
    }
  }

  startHeartbeat() {
    // Send initial heartbeat
    this.sendHeartbeat();

    // Send heartbeat on a dynamic interval (backs off on 429)
    this.scheduleNextHeartbeat();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.heartbeatTimer);
    clearInterval(this.idleCheckTimer);
    clearTimeout(this.warningTimer);
    this.heartbeatTimer = null;
    console.log('[SessionManager] Stopped (session expired)');
  }

  scheduleNextHeartbeat() {
    if (this.stopped) return;
    if (this.heartbeatTimer) clearTimeout(this.heartbeatTimer);
    this.heartbeatTimer = setTimeout(() => {
      this.checkAndUpdateActiveTime();
      this.sendHeartbeat();
      this.scheduleNextHeartbeat();
    }, this.currentHeartbeatInterval);
  }

  handleHeartbeatSuccess() {
    if (this.consecutiveFailures > 0) {
      console.log('[SessionManager] Heartbeat recovered, resetting interval');
    }
    this.consecutiveFailures = 0;
    this.currentHeartbeatInterval = this.HEARTBEAT_INTERVAL;
  }

  handleHeartbeatFailure(status) {
    this.consecutiveFailures++;
    if (status === 429) {
      // Exponential backoff: 60s, 120s, 240s, capped at MAX_BACKOFF
      this.currentHeartbeatInterval = Math.min(
        this.HEARTBEAT_INTERVAL * Math.pow(2, this.consecutiveFailures),
        this.MAX_BACKOFF
      );
      console.warn(`[SessionManager] Rate limited, backing off to ${Math.round(this.currentHeartbeatInterval / 1000)}s`);
    }
  }

  async sendHeartbeat() {
    if (this.stopped) return;
    try {
      // Check active time one more time before sending
      this.checkAndUpdateActiveTime();

      // Get the accumulated active seconds and reset the counter
      const activeSecondsToSend = this.accumulatedActiveSeconds;
      this.accumulatedActiveSeconds = 0;
      this.lastActiveTimestamp = Date.now();

      // Send heartbeat for session keepalive
      const heartbeatResponse = await csrfFetch('/api/session/heartbeat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          lastActivity: this.lastActivity,
          sessionData: this.sessionData
        }),
        credentials: 'include'
      });

      if (!heartbeatResponse.ok) {
        console.error('[SessionManager] Heartbeat failed:', heartbeatResponse.status);
        this.handleHeartbeatFailure(heartbeatResponse.status);
        // Re-accumulate seconds on failure so they're not lost
        this.accumulatedActiveSeconds += activeSecondsToSend;
        return;
      }

      this.handleHeartbeatSuccess();

      // Send active time tracking if we have any active seconds
      if (activeSecondsToSend > 0 && this.tracksTutoringTime) {
        const trackTimeResponse = await csrfFetch('/api/chat/track-time', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            activeSeconds: activeSecondsToSend
          }),
          credentials: 'include'
        });

        if (trackTimeResponse.ok) {
          console.log(`[SessionManager] Tracked ${activeSecondsToSend}s of active time`);
        } else {
          console.error('[SessionManager] Track time failed:', trackTimeResponse.status);
          // Add the seconds back if tracking failed
          this.accumulatedActiveSeconds += activeSecondsToSend;
        }
      }
    } catch (error) {
      console.error('[SessionManager] Heartbeat error:', error);
      // Network errors (ERR_CONNECTION_CLOSED, Failed to fetch) should also
      // trigger backoff so we don't hammer a recovering server every 30s
      this.consecutiveFailures++;
      this.currentHeartbeatInterval = Math.min(
        this.HEARTBEAT_INTERVAL * Math.pow(2, this.consecutiveFailures),
        this.MAX_BACKOFF
      );
      console.warn(`[SessionManager] Network error, backing off to ${Math.round(this.currentHeartbeatInterval / 1000)}s`);
    }
  }

  startIdleCheck() {
    // Check for idle timeout every 10 seconds
    this.idleCheckTimer = setInterval(() => {
      this.checkIdleTimeout();
    }, 10 * 1000);
  }

  checkIdleTimeout() {
    const now = Date.now();
    const idleTime = now - this.lastActivity;

    // Check if user has been idle for 18 minutes (show warning at 18 min, timeout at 20 min)
    const timeUntilTimeout = this.IDLE_TIMEOUT - idleTime;

    if (timeUntilTimeout <= this.WARNING_TIME && timeUntilTimeout > 0 && !this.warningShown) {
      this.showIdleWarning(timeUntilTimeout);
    } else if (timeUntilTimeout <= 0) {
      this.handleIdleTimeout();
    }
  }

  showIdleWarning(timeRemaining) {
    this.warningShown = true;

    const deadline = Date.now() + timeRemaining;
    const stay = () => { this.recordActivity('click'); this.dismissWarning(); };
    const signOut = () => this.logout('user_requested');

    // Shared with auto-logout.js so the same event never shows a student two
    // different dialogs. If the page didn't load it, fall back to confirm()
    // rather than dropping the warning.
    if (!window.MMIdleDialog) {
      const minutes = Math.ceil(timeRemaining / 60000);
      if (confirm(`You will be signed out in ${minutes} minute(s) due to inactivity.\n\nOK to stay signed in, Cancel to sign out now.`)) stay();
      else signOut();
      return;
    }

    window.MMIdleDialog.warn({
      getRemaining: () => deadline - Date.now(),
      onStay: stay,
      onSignOut: signOut,
    });
  }

  dismissWarning() {
    this.warningShown = false;
    if (window.MMIdleDialog) window.MMIdleDialog.close();
  }

  handleIdleTimeout() {
    console.log('[SessionManager] Idle timeout reached - logging out');
    this.logout('idle_timeout');
  }

  async logout(reason = 'manual') {
    console.log('[SessionManager] Logging out:', reason);

    // Stop all timers
    clearTimeout(this.heartbeatTimer);
    clearInterval(this.idleCheckTimer);
    clearTimeout(this.warningTimer);

    // Calculate session duration
    this.sessionData.timeSpent = Date.now() - this.sessionStartTime;

    // IMPROVED: Send any remaining active time before logging out
    this.checkAndUpdateActiveTime();
    if (this.accumulatedActiveSeconds > 0 && this.tracksTutoringTime) {
      try {
        await csrfFetch('/api/chat/track-time', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ activeSeconds: this.accumulatedActiveSeconds }),
          credentials: 'include'
        });
        console.log(`[SessionManager] Final time tracked: ${this.accumulatedActiveSeconds}s`);
        this.accumulatedActiveSeconds = 0;
      } catch (error) {
        console.error('[SessionManager] Error tracking final time:', error);
      }
    }

    // Save mastery progress if on mastery page
    await this.saveMasteryProgress();

    // Fetch session recap BEFORE ending the session (needs auth to succeed).
    // The recap modal will display after logout completes.
    let recapData = null;
    if (reason === 'manual' && window.location.pathname.includes('chat')) {
      try {
        const recapRes = await fetch('/api/session/recap', { credentials: 'include' });
        if (recapRes.ok) {
          const json = await recapRes.json();
          recapData = json.recap;
        }
      } catch (err) {
        console.error('[SessionManager] Recap fetch error:', err);
      }
    }

    // End session (generates summary)
    await this.endSession(reason);

    // Perform logout with CSRF token
    try {
      await csrfFetch('/logout', {
        method: 'POST',
        credentials: 'include'
      });
    } catch (error) {
      console.error('[SessionManager] Logout error:', error);
    }

    // Clear UI language cache so the next user on this device gets a clean state
    StorageUtils.local.removeItem('mathmatix_ui_lang');

    // Show session recap before redirecting (if we fetched one)
    if (recapData && recapData.headline) {
      try {
        const shown = await this.showSessionRecap(recapData);
        if (shown) return; // Recap modal handles redirect after dismissal
      } catch (err) {
        console.error('[SessionManager] Recap display error:', err);
      }
    }

    // Redirect to login
    window.location.href = '/login.html';
  }

  /**
   * Display session recap modal with pre-fetched data.
   * Psychology: Peak-End Rule — the last moment of a session shapes memory of the whole experience.
   * Growth-focused: shows progress trajectory, not just raw stats.
   * @param {Object} recap - Pre-fetched recap data (fetched before session end to avoid auth race)
   * @returns {boolean} true if recap was shown, false otherwise
   */
  async showSessionRecap(recap) {
    try {
      if (!recap || !recap.headline) return false;

      // Sanitize string fields to prevent XSS (topic could contain user-influenced content)
      const esc = (s) => {
        const el = document.createElement('span');
        el.textContent = s;
        return el.innerHTML;
      };
      recap.headline = esc(recap.headline);
      recap.topic = recap.topic ? esc(recap.topic) : null;
      recap.achievement = recap.achievement ? esc(recap.achievement) : null;
      recap.narrative = recap.narrative ? esc(recap.narrative) : null;

      // Build and show recap modal
      const overlay = document.createElement('div');
      overlay.id = 'session-recap-overlay';
      overlay.style.cssText = 'position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;animation:fadeIn 0.3s ease;';

      const card = document.createElement('div');
      card.style.cssText = 'background:white;border-radius:20px;padding:32px;max-width:420px;width:90%;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,0.3);animation:slideUp 0.3s ease;';

      let html = `<div style="font-size:2rem;margin-bottom:8px;">&#128170;</div>`;
      html += `<h2 style="font-size:1.3rem;font-weight:700;margin:0 0 4px;color:#18202B;">${recap.headline}</h2>`;
      if (recap.topic) {
        html += `<p style="font-size:0.85rem;color:#5B6876;margin:0 0 16px;">${recap.topic} &middot; ${recap.duration || 0} min</p>`;
      }

      // Stats row
      if (recap.problemsAttempted > 0) {
        html += `<div style="display:flex;gap:16px;justify-content:center;margin-bottom:16px;">`;
        html += `<div style="text-align:center;"><div style="font-size:1.4rem;font-weight:700;color:#12B3B3;">${recap.problemsCorrect}</div><div style="font-size:0.75rem;color:#5B6876;">Correct</div></div>`;
        html += `<div style="text-align:center;"><div style="font-size:1.4rem;font-weight:700;color:#18202B;">${recap.problemsAttempted}</div><div style="font-size:0.75rem;color:#5B6876;">Attempted</div></div>`;
        if (recap.accuracy != null) {
          const accColor = recap.accuracy >= 70 ? '#16C86D' : recap.accuracy >= 40 ? '#FFC24B' : '#FF4E4E';
          html += `<div style="text-align:center;"><div style="font-size:1.4rem;font-weight:700;color:${accColor};">${recap.accuracy}%</div><div style="font-size:0.75rem;color:#5B6876;">Accuracy</div></div>`;
        }
        html += `</div>`;
      }

      // Achievement callout (growth-focused)
      if (recap.achievement) {
        html += `<p style="font-size:0.9rem;color:#18202B;background:#F0FAF7;border-radius:12px;padding:12px 16px;margin:0 0 12px;line-height:1.4;">${recap.achievement}</p>`;
      }

      // Narrative (emotional arc)
      if (recap.narrative) {
        html += `<p style="font-size:0.85rem;color:#5B6876;margin:0 0 20px;font-style:italic;line-height:1.4;">${recap.narrative}</p>`;
      }

      html += `<button id="recap-dismiss-btn" style="background:#12B3B3;color:white;border:none;border-radius:12px;padding:12px 32px;font-size:1rem;font-weight:600;cursor:pointer;transition:background 0.2s;">See you next time!</button>`;

      card.innerHTML = html;
      overlay.appendChild(card);
      document.body.appendChild(overlay);

      // Add animations (idempotent — reuse if already added)
      let style = document.getElementById('session-recap-animations');
      if (!style) {
        style = document.createElement('style');
        style.id = 'session-recap-animations';
        style.textContent = '@keyframes fadeIn{from{opacity:0}to{opacity:1}}@keyframes slideUp{from{opacity:0;transform:translateY(20px)}to{opacity:1;transform:translateY(0)}}';
        document.head.appendChild(style);
      }

      // Dismiss handler
      return new Promise((resolve) => {
        let dismissed = false;
        const dismiss = () => {
          if (dismissed) return;
          dismissed = true;
          overlay.style.opacity = '0';
          overlay.style.transition = 'opacity 0.3s';
          setTimeout(() => {
            overlay.remove();
            window.location.href = '/login.html';
          }, 300);
        };
        document.getElementById('recap-dismiss-btn').addEventListener('click', dismiss);
        // Auto-dismiss after 10 seconds
        setTimeout(dismiss, 10000);
        resolve(true);
      });
    } catch (err) {
      console.error('[SessionManager] showSessionRecap error:', err);
      return false;
    }
  }

  async saveMasteryProgress() {
    // Check if we're on a mastery page and have progress to save
    if (window.location.pathname.includes('mastery-chat.html')) {
      try {
        // Get mastery progress from the page if available
        const masteryProgress = this.getMasteryProgressFromPage();

        if (masteryProgress) {
          this.sessionData.masteryProgress = masteryProgress;

          const response = await csrfFetch('/api/session/save-mastery', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ masteryProgress }),
            credentials: 'include'
          });

          if (response.ok) {
            console.log('[SessionManager] Mastery progress saved');
          }
        }
      } catch (error) {
        console.error('[SessionManager] Error saving mastery progress:', error);
      }
    }
  }

  getMasteryProgressFromPage() {
    // Try to get mastery progress from global variables or localStorage
    // This should be set by mastery-chat.html
    if (typeof window.currentMasteryProgress !== 'undefined') {
      return window.currentMasteryProgress;
    }

    // Try localStorage
    let stored;
    stored = StorageUtils.local.getItem('masteryProgress');
    if (stored) {
      try {
        return JSON.parse(stored);
      } catch (e) {
        console.error('[SessionManager] Failed to parse stored mastery progress');
      }
    }

    return null;
  }

  async endSession(reason) {
    try {
      const response = await csrfFetch('/api/session/end', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          reason,
          destroySession: true,
          sessionData: this.sessionData
        }),
        credentials: 'include'
      });

      if (response.ok) {
        const data = await response.json();
        console.log('[SessionManager] Session ended:', data);
      }
    } catch (error) {
      console.error('[SessionManager] Error ending session:', error);
    }
  }

  setupUnloadHandler() {
    // Track if we've already sent the end session request
    this.sessionEndSent = false;

    // Helper to send session end with proper content type
    const sendSessionEnd = (reason) => {
      if (this.sessionEndSent) return;
      this.sessionEndSent = true;

      // Track remaining active time
      this.checkAndUpdateActiveTime();
      if (this.accumulatedActiveSeconds > 0 && this.tracksTutoringTime) {
        const timeBlob = new Blob(
          [JSON.stringify({ activeSeconds: this.accumulatedActiveSeconds })],
          { type: 'application/json' }
        );
        navigator.sendBeacon('/api/chat/track-time', timeBlob);
      }

      // Save mastery progress
      const masteryProgress = this.getMasteryProgressFromPage();
      if (masteryProgress) {
        const masteryBlob = new Blob(
          [JSON.stringify({ masteryProgress })],
          { type: 'application/json' }
        );
        navigator.sendBeacon('/api/session/save-mastery', masteryBlob);
      }

      // Send session end for summary/tracking only — do NOT destroy the session.
      // beforeunload and pagehide fire on BOTH browser close AND same-origin
      // navigation (e.g. clicking "Change Tutor" in settings). Destroying the
      // session here would log the user out whenever they navigate between pages.
      // Stale sessions are cleaned up server-side by destroyIdleExpressSessions().
      const payload = {
        reason,
        destroySession: false,
        sessionData: {
          ...this.sessionData,
          timeSpent: Date.now() - this.sessionStartTime
        }
      };
      const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
      navigator.sendBeacon('/api/session/end', blob);

      console.log(`[SessionManager] Session end beacon sent: ${reason}`);
    };

    // 1. beforeunload - fires when user is leaving the page (navigation OR tab close)
    window.addEventListener('beforeunload', () => {
      sendSessionEnd('browser_close');
    });

    // 2. pagehide - more reliable than beforeunload on mobile and modern browsers
    window.addEventListener('pagehide', (e) => {
      // e.persisted indicates if page might be restored from bfcache
      if (!e.persisted) {
        sendSessionEnd('page_hide');
      }
    });

    // 3. visibilitychange - detect tab becoming hidden (might be closing)
    //    Only flush accumulated time; the unload handlers above will send the
    //    final beacon if the page is actually closing. This avoids duplicate
    //    beacons when visibilitychange fires right before beforeunload/pagehide.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        // Snapshot active time so it's included in the unload beacon if page closes,
        // but don't send a separate beacon here — let sendSessionEnd handle it.
        this.checkAndUpdateActiveTime();
      }
    });
  }

  // Public methods for updating session data
  updateSessionData(data) {
    this.sessionData = { ...this.sessionData, ...data };
  }

  incrementProblemsAttempted() {
    this.sessionData.problemsAttempted++;
  }

  incrementProblemsSolved() {
    this.sessionData.problemsSolved++;
  }

  incrementHintsUsed() {
    this.sessionData.hintsUsed++;
  }

  // Public method to trigger manual logout
  triggerLogout() {
    this.logout('manual');
  }
}

// Initialize session manager when DOM is ready
let sessionManager;

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    sessionManager = new SessionManager();
    window.sessionManager = sessionManager; // Make globally accessible
  });
} else {
  sessionManager = new SessionManager();
  window.sessionManager = sessionManager;
}

;
/* --- /js/demo-banner.js --- */
// js/demo-banner.js
// Checks if the current session is a demo/playground session and shows a persistent banner.
// Also handles the "Start Over" (reset) and "Exit Demo" (logout) actions.

(function() {
  'use strict';

  // Check demo status on page load
  checkDemoStatus();

  async function checkDemoStatus() {
    try {
      const response = await fetch('/api/demo/status', { credentials: 'include' });
      if (!response.ok) return;

      const data = await response.json();
      if (!data.isDemo) return;

      // We're in demo mode — show the banner
      showDemoBanner(data);
    } catch (err) {
      // Silently fail — not critical
    }
  }

  function showDemoBanner(data) {
    // Add demo-mode class to body for CSS adjustments
    document.body.classList.add('demo-mode');

    // Create banner element
    const banner = document.createElement('div');
    banner.className = 'demo-banner visible';
    banner.id = 'demo-banner';

    const profileName = data.profile ? data.profile.name : 'Demo';
    const profileLabel = data.profile ? data.profile.label : 'Demo Account';

    banner.innerHTML = `
      <div class="demo-banner-text">
        <span class="demo-banner-label">Playground</span>
        <span>You're exploring as <strong>${profileName}</strong> (${profileLabel})</span>
      </div>
      <div class="demo-banner-actions">
        <button class="demo-banner-btn reset" id="demo-reset-btn" title="Reset this demo account to its initial state">
          <i class="fas fa-undo"></i> Start Over
        </button>
        <a href="/demo.html" class="demo-banner-btn switch" id="demo-switch-btn" title="Switch to a different demo account">
          <i class="fas fa-exchange-alt"></i> Switch Role
        </a>
        <button class="demo-banner-btn exit" id="demo-exit-btn" title="Exit the demo and return to the login page">
          <i class="fas fa-sign-out-alt"></i> Exit Demo
        </button>
      </div>
    `;

    // Insert at very top of body
    document.body.insertBefore(banner, document.body.firstChild);

    // Attach event handlers
    document.getElementById('demo-reset-btn').addEventListener('click', handleReset);
    document.getElementById('demo-exit-btn').addEventListener('click', handleExit);
  }

  async function handleReset() {
    const btn = document.getElementById('demo-reset-btn');
    const originalHTML = btn.innerHTML;
    btn.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i> Resetting...';
    btn.disabled = true;

    try {
      const response = await csrfFetch('/api/demo/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include'
      });

      const result = await response.json();
      if (result.success) {
        // Reload the page to see fresh state
        window.location.reload();
      } else {
        btn.innerHTML = originalHTML;
        btn.disabled = false;
        alert('Reset failed: ' + (result.message || 'Unknown error'));
      }
    } catch (err) {
      btn.innerHTML = originalHTML;
      btn.disabled = false;
      alert('Reset failed. Please try again.');
    }
  }

  async function handleExit() {
    const btn = document.getElementById('demo-exit-btn');
    btn.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i> Exiting...';
    btn.disabled = true;

    try {
      // The logout route will handle the demo reset
      const response = await csrfFetch('/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include'
      });

      if (response.ok) {
        window.location.href = '/demo.html';
      } else {
        window.location.href = '/login.html';
      }
    } catch (err) {
      window.location.href = '/login.html';
    }
  }
})();
