import { LineId, Task } from './types';

export type ListDropIntent = 'move' | 'tuck' | 'untuck';

export type ListDropResult =
  | { kind: 'moved' }
  | { kind: 'untucked' }
  | { kind: 'nothing-above' }
  | { kind: 'kept' }
  | { kind: 'tucked'; parent: string }
  | { kind: 'refused'; parent: string };

/** Walk `after` upstream. True when `target` is already something `startId` waits on. */
function reaches(tasks: Task[], startId: string, target: string): boolean {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const seen = new Set<string>();
  const stack = [startId];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === target) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const up of byId.get(id)?.after ?? []) stack.push(up);
  }
  return false;
}

/**
 * The original at the top of the stack `index` belongs to. A supporter whose
 * parent sits directly above — with only other supporters of that same stop
 * in between — walks up to that original. A top-level stop is its own original.
 */
export function stackOriginal(list: Task[], index: number): Task {
  let i = index;
  const seen = new Set<string>();
  while (i >= 0 && !seen.has(list[i].id)) {
    seen.add(list[i].id);
    const ups = list[i].after ?? [];
    let parentIdx = -1;
    for (let p = i - 1; p >= 0; p--) {
      if (!ups.includes(list[p].id)) continue;
      let contiguous = true;
      for (let j = p + 1; j <= i; j++) {
        if (!(list[j].after ?? []).includes(list[p].id)) {
          contiguous = false;
          break;
        }
      }
      if (contiguous) {
        parentIdx = p;
        break;
      }
    }
    if (parentIdx < 0) break;
    i = parentIdx;
  }
  return list[i];
}

/** Still sitting in the contiguous run under one of the stops it waits on. */
function stillSupporting(list: Task[], index: number): boolean {
  const ups = list[index].after ?? [];
  if (!ups.length) return false;
  for (let i = index - 1; i >= 0; i--) {
    if (!ups.includes(list[i].id)) continue;
    const pid = list[i].id;
    let contiguous = true;
    for (let j = i + 1; j < index; j++) {
      if (!(list[j].after ?? []).includes(pid)) {
        contiguous = false;
        break;
      }
    }
    if (contiguous) return true;
  }
  return false;
}

/**
 * Everyone tucked under `parentId`, in one flat group. A stop that was tucked
 * under a supporter (a chain) is pulled up so it supports the original too.
 * Links to stops outside the group are kept.
 */
function flattenSupporters(open: Task[], parentId: string): Task[] {
  const start = open.findIndex((t) => t.id === parentId);
  if (start < 0) return open;
  const member = new Set<string>([parentId]);
  for (let i = start + 1; i < open.length; i++) {
    const ups = open[i].after ?? [];
    if (ups.some((a) => member.has(a))) member.add(open[i].id);
    else break;
  }
  return open.map((t) => {
    if (t.id === parentId || !member.has(t.id)) return t;
    const outside = (t.after ?? []).filter((a) => !member.has(a));
    const after = [parentId, ...outside.filter((a) => a !== parentId)];
    if (after.length === (t.after?.length ?? 0) && after.every((a, n) => t.after?.[n] === a)) return t;
    return { ...t, after };
  });
}

/** Local midnight at the start of the day `now` falls in. */
export function startOfDay(now = Date.now()): number {
  return new Date(now).setHours(0, 0, 0, 0);
}

/**
 * A struck stop still standing where it was struck: struck today, and not
 * put away by an older build. Yesterday's fold behind the struck count on
 * their own.
 */
export function struckInPlace(t: Task, dayStart: number): boolean {
  return t.completed && t.shelf !== 'away' && (t.completedAt ?? 0) >= dayStart;
}

export interface Feed {
  /** The list as shown, top to bottom: open stops, and struck ones still in place. */
  rows: Task[];
  /** Open steps hanging under each original that has any. */
  steps: Map<string, number>;
  /** Stop number (1-based) of each open row shown. */
  stops: Map<string, number>;
  /** Struck rows still sitting under the stop they were a step of. */
  stepped: Set<string>;
  /** Rows that travel with a stop when it's moved, itself included, where that's more than one. */
  spans: Map<string, number>;
  /** Where each shown open stop's travelling block ends in `tasks` (exclusive). */
  ends: Map<string, number>;
}

/**
 * How the list reads. Stacks are worked out among the open stops, so a
 * struck one never holds a stack together or apart; it just keeps its place
 * in the order. Steps of a folded stop are left out, struck or not. With
 * `showDone` off, struck stops are minimised: none of them take a row.
 */
export function buildFeed(tasks: Task[], dayStart: number, showDone = true): Feed {
  const open = tasks.filter((t) => !t.completed);
  const originalOf = new Map<string, Task>();
  const steps = new Map<string, number>();
  open.forEach((t, i) => {
    const original = stackOriginal(open, i);
    originalOf.set(t.id, original);
    if (original.id !== t.id) steps.set(original.id, (steps.get(original.id) ?? 0) + 1);
  });

  // The next open stop after each position, to tell when a struck row sits
  // in the middle of a stack rather than after it.
  const nextOpen: (Task | undefined)[] = new Array(tasks.length);
  let upcoming: Task | undefined;
  for (let i = tasks.length - 1; i >= 0; i--) {
    nextOpen[i] = upcoming;
    if (!tasks[i].completed) upcoming = tasks[i];
  }

  const rows: Task[] = [];
  const stops = new Map<string, number>();
  const stepped = new Set<string>();
  let above: Task | undefined;
  tasks.forEach((t, i) => {
    if (!t.completed) {
      above = t;
      const original = originalOf.get(t.id)!;
      if (original.id !== t.id && original.collapsed) return;
      rows.push(t);
      stops.set(t.id, stops.size + 1);
      return;
    }
    if (!showDone || !struckInPlace(t, dayStart)) return;
    const stack = above ? originalOf.get(above.id)! : undefined;
    const belongs = Boolean(stack && t.after?.includes(stack.id));
    const next = nextOpen[i];
    const between = Boolean(stack && next && next.id !== stack.id && originalOf.get(next.id)!.id === stack.id);
    // Folded away with the rest of the stack. A stop with no open steps left
    // has no fold control, so its struck steps always show.
    if (stack?.collapsed && (belongs || between) && (steps.get(stack.id) ?? 0) > 0) return;
    if (belongs) stepped.add(t.id);
    rows.push(t);
  });

  // What moves when a stop is moved: the stop, anything folded under it, and
  // its steps, with whatever sits between them. Struck steps come along too.
  const shown = new Set(rows.map((t) => t.id));
  const spans = new Map<string, number>();
  const ends = new Map<string, number>();
  tasks.forEach((t, from) => {
    if (t.completed || !shown.has(t.id)) return;
    let end = from + 1;
    while (end < tasks.length && !shown.has(tasks[end].id)) end++;
    let last = from;
    for (let i = from + 1; i < tasks.length; i++) {
      const s = tasks[i];
      if (s.completed) {
        if (s.after?.includes(t.id)) last = i;
        continue;
      }
      if (originalOf.get(s.id)!.id !== t.id) break;
      last = i;
    }
    end = Math.max(end, last + 1);
    // Whatever is out of sight right after the block goes too, so a row not
    // on screen always keeps its place under the row above it.
    while (end < tasks.length && !shown.has(tasks[end].id)) end++;
    ends.set(t.id, end);
    let span = 0;
    for (let i = from; i < end; i++) if (shown.has(tasks[i].id)) span++;
    if (span > 1) spans.set(t.id, span);
  });
  return { rows, steps, stops, stepped, spans, ends };
}

function writeOpen(tasks: Task[], open: Task[]): Task[] {
  let k = 0;
  return tasks.map((t) => (t.completed ? t : open[k++]));
}

/**
 * The stop `id` has just been put down in `reordered`. Work out what that
 * means for its links. Tuck joins the original at the top of the stack above,
 * so several supporters can hang off one stop. A plain move only forgets the
 * link once the stop leaves that group.
 */
function settleLinks(tasks: Task[], reordered: Task[], id: string, intent: ListDropIntent): { tasks: Task[]; result: ListDropResult } {
  const next = reordered.filter((t) => !t.completed);
  const at = next.findIndex((t) => t.id === id);
  const moved = next[at];
  const write = (open: Task[]) => writeOpen(reordered, open);

  if (intent === 'untuck') {
    const cleared = next.map((t) => (t.id === id && t.after?.length ? { ...t, after: undefined } : t));
    return { tasks: write(cleared), result: { kind: 'untucked' } };
  }

  if (intent === 'tuck') {
    if (at === 0) return { tasks: reordered, result: { kind: 'nothing-above' } };
    const original = stackOriginal(next, at - 1);
    if (original.id === id) return { tasks: reordered, result: { kind: 'nothing-above' } };
    // Walk every stop, struck ones too: a struck stop in the middle of a
    // chain still closes a loop, and would deadlock the chain if restored.
    if (reaches(reordered, original.id, id)) {
      return { tasks: reordered, result: { kind: 'refused', parent: original.text } };
    }
    const pointed = next.map((t) => {
      if (t.id === id) return { ...t, after: [original.id, ...(t.after ?? []).filter((a) => a !== original.id)] };
      if (t.id === original.id && t.after?.includes(id)) {
        const after = t.after.filter((a) => a !== id);
        return { ...t, after: after.length ? after : undefined };
      }
      return t;
    });
    const linked = flattenSupporters(pointed, original.id);
    // A stop joining a stack takes the stack's colour, unless it has its own.
    // So does anything that came in with it.
    const line = original.line;
    const flat = line
      ? linked.map((t, n) => (t.id !== original.id && !t.line && (t.id === id || t !== next[n]) ? { ...t, line } : t))
      : linked;
    const before = moved.after ?? [];
    const after = flat.find((t) => t.id === id)?.after ?? [];
    // `kept` only when this drop didn't retarget anyone. Flattening a chain
    // (a supporter of a supporter) still counts as a tuck.
    const flattened = linked.some((t, n) => t !== pointed[n]);
    const same = !flattened && before.length === after.length && before.every((a, n) => a === after[n]);
    return {
      // Tucking into a folded stack opens it, so the stop doesn't vanish.
      tasks: write(flat).map((t) => (t.id === original.id && t.collapsed ? { ...t, collapsed: undefined } : t)),
      result: same ? { kind: 'kept' } : { kind: 'tucked', parent: original.text },
    };
  }

  if (moved.after?.length && !stillSupporting(next, at)) {
    const cleared = next.map((t) => (t.id === id ? { ...t, after: undefined } : t));
    return { tasks: write(cleared), result: { kind: 'moved' } };
  }
  const unchanged = reordered.every((t, i) => t === tasks[i]);
  return { tasks: unchanged ? tasks : reordered, result: { kind: 'moved' } };
}

/**
 * A drop in the list as it's shown: folded stacks, struck stops and all.
 * A stop travels with its steps, folded or not. `to` counts the shown rows
 * left once that block is lifted out, so it lands exactly where the drag
 * left it. Landing under a folded stack lands after its last step.
 */
export function applyShownDrop(
  tasks: Task[],
  id: string,
  to: number,
  intent: ListDropIntent,
  dayStart = startOfDay(),
  showDone = true,
): { tasks: Task[]; result: ListDropResult } {
  const from = tasks.findIndex((t) => t.id === id);
  if (from < 0 || tasks[from].completed) return { tasks, result: { kind: 'moved' } };
  const { rows, ends } = buildFeed(tasks, dayStart, showDone);
  const end = ends.get(id);
  if (end === undefined) return { tasks, result: { kind: 'moved' } };

  const block = tasks.slice(from, end);
  const rest = [...tasks.slice(0, from), ...tasks.slice(end)];

  const lifted = new Set(block.map((t) => t.id));
  const others = rows.filter((t) => !lifted.has(t.id));
  const slot = Math.max(0, Math.min(to, others.length));
  const at = slot < others.length ? rest.findIndex((t) => t.id === others[slot].id) : rest.length;
  const reordered = [...rest.slice(0, at), ...block, ...rest.slice(at)];

  return settleLinks(tasks, reordered, id, intent);
}

/**
 * Throw struck stops away for good: the ones named, or all of them. Open
 * stops that were waiting on one stop waiting on it.
 */
export function clearStruck(tasks: Task[], ids?: string[]): Task[] {
  const named = ids ? new Set(ids) : null;
  const gone = new Set(tasks.filter((t) => t.completed && (!named || named.has(t.id))).map((t) => t.id));
  if (!gone.size) return tasks;
  return tasks
    .filter((t) => !gone.has(t.id))
    .map((t) => {
      if (!t.after?.some((a) => gone.has(a))) return t;
      const after = t.after.filter((a) => !gone.has(a));
      return { ...t, after: after.length ? after : undefined };
    });
}

function withLine(t: Task, line: LineId | undefined): Task {
  if (line) return { ...t, line };
  const { line: _gone, ...rest } = t;
  return rest;
}

/**
 * Change a stop's colour. Its open steps that matched it keep matching it;
 * a step given a colour of its own keeps that.
 */
export function paintStack(tasks: Task[], id: string, line: LineId | undefined): Task[] {
  const target = tasks.find((t) => t.id === id);
  if (!target || target.line === line) return tasks;
  const was = target.line;
  const follow = new Set<string>();
  if (!target.completed) {
    const open = tasks.filter((t) => !t.completed);
    open.forEach((t, i) => {
      if (t.id !== id && t.line === was && stackOriginal(open, i).id === id) follow.add(t.id);
    });
  }
  return tasks.map((t) => (t.id === id || follow.has(t.id) ? withLine(t, line) : t));
}

/**
 * Give every open step with no colour the colour of the stop it's under.
 * Run once over lists made before steps took their stop's colour.
 */
export function inheritLines(tasks: Task[]): Task[] {
  const open = tasks.filter((t) => !t.completed);
  const lines = new Map<string, LineId>();
  open.forEach((t, i) => {
    if (t.line) return;
    const original = stackOriginal(open, i);
    if (original.id !== t.id && original.line) lines.set(t.id, original.line);
  });
  if (!lines.size) return tasks;
  return tasks.map((t) => (lines.has(t.id) ? { ...t, line: lines.get(t.id) } : t));
}
