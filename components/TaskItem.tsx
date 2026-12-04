import { useRef, useCallback, useEffect, useState, memo } from 'react';
import {
  Keyboard,
  Text,
  View,
  StyleSheet,
  Pressable,
  useWindowDimensions,
  LayoutChangeEvent,
  AccessibilityActionEvent,
} from 'react-native';
import { useRouter } from 'expo-router';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  useAnimatedReaction,
  useAnimatedRef,
  measure,
  withTiming,
  withDelay,
  withSpring,
  runOnJS,
  interpolate,
  Extrapolation,
  Easing,
} from 'react-native-reanimated';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import * as Haptics from 'expo-haptics';
import { Task, Settings, TaskSize, taskSize, isBig } from '../lib/types';
import { useTheme, IOS_SPRING } from '../lib/theme';
import { lineColor, onLineColor } from '../lib/lines';
import { dueLabel, isOverdue, linkLabel } from '../lib/taskMeta';
import { Symbol } from './ui/Symbol';
import { InkTrail, pushInkPoint } from './InkTrail';
import { DragState, slotFor, settleOffset, stepAside, ridesAlong, TUCK_DX, INDENT } from '../lib/dragList';

// Past the threshold the card resists, like pulling against a rubber band.
const OVERDRAG_RESISTANCE = 0.22;
// Pause between the finger lifting and the stop counting as struck. Long
// enough to see what you did; short enough that the list keeps moving.
const HOLD_AFTER_STRIKE = 420;
// The struck card that takes this row's place is drawn this faint; easing to
// the same values first means the swap doesn't show.
const STRUCK_CARD_OPACITY = 0.82;
const STRUCK_TEXT_OPACITY = 0.58;
const CARD_MARGIN = 4;

// How much of the card the mark has to cross before lifting counts. A single
// line across most of the text, or a dense scribble over one spot.
const COVER_EXTENT = 0.45;
const COVER_LENGTH = 1.0;

const SPRING_BACK = { damping: 20, stiffness: 260, mass: 0.7 };
// Overdamped so a height collapse never overshoots into negative space.
const SPRING_COLLAPSE = { damping: 26, stiffness: 240, mass: 0.9, overshootClamping: true };

// Pen: a grease pencil in Signal, a felt marker in Classic. Faster strokes run thinner.
const PEN_W = { signal: 5, classic: 6 };
const PEN_MIN = 0.65;
const PEN_MAX = 1.2;

// Which way the finger went first decides what the gesture is.
const MODE_NONE = 0;
const MODE_INK = 1;
const MODE_SLIDE = 2;
const MODE_LIFT = 3;

// Hold still this long and the card lifts off the page.
const HOLD_MS = 420;
// Under this much travel a hold-and-release opens the stop.
const HOLD_STILL = 12;
const SPRING_LIFT = { damping: 18, stiffness: 320, mass: 0.6 };
const SPRING_SETTLE = { damping: 24, stiffness: 300, mass: 0.8, overshootClamping: true };
const SPRING_SHIFT = { damping: 22, stiffness: 280, mass: 0.7 };

export type DropIntent = 'move' | 'tuck' | 'untuck';

interface TaskItemProps {
  task: Task;
  settings: Settings;
  /** Row in the list as shown; the drag works in these. */
  index?: number;
  /** Rows in the list as shown; bounds the drag. */
  count?: number;
  /** Stop number, counting open stops only. Signal shows it on the bullet. */
  stop?: number;
  /** Rows that lift with this one: itself and the steps under it. */
  span?: number;
  /** Shared drag bookkeeping; without it, hold just opens the stop. */
  drag?: DragState;
  /** Card lifted (id) or put down (null). The list raises the held cell. */
  onHold?: (id: string | null) => void;
  /** Card released in slot `to`, pushed right (tuck) or left (untuck) or neither. */
  onDrop?: (id: string, to: number, intent: DropIntent) => void;
  /** The copy drawn above the list while the real row is held. Looks lifted, does nothing. */
  ghost?: boolean;
  reduceMotion?: boolean;
  /** Fired the instant the mark lands (sound/haptics belong here). */
  onStrike?: (id: string) => void;
  /** Fired a beat after the mark lands. The card stays put; the list swaps in the struck one. */
  onComplete: (id: string, size: TaskSize, ink?: number[]) => void;
  onDelete: (id: string) => void;
  /** Open stops this one comes after (texts), shown as a quiet hint. */
  upstream?: string[];
  /** Steps tucked under this stop; with any, the card can fold them away. */
  steps?: number;
  onToggleSteps?: (id: string) => void;
}

// The fold control's touch strip at the card's trailing edge.
const FOLD_HIT = 52;

function TaskItemInner({
  task,
  settings,
  index = 0,
  count = 1,
  stop = index + 1,
  span = 1,
  drag,
  onHold,
  onDrop,
  ghost = false,
  reduceMotion = false,
  onStrike,
  onComplete,
  onDelete,
  upstream,
  steps = 0,
  onToggleSteps,
}: TaskItemProps) {
  const router = useRouter();
  const theme = useTheme();
  const { width: SW } = useWindowDimensions();
  const DELETE_THRESHOLD = SW * 0.3;
  const signal = theme.isSignal;
  const penBase = signal ? PEN_W.signal : PEN_W.classic;
  const [struck, setStruck] = useState(false);
  const [inking, setInking] = useState(false);

  const translateX = useSharedValue(0);
  const committed = useSharedValue(false);
  const mode = useSharedValue(MODE_NONE);

  // The mark itself: finger samples, how many are shown, and the layer's opacity.
  const inkPoints = useSharedValue<number[]>([]);
  const inkCount = useSharedValue(0);
  const inkOpacity = useSharedValue(1);
  // Coverage bookkeeping for the "that's enough" decision.
  const inkMinX = useSharedValue(0);
  const inkMaxX = useSharedValue(0);
  const inkLength = useSharedValue(0);
  const penW = useSharedValue(penBase);
  const lastT = useSharedValue(0);
  const armed = useSharedValue(false);

  // Height comes from content (Dynamic Type friendly); we only pin it while collapsing.
  const measuredHeight = useSharedValue(0);
  const cardWidth = useSharedValue(SW);
  const collapse = useSharedValue(0);
  const collapsing = useSharedValue(false);
  const cardOpacity = useSharedValue(1);
  const textOpacity = useSharedValue(1);
  // 0 on the page, 1 lifted off it.
  const lift = useSharedValue(ghost ? 1 : 0);
  const intentHint = useSharedValue(0);
  const rowRef = useAnimatedRef<Animated.View>();

  const size = taskSize(task);
  const big = isBig(size);
  const line = task.line;
  const hapticsEnabled = settings.hapticsEnabled;

  // Worklets and the VoiceOver handler are built once per row; they call
  // through these so a size change or new handler is never missed.
  const latest = useRef({ onComplete, onDelete, onStrike, size, hapticsEnabled });
  latest.current = { onComplete, onDelete, onStrike, size, hapticsEnabled };

  // The mark, normalised to the card, so the struck card can draw it back.
  const inkSnapshot = useRef<number[] | undefined>(undefined);
  const keepInk = useCallback((ink: number[]) => {
    inkSnapshot.current = ink;
  }, []);
  const fireComplete = useCallback(() => latest.current.onComplete(task.id, latest.current.size, inkSnapshot.current), [task.id]);
  const fireDelete = useCallback(() => latest.current.onDelete(task.id), [task.id]);
  const fireStrike = useCallback(() => {
    // The "it's done" moment is a success notification, not a thud.
    if (latest.current.hapticsEnabled) Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setStruck(true);
    latest.current.onStrike?.(task.id);
  }, [task.id]);
  const firePenDown = useCallback(() => {
    // Pen touches paper. The composer keyboard would cover the card.
    Keyboard.dismiss();
    if (hapticsEnabled) Haptics.selectionAsync();
    setInking(true);
  }, [hapticsEnabled]);
  const fireArmed = useCallback(() => {
    // "That'll do": lift whenever you like.
    if (hapticsEnabled) Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }, [hapticsEnabled]);
  const fireDeleteHaptic = useCallback(() => {
    if (hapticsEnabled) Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
  }, [hapticsEnabled]);
  const fireDeleteArm = useCallback(() => {
    if (hapticsEnabled) Haptics.selectionAsync();
  }, [hapticsEnabled]);
  const clearInk = useCallback(() => setInking(false), []);

  // A tap reads the whole stop. Hold-and-release lands here too, so the old
  // "let go to edit" path opens the same sheet. A second call in the same
  // moment (the press and the hold both ending) must not push twice.
  const openedAt = useRef(0);
  const strikeRef = useRef<() => void>(() => {});
  const fireBullet = useCallback(() => strikeRef.current(), []);
  const openStop = useCallback(() => {
    if (ghost) return;
    const now = Date.now();
    if (now - openedAt.current < 700) return;
    openedAt.current = now;
    Keyboard.dismiss();
    router.push(`/task/${task.id}`);
  }, [ghost, router, task.id]);

  // The chevron's own press and the card's tap can both land on one touch.
  const foldable = steps > 0 && !ghost;
  const folded = foldable && Boolean(task.collapsed);
  const toggledAt = useRef(0);
  const latestFold = useRef(onToggleSteps);
  latestFold.current = onToggleSteps;
  const toggleSteps = useCallback(() => {
    const now = Date.now();
    if (now - toggledAt.current < 400) return;
    toggledAt.current = now;
    latestFold.current?.(task.id);
  }, [task.id]);
  const foldTurn = useSharedValue(folded ? 1 : 0);
  useEffect(() => {
    foldTurn.value = reduceMotion ? (folded ? 1 : 0) : withTiming(folded ? 1 : 0, { duration: 200 });
  }, [folded, reduceMotion, foldTurn]);
  const chevronStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${-90 * foldTurn.value}deg` }],
  }));

  // ---- Hold to lift ---------------------------------------------------------
  const latestDrop = useRef({ onHold, onDrop, index });
  latestDrop.current = { onHold, onDrop, index };
  const fireLift = useCallback(() => {
    Keyboard.dismiss();
    if (hapticsEnabled) Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    latestDrop.current.onHold?.(task.id);
  }, [hapticsEnabled, task.id]);
  const fireSlot = useCallback(() => {
    if (hapticsEnabled) Haptics.selectionAsync();
  }, [hapticsEnabled]);
  // Put the shared state back and tell the list the card is down. Called in
  // the same tick as the reorder so the new order and the zeroed transforms
  // land in one frame.
  const putDown = useCallback(() => {
    if (!drag) return;
    drag.id.value = '';
    drag.dy.value = 0;
    drag.dx.value = 0;
    drag.from.value = 0;
    drag.to.value = 0;
    drag.span.value = 1;
    latestDrop.current.onHold?.(null);
  }, [drag]);
  const dropAt = useCallback(
    (to: number, intent: DropIntent) => {
      latestDrop.current.onDrop?.(task.id, to, intent);
      putDown();
    },
    [task.id, putDown],
  );
  const releaseToEdit = useCallback(() => {
    putDown();
    openStop();
  }, [putDown, openStop]);

  // The list needs every row's height to know where the slots are. Layout
  // only fires on a size change, so re-register when the index moves too.
  const lastHeight = useRef(0);
  useEffect(() => {
    if (!drag || ghost || !lastHeight.current) return;
    const h = lastHeight.current;
    drag.heights.modify((v) => {
      'worklet';
      v[index] = h;
      return v;
    });
  }, [drag, index, ghost]);

  const collapseOut = (delay: number, done: () => void) => {
    'worklet';
    collapsing.value = true;
    cardOpacity.value = withDelay(delay, withTiming(0, { duration: 180 }));
    collapse.value = withDelay(
      delay,
      withSpring(1, SPRING_COLLAPSE, (finished) => {
        if (finished) runOnJS(done)();
      }),
    );
  };

  // The finger lifts with enough on the page: the mark stays, the words
  // recede, and the card stands where it was, struck.
  const land = () => {
    'worklet';
    const cw = cardWidth.value || 1;
    const ch = measuredHeight.value || 1;
    const p = inkPoints.value;
    const n = Math.floor(inkCount.value);
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      out.push(Math.round((p[i * 3] / cw) * 1000) / 1000, Math.round((p[i * 3 + 1] / ch) * 1000) / 1000, Math.round(p[i * 3 + 2] * 10) / 10);
    }
    runOnJS(keepInk)(out);
    runOnJS(fireStrike)();
    textOpacity.value = withTiming(STRUCK_TEXT_OPACITY, { duration: 220 });
    const fade = 160;
    cardOpacity.value = withDelay(
      HOLD_AFTER_STRIKE - fade,
      withTiming(STRUCK_CARD_OPACITY, { duration: fade }, (finished) => {
        if (finished) runOnJS(fireComplete)();
      }),
    );
  };

  // Not enough: the ink lifts back off the page.
  const liftInk = () => {
    'worklet';
    textOpacity.value = withTiming(1, { duration: 160 });
    inkOpacity.value = withTiming(0, { duration: 180, easing: Easing.out(Easing.quad) }, (finished) => {
      if (!finished) return;
      inkCount.value = 0;
      inkOpacity.value = 1;
      runOnJS(clearInk)();
    });
  };

  // Record the finger. Width eases with speed so the mark has a hand in it.
  const inkAt = (x: number, y: number) => {
    'worklet';
    const now = Date.now();
    const n = Math.floor(inkCount.value);
    let w = penW.value;
    if (n > 0) {
      const p = inkPoints.value;
      const lx = p[(n - 1) * 3];
      const ly = p[(n - 1) * 3 + 1];
      const d = Math.sqrt((x - lx) * (x - lx) + (y - ly) * (y - ly));
      // The first two samples arrive in the same tick; treat them as unhurried.
      const dt = Math.max(1, now - lastT.value);
      const speed = n === 1 ? 0 : d / dt;
      const target = penBase * Math.min(PEN_MAX, Math.max(PEN_MIN, PEN_MAX - 0.3 * speed));
      w = w * 0.55 + target * 0.45;
      inkLength.value += d;
    } else {
      inkMinX.value = x;
      inkMaxX.value = x;
      inkLength.value = 0;
    }
    penW.value = w;
    lastT.value = now;
    if (x < inkMinX.value) inkMinX.value = x;
    if (x > inkMaxX.value) inkMaxX.value = x;
    pushInkPoint(inkPoints, inkCount, x, y, w);

    if (!armed.value) {
      const cw = cardWidth.value;
      if (inkMaxX.value - inkMinX.value >= cw * COVER_EXTENT || inkLength.value >= cw * COVER_LENGTH) {
        armed.value = true;
        textOpacity.value = withTiming(0.5, { duration: 160 });
        runOnJS(fireArmed)();
      }
    }
  };

  const flingOutAndDelete = () => {
    'worklet';
    runOnJS(fireDeleteHaptic)();
    translateX.value = withTiming(-SW, {
      duration: reduceMotion ? 160 : 240,
      easing: Easing.in(Easing.cubic),
    });
    collapseOut(reduceMotion ? 100 : 160, fireDelete);
  };

  // Pan coordinates are relative to the card; the ink layer sits inside its border.
  const inset = theme.borderWidth;

  const panGesture = Gesture.Pan()
    .enabled(!ghost)
    .maxPointers(1)
    .activeOffsetX([-10, 10])
    // A scribble rarely starts dead horizontal; give it a little slack
    // before the list claims the touch as a scroll.
    .failOffsetY([-14, 14])
    .onStart((e) => {
      if (committed.value) return;
      if (e.translationX < 0) {
        mode.value = MODE_SLIDE;
        return;
      }
      // Rightward: this is a pen. Start the mark where the finger first landed,
      // not where the gesture woke up.
      mode.value = MODE_INK;
      armed.value = false;
      inkCount.value = 0;
      inkOpacity.value = 1;
      penW.value = penBase;
      lastT.value = Date.now();
      runOnJS(firePenDown)();
      inkAt(e.x - e.translationX - inset, e.y - e.translationY - inset);
      inkAt(e.x - inset, e.y - inset);
    })
    .onUpdate((e) => {
      if (committed.value) return;
      if (mode.value === MODE_INK) {
        inkAt(e.x - inset, e.y - inset);
        return;
      }
      if (mode.value === MODE_SLIDE) {
        const adx = Math.max(0, -e.translationX);
        const over = Math.max(0, adx - DELETE_THRESHOLD);
        const prev = translateX.value;
        const next = -(Math.min(adx, DELETE_THRESHOLD) + over * OVERDRAG_RESISTANCE);
        translateX.value = next;
        if (prev > -DELETE_THRESHOLD && next <= -DELETE_THRESHOLD) runOnJS(fireDeleteArm)();
      }
    })
    .onEnd((e) => {
      if (committed.value) return;
      if (mode.value === MODE_INK) {
        if (armed.value) {
          committed.value = true;
          land();
        } else {
          liftInk();
        }
        return;
      }
      if (mode.value === MODE_SLIDE) {
        if (e.translationX < -DELETE_THRESHOLD) {
          committed.value = true;
          flingOutAndDelete();
        } else {
          translateX.value = withSpring(0, SPRING_BACK);
        }
      }
    })
    .onFinalize((_e, success) => {
      // Cancelled mid-stroke (system gesture, call banner, second finger):
      // onEnd never ran, so put the row back ourselves.
      if (!success && !committed.value) {
        if (mode.value === MODE_INK) liftInk();
        else if (mode.value === MODE_SLIDE) translateX.value = withSpring(0, SPRING_BACK);
      }
      // The hold winning the race cancels this one; leave its mode alone.
      if (mode.value !== MODE_LIFT) mode.value = MODE_NONE;
    });

  // Hold still and the card lifts. Move it and the list makes room; push it
  // to the right and it joins the stack under the original stop above; let go
  // without moving and the stop opens. Any movement before the hold fires
  // hands the touch to the pen or the scroll.
  const canDrag = Boolean(drag && onDrop);
  const holdPan = Gesture.Pan()
    .enabled(!ghost)
    .maxPointers(1)
    .activateAfterLongPress(HOLD_MS)
    .onStart(() => {
      if (committed.value) return;
      // Another card is still settling: don't steal its drop.
      if (drag && drag.id.value !== '' && drag.id.value !== task.id) return;
      mode.value = MODE_LIFT;
      lift.value = withSpring(1, SPRING_LIFT);
      if (drag) {
        const m = measure(rowRef);
        if (m) {
          drag.ghostX.value = m.pageX;
          drag.ghostY.value = m.pageY;
          drag.ghostW.value = m.width;
        }
        drag.from.value = index;
        drag.to.value = index;
        drag.span.value = span;
        drag.dy.value = 0;
        drag.dx.value = 0;
        drag.id.value = task.id;
        intentHint.value = 0;
      }
      runOnJS(fireLift)();
    })
    .onUpdate((e) => {
      if (mode.value !== MODE_LIFT || !drag || !canDrag) return;
      drag.dy.value = e.translationY;
      drag.dx.value = e.translationX;
      const to = slotFor(drag.heights.value, index, e.translationY, count, span);
      if (to !== drag.to.value) {
        drag.to.value = to;
        runOnJS(fireSlot)();
      }
      const hint = e.translationX > TUCK_DX ? 1 : e.translationX < -TUCK_DX ? -1 : 0;
      if (hint !== intentHint.value) {
        intentHint.value = hint;
        if (hint !== 0) runOnJS(fireSlot)();
      }
    })
    .onEnd((e) => {
      if (mode.value !== MODE_LIFT) return;
      lift.value = withSpring(0, SPRING_LIFT);
      const still = Math.abs(e.translationX) < HOLD_STILL && Math.abs(e.translationY) < HOLD_STILL;
      if (!drag || !canDrag || still) {
        if (drag) {
          drag.dx.value = withSpring(0, SPRING_SETTLE);
          drag.dy.value = withSpring(0, SPRING_SETTLE);
        }
        runOnJS(releaseToEdit)();
        return;
      }
      const to = drag.to.value;
      const intent: DropIntent = e.translationX > TUCK_DX ? 'tuck' : e.translationX < -TUCK_DX ? 'untuck' : 'move';
      const target = settleOffset(drag.heights.value, index, to, span);
      drag.dx.value = withTiming(0, { duration: 140 });
      drag.dy.value = withSpring(target, SPRING_SETTLE, (finished) => {
        if (finished) runOnJS(dropAt)(to, intent);
      });
    })
    .onFinalize((_e, success) => {
      if (!success && mode.value === MODE_LIFT) {
        lift.value = withSpring(0, SPRING_LIFT);
        if (drag) {
          drag.to.value = index;
          drag.dx.value = withSpring(0, SPRING_SETTLE);
          drag.dy.value = withSpring(0, SPRING_SETTLE, (finished) => {
            if (finished) runOnJS(putDown)();
          });
        }
      }
      if (mode.value === MODE_LIFT) mode.value = MODE_NONE;
    });

  // A tap that never becomes a pen stroke or a hold opens the stop. The stop
  // number is excluded: that tap still strikes, from here if the button's
  // own press doesn't win the touch.
  const tapGesture = Gesture.Tap()
    .enabled(!ghost && !struck)
    .maxDuration(HOLD_MS - 40)
    .maxDistance(12)
    .onEnd((e) => {
      if (signal && e.x < 58) {
        runOnJS(fireBullet)();
        return;
      }
      if (foldable && e.x > cardWidth.value - FOLD_HIT) {
        runOnJS(toggleSteps)();
        return;
      }
      runOnJS(openStop)();
    });

  const gesture = Gesture.Race(holdPan, panGesture, tapGesture);

  const onCardLayout = useCallback(
    (e: LayoutChangeEvent) => {
      if (!collapsing.value) {
        const h = e.nativeEvent.layout.height + (signal ? 4 : 0);
        measuredHeight.value = e.nativeEvent.layout.height;
        cardWidth.value = e.nativeEvent.layout.width;
        lastHeight.current = h;
        if (!ghost)
          drag?.heights.modify((v) => {
            'worklet';
            v[index] = h;
            return v;
          });
      }
    },
    [collapsing, measuredHeight, cardWidth, drag, index, ghost, signal],
  );

  const containerStyle = useAnimatedStyle(() => {
    if (ghost) return { marginVertical: 0, transform: [{ scale: 1.03 }] };
    // Where the row stands while a card is held: the lifted one and the
    // steps under it go clear (their ghost is drawn above the list, on the
    // finger); the others step aside as it passes.
    let dy = 0;
    let opacity = cardOpacity.value;
    const held = drag ? drag.id.value : '';
    if (drag && held !== '') {
      if (held === task.id) {
        // A beat, so the ghost is on screen before this one goes.
        opacity = withTiming(0, { duration: 120 });
      } else if (ridesAlong(drag.from.value, drag.span.value, index)) {
        opacity = withTiming(0, { duration: 120 });
      } else {
        dy = withSpring(stepAside(drag.heights.value, drag.from.value, drag.to.value, drag.span.value, index), SPRING_SHIFT);
      }
    }
    const transform = [{ translateY: dy }, { scale: 1 + lift.value * 0.03 }];
    if (!collapsing.value) {
      return { opacity, marginVertical: CARD_MARGIN, transform };
    }
    const k = 1 - collapse.value;
    return {
      opacity,
      height: Math.max(0, measuredHeight.value * k),
      marginVertical: CARD_MARGIN * k,
      transform,
    };
  });

  const cardSlideStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.value }],
  }));

  const deleteBgStyle = useAnimatedStyle(() => ({
    opacity: interpolate(translateX.value, [-24, -DELETE_THRESHOLD * 0.6], [0, 1], Extrapolation.CLAMP),
  }));
  const trashScale = useSharedValue(1);
  useAnimatedReaction(
    () => translateX.value <= -DELETE_THRESHOLD,
    (isArmed, was) => {
      if (isArmed !== was) trashScale.value = withSpring(isArmed ? 1.25 : 1, IOS_SPRING);
    },
  );
  const trashStyle = useAnimatedStyle(() => ({
    transform: [{ scale: trashScale.value }],
  }));

  const textAnimStyle = useAnimatedStyle(() => ({ opacity: textOpacity.value }));

  // VoiceOver: the gestures are exposed as custom actions, like Reminders.
  // "Complete" lays a single hand-ish line across the text and reveals it.
  const strikeWithoutFinger = () => {
    'worklet';
    const cw = cardWidth.value;
    const h = measuredHeight.value || 56;
    const x0 = signal ? 50 : 14;
    const x1 = cw - 20;
    const steps = 28;
    inkPoints.modify((v) => {
      'worklet';
      v.length = 0;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        v.push(x0 + (x1 - x0) * t, h / 2 + Math.sin(t * Math.PI * 2.3) * 2.5 + t * 3, penBase);
      }
      return v;
    });
    inkOpacity.value = 1;
    inkCount.value = withTiming(steps + 1, { duration: 320, easing: Easing.out(Easing.cubic) }, (f) => {
      if (f) land();
    });
  };

  // The bullet is a button. Tap it and the pen draws the line for you: the
  // same mark, the same moment, one finger less. (VoiceOver's "Complete" does
  // the same thing.)
  const strikeFromBullet = useCallback(() => {
    if (committed.value) return;
    committed.value = true;
    firePenDown();
    strikeWithoutFinger();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firePenDown]);
  strikeRef.current = strikeFromBullet;

  const onAccessibilityAction = useCallback(
    (e: AccessibilityActionEvent) => {
      switch (e.nativeEvent.actionName) {
        case 'complete':
          if (committed.value) return;
          committed.value = true;
          setInking(true);
          strikeWithoutFinger();
          break;
        case 'delete':
          if (committed.value) return;
          committed.value = true;
          flingOutAndDelete();
          break;
        case 'open':
          openStop();
          break;
        case 'moveUp':
          if (index > 0) latestDrop.current.onDrop?.(task.id, index - 1, 'move');
          break;
        case 'moveDown':
          if (index + span < count) latestDrop.current.onDrop?.(task.id, index + 1, 'move');
          break;
        case 'tuck':
          latestDrop.current.onDrop?.(task.id, index, 'tuck');
          break;
        case 'untuck':
          latestDrop.current.onDrop?.(task.id, index, 'untuck');
          break;
        case 'toggleSteps':
          toggleSteps();
          break;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [openStop, toggleSteps, task.id],
  );

  const radius = { borderRadius: theme.radiusCard };
  // A line colours the whole card, not just its marker.
  const painted = Boolean(line);
  const paint = painted ? lineColor(line!, theme) : null;
  const onPaint = painted ? onLineColor(line!, theme) : null;
  // The index bullet: on a painted card it's the inverse (ink bubble, coloured
  // numeral). Otherwise, Express Blue on the first stop, ink on the rest.
  // Go Green once the pen has landed.
  const bulletColor = painted
    ? onPaint!
    : struck
      ? theme.green
      : stop === 1
        ? theme.blue
        : theme.text;
  const bulletInk = painted
    ? struck
      ? theme.green
      : paint!
    : struck
      ? '#fff'
      : theme.isDark && stop !== 1
        ? theme.bg
        : '#fff';
  const inkColor = painted ? onPaint! : theme.accent;
  const textStyle = [
    styles.taskText,
    big ? (signal ? theme.fontDisplay : styles.taskTextBigClassic) : theme.fontTask,
    { color: painted ? onPaint! : theme.text },
    signal && styles.taskTextSignal,
    size === 's' && styles.taskTextSmall,
    big && styles.taskTextBig,
    size === 'xl' && styles.taskTextMassive,
  ];

  // A stop that waits on another steps in under it.
  const indented = Boolean(upstream && upstream.length > 0);

  return (
    <Animated.View ref={rowRef} style={[styles.container, indented && styles.indented, containerStyle]}>
      <Animated.View style={[styles.bgDelete, radius, signal && styles.bgSignal, { backgroundColor: theme.accent }, deleteBgStyle]}>
        <Animated.View style={trashStyle}>
          <Symbol name="trash.fill" size={20} color="#fff" weight="semibold" />
        </Animated.View>
      </Animated.View>

      <GestureDetector gesture={gesture}>
        <Animated.View
          onLayout={onCardLayout}
          style={[
            styles.card,
            radius,
            signal && theme.shadowCard,
            size === 's' ? styles.cardSmall : styles.cardRegular,
            {
              backgroundColor: paint ?? theme.surface,
              borderWidth: theme.borderWidth,
              borderColor: theme.cardBorder,
            },
            signal && styles.cardSignal,
            cardSlideStyle,
          ]}
          accessible
          accessibilityRole="button"
          accessibilityLabel={
            foldable ? `${task.text}, ${steps} step${steps === 1 ? '' : 's'}${folded ? ', folded' : ''}` : task.text
          }
          accessibilityHint={struck ? undefined : 'Tap to read the whole stop'}
          accessibilityState={{ busy: struck }}
          accessibilityActions={[
            { name: 'complete', label: 'Complete' },
            { name: 'delete', label: 'Delete' },
            { name: 'open', label: 'Open' },
            ...(canDrag && index > 0
              ? [
                  { name: 'moveUp', label: 'Move up' },
                  { name: 'tuck', label: 'Tuck into the stack above' },
                ]
              : []),
            ...(canDrag && index + span < count ? [{ name: 'moveDown', label: 'Move down' }] : []),
            ...(upstream && upstream.length > 0 ? [{ name: 'untuck', label: 'Untuck' }] : []),
            ...(foldable ? [{ name: 'toggleSteps', label: folded ? 'Show steps' : 'Hide steps' }] : []),
          ]}
          onAccessibilityAction={onAccessibilityAction}
        >
          {/* Inner layer clips the ink; the outer keeps its shadow unclipped. */}
          <View
            style={[
              styles.cardInner,
              { borderRadius: Math.max(0, theme.radiusCard - theme.borderWidth) },
              signal ? styles.cardInnerSignal : styles.cardInnerClassic,
              size === 's' && styles.cardInnerSmall,
              big && styles.cardInnerBig,
              size === 'xl' && styles.cardInnerMassive,
            ]}
          >
            {/* The bullet is a row sibling of the text, so it centres on the
                text block whatever height the card ends up. */}
            {signal && (
              <Pressable
                onPress={strikeFromBullet}
                disabled={struck}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel={`Strike stop ${stop}`}
                style={({ pressed }) => [
                  styles.bullet,
                  big && styles.bulletBig,
                  size === 'xl' && styles.bulletMassive,
                  { backgroundColor: bulletColor, transform: [{ scale: pressed ? 0.88 : 1 }] },
                ]}
              >
                {struck ? (
                  <Symbol name="checkmark" size={big ? 15 : 12} color={bulletInk} weight="heavy" />
                ) : (
                  <Text style={[styles.bulletText, big && styles.bulletTextBig, { color: bulletInk }]} allowFontScaling={false}>
                    {stop}
                  </Text>
                )}
              </Pressable>
            )}

            <Animated.View style={[styles.body, textAnimStyle]}>
              <Text style={textStyle} numberOfLines={big ? 4 : 3} maxFontSizeMultiplier={1.3}>
                {task.text}
              </Text>
              {/* The small print stays through the strike so the card keeps its height. */}
              {upstream && upstream.length > 0 && (
                <Text
                  style={[styles.upstream, painted ? { color: onPaint!, opacity: 0.8 } : { color: theme.textTertiary }]}
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.3}
                >
                  after {upstream[0]}
                  {upstream.length > 1 ? ` +${upstream.length - 1}` : ''}
                </Text>
              )}
              {(task.due || task.url) && (
                <Text
                  style={[styles.upstream, painted ? { color: onPaint!, opacity: 0.8 } : { color: theme.textTertiary }]}
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.3}
                >
                  {task.due ? (
                    <Text style={!painted && isOverdue(task.due) ? { color: theme.accent } : undefined}>{dueLabel(task.due)}</Text>
                  ) : null}
                  {task.due && task.url ? '  ·  ' : null}
                  {task.url ? linkLabel(task.url) : null}
                </Text>
              )}
            </Animated.View>

            {foldable && !struck && (
              <Pressable
                onPress={toggleSteps}
                hitSlop={12}
                accessible={false}
                style={({ pressed }) => [
                  styles.fold,
                  {
                    backgroundColor: painted ? 'rgba(0,0,0,0.14)' : theme.surfaceSoft,
                    borderRadius: theme.radiusTag,
                    opacity: pressed ? 0.6 : 1,
                  },
                ]}
              >
                <Text
                  style={[styles.foldCount, { color: painted ? onPaint! : theme.textSecondary }]}
                  allowFontScaling={false}
                >
                  {steps}
                </Text>
                <Animated.View style={chevronStyle}>
                  <Symbol name="chevron.down" size={11} color={painted ? onPaint! : theme.textSecondary} weight="bold" />
                </Animated.View>
              </Pressable>
            )}

            {inking && (
              <InkTrail points={inkPoints} count={inkCount} opacity={inkOpacity} color={inkColor} square={signal} />
            )}
          </View>
        </Animated.View>
      </GestureDetector>
    </Animated.View>
  );
}

export const TaskItem = memo(TaskItemInner);

const styles = StyleSheet.create({
  container: {
    overflow: 'hidden',
    marginVertical: CARD_MARGIN,
  },
  indented: {
    marginLeft: INDENT,
  },
  bgDelete: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'flex-end',
    justifyContent: 'center',
    paddingRight: 22,
    borderRadius: 14,
  },
  // Stop short of the hard-shadow gutter.
  bgSignal: {
    right: 4,
    bottom: 4,
  },
  card: {},
  cardRegular: {
    minHeight: 58,
  },
  cardSmall: {
    minHeight: 46,
  },
  // Room for the hard shadow so it isn't clipped by the row container.
  cardSignal: {
    marginRight: 4,
    marginBottom: 4,
  },
  cardInner: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    overflow: 'hidden',
  },
  cardInnerClassic: {
    paddingHorizontal: 17,
    paddingVertical: 15,
  },
  // The stop bullet sits in the gutter.
  cardInnerSignal: {
    paddingLeft: 14,
    paddingRight: 16,
    paddingVertical: 14,
  },
  // Text column; the bullet (if any) sits beside it.
  body: {
    flex: 1,
  },
  bullet: {
    width: 26,
    height: 26,
    borderRadius: 13,
    marginRight: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bulletText: {
    fontSize: 13,
    fontWeight: '900',
    fontVariant: ['tabular-nums'],
  },
  taskText: {
    fontSize: 17,
    lineHeight: 22,
    paddingRight: 8,
  },
  taskTextSignal: {
    fontSize: 16,
    lineHeight: 21,
  },
  taskTextSmall: {
    fontSize: 15,
    lineHeight: 19,
  },
  taskTextBig: {
    fontSize: 22,
    lineHeight: 26,
    letterSpacing: -0.6,
  },
  taskTextBigClassic: {
    fontWeight: '800',
  },
  // Massive: the biggest sign on the platform.
  taskTextMassive: {
    fontSize: 28,
    lineHeight: 32,
    letterSpacing: -0.9,
  },
  cardInnerSmall: {
    paddingVertical: 9,
  },
  cardInnerMassive: {
    minHeight: 128,
    paddingVertical: 30,
  },
  cardInnerBig: {
    minHeight: 100,
    paddingVertical: 24,
  },
  bulletBig: {
    width: 32,
    height: 32,
    borderRadius: 16,
    marginRight: 12,
    marginLeft: -2,
  },
  bulletMassive: {
    width: 38,
    height: 38,
    borderRadius: 19,
    marginRight: 14,
    marginLeft: -4,
  },
  bulletTextBig: {
    fontSize: 15,
  },
  upstream: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 3,
  },
  fold: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 5,
    marginLeft: 4,
    marginRight: -4,
  },
  foldCount: {
    fontSize: 13,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
});
