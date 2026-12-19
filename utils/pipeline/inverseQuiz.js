'use strict';

const { normalizeLine } = require('./checkWorkSteps');
const { matchesLine } = require('./boardLineAssignment');

// Only a tutor-posed, single affine function. Never mine coefficients from
// the student's answer or from an isolated sub-question.
function source(text) {
  const plain = text.replace(/[−–]/g, '-').replace(/\\[()[\]]|\$/g, '');
  if (!/\binverse\b|f\^\{?-1/i.test(plain)) return null;
  const equations = [...plain.matchAll(/(?:\bf\s*\(\s*x\s*\)|\by)\s*=\s*(-?\d{1,4})\s*x\s*([+-])\s*(\d{1,5})(?=\s*(?:$|[.,?!;:](?!\d)|and swap\b))/gi)];
  if (equations.length !== 1 || /parallel|example|domain|restrict|compose|derivative|evaluate|f\^\{?-1\}?\(\d/i.test(plain)) return null;
  const [, a, sign, b] = equations[0];
  return +a && +b ? { a: +a, b: Number(sign + b) } : null;
}

const formula = ({ a, b }) => 'f(x)=' + a + 'x' + (b > 0 ? '+' : '') + b;
const pose = task => ({ action: 'pose', tex: formula(task) });
function prompt(task, fast) {
  return (fast ? 'Rapid fire. ' : '') + 'Find the inverse of \\(' + formula(task) + '\\). '
    + (fast ? 'Just the inverse.' : 'Try it yourself, or start by swapping x and y.');
}

// Alternate subtraction and addition, with fresh constants as the quiz continues.
function nextTask({a,b}) {
  return {a: Math.abs(a) % 8 + 2, b: b < 0 ? Math.abs(b) % 7 + 1 : -b-1};
}

function quizTurn(message, ctx) {
  if (ctx._course || ctx.isCourseMode || ctx.actReviewMiss || ctx.hasRecentUpload || ctx.checkWork) return null;
  if (!Array.isArray(ctx.conversation?.messages)) return null;
  if (typeof message !== 'string' || message.length > 180) return null;
  const input = message.trim();
  if (!/rapid[ -]fire|quiz me|=|^divide/i.test(input)) return null;
  const history = ctx.conversation.messages.slice(-18);
  if (history.at(-1)?.role === 'user' && history.at(-1).content === message) history.pop();
  const last = history.at(-1);
  const previous = String(last?.content || '');
  const start = /^(?:please )?quiz me on (?:function inverses|inverse functions)(?:[,. ]+rapid[ -]fire)?[.!?]*$/i.test(input);
  const pace = /^(?:why\?\s*)?(?:i want to go |let's go )?rapid[ -]fire[.!?]*$/i.test(input);
  const recent = history.filter(m => m.role === 'assistant').slice(-3);
  const recentSource = recent.map(m => source(String(m.content))).reverse().find(Boolean);
  const continuing = /\banother inverse[- ]function question/i.test(previous)
    || (recentSource && /\b(?:inverse|swap(?:ping)?|isolate)\b/i.test(previous))
    || (/Your equation is the inverse\. Want another/i.test(previous));
  if (start || (pace && last?.role === 'assistant' && continuing)) {
    const fast = pace || /rapid[ -]fire/i.test(input);
    const first = fast ? {a:2,b:-7} : {a:3,b:-5};
    const task = recentSource && (pace || formula(recentSource) === formula(first))
      ? nextTask(recentSource) : first;
    return { text: prompt(task, fast), commands: [pose(task)], correct: null };
  }
  if (!history.some(m => m.role === 'user' && /\b(?:quiz me on (?:inverse functions|function inverses)|rapid[ -]fire)\b/i.test(m.content))
      && !recent.some(m => /Rapid fire\. Find the inverse/i.test(m.content))) return null;
  if (last?.role !== 'assistant' || last.problemResult === 'correct' && !/find the inverse/i.test(previous)) return null;
  let task, fast = false;
  for (const m of history.slice().reverse()) {
    if (m.role !== 'assistant') continue;
    const text = String(m.content || '');
    task = source(text);
    if (task) {
      fast = /rapid[ -]fire|just the inverse/i.test(text) || history.slice(-5).some(t => t.role === 'user' && /^rapid[ -]fire[.!?]*$/i.test(t.content));
      break;
    }
    if (!/\b(?:swap(?:ping)?|isolate|undo|both sides|divide|for y|adding|subtract|operation|parentheses|numerator|try again|grouping|do next|divisor)\b/i.test(text)
        || /f\s*\(x\)\s*=|new problem|next question/i.test(text)) return null;
  }
  if (!task) return null;
  const pinned = ctx.conversation.boardProblem?.tex;
  if (pinned && /^f\(x\)=/.test(pinned) && pinned !== formula(task)) return null;
  const original = formula(task);
  const current = ctx.conversation.boardLedger?.current;
  const commands = current?.problemTex === original ? [] : [pose(task)];
  const result = (text, correct, step = false) => ({text, correct, step, commands, original});
  const { a, b } = task;
  if (new RegExp('^divide(?: both sides)? by ' + a + '[.!]?$','i').test(input)
      && /divide|next|by itself/i.test(previous)) {
    return result('Keep the whole expression together. What do you get for y?', null);
  }
  const raw = input.replace(/f\^\{?-1\}?\s*\(\s*x\s*\)/gi, 'y');
  if (/\d\s+\d/.test(raw) || /[<>^!]/.test(raw)) return null;
  const line = normalizeLine(raw)?.replace(/\s/g, '');
  if (!line || line.length > 100 || !/^[xy0-9+*/.()=-]+$/.test(line)) return null;
  const sides = line.split('=');
  if (sides.length !== 2 || !line.includes('y') || !line.includes('x')) return null;
  // The inverse of ax+b passes through (b,0) with slope 1/a.
  const correct = matchesLine(line, [null,String(b),'0',(a < 0 ? '-' : '') + '1/' + Math.abs(a)]);
  const isolated = sides.some((s,i) => s === 'y' && !sides[1-i].includes('y'));
  if (!correct) {
    if (!isolated) return null;
    const expression = sides.find(s => s !== 'y');
    const grouped = /^\(x([+-]\d+)\)\/(-?[1-9]\d*)$/.exec(expression);
    if (!grouped && !/^x[+-]\d+\/-?[1-9]\d*$/.test(expression)) return null;
    if (grouped && +grouped[1] === -b) {
      return result('Check the divisor. Which coefficient of y do you need to undo after the swap?', false);
    }
    const hint = /^x[+-]\d+\//.test(sides.find(s => s !== 'y'))
      ? 'Check the grouping. Which terms need to be divided by the coefficient of y?'
      : 'Check the constant after the swap. What operation undoes ' + (b < 0 ? 'subtracting ' : 'adding ') + Math.abs(b) + ' on both sides?';
    return result(hint, false);
  }
  if (!isolated) {
    const swap = sides.includes('x');
    commands.push({action:'resolve', tex:line});
    return result(swap ? 'Correct swap. What operation undoes the constant term?' : 'That step works. What would you do next to isolate y?', true, true);
  }
  commands.push({action:'verify', tex:line});
  if (!fast) return result('Correct! You isolated y. Your equation is the inverse. Want another one?', true);
  const next = nextTask(task);
  commands.push({action:'clear'}, pose(next));
  return result('Correct! ' + prompt(next, true), true);
}

module.exports = { quizTurn };
