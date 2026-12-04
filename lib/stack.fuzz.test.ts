/**
 * Random lists, every possible drop. Run: npx tsx lib/stack.fuzz.test.ts
 *
 * The example tests in stack.test.ts pin down the cases we thought of. This
 * throws thousands of made-up lists at the same code and checks the things
 * that must hold for all of them: nothing is ever lost, struck stops are
 * never rewritten, and a drop lands on the row the drag was over.
 */
import { LineId, Task } from './types';
import { applyShownDrop, buildFeed, inheritLines, ListDropIntent, paintStack, stackOriginal } from './stack';

const day = new Date(2026, 5, 10).setHours(0, 0, 0, 0);
const now = day + 9 * 3600_000;
const yesterday = day - 5 * 3600_000;

// Small seeded generator, so a failure can be replayed.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LINES: LineId[] = ['red', 'blue', 'green'];

function makeList(rand: () => number): Task[] {
  const n = 1 + Math.floor(rand() * 12);
  const tasks: Task[] = [];
  for (let i = 0; i < n; i++) {
    const id = String.fromCharCode(97 + i);
    const t: Task = { id, text: id, completed: false, createdAt: 0 };
    const r = rand();
    if (r < 0.4) {
      t.completed = true;
      const kind = rand();
      t.completedAt = kind < 0.7 ? now : yesterday;
      if (kind > 0.5 && kind < 0.6) t.shelf = 'bottom';
      if (kind > 0.6 && kind < 0.7) t.shelf = 'away';
    }
    // Mostly a step of something just above, the way the list makes them;
    // sometimes a link to anywhere, the way the Map can.
    if (i > 0 && rand() < 0.45) {
      const back = rand() < 0.8 ? 1 + Math.floor(rand() * Math.min(3, i)) : 1 + Math.floor(rand() * i);
      const up = tasks[i - back];
      t.after = [up.after?.length && rand() < 0.6 ? up.after[0] : up.id];
      if (rand() < 0.15) {
        const other = tasks[Math.floor(rand() * i)].id;
        if (!t.after.includes(other)) t.after.push(other);
      }
    }
    if (rand() < 0.2) t.collapsed = true;
    if (rand() < 0.35) t.line = LINES[Math.floor(rand() * LINES.length)];
    tasks.push(t);
  }
  return tasks;
}

const ids = (list: Task[]) => list.map((t) => t.id).join(' ');
const show = (list: Task[]) =>
  list
    .map((t) => `${t.id}${t.completed ? (t.completedAt === now ? (t.shelf === 'away' ? '~' : 'x') : 'y') : ''}${t.collapsed ? '^' : ''}${t.after?.length ? `<${t.after.join('')}` : ''}${t.line ? `:${t.line[0]}` : ''}`)
    .join(' ');

let checks = 0;
let exact = 0;
let plainLists = 0;
const failures = new Map<string, string[]>();
function fail(kind: string, detail: string) {
  const list = failures.get(kind) ?? [];
  if (list.length < 4) list.push(detail);
  failures.set(kind, list);
  failCount.set(kind, (failCount.get(kind) ?? 0) + 1);
}
const failCount = new Map<string, number>();

function hasCycle(tasks: Task[]): boolean {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const state = new Map<string, number>();
  const visit = (id: string): boolean => {
    if (state.get(id) === 1) return true;
    if (state.get(id) === 2) return false;
    state.set(id, 1);
    for (const up of byId.get(id)?.after ?? []) if (byId.has(up) && visit(up)) return true;
    state.set(id, 2);
    return false;
  };
  return tasks.some((t) => visit(t.id));
}

function checkFeed(tasks: Task[], showDone: boolean, where: string) {
  const feed = buildFeed(tasks, day, showDone);
  const pos = new Map(tasks.map((t, i) => [t.id, i]));
  // Rows are a selection of the list, in the list's order.
  for (let i = 1; i < feed.rows.length; i++) {
    if (pos.get(feed.rows[i].id)! <= pos.get(feed.rows[i - 1].id)!) fail('rows out of order', where);
  }
  if (new Set(feed.rows.map((t) => t.id)).size !== feed.rows.length) fail('row shown twice', where);
  // Struck rows only when they're meant to show, and only today's.
  for (const t of feed.rows) {
    if (!t.completed) continue;
    if (!showDone) fail('struck row shown while minimised', where);
    if (t.completedAt !== now || t.shelf === 'away') fail('old or put-away struck row shown', where);
  }
  // Stop numbers run 1..n down the open rows.
  const open = feed.rows.filter((t) => !t.completed);
  open.forEach((t, i) => {
    if (feed.stops.get(t.id) !== i + 1) fail('stop numbers not in sequence', where);
  });
  if (feed.stops.size !== open.length) fail('stop number for a row not shown', where);
  // Stop numbers don't depend on whether struck rows show.
  // Every open row can be lifted, and what lifts with it is the rows right under it.
  const rowAt = new Map(feed.rows.map((t, i) => [t.id, i]));
  for (const t of open) {
    const end = feed.ends.get(t.id);
    const from = pos.get(t.id)!;
    if (end === undefined || end <= from || end > tasks.length) {
      fail('open row with no block', where);
      continue;
    }
    const span = feed.spans.get(t.id) ?? 1;
    const shownInBlock = tasks.slice(from, end).filter((b) => rowAt.has(b.id));
    if (shownInBlock.length !== span) fail('span does not match the block', where);
    shownInBlock.forEach((b, k) => {
      if (rowAt.get(b.id) !== rowAt.get(t.id)! + k) fail('block rows not contiguous', where);
    });
    // Nothing hidden is left stranded right after the block's start.
    for (let i = from + 1; i < end; i++) if (tasks[i].id === t.id) fail('block contains itself twice', where);
  }
  for (const id of feed.stepped) {
    const t = tasks[pos.get(id)!];
    if (!t.completed || !rowAt.has(id)) fail('stepped row is not a shown struck row', where);
  }
  checks++;
  return feed;
}

/**
 * A list with nothing folded and no loose ends: every link an open stop has
 * is to the stop at the top of the stack it sits in. On these the rows after
 * a drop must be exactly the rows the drag showed. Folds and loose links
 * (a step cut off from its stack by a stop dropped in between, or a link
 * drawn on the Map) can open, close or re-form on a drop, so there the rows
 * may change; everything else is still checked.
 */
function isPlain(tasks: Task[]): boolean {
  if (tasks.some((t) => t.collapsed)) return false;
  const open = tasks.filter((t) => !t.completed);
  return open.every((t, i) => {
    if (!t.after?.length) return true;
    const original = stackOriginal(open, i);
    return original.id !== t.id && t.after.length === 1 && t.after[0] === original.id;
  });
}

const INTENTS: ListDropIntent[] = ['move', 'tuck', 'untuck'];
const RUNS = Number(process.argv[2] ?? 4000);

for (let seed = 1; seed <= RUNS; seed++) {
  const rand = rng(seed);
  const tasks = makeList(rand);
  const frozen = JSON.stringify(tasks);

  const shownFeed = checkFeed(tasks, true, `seed ${seed}: ${show(tasks)}`);
  const hiddenFeed = checkFeed(tasks, false, `seed ${seed}: ${show(tasks)}`);
  // Minimising takes struck rows out and changes nothing else.
  if (ids(hiddenFeed.rows) !== ids(shownFeed.rows.filter((t) => !t.completed))) fail('minimised feed is not the shown feed minus struck rows', `seed ${seed}: ${show(tasks)}`);
  for (const [id, n] of shownFeed.stops) if (hiddenFeed.stops.get(id) !== n) fail('stop number changes when minimised', `seed ${seed}: ${show(tasks)}`);

  const startedAcyclic = !hasCycle(tasks);
  const plain = isPlain(tasks);
  if (plain) plainLists++;

  for (const showDone of [true, false]) {
    const feed = showDone ? shownFeed : hiddenFeed;
    for (const row of feed.rows) {
      if (row.completed) continue;
      const span = feed.spans.get(row.id) ?? 1;
      const at = feed.rows.findIndex((t) => t.id === row.id);
      const blockRows = feed.rows.slice(at, at + span);
      const others = feed.rows.filter((t) => !blockRows.includes(t));
      for (let to = 0; to <= others.length; to++) {
        for (const intent of INTENTS) {
          const where = `seed ${seed} ${showDone ? 'shown' : 'hidden'} drop ${row.id}→${to} ${intent}: ${show(tasks)}`;
          const out = applyShownDrop(tasks, row.id, to, intent, day, showDone);
          checks++;
          if (JSON.stringify(tasks) !== frozen) fail('input list was mutated', where);

          // Nothing lost, nothing doubled.
          if ([...out.tasks.map((t) => t.id)].sort().join() !== [...tasks.map((t) => t.id)].sort().join()) fail('a stop was lost or doubled', `${where} => ${show(out.tasks)}`);

          // A struck stop is never rewritten by moving an open one.
          const before = new Map(tasks.map((t) => [t.id, t]));
          for (const t of out.tasks) {
            const was = before.get(t.id)!;
            if (was.completed && JSON.stringify(was) !== JSON.stringify(t)) fail('a struck stop was changed', `${where} => ${show(out.tasks)}`);
            if (was.completed !== t.completed || was.text !== t.text) fail('a stop changed state', where);
            // Only links, fold and colour may change on an open one.
            if (!was.completed) {
              const { after: _a, collapsed: _c, line: _l, ...restWas } = was;
              const { after: _a2, collapsed: _c2, line: _l2, ...restNow } = t;
              if (JSON.stringify(restWas) !== JSON.stringify(restNow)) fail('an open stop lost a field', where);
              if (was.line && t.line !== was.line) fail('a drop repainted a stop that had a colour', `${where} => ${show(out.tasks)}`);
            }
            if (t.after?.includes(t.id)) fail('a stop waits on itself', `${where} => ${show(out.tasks)}`);
            if (t.after && t.after.length === 0) fail('empty after left behind', where);
            if (t.after && new Set(t.after).size !== t.after.length) fail('duplicate link', `${where} => ${show(out.tasks)}`);
          }
          if (startedAcyclic && hasCycle(out.tasks)) fail('a drop made a loop of links', `${where} => ${show(out.tasks)}`);

          // Everything that didn't travel keeps its order.
          const liftedIds = new Set(tasks.slice(tasks.findIndex((t) => t.id === row.id), feed.ends.get(row.id)!).map((t) => t.id));
          const restBefore = tasks.filter((t) => !liftedIds.has(t.id)).map((t) => t.id).join(' ');
          const restAfter = out.tasks.filter((t) => !liftedIds.has(t.id)).map((t) => t.id).join(' ');
          if (restBefore !== restAfter) fail('stops that were not moved changed order', `${where} => ${show(out.tasks)}`);
          // The travelling block stays together, in order.
          const blockBefore = tasks.filter((t) => liftedIds.has(t.id)).map((t) => t.id).join(' ');
          if (!ids(out.tasks).includes(blockBefore)) fail('the travelling block was split', `${where} => ${show(out.tasks)}`);

          // It lands where the drag left it: right before the row it was dropped on.
          const landed = out.tasks.findIndex((t) => t.id === row.id);
          if (to < others.length) {
            const target = out.tasks.findIndex((t) => t.id === others[to].id);
            if (target !== landed + liftedIds.size) fail('did not land right before the row it was dropped on', `${where} => ${show(out.tasks)}`);
          } else if (landed + liftedIds.size !== out.tasks.length) {
            fail('dropped past the end but did not land last', `${where} => ${show(out.tasks)}`);
          }

          // The feed after the drop is sound too.
          const after = checkFeed(out.tasks, showDone, `after ${where} => ${show(out.tasks)}`);

          // The rows on screen are the same rows, with the lifted ones at the
          // slot. Only a fold opening or closing may change which rows show.
          const expected = [...others.slice(0, to), ...blockRows, ...others.slice(to)].map((t) => t.id).join(' ');
          const got = ids(after.rows);
          if (plain) exact++;
          if (got !== expected && plain) {
            const want = expected.split(' ');
            const have = got.split(' ');
            const missing = want.filter((id) => !have.includes(id));
            const extra = have.filter((id) => !want.includes(id));
            const kind = missing.length ? 'a drop made rows disappear' : extra.length ? 'a drop made rows appear' : 'rows landed in a different order than the drag showed';
            fail(`${kind} (${intent})`, `${where}\n      expected ${expected}\n      got      ${got}  (${show(out.tasks)})`);
          }

          if (intent === 'tuck' && out.result.kind === 'tucked') {
            const me = out.tasks.find((t) => t.id === row.id)!;
            const parent = out.tasks.find((t) => t.text === (out.result as { parent: string }).parent)!;
            if (me.after?.[0] !== parent.id) fail('tucked but not linked to the stop named', `${where} => ${show(out.tasks)}`);
            if (parent.completed) fail('tucked under a struck stop', `${where} => ${show(out.tasks)}`);
            if (!before.get(row.id)!.line && parent.line && me.line !== parent.line) fail('tucked stop did not take the colour', `${where} => ${show(out.tasks)}`);
            if (parent.collapsed) fail('tucked into a stack that stayed folded', `${where} => ${show(out.tasks)}`);
          }
          if (intent === 'untuck' && out.tasks.find((t) => t.id === row.id)!.after?.length) fail('untucked but still linked', where);

          // Dropping a stop back on its own slot with no gesture changes nothing.
          if (intent === 'move' && to === at) {
            if (ids(out.tasks) !== ids(tasks)) fail('dropping in place reordered the list', `${where} => ${show(out.tasks)}`);
          }
        }
      }
    }
  }

  // Colour rules never lose or reorder anything, and never touch struck stops.
  const inherited = inheritLines(tasks);
  if (ids(inherited) !== ids(tasks)) fail('inheritLines reordered', `seed ${seed}`);
  inherited.forEach((t, i) => {
    const was = tasks[i];
    if (was.completed && t !== was) fail('inheritLines touched a struck stop', `seed ${seed}: ${show(tasks)}`);
    if (was.line && t.line !== was.line) fail('inheritLines repainted', `seed ${seed}: ${show(tasks)}`);
    const { line: _l, ...a } = was;
    const { line: _l2, ...b } = t;
    if (JSON.stringify(a) !== JSON.stringify(b)) fail('inheritLines changed more than colour', `seed ${seed}`);
  });
  if (ids(inheritLines(inherited)) !== ids(inherited) || JSON.stringify(inheritLines(inherited)) !== JSON.stringify(inherited)) fail('inheritLines is not settled after one pass', `seed ${seed}: ${show(tasks)}`);
  for (const t of tasks) {
    const painted = paintStack(tasks, t.id, 'orange');
    if (ids(painted) !== ids(tasks)) fail('paintStack reordered', `seed ${seed}`);
    painted.forEach((p, i) => {
      const was = tasks[i];
      if (p.id !== t.id && was.completed && p !== was) fail('paintStack touched a struck stop', `seed ${seed}: paint ${t.id}: ${show(tasks)}`);
      if (p.id !== t.id && p.line !== was.line && was.line !== t.line) fail('paintStack repainted a step with its own colour', `seed ${seed}: paint ${t.id}: ${show(tasks)}`);
    });
    if (painted.find((p) => p.id === t.id)!.line !== 'orange') fail('paintStack did not paint the stop', `seed ${seed}`);
    checks++;
  }
}

if (failures.size) {
  for (const [kind, list] of failures) {
    console.log(`FAIL (${failCount.get(kind)}x) ${kind}`);
    for (const d of list) console.log(`    ${d}`);
  }
  console.log(`\n${checks} checks over ${RUNS} lists, ${failures.size} kinds of failure`);
  process.exit(1);
}
console.log(`ok ${checks} checks over ${RUNS} random lists (${exact} drops on ${plainLists} plain lists matched row for row)\nall passed`);
