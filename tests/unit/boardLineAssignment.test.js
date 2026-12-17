'use strict';
const { settleBoardTurn } = require('../../utils/pipeline/boardSettle');
const original = process.env.WORK_BOARD;
beforeEach(() => { process.env.WORK_BOARD = 'on'; });
afterEach(() => {
  if (original === undefined) delete process.env.WORK_BOARD;
  else process.env.WORK_BOARD = original;
});
test('board off produces no synthetic task', () => {
  process.env.WORK_BOARD = 'off';
  expect(turn(null, 'Slope 3 through (-5,2)').commands).toEqual([]);
});
const pose = tex => ({action:'pose',tex});
const verify = tex => ({action:'verify',tex});
function turn(prev, message, ...commands) {
  return settleBoardTurn({message, commands, ledger:prev?.ledger, pinTex:prev?.pin?.tex || prev?.ledger?.current?.problemTex, lastBoardAction:prev?.lastBoardAction});
}
const open = () => turn(null,'3(x-4)=15',pose('3(x-4)=15'));
test('Bob: reject the clipped attempt and a stale pose, verify only the student correction',()=>{
  const one=turn(open(),'My homework says slope 3 through (-5, 2). I got y - 2 = 3(x - 5).',pose('-2=3(x-5)'),verify('y-2=3(x-5)'));
  expect(one.ledger.current.problemTex).toContain('(-5,2)');
  expect(one.ledger.current.steps).toEqual([]);
  const two=turn(one,'Why subtract a negative?',pose('y-4=2(x-(-3))'),verify('11'));
  expect(two.ledger.current).toEqual(one.ledger.current);
  const three=turn(two,'Adding, so 8+3=11. I get y - 2 = 3(x + 5). Is that right?',verify('y-4=2(x+3)'));
  expect(three.ledger.current.steps).toEqual([verify('y-2=3(x+5)')]);
  expect(three.pin).toBeNull();
  expect(three.ledger.completed).toEqual([]); // untouched poses are never archived
});
test.each([
 ['Through (-2,5) with slope 3','y-5=3(x-2)','y-5=3(x+2)'],
 ['Slope -2/3 through (6,-1)','3y=9','2x+3y=9'],
 ['Slope 0 through (4,-7)','x=4','y=-7'],
 ['Through (-3,2) with undefined slope','y=2','x=-3'],
 ['Slope 3 through (-5,2)','y=3x+16','y=3x+17'],
 ['Slope 3 through (-5,2)','y=3x+17+x^2','y=3x+17'],
])('%s rejects %s then accepts %s',(task,bad,good)=>{
  const first=turn(open(),task+' I got '+bad,pose(bad),verify(bad));
  expect(first.lastBoardAction).toBe('pose');
  const last=turn(first,good,verify(bad));
  expect(last.ledger.current.steps).toEqual([verify(good)]);
  expect(last.ledger.current.problemTex).toEqual(first.ledger.current.problemTex);
});
test('an intermediate constant is not an answer',()=>{
  const start=turn(null,'Solve 3(x+2)=24',pose('3(x+2)=24'));
  const step=turn(start,'3x + 6 = 24, so 3x = 18. Is that right?',verify('x=6'));
  expect(step.commands).toEqual([]);
  expect(turn(step,'6',verify('x=6')).lastBoardAction).toBe('verify');
});
test('a new one-variable assignment can replace an unfinished line',()=>{
  const first=turn(null,'Through (-5,2) with slope 3');
  const next=turn(first,'2x + 1 = 13',pose('2x+1=13'));
  expect(next.ledger.current.problemTex).toBe('2x+1=13');
});
test('do not convert a perpendicular-line prompt into a given slope',()=>{
  expect(turn(null,'Through (-5,2) perpendicular to a line with slope 3').commands).toEqual([]);
});
test('a named example cannot solve the assignment with the same value',()=>{
  const result=settleBoardTurn({pinTex:'4(x-2)=12',message:'5',tutorText:'For the example 6x=30, yes!',commands:[verify('x=5')]});
  expect(result.commands).toEqual([]);
});
test('legitimate final work after an intermediate survives',()=>{
  const result=turn(open(),'3x-12=15, so x=27/3',verify('x=9'));
  expect(result.lastBoardAction).toBe('verify');
});
