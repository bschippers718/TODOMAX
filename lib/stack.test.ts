/**
 * Run: npx tsx lib/stack.test.ts
 */
import { applyShownDrop, buildFeed, startOfDay, struckInPlace } from './stack';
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
assert(!struckInPlace(stop('a', { struck: 'today', shelf: 'bottom' }), day), 'sent to the bottom: not in place');
assert(!struckInPlace(stop('a', { struck: 'today', shelf: 'away' }), day), 'put away behind the count: not in place');
assert(!struckInPlace(stop('a'), day), 'an open stop is not a struck one');

{
  const tasks = [stop('a'), stop('b', { struck: 'today' }), stop('c'), stop('d', { struck: 'yesterday' }), stop('e', { struck: 'today', shelf: 'bottom' }), stop('f', { struck: 'today', shelf: 'away' }), stop('g')];
  const feed = buildFeed(tasks, day);
  same(ids(feed.rows), 'a b c g', 'feed keeps a struck stop where it was; sent-away and older ones leave');
  same([...feed.stops], [['a', 1], ['c', 2], ['g', 3]], 'stop numbers count open stops only');
  same([...feed.stepped], [], 'a loose struck stop is not stepped in');
}

{
  const tasks = [stop('a', { struck: 'today' }), stop('b', { struck: 'today' })];
  same(rowsOf(tasks), 'a b', 'every stop struck: they all still stand in the list');
  same(buildFeed(tasks, day).stops.size, 0, 'and nothing has a stop number');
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

if (failed) {
  console.error(`\n${failed} failed`);
  process.exit(1);
}
console.log('\nall passed');
