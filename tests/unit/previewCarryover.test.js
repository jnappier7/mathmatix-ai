/**
 * The homepage preview carried into a new account (external QA, 2026-12-06):
 * the transcript arrived, but it ended on a SECOND "welcome, give me a
 * problem", the new tutor's face sat beside the old tutor's words, and the
 * signed-in tutor asked the student to retype an equation that was on screen.
 */
const fs = require('fs');
const path = require('path');

const { appendTrialGreeting } = require('../../routes/trialChat');
const { buildSystemPrompt } = require('../../utils/promptCompact');
const TUTOR_CONFIG = require('../../utils/tutorConfig');

const read = (f) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');

describe('the preview greeting is recorded once, at the top', () => {
  test('an empty transcript takes the greeting', () => {
    const req = { session: {} };
    appendTrialGreeting(req, 'Hey, welcome.', 'mr-nappier');
    expect(req.session.trialTranscript).toEqual([
      expect.objectContaining({ role: 'assistant', content: 'Hey, welcome.', tutorId: 'mr-nappier' }),
    ]);
  });

  test('a greeting after work has started is not appended', () => {
    const req = { session: { trialTranscript: [
      { role: 'assistant', content: 'Hey, welcome.' },
      { role: 'user', content: '2(x-3)=10' },
      { role: 'assistant', content: 'What do you get when you divide both sides by 2?' },
    ] } };
    appendTrialGreeting(req, 'Hey, welcome again. Give me a problem.', 'mr-nappier');
    expect(req.session.trialTranscript).toHaveLength(3);
    expect(req.session.trialTranscript[2].content).toMatch(/divide both sides/);
  });
});

describe('the signed-in tutor is told the conversation was carried over', () => {
  const user = { firstName: 'Sam', gradeLevel: '9', learningProfile: {} };
  const tutor = TUTOR_CONFIG.maya || TUTOR_CONFIG.default;
  const promptWith = (ctx) => buildSystemPrompt(user, tutor, null, 'student', null, null, null, [], null, ctx).prompt;

  test('it must continue the problem and not ask for it again', () => {
    const p = promptWith({ carriedPreview: { previousTutorName: 'Mr. Nappier' } });
    expect(p).toMatch(/homepage preview, where they were working with Mr\. Nappier/);
    expect(p).toMatch(/never ask them to restate or retype the problem/);
  });

  test('an ordinary conversation says nothing about a preview', () => {
    expect(promptWith(null)).not.toMatch(/homepage preview/);
    expect(promptWith({ topicName: 'Fractions' })).not.toMatch(/homepage preview/);
  });

  test('signup marks the conversation and chat reads the mark', () => {
    expect(read('routes/signup.js')).toMatch(/carriedFromPreview: true/);
    expect(read('routes/chat.js')).toMatch(/activeConversation\.carriedFromPreview/);
    expect(read('models/conversation.js')).toMatch(/carriedFromPreview: \{ type: Boolean/);
  });
});

describe('a student who arrives mid-problem goes straight to the tutor', () => {
  test('signup ends the get-to-know-you flow for a carried conversation', () => {
    const signup = read('routes/signup.js');
    const at = signup.indexOf('carriedFromPreview: true');
    expect(signup.slice(at, at + 1200)).toMatch(/rapportBuildingComplete = true/);
  });

  test('the status the chat page reads says so for accounts made before that', () => {
    expect(read('routes/rapportBuilding.js')).toMatch(/carriedFromPreview: true, isActive: true/);
  });
});

describe('a replayed message keeps its author', () => {
  test('the continued-session payload names the tutor and the page uses it', () => {
    expect(read('routes/chat.js')).toMatch(/tutorId: m\.role === 'assistant' \? \(m\.tutorId \|\| null\) : null/);
    const script = read('public/js/script.js');
    expect(script).toMatch(/historyAuthorTutorId = sender === 'ai' \? \(msg\.tutorId \|\| null\) : null/);
    expect(script).toMatch(/getTutorPortraitSrc\(authorId\)/);
  });
});
