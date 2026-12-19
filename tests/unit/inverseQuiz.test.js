'use strict';
const { quizTurn } = require('../../utils/pipeline/inverseQuiz');
const { SESSIONS } = require('../eval/verdict/corpus');
const context = messages => ({conversation:{messages}});
const quiz = context([{role:'user',content:'Quiz me on inverse functions'}, {role:'assistant',content:'Find the inverse of f(x)=3x−5.'}]);

test.each(SESSIONS.filter(s=>s.id.startsWith('sess-inverse')))('$id grades grouped answers against the original', session => {
  for (const answer of session.correct) expect(quizTurn(answer, context(session.turns))).toMatchObject({correct:true,step:false});
  for (const answer of session.wrong) expect(quizTurn(answer, context(session.turns)).correct).toBe(false);
});
test('steps earn no solve, equivalence works on either side, no solution in hints', () => {
  for (const eq of ['x=3y-5','x+5=3y']) expect(quizTurn(eq, quiz)).toMatchObject({correct:true,step:true});
  for (const eq of ['y=\\frac{x+5}{3}', '(x+5)/3=y','y=x/3+5/3','f^{-1}(x)=(x+5)/3']) {
    expect(quizTurn(eq,quiz)).toMatchObject({correct:true,step:false});
  }
  expect(quizTurn('y=x+5/3',quiz).text).toMatch(/grouping/);
  expect(quizTurn('y=(x+5)/4',quiz).text).toMatch(/divisor/);
  expect(quizTurn('(x+6)/3=y',quiz).text).not.toContain('x+5');
});
test('unsupported, stale, assigned and unrelated work stays with the normal tutor', () => {
  for (const text of ['give me the answer','x=3','y=x^2','y=(x+5)/3 or y=1','y=(x+5)/3, why?']) expect(quizTurn(text,quiz)).toBeNull();
  for (const key of ['isCourseMode','actReviewMiss','hasRecentUpload','checkWork']) expect(quizTurn('y=(x+5)/3',{...quiz,[key]:true})).toBeNull();
  for (const content of ['Next question: solve 3x=9.', 'Find the inverse of f(x)=3x-5x^2.', 'Find the inverse of f(x)=0x+2.']) {
    expect(quizTurn('y=(x+5)/3',context([...quiz.conversation.messages,{role:'assistant',content}]))).toBeNull();
  }
});

test('pacing feedback is not a solve and the latest inverse replaces the old one', () => {
  const asked = context([
    {role:'user', content:'Rapid fire'},
    {role:'assistant', content:'Quick one: find f^{-1}(x) for f(x)=2x−7. Narrate the swap.'},
    {role:'user', content:'y=(x+7)/2'},
    {role:'assistant', content:'What did you get after swapping x and y?'},
  ]);
  const pace = quizTurn('Why? I want to go rapid fire.', asked);
  expect(pace.correct).toBeNull();
  expect(pace.commands).toEqual([{action:'pose',tex:'f(x)=4x+1'}]);
  expect(quizTurn('Rapid fire',context([{role:'assistant', content:'Ready for fractions?'}]))).toBeNull();
});
