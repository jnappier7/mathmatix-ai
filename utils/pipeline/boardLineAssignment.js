'use strict';

const { normalizeLine } = require('./checkWorkSteps');
const { fraction, parse } = require('mathjs');

// Persist the givens, never the student's conjecture or a worked solution.
// Restrict recognition to one explicit slope and one ordered pair.
const number = String.raw`[+-]?\d{1,8}(?:\.\d{1,8}|/\d{1,8})?`;
const point = new RegExp(String.raw`\(\s*(${number})\s*,\s*(${number})\s*\)`, 'g');
const slope = new RegExp(String.raw`\bslope\s*(?:(?:of|is|=)\s*)?(undefined|zero|${number})(?![\w/]|\.\d)|\b(undefined|zero)\s+slope\b`, 'gi');
const label = /^\(([-+\d./]+),([-+\d./]+)\)\\quad m=([-+\d./]+|\\text\{undefined\})$/;

function givens(text) {
  const points = [...text.matchAll(point)];
  const slopes = [...text.matchAll(slope)];
  if (points.length !== 1 || slopes.length !== 1 || /\b(?:parallel|perpendicular|tangent|normal line|distance|midpoint|intercept only)\b/i.test(text)) return null;
  const [, x, y] = points[0];
  const raw = (slopes[0][1] || slopes[0][2]).toLowerCase();
  const m = raw === 'undefined' ? '\\text{undefined}' : raw === 'zero' ? '0' : raw;
  if ([x,y,m].some(s => /\/0+$/.test(s))) return null;
  return '(' + x + ',' + y + ')\\quad m=' + m;
}

// Reduce a restricted arithmetic tree to ax + by + c with exact fractions.
// Reject nonlinear products, variable denominators and unsupported nodes.
function affine(node) {
  const f = fraction;
  if (node.isParenthesisNode) return affine(node.content);
  if (node.isConstantNode && Number.isFinite(node.value)) return [f(0), f(0), f(String(node.value))];
  if (node.isSymbolNode && /^[xy]$/.test(node.name)) {
    return [f(node.name === 'x' ? 1 : 0), f(node.name === 'y' ? 1 : 0), f(0)];
  }
  if (!node.isOperatorNode) return null;
  const [a,b] = node.args.map(affine);
  if (!a) return null;
  if (node.fn === 'unaryMinus') return a.map(v => v.neg());
  if (!b) return null;
  const scalar = v => v[0].equals(0) && v[1].equals(0);
  if (node.op === '+') return a.map((v,i) => v.add(b[i]));
  if (node.op === '-') return a.map((v,i) => v.sub(b[i]));
  if (node.op === '/' && scalar(b)) return a.map(v => v.div(b[2]));
  if (node.op === '*' && scalar(a)) return b.map(v => v.mul(a[2]));
  if (node.op === '*' && scalar(b)) return a.map(v => v.mul(b[2]));
  return null;
}

function matches(tex, task) {
  try {
    const line = normalizeLine(tex);
    if (!line || line.length > 120 || !/^[xy0-9.+*/()= -]+$/.test(line)) return false;
    const sides = line.split('=');
    if (sides.length !== 2) return false;
    const coeff = affine(parse('(' + sides[0] + ')-(' + sides[1] + ')'));
    if (!coeff) return false;
    const [a,b,c] = coeff;
    if (!a.mul(task[1]).add(b.mul(task[2])).add(c).equals(0)) return false;
    if (task[3].startsWith('\\')) return b.equals(0) && !a.equals(0);
    return !b.equals(0) && a.add(b.mul(task[3])).equals(0);
  } catch { return false; }
}

function lineTurn(commands, message, focus) {
  const text = String(message || '').replace(/[−–—]/g, '-');
  const fresh = /slope/i.test(text) && givens(text);
  const task = label.exec(fresh || focus || '');
  if (!task) return null;
  // Let an explicit change of problem go through normal settling.
  const flat = text.replace(/\s/g, '');
  const otherPose = commands.some(c => {
    if (c.action !== 'pose' || !c.tex || !flat.includes(c.tex.replace(/\s/g, ''))) return false;
    if (/x/i.test(c.tex) && /y/i.test(c.tex)) return false;
    return !/^[xy]\s*=/i.test(c.tex) && !matches(c.tex, task);
  });
  if (!fresh && (/\b(?:new problem|next question|switch topics|solve\b|start over)/i.test(text)
    || otherPose)) return null;

  const result = [];
  if (fresh && fresh !== focus) result.push({action:'pose', tex:fresh});
  result.push(...commands.filter(c => ['graph','diagram','image','model','example'].includes(c.action)));
  // A tutor example, even a correct one, cannot complete the assignment.
  const lines = text.replace(/\b[a-z]{2,}\b/gi, '|').match(/[\dxy+*/^=().\s-]+/gi) || [];
  const candidates = lines.filter(s => s.includes('=') && /[xy]/i.test(s));
  if (candidates.length === 1 && !/[<>≤≥≠^]|\bexample\b/i.test(text)) {
    const tex = candidates[0].trim().replace(/\.$/, '').replace(/\s+/g, '');
    if (matches(tex, task)) result.push({action:'verify', tex});
  }
  return result;
}

// A check of an already verified line must not append another solution.
function rechecksLine(message, current) {
  const task = label.exec(current?.problemTex || '');
  if (!task || !current.steps?.some(s => s.action === 'verify' && matches(s.tex, task))) return false;
  const text = String(message || '');
  const attempt = lineTurn([], text, current.problemTex);
  if (!attempt || attempt.some(c => c.action === 'pose')) return false;
  if (text.includes('=')) return attempt.some(c => c.action === 'verify');
  // A question about operations on both sides still needs teaching.
  if (/\b(?:why|how|explain|teach|show|help)\b/i.test(text)) return false;
  return /\b(?:confirm my equation|check my (?:equation|answer)|is my equation (?:right|correct))\b/i.test(text);
}

function lineFeedback(tutor, recheck, message) {
  const lead = new Map([
    ['bob', 'Everything lines up!'],
    ['maya', 'You got it!'],
    ['ms-maria', '¡Muy bien!'],
    ['mr-nappier', 'Nice work.'],
  ]).get(tutor) || 'Yes,';
  if (recheck && String(message).includes('=')) {
    return lead + ' That’s the same line. Both equations pass through the given point and have the same slope, so they describe exactly one line.';
  }
  if (recheck) return lead + ' Your saved equation matches both the point and the slope. That completes the line problem.';
  return lead + (lead === 'Yes,' ? ' your' : ' Your') + ' equation matches both the point and the slope. Substituting the point makes both sides equal.';
}

module.exports = { lineTurn, rechecksLine, lineFeedback, matchesLine: matches };
