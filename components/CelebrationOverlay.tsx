import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Pressable, Keyboard, Text, View } from 'react-native';
import Animated, {
  FadeOut,
  ZoomIn,
  cancelAnimation,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import { AnimationId, CelebrationTier, MASSIVE_HOLD_MS, Settings } from '../lib/types';
import { useTheme, Theme } from '../lib/theme';
import { animationRegistry, ANIMATION_DURATIONS } from './animations';

const MINIMAL_MS = 1100;
// The scenes have no backdrop of their own: they play over the list. This dim
// is all that sits between the two, just enough for the pixel type to read.
const SCRIM = 'rgba(9, 10, 16, 0.52)';
const SCRIM_IN_MS = 180;
const SCRIM_OUT_MS = 220;
const SKIP_OUT_MS = 140;

interface CelebrationOverlayProps {
  celebration: {
    active: boolean;
    animationId: AnimationId | null;
    streak: number;
    tier?: CelebrationTier;
    taskText?: string;
  };
  settings: Settings;
  onDismiss: () => void;
}

export function CelebrationOverlay({
  celebration,
  settings,
  onDismiss,
}: CelebrationOverlayProps) {
  const theme = useTheme();
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Massive: after the scene, an end card holds with the stop's name on it.
  const [ending, setEnding] = useState(false);
  // One value fades the dim and the scene together, in and out, so a short
  // glimpse or a skipped scene leaves the same way a full one does.
  const scrim = useSharedValue(0);
  const scrimStyle = useAnimatedStyle(() => ({ opacity: scrim.value }));
  const leaving = useRef(false);
  const minimal = settings.animationMode === 'minimal';
  const massive = celebration.tier === 'massive' && !minimal;
  // A new celebration (or a dismiss) must not inherit the previous end card.
  const shownId = celebration.active ? celebration.animationId : null;
  const prevShown = useRef(shownId);
  if (prevShown.current !== shownId) {
    prevShown.current = shownId;
    if (ending) setEnding(false);
  }

  useEffect(() => {
    if (celebration.active && celebration.animationId) {
      setEnding(false);
      leaving.current = false;
      // The scene plays across the whole screen: drop the keyboard out of its way.
      Keyboard.dismiss();
      const full = ANIMATION_DURATIONS[celebration.animationId];
      // Minimal: a glimpse, not a movie. Long enough to read, short enough to
      // never get in the way of the next strike.
      const duration = minimal ? Math.min(full, MINIMAL_MS) : full + (massive ? MASSIVE_HOLD_MS : 0);
      const total = duration + 200;
      timerRef.current = setTimeout(() => {
        onDismiss();
      }, total);
      // The list dims as the scene arrives and comes back as it leaves, so
      // neither end is a cut.
      scrim.value = 0;
      scrim.value = withSequence(
        withTiming(1, { duration: SCRIM_IN_MS }),
        withDelay(Math.max(0, total - SCRIM_IN_MS - SCRIM_OUT_MS), withTiming(0, { duration: SCRIM_OUT_MS })),
      );
      // The scenes run on their published length rather than reporting back,
      // so the end card is cued the same way: when the scene's time is up.
      if (massive) {
        holdRef.current = setTimeout(() => {
          setEnding(true);
          if (settings.hapticsEnabled) Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
        }, full);
      }
    }

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (holdRef.current) clearTimeout(holdRef.current);
      cancelAnimation(scrim);
      setEnding(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [celebration.active, celebration.animationId, celebration.tier, settings.animationMode]);

  // A scene that does say it's done early: Massive goes to its end card,
  // anything else is over.
  const onSceneDone = useCallback(() => {
    if (!massive || ending) {
      onDismiss();
      return;
    }
    if (timerRef.current) clearTimeout(timerRef.current);
    if (holdRef.current) clearTimeout(holdRef.current);
    setEnding(true);
    if (settings.hapticsEnabled) Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
    timerRef.current = setTimeout(onDismiss, MASSIVE_HOLD_MS);
    scrim.value = withSequence(
      withTiming(1, { duration: 0 }),
      withDelay(Math.max(0, MASSIVE_HOLD_MS - SCRIM_OUT_MS), withTiming(0, { duration: SCRIM_OUT_MS })),
    );
  }, [massive, ending, onDismiss, settings.hapticsEnabled, scrim]);

  // Tap to skip: fade out rather than cut, then hand back the screen.
  const skip = useCallback(() => {
    if (leaving.current) return;
    leaving.current = true;
    if (timerRef.current) clearTimeout(timerRef.current);
    if (holdRef.current) clearTimeout(holdRef.current);
    scrim.value = withTiming(0, { duration: SKIP_OUT_MS }, (finished) => {
      if (finished) runOnJS(onDismiss)();
    });
  }, [onDismiss, scrim]);

  if (!celebration.active || !celebration.animationId) return null;

  const AnimationComponent = animationRegistry[celebration.animationId];
  if (!AnimationComponent) return null;

  // Minimal only shortens the moment (see MINIMAL_MS). Either way the scene
  // plays over the list, which stays in view underneath.

  return (
    <Pressable style={styles.overlay} onPress={skip} accessibilityRole="button" accessibilityLabel="Celebration, tap to skip">
      <Animated.View style={[styles.backdrop, scrimStyle]} pointerEvents="none" />
      <Animated.View style={[styles.stage, scrimStyle]} pointerEvents="box-none">
        {!ending && (
          <Animated.View
            exiting={FadeOut.duration(150)}
            style={styles.animationContainer}
            pointerEvents="box-none"
          >
            <AnimationComponent
              onComplete={onSceneDone}
              streak={celebration.streak}
            />
          </Animated.View>
        )}
        {ending && massive && <MassiveEndCard theme={theme} text={celebration.taskText} streak={celebration.streak} />}
      </Animated.View>
    </Pressable>
  );
}

/**
 * The Massive end card. Black sign, one yellow, the stop's own words. It
 * holds so the size of what you did is the last thing on screen.
 */
function MassiveEndCard({ theme, text, streak }: { theme: Theme; text?: string; streak: number }) {
  return (
    <Animated.View
      entering={ZoomIn.springify().damping(16).stiffness(220).mass(0.8)}
      exiting={FadeOut.duration(150)}
      style={styles.endWrap}
      pointerEvents="none"
    >
      <View style={[styles.endCard, { backgroundColor: theme.text, borderColor: theme.bg, borderRadius: theme.radiusCard }, theme.isSignal && styles.endCardShadow]}>
        <Text style={[styles.endLabel, theme.fontLabel, { color: theme.gold }]} allowFontScaling={false}>
          MASSIVE
        </Text>
        {text ? (
          <Text style={[styles.endText, theme.fontDisplay, { color: theme.bg }]} numberOfLines={3} allowFontScaling={false}>
            {text}
          </Text>
        ) : null}
        <View style={[styles.endRule, { backgroundColor: theme.gold }]} />
        <Text style={[styles.endSub, theme.fontLabel, { color: theme.bg }]} allowFontScaling={false}>
          {streak} DONE TODAY
        </Text>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 1000,
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: SCRIM,
  },
  stage: {
    ...StyleSheet.absoluteFillObject,
  },
  animationContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  endWrap: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
  },
  endCard: {
    width: '100%',
    maxWidth: 420,
    borderWidth: 2.5,
    paddingHorizontal: 24,
    paddingTop: 22,
    paddingBottom: 24,
    gap: 14,
  },
  endCardShadow: {
    shadowColor: '#FCCC0A',
    shadowOpacity: 1,
    shadowRadius: 0,
    shadowOffset: { width: 8, height: 8 },
  },
  endLabel: {
    fontSize: 11,
  },
  endText: {
    fontSize: 34,
    lineHeight: 38,
  },
  endRule: {
    height: 4,
    width: 56,
  },
  endSub: {
    fontSize: 9,
    opacity: 0.85,
  },
});
