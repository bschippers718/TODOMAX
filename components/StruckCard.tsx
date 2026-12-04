import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { LayoutChangeEvent, StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, withSpring, withTiming } from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import { Task } from '../lib/types';
import { useTheme } from '../lib/theme';
import { lineColor, onLineColor } from '../lib/lines';
import { DragState, INDENT, stepAside, ridesAlong } from '../lib/dragList';
import { PressableScale } from './ui/PressableScale';
import { Symbol } from './ui/Symbol';
import { StaticInk, straightInk } from './InkTrail';

// Matches the live pen in TaskItem so a saved mark draws at the weight it was made.
const PEN_W = { signal: 5, classic: 6 };
// Same spring the open rows use to step aside for a held card.
const SPRING_SHIFT = { damping: 22, stiffness: 280, mass: 0.7 };
// Faint enough to read as done, strong enough to still read.
const STRUCK_TEXT_OPACITY = 0.58;
const ROW_OPACITY = 0.82;

interface Props {
  task: Task;
  /** Tap puts the stop back on the route. */
  onRestore?: (id: string) => void;
  hapticsEnabled?: boolean;
  /** Struck while tucked under the stop above; stays stepped in. */
  indented?: boolean;
  /** In the list proper: its row there, and the drag it makes room for. */
  drag?: DragState;
  index?: number;
  /** Drawn in the copy of a lifted stack that rides the finger. */
  ghost?: boolean;
}

/**
 * A stop you've already struck, kept where you can see it. The live card cut
 * down to one small line, whatever size the stop was: painted the same, with
 * the line you drew still on it, and plainly finished.
 */
function StruckCardInner({
  task,
  onRestore,
  hapticsEnabled = true,
  indented = false,
  drag,
  index = 0,
  ghost = false,
}: Props) {
  const theme = useTheme();
  const signal = theme.isSignal;
  const [box, setBox] = useState({ w: 0, h: 0 });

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

  // Step aside while a held card passes, like any other row. A struck step
  // under the held card rides along with it instead: it goes clear here and
  // is drawn in the ghost.
  const rowStyle = useAnimatedStyle(() => {
    let dy = 0;
    let opacity = ROW_OPACITY;
    if (drag && drag.id.value !== '') {
      if (ridesAlong(drag.from.value, drag.span.value, index)) {
        opacity = withTiming(0, { duration: 120 });
      } else {
        dy = withSpring(stepAside(drag.heights.value, drag.from.value, drag.to.value, drag.span.value, index), SPRING_SHIFT);
      }
    }
    return { opacity, transform: [{ translateY: dy }] };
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

  return (
    <Animated.View style={[styles.container, indented && styles.indented, ghost && styles.ghost, rowStyle]}>
      <PressableScale
        onPress={restore}
        onLayout={onCardLayout}
        pressStyle="scale"
        pressedScale={0.985}
        disabled={!onRestore}
        accessibilityRole="button"
        accessibilityLabel={`Struck: ${task.text}`}
        accessibilityHint={onRestore ? 'Double tap to put it back on the route' : undefined}
        style={[
          styles.card,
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
          ]}
        >
          {signal && (
            <View style={[styles.bullet, { backgroundColor: paint ? onPaint! : theme.green }]}>
              <Symbol name="checkmark" size={9} color={paint ? theme.green : '#fff'} weight="heavy" />
            </View>
          )}
          <Text
            style={[
              styles.text,
              theme.fontTask,
              { color: textColor, opacity: STRUCK_TEXT_OPACITY },
              styles.textCompact,
            ]}
            numberOfLines={1}
            maxFontSizeMultiplier={1.3}
          >
            {task.text}
          </Text>
          <StaticInk ink={ink} width={box.w} height={box.h} color={inkColor} square={signal} opacity={0.9} />
        </View>
      </PressableScale>
    </Animated.View>
  );
}

export const StruckCard = memo(StruckCardInner);

const styles = StyleSheet.create({
  container: {
    marginVertical: 4,
    opacity: ROW_OPACITY,
  },
  // The ghost spaces its own rows.
  ghost: {
    marginVertical: 0,
  },
  indented: {
    marginLeft: INDENT,
  },
  card: {},
  cardSignal: {
    marginRight: 4,
    marginBottom: 4,
  },
  inner: {
    flexDirection: 'row',
    alignItems: 'center',
    overflow: 'hidden',
  },
  innerClassic: {
    paddingHorizontal: 17,
    paddingVertical: 7,
  },
  innerSignal: {
    paddingLeft: 14,
    paddingRight: 16,
    paddingVertical: 6,
  },
  // Sits where the live card's stop number did, so the words keep their column.
  bullet: {
    width: 18,
    height: 18,
    borderRadius: 9,
    marginLeft: 4,
    marginRight: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: {
    flex: 1,
    paddingRight: 8,
  },
  // After the theme's task font, so the size holds.
  textCompact: {
    fontSize: 14,
    lineHeight: 18,
  },
});
