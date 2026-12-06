/**
 * ADAPTIVE SCREENER - FRONTEND
 *
 * Handles the user interface for the IRT-based adaptive placement test.
 */

// ============================================================================
// STATE MANAGEMENT
// ============================================================================

// `?mode=growth-check` runs the same CAT as a short progress check instead of a
// placement: the server starts it at the student's current theta with a tight
// prior and a 5/6/10 question budget, and bookkeeps it as a growth check rather
// than re-placing them. utils/userNudges.js has always linked here with this
// query param, and the student dashboard's "Growth Check" button now does too —
// but until this flag existed the page sent no body to /start, so every one of
// those entry points silently ran a full Starting Point instead.
const IS_GROWTH_CHECK =
  new URLSearchParams(window.location.search).get('mode') === 'growth-check';

const state = {
  sessionId: null,
  currentProblem: null,
  questionStartTime: null,
  questionCount: 0,
  theta: 0,
  confidence: 0,
  responses: [],
  isGrowthCheck: IS_GROWTH_CHECK,

  // Interview phase state
  interviewQuestions: [],
  currentInterviewIndex: 0,
  interviewAnswers: []
};

// ============================================================================
// DOM ELEMENTS
// ============================================================================

const elements = {
  // Screens
  welcomeScreen: document.getElementById('welcome-screen'),
  screenerScreen: document.getElementById('screener-screen'),
  resultsScreen: document.getElementById('results-screen'),

  // Buttons
  startBtn: document.getElementById('start-btn'),
  submitBtn: document.getElementById('submit-btn'),
  continueBtn: document.getElementById('continue-btn'),
  retakeBtn: document.getElementById('retake-btn'),

  // Aperture
  apertureRing: document.getElementById('aperture-ring'),
  confidenceFill: document.getElementById('confidence-fill'),
  confidenceLabel: document.getElementById('confidence-label'),

  // Problem display
  questionNumber: document.getElementById('question-number'),
  confidenceBadge: document.getElementById('confidence-badge'),
  problemText: document.getElementById('problem-text'),
  answerInput: document.getElementById('answer-input'),
  feedbackSection: document.getElementById('feedback-section'),

  // Progress
  questionCount: document.getElementById('question-count'),
  thetaDisplay: document.getElementById('theta-display'),

  // Results. The hero is the lit ladder; the grade-level card below it is a
  // fallback for environments where the ladder cannot be built at all.
  // Raw theta/percentile/accuracy stay internal (QA P0-4).
  placementLadder: document.getElementById('placement-ladder'),
  placementLadderCard: document.getElementById('placement-ladder-card'),
  placementFallback: document.getElementById('placement-fallback'),
  finalGrade: document.getElementById('final-grade'),
  finalGradeDesc: document.getElementById('final-grade-desc'),
  finalDuration: document.getElementById('final-duration'),
  finalQuestions: document.getElementById('final-questions'),
  masteredSkills: document.getElementById('mastered-skills'),
  learningSkills: document.getElementById('learning-skills'),
  frontierSkills: document.getElementById('frontier-skills')
};

// ============================================================================
// EVENT LISTENERS
// ============================================================================

elements.startBtn.addEventListener('click', startScreener);
elements.submitBtn.addEventListener('click', submitAnswer);
elements.answerInput.addEventListener('keypress', (e) => {
  if (e.key === 'Enter') submitAnswer();
});
elements.continueBtn.addEventListener('click', () => {
  console.log('[Screener] Continue button clicked - starting interview');
  startInterview();  // Start the interview phase
});
elements.retakeBtn.addEventListener('click', () => {
  window.location.reload();
});

// Interview submit button (added when DOM is ready)
document.addEventListener('DOMContentLoaded', () => {
  const interviewSubmitBtn = document.getElementById('interview-submit-btn');
  if (interviewSubmitBtn) {
    interviewSubmitBtn.addEventListener('click', submitInterviewAnswer);
  }

  applyGrowthCheckCopy();
});

/**
 * Re-label the welcome screen for growth-check mode. A growth check is short
 * and measures progress; calling it an "Adaptive Placement Test" tells a
 * student who already has a placement that they're starting over.
 */
function applyGrowthCheckCopy() {
  if (!state.isGrowthCheck) return;

  const setText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };

  document.title = 'Growth Check | MATHMATIX.AI';
  setText('welcome-title', '📈 Growth Check');
  setText('welcome-subtitle', "Let's see how much you've grown since your last check");
  setText('start-btn-text', 'Start Growth Check');
  setText('welcome-note', "This is NOT a test you can fail. We're just measuring your progress.");

  const bullets = document.getElementById('welcome-bullets');
  if (bullets) {
    bullets.innerHTML = `
      <li><i class="fas fa-bolt"></i> <strong>Short:</strong> Usually 5-10 questions</li>
      <li><i class="fas fa-crosshairs"></i> <strong>Targeted:</strong> Starts right at your current level</li>
      <li><i class="fas fa-chart-line"></i> <strong>Progress:</strong> Compares against your last result</li>
    `;
  }
}

// ============================================================================
// CORE FUNCTIONS
// ============================================================================

/**
 * Start the adaptive screener
 */
async function startScreener() {
  try {
    elements.startBtn.disabled = true;
    elements.startBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Starting...';

    const response = await csrfFetch('/api/screener/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ isGrowthCheck: state.isGrowthCheck })
    });

    if (!response.ok) {
      // Handle authentication errors
      if (response.status === 401) {
        console.error('Authentication failed - redirecting to login');
        // Clear any stale mastery mode flags
        if (window.StorageUtils) {
          StorageUtils.session.removeItem('masteryModeActive');
          StorageUtils.session.removeItem('masteryPhase');
          StorageUtils.session.removeItem('activeBadgeId');
          StorageUtils.session.removeItem('screenerResults');
        }
        alert('Your session has expired. Please log in again.');
        window.location.href = '/login.html';
        return;
      }

      const error = await response.json();

      // Handle "already completed" case (403 Forbidden)
      if (error.alreadyCompleted) {
        alert(error.message || 'You have already completed the placement assessment.');
        window.location.href = '/skill-map.html?from=placement';
        return;
      }

      throw new Error(error.error || 'Failed to start screener');
    }

    const data = await response.json();

    state.sessionId = data.sessionId;

    // Switch to screener screen
    switchScreen('screener');

    // Load first problem
    await loadNextProblem();

  } catch (error) {
    console.error('Error starting screener:', error);
    alert('Failed to start assessment: ' + error.message);
    elements.startBtn.disabled = false;
    elements.startBtn.innerHTML = '<i class="fas fa-play"></i> Start Assessment';
  }
}

/**
 * Load the next adaptive problem
 */
async function loadNextProblem() {
  try {
    const response = await fetch(`/api/screener/next-problem?sessionId=${state.sessionId}`, {
      credentials: 'include'
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Failed to load problem');
    }

    const data = await response.json();

    // Check if we're done
    if (data.nextAction && data.nextAction !== 'continue') {
      await handleCompletion(data);
      return;
    }

    // Validate response data
    if (!data.problem) {
      throw new Error('No problem data received from server');
    }

    // Update state
    state.currentProblem = data.problem;
    state.questionStartTime = Date.now();
    state.questionCount = data.problem.questionNumber;

    // Session data (theta/confidence) is not exposed to students for security
    // We only track progress which is visible
    if (data.session) {
      state.theta = data.session.theta;
      state.confidence = data.session.confidence;
    }

    // Update UI
    displayProblem(data.problem);

    // Use problem progress instead of session data
    if (data.problem.progress) {
      updateProgressFromProblem(data.problem.progress);
    } else if (data.session) {
      updateProgress(data.session);
      updateAperture(data.session.confidence);
    }

    // Clear previous answer and feedback
    elements.answerInput.value = '';
    elements.answerInput.focus();
    elements.feedbackSection.style.display = 'none';
    elements.submitBtn.disabled = false;

  } catch (error) {
    console.error('Error loading problem:', error);
    alert('Failed to load problem: ' + error.message);
  }
}

/**
 * Submit the current answer
 */
async function submitAnswer(answerValue) {
  // For multiple choice, answerValue is passed directly
  // For fill-in, read from input field
  const answer = (answerValue !== undefined)
    ? String(answerValue).trim()
    : elements.answerInput?.value?.trim() || '';

  if (!answer) {
    if (elements.answerInput) {
      elements.answerInput.focus();
    }
    return;
  }

  // Calculate response time
  const responseTime = (Date.now() - state.questionStartTime) / 1000;

  // Disable submit button
  elements.submitBtn.disabled = true;
  elements.submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Checking...';

  try {
    const response = await csrfFetch('/api/screener/submit-answer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        sessionId: state.sessionId,
        problemId: state.currentProblem.problemId,
        answer: parseAnswer(answer),
        responseTime
      })
    });

    if (!response.ok) {
      throw new Error('Failed to submit answer');
    }

    const data = await response.json();

    // Track correctness behind the scenes (even though we don't show feedback)
    // This is used for analytics and final report
    state.responses.push({
      correct: data.correct,  // Backend always sends this for tracking
      responseTime
    });

    // Backend intentionally doesn't send feedback TEXT during screener (prevents negative momentum)
    // Only show feedback UI if provided (typically only at completion)
    if (data.feedback !== undefined) {
      showFeedback(data.correct, data.feedback);
    }

    // Update theta if available
    if (data.session) {
      state.theta = data.session.theta;
      state.confidence = data.session.confidence;
      updateProgress(data.session);
      updateAperture(data.session.confidence);
    } else if (data.progress) {
      // Use progress data if session not available
      updateProgressFromProblem(data.progress);
    }

    // Wait for user to see feedback, then proceed
    setTimeout(() => {
      if (data.nextAction === 'continue') {
        loadNextProblem();
      } else {
        handleCompletion(data);
      }
    }, 2000);

  } catch (error) {
    console.error('Error submitting answer:', error);
    alert('Failed to submit answer: ' + error.message);
    elements.submitBtn.disabled = false;
    elements.submitBtn.innerHTML = 'Submit <i class="fas fa-arrow-right"></i>';
  }
}

/**
 * Handle screener completion or transition to interview
 */
async function handleCompletion(data) {
  try {
    // Check if we should start interview phase
    if (data.nextAction === 'interview') {
      console.log('[Screener] Transitioning to interview phase');
      await startInterview(data);
      return;
    }

    // Otherwise, complete the screener
    const completeResponse = await csrfFetch('/api/screener/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ sessionId: state.sessionId })
    });

    if (!completeResponse.ok) {
      throw new Error('Failed to complete screener');
    }

    const completeData = await completeResponse.json();
    const report = completeData.report;

    // Save results to sessionStorage for chat to access
    if (window.StorageUtils) {
      StorageUtils.session.setItem('screenerResults', JSON.stringify(report));
      StorageUtils.session.setItem('screenerJustCompleted', 'true');
    }

    // Check if in Mastery Mode
    const masteryModeActive = window.StorageUtils
      ? StorageUtils.session.getItem('masteryModeActive')
      : null;

    // Display results to user. The ladder rides along on the /complete
    // response — it is built from the mastery state that call just wrote, so
    // it cannot disagree with the skill map the student lands on next.
    displayResults(report, completeData.ladder);
    switchScreen('results');

    // Update continue button text to indicate interview phase
    if (elements.continueBtn) {
      elements.continueBtn.innerHTML = '<i class="fas fa-arrow-right"></i> Continue to Interview';
    }

    // Save flag indicating we should proceed to interview
    if (window.StorageUtils) {
      StorageUtils.session.setItem('screenerPhase', 'completed');
    }

    console.log('[Screener] Results displayed. User can now continue to interview.');

  } catch (error) {
    console.error('Error completing screener:', error);
    alert('Failed to complete assessment: ' + error.message);
  }
}

// ============================================================================
// INTERVIEW PHASE HANDLERS
// ============================================================================

/**
 * Start interview phase
 */
async function startInterview(data) {
  try {
    console.log('[Interview] Fetching interview questions');

    // Fetch interview questions from backend
    const response = await fetch(`/api/screener/interview-questions?sessionId=${state.sessionId}`, {
      credentials: 'include'
    });

    if (!response.ok) {
      throw new Error('Failed to fetch interview questions');
    }

    const interviewData = await response.json();
    state.interviewQuestions = interviewData.questions;
    state.currentInterviewIndex = 0;
    state.interviewAnswers = [];

    console.log(`[Interview] Loaded ${state.interviewQuestions.length} questions`);

    // Show first question
    displayInterviewQuestion(state.interviewQuestions[0]);
    switchScreen('interview');

  } catch (error) {
    console.error('[Interview] Error starting interview:', error);
    alert('Failed to start interview phase: ' + error.message);
  }
}

/**
 * Submit interview answer
 */
async function submitInterviewAnswer() {
  const answerTextarea = document.getElementById('interview-answer');
  const answer = answerTextarea.value.trim();

  if (!answer) {
    alert('Please provide an answer');
    return;
  }

  const currentQuestion = state.interviewQuestions[state.currentInterviewIndex];

  try {
    console.log(`[Interview] Submitting answer for question ${state.currentInterviewIndex + 1}`);

    // Disable submit button
    const submitBtn = document.getElementById('interview-submit-btn');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Analyzing...';

    // Submit answer to backend
    const response = await csrfFetch('/api/screener/interview-answer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        sessionId: state.sessionId,
        questionId: currentQuestion.questionId,
        answer
      })
    });

    if (!response.ok) {
      throw new Error('Failed to submit interview answer');
    }

    const data = await response.json();

    // Store answer
    state.interviewAnswers.push({
      questionId: currentQuestion.questionId,
      answer,
      evaluation: data.evaluation
    });

    // Show feedback
    displayInterviewFeedback(data.evaluation);

    // Check if complete
    if (data.complete) {
      console.log('[Interview] All questions answered');
      // Show completion button
      setTimeout(() => {
        completeInterview();
      }, 3000);
    } else if (data.nextQuestion) {
      // Move to next question after delay
      setTimeout(() => {
        state.currentInterviewIndex++;
        displayInterviewQuestion(data.nextQuestion);
      }, 3000);
    }

  } catch (error) {
    console.error('[Interview] Error submitting answer:', error);
    alert('Failed to submit answer: ' + error.message);

    // Re-enable submit button
    const submitBtn = document.getElementById('interview-submit-btn');
    submitBtn.disabled = false;
    submitBtn.textContent = 'Submit';
  }
}

/**
 * Complete interview and finalize assessment
 */
async function completeInterview() {
  try {
    console.log('[Interview] Finalizing interview');

    const response = await csrfFetch('/api/screener/interview-complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ sessionId: state.sessionId })
    });

    if (!response.ok) {
      throw new Error('Failed to complete interview');
    }

    const data = await response.json();

    // Save results to sessionStorage
    if (window.StorageUtils) {
      StorageUtils.session.setItem('screenerResults', JSON.stringify(data.report));
      StorageUtils.session.setItem('screenerJustCompleted', 'true');
      StorageUtils.session.setItem('interviewCompleted', 'true');
    }

    console.log('[Interview] Complete! Earned badges:', data.earnedBadges.length);

    // Redirect to badge map
    window.location.href = '/skill-map.html?from=placement';

  } catch (error) {
    console.error('[Interview] Error completing interview:', error);
    alert('Failed to complete interview: ' + error.message);
  }
}

/**
 * Display interview question
 */
function displayInterviewQuestion(question) {
  const questionContainer = document.getElementById('interview-question-container');
  const questionText = document.getElementById('interview-question-text');
  const baseProblem = document.getElementById('interview-base-problem');
  const answerTextarea = document.getElementById('interview-answer');
  const feedbackSection = document.getElementById('interview-feedback-section');
  const submitBtn = document.getElementById('interview-submit-btn');
  const progressText = document.getElementById('interview-progress-text');

  // Update question text
  questionText.textContent = question.question;

  // Show base problem if available
  if (question.baseProblem) {
    baseProblem.textContent = `Problem: ${question.baseProblem}`;
    baseProblem.style.display = 'block';
  } else {
    baseProblem.style.display = 'none';
  }

  // Clear previous answer and feedback
  answerTextarea.value = '';
  feedbackSection.style.display = 'none';
  questionContainer.style.display = 'block';

  // Update progress
  const current = state.currentInterviewIndex + 1;
  const total = state.interviewQuestions.length;
  progressText.textContent = `Question ${current} of ${total}`;

  // Enable submit button
  submitBtn.disabled = false;
  submitBtn.textContent = 'Submit';

  // Focus on textarea
  answerTextarea.focus();
}

/**
 * Display interview feedback
 */
function displayInterviewFeedback(evaluation) {
  const feedbackSection = document.getElementById('interview-feedback-section');
  const feedbackText = document.getElementById('interview-feedback-text');
  const questionContainer = document.getElementById('interview-question-container');

  // Build feedback HTML
  let feedbackHTML = `<div class="interview-evaluation">`;
  feedbackHTML += `<div class="rating rating-${evaluation.rating}">${getRatingEmoji(evaluation.rating)} ${capitalizeFirst(evaluation.rating)}</div>`;

  if (evaluation.strengths) {
    feedbackHTML += `<div class="strengths"><strong>Strengths:</strong> ${evaluation.strengths}</div>`;
  }

  if (evaluation.areasForGrowth) {
    feedbackHTML += `<div class="areas-for-growth"><strong>Areas for Growth:</strong> ${evaluation.areasForGrowth}</div>`;
  }

  feedbackHTML += `</div>`;

  feedbackText.innerHTML = feedbackHTML;

  // Hide question, show feedback
  questionContainer.style.display = 'none';
  feedbackSection.style.display = 'block';
}

/**
 * Helper: Get rating emoji
 */
function getRatingEmoji(rating) {
  const emojis = {
    'excellent': '🌟',
    'good': '✓',
    'developing': '→',
    'needs_work': '!'
  };
  return emojis[rating] || '•';
}

/**
 * Helper: Capitalize first letter
 */
function capitalizeFirst(str) {
  return str.charAt(0).toUpperCase() + str.slice(1).replace('_', ' ');
}

// ============================================================================
// UI UPDATE FUNCTIONS
// ============================================================================

/**
 * Display a problem
 */
function displayProblem(problem) {
  elements.questionNumber.textContent = `Question ${problem.questionNumber}`;

  // BUGFIX: Ensure problem content is displayed as text, not interpreted as date
  // If content contains fractions (e.g., "1/2"), display as plain text
  let content = String(problem.content);
  elements.problemText.textContent = content;

  // Display SVG diagram if available
  const svgContainer = document.getElementById('problem-svg-container');
  if (problem.svg) {
    svgContainer.innerHTML = problem.svg;
    svgContainer.style.display = 'block';
  } else {
    svgContainer.innerHTML = '';
    svgContainer.style.display = 'none';
  }

  // Handle multiple choice vs fill-in
  const answerSection = document.querySelector('.answer-section');

  if (problem.answerType === 'multiple-choice' && problem.options && problem.options.length > 0) {
    // Render multiple choice buttons with submit button
    // BUGFIX: Use String() to prevent date interpretation of fractions
    answerSection.innerHTML = `
      <div class="multiple-choice-options" id="mc-options">
        ${problem.options.map(opt => `
          <button class="mc-option" data-option="${String(opt.label)}">
            <span class="option-label">${String(opt.label)}</span>
            <span class="option-text">${String(opt.text)}</span>
          </button>
        `).join('')}
      </div>
      <button class="btn btn-primary" id="submit-btn" disabled>
        Submit <i class="fas fa-arrow-right"></i>
      </button>
    `;

    // Add click handlers for multiple choice
    const submitBtn = document.getElementById('submit-btn');
    document.querySelectorAll('.mc-option').forEach(btn => {
      btn.addEventListener('click', function() {
        // Remove previous selection
        document.querySelectorAll('.mc-option').forEach(b => b.classList.remove('selected'));
        // Mark this as selected
        this.classList.add('selected');
        // Enable submit button
        submitBtn.disabled = false;
      });
    });

    // Add submit button handler
    submitBtn.addEventListener('click', () => {
      const selectedOption = document.querySelector('.mc-option.selected');
      if (selectedOption) {
        submitAnswer(selectedOption.dataset.option);
      }
    });
  } else {
    // Render fill-in input
    answerSection.innerHTML = `
      <input
        type="text"
        id="answer-input"
        class="answer-input"
        placeholder="Type your answer..."
        autocomplete="off"
        autofocus
      />
      <button class="btn btn-primary" id="submit-btn">
        Submit <i class="fas fa-arrow-right"></i>
      </button>
    `;

    // Re-attach submit button handler
    elements.answerInput = document.getElementById('answer-input');
    elements.submitBtn = document.getElementById('submit-btn');
    elements.submitBtn.addEventListener('click', () => submitAnswer(elements.answerInput.value));
    elements.answerInput.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') submitAnswer(elements.answerInput.value);
    });
  }
}

/**
 * Update progress from problem data (when session data is not exposed)
 */
function updateProgressFromProblem(progress) {
  const { current, target, percentComplete } = progress;
  const over = Number(current) > Number(target);

  // Honest adaptive progress: the test length adapts, so show an
  // APPROXIMATE soft target with a tilde rather than a hard "N / 15" that
  // the test then blows past (QA P1-4). The "~" signals it can vary.
  if (elements.questionCount) {
    // Past the soft target the count stops promising an end it has already
    // missed ("Question 19 of ~15").
    elements.questionCount.textContent = over
      ? `Question ${current} · a few more to pin down your level`
      : `Question ${current} of ~${target}`;
  }

  // Students don't see theta/confidence for privacy
  if (elements.thetaDisplay) {
    elements.thetaDisplay.textContent = 'Finding your level...';
  }
  if (elements.confidenceBadge) {
    elements.confidenceBadge.textContent = over ? 'Almost done' : `${percentComplete}% Complete`;
  }
}

/**
 * Update progress indicators (legacy - when session data available)
 */
function updateProgress(session) {
  // Adaptive progress display (15-25 questions based on confidence)
  const currentQ = session.questionCount;
  const standardError = session.standardError || Infinity;

  // Display shows range: "X of 15-25" where the actual stop point is adaptive
  let progressText;
  if (currentQ < 15) {
    progressText = `${currentQ} / 15-25`;
  } else if (standardError < 0.30) {
    // High confidence - may finish soon
    progressText = `${currentQ} / ~${currentQ + 2}`;
  } else if (standardError < 0.35) {
    // Medium confidence - need a few more
    progressText = `${currentQ} / ~${Math.min(currentQ + 5, 25)}`;
  } else {
    // Low confidence - might need up to max
    progressText = `${currentQ} / 25`;
  }

  elements.questionCount.textContent = progressText;

  // QA P0-4: never show a raw θ / ±SE to the student. This "Confidence"
  // readout reflects how settled the estimate is, in plain words — the
  // grade/course placement is revealed on the results screen at the end.
  let settledText;
  if (standardError >= 0.45) settledText = 'Building baseline…';
  else if (standardError >= 0.35) settledText = 'Homing in…';
  else if (standardError >= 0.30) settledText = 'Getting confident…';
  else settledText = 'Locking it in ✓';
  if (elements.thetaDisplay) {
    elements.thetaDisplay.textContent = settledText;
  }

  // Update confidence badge — plain words only, no raw SE (QA P0-4).
  let confidenceText = 'Calibrating…';
  if (standardError === Infinity || standardError > 0.5) {
    confidenceText = 'Searching…';
  } else if (standardError <= 0.25) {
    confidenceText = 'High confidence';
  } else if (standardError <= 0.30) {
    confidenceText = 'Good confidence';
  } else {
    confidenceText = 'Moderate confidence';
  }

  if (elements.confidenceBadge) {
    elements.confidenceBadge.innerHTML = `<i class="fas fa-crosshairs"></i> ${confidenceText}`;
  }
}

/**
 * Update aperture visualization based on confidence
 */
function updateAperture(confidence) {
  // Update confidence bar
  elements.confidenceFill.style.width = `${confidence * 100}%`;

  // Update aperture ring state
  let confidenceState;
  if (confidence < 0.4) {
    confidenceState = 'low';
  } else if (confidence < 0.7) {
    confidenceState = 'medium';
  } else if (confidence < 0.9) {
    confidenceState = 'high';
  } else {
    confidenceState = 'locked';
  }

  elements.apertureRing.setAttribute('data-confidence', confidenceState);

  // Update label text
  const labelText = document.querySelector('.confidence-text');
  if (confidence < 0.4) {
    labelText.textContent = 'Searching for your level...';
  } else if (confidence < 0.7) {
    labelText.textContent = 'Narrowing down your ability...';
  } else if (confidence < 0.9) {
    labelText.textContent = 'Almost there...';
  } else {
    labelText.textContent = 'Level locked in!';
  }
}

/**
 * Show feedback after answer submission
 */
function showFeedback(correct, feedbackText) {
  elements.feedbackSection.className = `feedback-section ${correct ? 'correct' : 'incorrect'}`;

  const icon = correct
    ? '<i class="fas fa-check-circle"></i>'
    : '<i class="fas fa-times-circle"></i>';

  elements.feedbackSection.innerHTML = `
    <div class="feedback-text">
      ${icon}
      <span>${feedbackText}</span>
    </div>
  `;

  elements.feedbackSection.style.display = 'block';
}

/**
 * Display final results
 */
function displayResults(report, ladder) {
  // The hero: everything the student owns, lit rung by rung. The grade level
  // is still computed server-side and still drives mathCourse and the
  // staff-facing views — it is simply no longer the thing we hand a student.
  // The ladder is the chooser: picking a skill hands straight to the tutor
  // (or to the test-out) via chat.html's `?skill=` reader. No intermediate
  // screen — a student who just sat a 20-minute test has one tap left in them.
  const painted = window.PlacementLadder
    && window.PlacementLadder.render(elements.placementLadder, ladder, {
      onLearn: (skill) => {
        window.location.href = '/chat.html?skill=' + encodeURIComponent(skill.skillId);
      },
      onProve: (skill) => {
        window.location.href = '/chat.html?skill=' + encodeURIComponent(skill.skillId) + '&prove=1';
      }
    });

  if (!painted) {
    // Nothing honest to draw (catalog unseeded, or the build threw). Show the
    // old placement card rather than an empty hero.
    if (elements.placementLadderCard) elements.placementLadderCard.hidden = true;
    if (elements.placementFallback) elements.placementFallback.hidden = false;

    const placement = report.placement || {};
    if (elements.finalGrade) {
      elements.finalGrade.textContent = placement.gradeLevel || report.gradeLevel || 'Your level';
    }
    if (elements.finalGradeDesc) {
      elements.finalGradeDesc.textContent =
        placement.description || report.gradeLevelDescription || 'We\'ve mapped out where to begin.';
    }
  }

  const durationMinutes = Math.floor(report.duration / 60000);
  const durationSeconds = Math.floor((report.duration % 60000) / 1000);
  if (elements.finalDuration) {
    elements.finalDuration.textContent = `${durationMinutes}m ${durationSeconds}s`;
  }
  if (elements.finalQuestions) {
    elements.finalQuestions.textContent = `${report.questionsAnswered}`;
  }

  // 🎖️ Display earned badges (Like ALEKS: show what they tested out of)
  if (report.earnedBadges && report.earnedBadges.length > 0) {
    displayEarnedBadges(report.earnedBadges);
  }

  // Skills
  displaySkillList(elements.masteredSkills, report.masteredSkills);
  displaySkillList(elements.learningSkills, report.learningSkills);
  displaySkillList(elements.frontierSkills, report.frontierSkills);
}

/**
 * Display earned badges (ALEKS-style: show what they tested out of)
 */
function displayEarnedBadges(badges) {
  const section = document.getElementById('earned-badges-section');
  const list = document.getElementById('earned-badges-list');

  if (!badges || badges.length === 0) {
    section.style.display = 'none';
    return;
  }

  section.style.display = 'block';

  const tierEmoji = {
    bronze: '🥉',
    silver: '🥈',
    gold: '🥇'
  };

  list.innerHTML = badges.map(badge => `
    <div class="earned-badge-card ${badge.tier}">
      <div class="badge-tier-icon">${tierEmoji[badge.tier] || '🏅'}</div>
      <div class="badge-name">${badge.name}</div>
      <div class="badge-score">${badge.score}%</div>
      <div class="badge-tested-out">✓ Tested Out</div>
    </div>
  `).join('');

  // Trigger confetti celebration if badges earned
  if (window.confetti && badges.length > 0) {
    setTimeout(() => {
      confetti({
        particleCount: 100,
        spread: 70,
        origin: { y: 0.6 }
      });
    }, 500);
  }
}

/**
 * Display skill list
 */
function displaySkillList(element, skills) {
  if (!skills || skills.length === 0) {
    element.textContent = 'None detected';
    element.classList.add('empty');
    return;
  }

  element.classList.remove('empty');
  element.innerHTML = skills.map(skillId => {
    const displayName = skillId.replace(/-/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
    return `<div class="skill-item"><i class="fas fa-check"></i> ${displayName}</div>`;
  }).join('');
}

/**
 * Switch between screens
 */
function switchScreen(screenName) {
  elements.welcomeScreen.classList.remove('active');
  elements.screenerScreen.classList.remove('active');
  elements.resultsScreen.classList.remove('active');

  if (screenName === 'welcome') {
    elements.welcomeScreen.classList.add('active');
  } else if (screenName === 'screener') {
    elements.screenerScreen.classList.add('active');
  } else if (screenName === 'results') {
    elements.resultsScreen.classList.add('active');
  }
}

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

/**
 * Parse user answer (handle integers, decimals, fractions)
 */
function parseAnswer(answer) {
  const trimmed = answer.trim();

  // Only parse as number if it's purely numeric (no variables)
  // This prevents "7k" from being parsed as 7
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return parseFloat(trimmed);
  }

  // Return as string (for expressions like "7k", "3x + 5", etc.)
  return trimmed;
}

// ============================================================================
// INITIALIZATION
// ============================================================================

console.log('Adaptive Screener initialized');
