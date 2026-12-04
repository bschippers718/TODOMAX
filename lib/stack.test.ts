/**
 * Run: npx tsx lib/stack.test.ts
 */
import { applyShownDrop, buildFeed, clearStruck, inheritLines, paintStack, startOfDay, struckInPlace } from './stack';
import { Task } from './types';

let failed = 0;
function assert(cond: boolean, msg: string) {
  if (!cond) {
    failed++;
    console.error('FAIL', msg);
  } else {
    console.log('ok ', msg);
  }
}
function same(got: unknown, want: unknown, msg: string) {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  assert(a === b, a === b ? msg : `${msg}\n     got  ${a}\n     want ${b}`);
}

const now = new Date(2026, 10, 24, 15, 0, 0).getTime();
const day = startOfDay(now);
const yesterday = now - 86_400_000;

type Extra = Partial<Task> & { struck?: 'today' | 'yesterday' };
function stop(id: string, extra: Extra = {}): Task {
  const { struck, ...rest } = extra;
  return {
    id,
    text: id.toUpperCase(),
    completed: Boolean(struck),
    createdAt: 0,
    ...(struck ? { completedAt: struck === 'today' ? now : yesterday } : {}),
    ...rest,
  };
}
const ids = (list: Task[]) => list.map((t) => t.id).join(' ');
const rowsOf = (tasks: Task[]) => ids(buildFeed(tasks, day).rows);
const drop = (tasks: Task[], id: string, to: number, intent: 'move' | 'tuck' | 'untuck' = 'move') => applyShownDrop(tasks, id, to, intent, day);

// ---- What stays in the list -------------------------------------------------

assert(struckInPlace(stop('a', { struck: 'today' }), day), 'struck today, not sent anywhere: stays in place');
assert(!struckInPlace(stop('a', { struck: 'yesterday' }), day), "yesterday's strike does not stay in place");
assert(struckInPlace(stop('a', { struck: 'today', shelf: 'bottom' }), day), 'sent to the bottom by an older build: back in place');
assert(!struckInPlace(stop('a', { struck: 'today', shelf: 'away' }), day), 'put away behind the count: not in place');
assert(!struckInPlace(stop('a'), day), 'an open stop is not a struck one');

{
  const tasks = [stop('a'), stop('b', { struck: 'today' }), stop('c'), stop('d', { struck: 'yesterday' }), stop('e', { struck: 'today', shelf: 'bottom' }), stop('f', { struck: 'today', shelf: 'away' }), stop('g')];
  const feed = buildFeed(tasks, day);
  same(ids(feed.rows), 'a b c e g', 'feed keeps a struck stop where it was; put-away and older ones leave');
  same([...feed.stops], [['a', 1], ['c', 2], ['g', 3]], 'stop numbers count open stops only');
  same([...feed.stepped], [], 'a loose struck stop is not stepped in');
}

{
  const tasks = [stop('a', { struck: 'today' }), stop('b', { struck: 'today' })];
  same(rowsOf(tasks), 'a b', 'every stop struck: they all still stand in the list');
  same(buildFeed(tasks, day).stops.size, 0, 'and nothing has a stop number');
}

// ---- Minimised: struck stops take no rows -----------------------------------

{
  const tasks = [stop('a'), stop('x', { struck: 'today' }), stop('b'), stop('y', { struck: 'today' }), stop('c')];
  const feed = buildFeed(tasks, day, false);
  same(ids(feed.rows), 'a b c', 'minimised: only open stops are rows');
  same([...feed.stops], [['a', 1], ['b', 2], ['c', 3]], 'and the stop numbers are the same as when they show');
  same(ids(applyShownDrop(tasks, 'c', 1, 'move', day, false).tasks), 'a x c b y', 'a drop counts open rows only when struck ones are minimised');
  same(ids(applyShownDrop(tasks, 'c', 1, 'move', day, true).tasks), 'a c x b y', 'and counts them when they show');
  same(ids(applyShownDrop(tasks, 'a', 2, 'move', day, false).tasks), 'b y c a x', 'a hidden struck stop goes with the stop above it');

  const stack = [stop('p'), stop('s1', { after: ['p'], struck: 'today' }), stop('s2', { after: ['p'] }), stop('z')];
  const hidden = buildFeed(stack, day, false);
  same(ids(hidden.rows), 'p s2 z', 'minimised: a struck step leaves its stack too');
  same(hidden.spans.get('p'), 2, 'and the stack lifts as the rows that show');
  same(ids(applyShownDrop(stack, 'p', 1, 'move', day, false).tasks), 'z p s1 s2', 'but still travels with it');
}

// ---- Stacks with struck steps ----------------------------------------------

{
  // p with steps s1 (struck), s2 (open).
  const tasks = [stop('p'), stop('s1', { after: ['p'], struck: 'today' }), stop('s2', { after: ['p'] }), stop('z')];
  const feed = buildFeed(tasks, day);
  same(ids(feed.rows), 'p s1 s2 z', 'a struck step stays under its stop');
  same([...feed.stepped], ['s1'], 'and stays stepped in');
  same(feed.steps.get('p'), 1, 'only open steps are counted on the fold control');
  same([...feed.stops], [['p', 1], ['s2', 2], ['z', 3]], 'numbers skip the struck step');

  const folded = tasks.map((t) => (t.id === 'p' ? { ...t, collapsed: true } : t));
  same(rowsOf(folded), 'p z', 'folding the stop hides its struck step with the open ones');
}

{
  // A loose struck stop that happens to sit inside a stack hides with it.
  const tasks = [stop('p', { collapsed: true }), stop('s1', { after: ['p'] }), stop('x', { struck: 'today' }), stop('s2', { after: ['p'] }), stop('z')];
  same(rowsOf(tasks), 'p z', 'a struck stop in the middle of a folded stack folds with it');
}

{
  // Struck stop after the last step of a folded stack: outside the stack.
  const tasks = [stop('p', { collapsed: true }), stop('s1', { after: ['p'] }), stop('x', { struck: 'today' }), stop('z')];
  same(rowsOf(tasks), 'p x z', 'a struck stop after a folded stack is not swallowed by it');
}

{
  // Every step struck: nothing open to fold, so the fold flag must not hide them.
  const tasks = [stop('p', { collapsed: true }), stop('s1', { after: ['p'], struck: 'today' }), stop('z')];
  const feed = buildFeed(tasks, day);
  same(ids(feed.rows), 'p s1 z', 'struck steps show when the stop has no open steps left to fold');
  same(feed.steps.get('p'), undefined, 'and the stop has no fold control');
}

{
  // The stop at the top of a stack is struck: its steps stand on their own.
  const tasks = [stop('p', { struck: 'today' }), stop('s1', { after: ['p'] }), stop('s2', { after: ['p'] })];
  const feed = buildFeed(tasks, day);
  same(ids(feed.rows), 'p s1 s2', 'striking the top of a stack leaves everything in place');
  same(feed.steps.size, 0, 'and nothing is a step any more');
}

// ---- Drops land where the drag showed them ---------------------------------

{
  const tasks = [stop('a'), stop('x', { struck: 'today' }), stop('b'), stop('c')];
  same(ids(drop(tasks, 'c', 0).tasks), 'c a x b', 'drop to the top, past a struck row');
  same(ids(drop(tasks, 'a', 1).tasks), 'x a b c', 'drop just below a struck row');
  same(ids(drop(tasks, 'a', 2).tasks), 'x b a c', 'drop two rows down, across a struck row');
  same(ids(drop(tasks, 'a', 3).tasks), 'x b c a', 'drop to the end');
  same(ids(drop(tasks, 'c', 1).tasks), 'a c x b', 'drop just above a struck row');
  assert(drop(tasks, 'a', 0).tasks === tasks, 'drop in its own slot changes nothing');
  assert(drop(tasks, 'x', 0).tasks === tasks, 'a struck stop cannot be dropped');
  assert(drop(tasks, 'nope', 0).tasks === tasks, 'an unknown id changes nothing');
}

{
  // Rows that aren't shown never take a slot and never move.
  const tasks = [stop('o', { struck: 'yesterday' }), stop('a'), stop('w', { struck: 'today', shelf: 'away' }), stop('b'), stop('x', { struck: 'today' }), stop('c')];
  same(rowsOf(tasks), 'a b x c', 'shown rows');
  same(rowsOf(drop(tasks, 'c', 1).tasks), 'a c b x', 'drop lands on the shown slot');
  same(rowsOf(drop(tasks, 'a', 3).tasks), 'b x c a', 'drop to the end of the shown rows');
}

{
  // Tuck under the open stop above, however many struck rows sit between.
  const tasks = [stop('a'), stop('x', { struck: 'today' }), stop('b')];
  const out = drop(tasks, 'b', 2, 'tuck');
  same(out.result, { kind: 'tucked', parent: 'A' }, 'tuck across a struck row joins the open stop above');
  same(out.tasks.find((t) => t.id === 'b')?.after, ['a'], 'and records the link');
  same(ids(out.tasks), 'a x b', 'without moving anything');
  const feed = buildFeed(out.tasks, day);
  same(feed.steps.get('a'), 1, 'the struck row between them does not break the stack');

  same(drop(tasks, 'a', 0, 'tuck').result, { kind: 'nothing-above' }, 'tuck at the top has nothing above');
  const top = [stop('x', { struck: 'today' }), stop('a'), stop('b')];
  same(drop(top, 'a', 1, 'tuck').result, { kind: 'nothing-above' }, 'a struck row is not something to tuck under');
}

{
  // Untuck and move-away still forget the link.
  const tasks = [stop('p'), stop('x', { struck: 'today' }), stop('s', { after: ['p'] }), stop('z')];
  same(drop(tasks, 's', 2, 'untuck').tasks.find((t) => t.id === 's')?.after, undefined, 'untuck clears the link');
  same(drop(tasks, 's', 3).tasks.find((t) => t.id === 's')?.after, undefined, 'moving out of the stack forgets the link');
  same(drop(tasks, 's', 1).tasks.find((t) => t.id === 's')?.after, ['p'], 'moving above the struck row but still under its stop keeps it');
}

{
  // A folded stop travels with everything folded under it, struck or not.
  const tasks = [stop('a'), stop('p', { collapsed: true }), stop('s1', { after: ['p'], struck: 'today' }), stop('s2', { after: ['p'] }), stop('z')];
  same(rowsOf(tasks), 'a p z', 'folded stack shows as one row');
  const out = drop(tasks, 'p', 2);
  same(ids(out.tasks), 'a z p s1 s2', 'the folded stop moves with its struck and open steps');
  same(rowsOf(out.tasks), 'a z p', 'and stays folded');
  const up = drop(tasks, 'z', 1);
  same(ids(up.tasks), 'a z p s1 s2', 'dropping above a folded stack lands above the whole of it');
  const under = drop(tasks, 'a', 1);
  same(ids(under.tasks), 'p s1 s2 a z', 'dropping below a folded stack lands after its last step');
}

{
  // Tucking into a folded stack opens it, so the stop doesn't vanish.
  const tasks = [stop('p', { collapsed: true }), stop('s1', { after: ['p'] }), stop('z')];
  const out = drop(tasks, 'z', 1, 'tuck');
  same(out.result, { kind: 'tucked', parent: 'P' }, 'tuck under a folded stop');
  same(out.tasks.find((t) => t.id === 'p')?.collapsed, undefined, 'opens the stack');
  same(rowsOf(out.tasks), 'p s1 z', 'so every step shows');
}

{
  // A leftover fold flag on a stop with no steps must not swallow a new step.
  const tasks = [stop('p', { collapsed: true }), stop('z')];
  const out = drop(tasks, 'z', 1, 'tuck');
  same(rowsOf(out.tasks), 'p z', 'tucking under a stop with a stale fold flag keeps the new step in view');
}

{
  // No struck rows at all: plain reorder.
  const tasks = [stop('a'), stop('b'), stop('c'), stop('d')];
  same(ids(drop(tasks, 'a', 2).tasks), 'b c a d', 'plain move down');
  same(ids(drop(tasks, 'd', 0).tasks), 'd a b c', 'plain move up');
  same(ids(drop(tasks, 'b', 99).tasks), 'a c d b', 'slot past the end clamps');
  same(ids(drop(tasks, 'b', -3).tasks), 'b a c d', 'slot before the start clamps');
}

// ---- A stop takes its steps with it -----------------------------------------

{
  const tasks = [stop('p'), stop('c1', { after: ['p'] }), stop('c2', { after: ['p'] }), stop('x'), stop('y')];
  const feed = buildFeed(tasks, day);
  same([...feed.spans], [['p', 3]], 'an open stack lifts as three rows; loose stops and steps lift alone');

  // `to` counts the rows left once the stack is lifted out: x y.
  const down = drop(tasks, 'p', 1);
  same(ids(down.tasks), 'x p c1 c2 y', 'moving the stop down takes its steps with it');
  same(buildFeed(down.tasks, day).steps.get('p'), 2, 'and they are still its steps');
  same(ids(drop(tasks, 'p', 2).tasks), 'x y p c1 c2', 'to the end of the list');
  assert(drop(tasks, 'p', 0).tasks === tasks, 'put down where it was: nothing changes');

  const lower = [stop('x'), stop('y'), stop('p'), stop('c1', { after: ['p'] }), stop('c2', { after: ['p'] })];
  same(ids(drop(lower, 'p', 0).tasks), 'p c1 c2 x y', 'moving the stop up takes its steps with it');
  same(ids(drop(lower, 'p', 1).tasks), 'x p c1 c2 y', 'up by one');

  same(ids(drop(tasks, 'c1', 2).tasks), 'p c2 c1 x y', 'a step still moves on its own');
  same(drop(tasks, 'c2', 4).tasks.find((t) => t.id === 'c2')?.after, undefined, 'and leaving the stack still forgets the link');
}

{
  // Struck steps ride along: one between open steps, one after the last.
  const tasks = [stop('p'), stop('c1', { after: ['p'], struck: 'today' }), stop('c2', { after: ['p'] }), stop('c3', { after: ['p'], struck: 'today' }), stop('z', { struck: 'today' }), stop('x')];
  same(buildFeed(tasks, day).spans.get('p'), 4, 'struck steps count among the rows that lift');
  same(ids(drop(tasks, 'p', 2).tasks), 'z x p c1 c2 c3', 'struck steps travel; a loose struck stop after the stack stays');
}

{
  // Every step struck: they still go where their stop goes.
  const tasks = [stop('p'), stop('c1', { after: ['p'], struck: 'today' }), stop('x')];
  same(ids(drop(tasks, 'p', 1).tasks), 'x p c1', 'a stop with only struck steps takes them too');
}

{
  // Tucking a stop that has steps brings them in as steps of the new stop.
  const tasks = [stop('a'), stop('p'), stop('c1', { after: ['p'] })];
  const out = drop(tasks, 'p', 1, 'tuck');
  same(out.result, { kind: 'tucked', parent: 'A' }, 'tuck a stop that has a step');
  same(out.tasks.map((t) => t.after ?? []), [[], ['a'], ['a']], 'its step becomes a step of the same stop');
}

// ---- Steps wear their stop's colour ----------------------------------------

{
  const tasks = [stop('p', { line: 'orange' }), stop('c')];
  same(drop(tasks, 'c', 1, 'tuck').tasks[1].line, 'orange', 'a plain stop tucked under a coloured one takes its colour');

  const own = [stop('p', { line: 'orange' }), stop('c', { line: 'blue' })];
  same(drop(own, 'c', 1, 'tuck').tasks[1].line, 'blue', 'a stop with its own colour keeps it');

  const plain = [stop('p'), stop('c', { line: 'blue' })];
  same(drop(plain, 'c', 1, 'tuck').tasks.map((t) => t.line), [undefined, 'blue'], 'tucking under a plain stop changes no colours');

  const family = [stop('a', { line: 'green' }), stop('p'), stop('c1', { after: ['p'] })];
  same(drop(family, 'p', 1, 'tuck').tasks.map((t) => t.line), ['green', 'green', 'green'], 'steps that come in with a tucked stop take the colour too');

  const sibling = [stop('p', { line: 'orange' }), stop('s', { after: ['p'] }), stop('c')];
  same(drop(sibling, 'c', 2, 'tuck').tasks.map((t) => t.line), ['orange', undefined, 'orange'], 'a step already there, left plain on purpose, is not repainted');

  same(drop(tasks, 'c', 1).tasks[1].line, undefined, 'a plain move changes no colours');
}

{
  const tasks = [stop('p', { line: 'orange' }), stop('c1', { after: ['p'], line: 'orange' }), stop('c2', { after: ['p'], line: 'blue' }), stop('c3', { after: ['p'], line: 'orange', struck: 'today' }), stop('x', { line: 'orange' })];
  const out = paintStack(tasks, 'p', 'green');
  same(out.map((t) => t.line), ['green', 'green', 'blue', 'orange', 'orange'], 'recolouring a stop recolours the steps that matched it, and nothing else');
  const off = paintStack(tasks, 'p', undefined);
  same(off.map((t) => t.line), [undefined, undefined, 'blue', 'orange', 'orange'], 'clearing a stop clears the steps that matched it');
  assert(!('line' in off[0]), 'a cleared colour leaves no key behind');
  assert(paintStack(tasks, 'p', 'orange') === tasks, 'same colour: nothing changes');
  same(paintStack(tasks, 'c1', 'red').map((t) => t.line), ['orange', 'red', 'blue', 'orange', 'orange'], 'recolouring a step touches only that step');

  const bare = [stop('p'), stop('c1', { after: ['p'] }), stop('c2', { after: ['p'], line: 'blue' })];
  same(paintStack(bare, 'p', 'red').map((t) => t.line), ['red', 'red', 'blue'], 'colouring a plain stop colours its plain steps');
}

{
  const tasks = [stop('p', { line: 'orange' }), stop('c1', { after: ['p'] }), stop('c2', { after: ['p'], line: 'blue' }), stop('d', { after: ['p'], struck: 'today' }), stop('q'), stop('e', { after: ['q'] }), stop('far', { after: ['p'] })];
  const out = inheritLines(tasks);
  same(out.map((t) => t.line), ['orange', 'orange', 'blue', undefined, undefined, undefined, undefined], 'old lists: plain open steps take their stop\'s colour; nothing else moves');
  assert(inheritLines(out) === out, 'and a second pass changes nothing');
}

// ---- Found by the random lists in stack.fuzz.test.ts --------------------------

{
  // Rows out of sight after a stack (minimised, or struck before today)
  // belong to the block above them, so a drop back in place is a no-op.
  const tasks = [stop('a'), stop('b', { after: ['a'] }), stop('x', { struck: 'today' }), stop('o', { struck: 'yesterday' }), stop('c')];
  assert(applyShownDrop(tasks, 'a', 0, 'move', day, false).tasks === tasks, 'minimised: a stack put back where it was leaves the list alone');
  assert(applyShownDrop(tasks, 'a', 0, 'move', day, true).tasks === tasks, 'shown: the same, with a struck-earlier stop after the stack');
  same(ids(applyShownDrop(tasks, 'a', 1, 'move', day, false).tasks), 'c a b x o', 'minimised: struck stops after a stack move with it');
  same(ids(applyShownDrop(tasks, 'b', 2, 'move', day, false).tasks), 'a c b x o', 'and with the step, if only the step moves');
  same(ids(applyShownDrop(tasks, 'c', 0, 'move', day, false).tasks), 'c a b x o', 'a stop moved up lands above the block, not inside it');
  const tail = [stop('a'), stop('b'), stop('x', { struck: 'today' })];
  assert(applyShownDrop(tail, 'b', 1, 'tuck', day, false).tasks.map((t) => t.id).join(' ') === 'a b x', 'minimised: tucking in place keeps a struck stop at the end where it was');
}

{
  // c is struck, waits on a, and d waits on c. Tucking a under d would make
  // a loop the moment c is put back.
  const tasks = [stop('a'), stop('c', { after: ['a'], struck: 'today' }), stop('d', { after: ['c'] })];
  const out = applyShownDrop(tasks, 'a', 2, 'tuck', day);
  same(out.result.kind, 'refused', 'a tuck that would loop through a struck stop is refused');
  assert(!out.tasks.find((t) => t.id === 'a')!.after, 'and leaves no link behind');
}

// ---- Clear struck ---------------------------------------------------------------

{
  const tasks = [stop('a'), stop('x', { struck: 'today' }), stop('b', { after: ['x', 'a'] }), stop('o', { struck: 'yesterday' }), stop('c', { after: ['o'] }), stop('w', { struck: 'today', shelf: 'away' })];
  const earlier = clearStruck(tasks, ['o', 'w']);
  same(ids(earlier), 'a x b c', 'clearing the struck-earlier list leaves today\'s done stop standing');
  assert(!('after' in earlier[3]) || earlier[3].after === undefined, 'a stop that waited only on a cleared one waits on nothing');
  same(earlier[2].after, ['x', 'a'], 'links to stops that stay are kept');
  const all = clearStruck(tasks);
  same(ids(all), 'a b c', 'with no list named, every struck stop goes');
  same(all[1].after, ['a'], 'and links to them go too');
  same(ids(clearStruck(tasks, ['a'])), ids(tasks), 'an open stop is never cleared, even if named');
  assert(clearStruck(tasks, []) === tasks, 'nothing named: nothing changes');
}

if (failed) {
  console.error(`\n${failed} failed`);
  process.exit(1);
}
console.log('\nall passed');
