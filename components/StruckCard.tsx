import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityActionEvent, LayoutChangeEvent, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import { Task, taskSize, isBig } from '../lib/types';
import { useTheme } from '../lib/theme';
import { lineColor, onLineColor } from '../lib/lines';
import { DragState, INDENT, ROW_GAP } from '../lib/dragList';
import { PressableScale } from './ui/PressableScale';
import { Symbol } from './ui/Symbol';
import { StaticInk, straightInk } from './InkTrail';

// Matches the live pen in TaskItem so a saved mark draws at the weight it was made.
const PEN_W = { signal: 5, classic: 6 };
// Same spring the open rows use to step aside for a held card.
const SPRING_SHIFT = { damping: 22, stiffness: 280, mass: 0.7 };
// Faint enough to read as done, strong enough to still read.
const STRUCK_TEXT_OPACITY = 0.58;
/** How long the card takes to go once it's blown up; the list closes up after. */
export const BLOW_UP_MS = 130;

/** Where a card sits on screen, for drawing the pieces it breaks into. */
export interface CardFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Props {
  task: Task;
  /** Tap puts the stop back on the route. */
  onRestore?: (id: string) => void;
  /** Sends it under the open stops. Leave out where it's already there. */
  onBottom?: (id: string) => void;
  /** Blows it up: out of the list. Gets the card's place on screen. */
  onBlowUp?: (id: string, frame: CardFrame | null) => void;
  hapticsEnabled?: boolean;
  reduceMotion?: boolean;
  /** Struck while tucked under the stop above; stays stepped in. */
  indented?: boolean;
  /** In the list proper: its row there, and the drag it makes room for. */
  drag?: DragState;
  index?: number;
}

/**
 * A stop you've already struck, kept where you can see it. Same card as the
 * live one, painted the same, with the line you drew still on it.
 */
function StruckCardInner({
  task,
  onRestore,
  onBottom,
  onBlowUp,
  hapticsEnabled = true,
  reduceMotion = false,
  indented = false,
  drag,
  index = 0,
}: Props) {
  const theme = useTheme();
  const signal = theme.isSignal;
  const size = taskSize(task);
  const big = isBig(size);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const rowRef = useRef<View>(null);

  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setBox((b) => (b.w === width && b.h === height ? b : { w: width, h: height }));
  }, []);

  // The list needs every row's height to know where the drag slots are,
  // struck rows included. Same measure the open rows report.
  const lastHeight = useRef(0);
  const register = useCallback(
    (h: number) => {
      if (!drag || !h) return;
      drag.heights.modify((v) => {
        'worklet';
        v[index] = h;
        return v;
      });
    },
    [drag, index],
  );
  const onCardLayout = useCallback(
    (e: LayoutChangeEvent) => {
      lastHeight.current = e.nativeEvent.layout.height + (signal ? 4 : 0);
      register(lastHeight.current);
    },
    [register, signal],
  );
  useEffect(() => register(lastHeight.current), [register]);

  // Step aside while a held card passes, like any other row.
  const going = useSharedValue(0);
  const rowStyle = useAnimatedStyle(() => {
    let dy = 0;
    if (drag && drag.id.value !== '') {
      const from = drag.from.value;
      const to = drag.to.value;
      const gap = (drag.heights.value[from] ?? 56) + ROW_GAP;
      let shift = 0;
      if (from < index && index <= to) shift = -gap;
      else if (to <= index && index < from) shift = gap;
      dy = withSpring(shift, SPRING_SHIFT);
    }
    return {
      opacity: 0.82 * (1 - going.value),
      transform: [{ translateY: dy }, { scale: 1 + going.value * 0.05 }],
    };
  });

  const paint = task.line ? lineColor(task.line, theme) : null;
  const onPaint = task.line ? onLineColor(task.line, theme) : null;
  const inkColor = paint ? onPaint! : theme.accent;
  const textColor = paint ? onPaint! : theme.text;
  const ink = task.ink && task.ink.length >= 6 ? task.ink : straightInk(signal ? PEN_W.signal : PEN_W.classic, signal ? 0.16 : 0.08);

  const restore = useCallback(() => {
    if (!onRestore) return;
    if (hapticsEnabled) Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    onRestore(task.id);
  }, [onRestore, hapticsEnabled, task.id]);

  const sendDown = useCallback(() => {
    if (!onBottom) return;
    if (hapticsEnabled) Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    onBottom(task.id);
  }, [onBottom, hapticsEnabled, task.id]);

  // One blow-up per card, however many times the button is hit.
  const blown = useRef(false);
  const blowUp = useCallback(() => {
    if (!onBlowUp || blown.current) return;
    blown.current = true;
    if (hapticsEnabled) Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
    if (reduceMotion || !rowRef.current) {
      onBlowUp(task.id, null);
      return;
    }
    rowRef.current.measureInWindow((x, y, width, height) => {
      going.value = withTiming(1, { duration: BLOW_UP_MS, easing: Easing.out(Easing.quad) });
      onBlowUp(task.id, width > 0 && height > 0 ? { x, y, width, height } : null);
    });
  }, [onBlowUp, hapticsEnabled, reduceMotion, task.id, going]);

  const onAccessibilityAction = useCallback(
    (e: AccessibilityActionEvent) => {
      if (e.nativeEvent.actionName === 'bottom') sendDown();
      else if (e.nativeEvent.actionName === 'blowUp') blowUp();
    },
    [sendDown, blowUp],
  );

  const chip = {
    backgroundColor: paint ? 'rgba(0,0,0,0.14)' : theme.surfaceSoft,
    borderRadius: theme.radiusTag,
  };
  const chipInk = paint ? onPaint! : theme.textSecondary;
  const hasActions = Boolean(onBottom || onBlowUp);

  return (
    <Animated.View ref={rowRef} collapsable={false} style={[styles.container, indented && styles.indented, rowStyle]}>
      <PressableScale
        onPress={restore}
        onLayout={onCardLayout}
        pressStyle="scale"
        pressedScale={0.985}
        disabled={!onRestore}
        accessibilityRole="button"
        accessibilityLabel={`Struck: ${task.text}`}
        accessibilityHint={onRestore ? 'Double tap to put it back on the route' : undefined}
        accessibilityActions={[
          ...(onBottom ? [{ name: 'bottom', label: 'Send to the bottom' }] : []),
          ...(onBlowUp ? [{ name: 'blowUp', label: 'Blow it up' }] : []),
        ]}
        onAccessibilityAction={onAccessibilityAction}
        style={[
          styles.card,
          size === 's' ? styles.cardSmall : styles.cardRegular,
          { borderRadius: theme.radiusCard, borderWidth: theme.borderWidth, borderColor: theme.cardBorder, backgroundColor: paint ?? theme.surface },
          signal && theme.shadowCard,
          signal && styles.cardSignal,
        ]}
      >
        <View
          onLayout={onLayout}
          style={[
            styles.inner,
            { borderRadius: Math.max(0, theme.radiusCard - theme.borderWidth) },
            signal ? styles.innerSignal : styles.innerClassic,
            size === 's' && styles.innerSmall,
            big && styles.innerBig,
            size === 'xl' && styles.innerMassive,
          ]}
        >
          {signal && (
            <View style={[styles.bullet, big && styles.bulletBig, size === 'xl' && styles.bulletMassive, { backgroundColor: paint ? onPaint! : theme.green }]}>
              <Symbol name="checkmark" size={big ? 15 : 12} color={paint ? theme.green : '#fff'} weight="heavy" />
            </View>
          )}
          <Text
            style={[
              styles.text,
              big ? (signal ? theme.fontDisplay : styles.textBigClassic) : theme.fontTask,
              { color: textColor, opacity: STRUCK_TEXT_OPACITY },
              signal && styles.textSignal,
              size === 's' && styles.textSmall,
              big && styles.textBig,
              size === 'xl' && styles.textMassive,
              hasActions && styles.textBesideActions,
            ]}
            numberOfLines={big ? 4 : 3}
            maxFontSizeMultiplier={1.3}
          >
            {task.text}
          </Text>
          <StaticInk ink={ink} width={box.w} height={box.h} color={inkColor} square={signal} opacity={0.9} />
          {/* After the ink, so the line you drew runs behind the buttons. */}
          {hasActions && (
            <View style={styles.actions}>
              {onBottom && (
                <Pressable
                  onPress={sendDown}
                  hitSlop={{ top: 12, bottom: 12, left: 10, right: 2 }}
                  accessible={false}
                  style={({ pressed }) => [styles.chip, chip, { opacity: pressed ? 0.55 : 1 }]}
                >
                  <Symbol name="arrow.down.to.line" size={13} color={chipInk} weight="bold" />
                </Pressable>
              )}
              {onBlowUp && (
                <Pressable
                  onPress={blowUp}
                  hitSlop={{ top: 12, bottom: 12, left: 2, right: 12 }}
                  accessible={false}
                  style={({ pressed }) => [styles.chip, chip, { opacity: pressed ? 0.55 : 1 }]}
                >
                  <Symbol name="burst.fill" size={14} color={chipInk} weight="bold" />
                </Pressable>
              )}
            </View>
          )}
        </View>
      </PressableScale>
    </Animated.View>
  );
}

export const StruckCard = memo(StruckCardInner);

const styles = StyleSheet.create({
  container: {
    marginVertical: 4,
    opacity: 0.82,
  },
  indented: {
    marginLeft: INDENT,
  },
  card: {},
  // Same floors as the live card, so a strike doesn't change the row's height.
  cardRegular: {
    minHeight: 58,
  },
  cardSmall: {
    minHeight: 46,
  },
  cardSignal: {
    marginRight: 4,
    marginBottom: 4,
  },
  inner: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    overflow: 'hidden',
  },
  innerClassic: {
    paddingHorizontal: 17,
    paddingVertical: 15,
  },
  innerSignal: {
    paddingLeft: 14,
    paddingRight: 16,
    paddingVertical: 14,
  },
  innerSmall: {
    paddingVertical: 9,
  },
  innerBig: {
    minHeight: 100,
    paddingVertical: 24,
  },
  innerMassive: {
    minHeight: 128,
    paddingVertical: 30,
  },
  bullet: {
    width: 26,
    height: 26,
    borderRadius: 13,
    marginRight: 14,
    alignItems: 'center',
    justifyContent: 'center',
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
  text: {
    flex: 1,
    fontSize: 17,
    lineHeight: 22,
    paddingRight: 8,
  },
  textSignal: {
    fontSize: 16,
    lineHeight: 21,
  },
  textSmall: {
    fontSize: 15,
    lineHeight: 19,
  },
  textBig: {
    fontSize: 22,
    lineHeight: 26,
    letterSpacing: -0.6,
  },
  textBigClassic: {
    fontWeight: '800',
  },
  textMassive: {
    fontSize: 28,
    lineHeight: 32,
    letterSpacing: -0.9,
  },
  textBesideActions: {
    paddingRight: 2,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    // Out into the card's own gutter, so they take as little of the line
    // from the words as they can.
    marginRight: -8,
    // The buttons never make the card taller than the live one.
    marginVertical: -6,
  },
  chip: {
    width: 26,
    height: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
