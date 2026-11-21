import { useEffect } from 'react';
import { StyleSheet, Text, View, Dimensions } from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  withSequence,
  withDelay,
  withSpring,
  Easing,
} from 'react-native-reanimated';
import { Image } from 'expo-image';
import { CelebrationAnimationProps, ANIM_COLORS, ANIM_CAPTION_TAG } from '../../lib/types';

const { width: SW, height: SH } = Dimensions.get('window');
const GIF_ASPECT = 612 / 1110;
const GIF_H = SW * GIF_ASPECT;

const tecmoGif = require('../../assets/animations/tecmo-touchdown.gif');

export function Touchdown({ onComplete }: CelebrationAnimationProps) {
  // --- Phase 1: GIF fades in over the list ---
  const gifOpacity = useSharedValue(0);
  const gifScale = useSharedValue(1.08);

  // --- Phase 2: Text + effects ---
  const flashOpacity = useSharedValue(0);
  const shakeX = useSharedValue(0);
  const tdScale = useSharedValue(0);
  const tdOpacity = useSharedValue(0);
  const subOpacity = useSharedValue(0);

  // --- Phase 3: Exit ---
  const exitOpacity = useSharedValue(1);

  useEffect(() => {
    // Phase 1 (200–700ms): GIF fades in with subtle zoom settle
    gifOpacity.value = withDelay(200, withTiming(1, {
      duration: 500, easing: Easing.out(Easing.quad),
    }));
    gifScale.value = withDelay(200, withTiming(1, {
      duration: 800, easing: Easing.out(Easing.quad),
    }));

    // Phase 2 (700ms+): Flash, shake, text
    flashOpacity.value = withDelay(700, withSequence(
      withTiming(0.65, { duration: 40 }),
      withTiming(0, { duration: 150 }),
    ));

    shakeX.value = withDelay(700, withSequence(
      withTiming(5, { duration: 35 }),
      withTiming(-5, { duration: 35 }),
      withTiming(4, { duration: 30 }),
      withTiming(-3, { duration: 30 }),
      withTiming(0, { duration: 25 }),
    ));

    tdScale.value = withDelay(850, withSequence(
      withTiming(2.8, { duration: 80 }),
      withSpring(1, { damping: 5, stiffness: 300 }),
    ));
    tdOpacity.value = withDelay(850, withSequence(
      withTiming(1, { duration: 60 }),
      withTiming(1, { duration: 2200 }),
      withTiming(0, { duration: 300 }),
    ));

    subOpacity.value = withDelay(1200, withSequence(
      withTiming(1, { duration: 200 }),
      withTiming(1, { duration: 1850 }),
      withTiming(0, { duration: 300 }),
    ));

    // Phase 3 (3400ms+): Everything fades out
    exitOpacity.value = withDelay(3400, withTiming(0, { duration: 400 }));
  }, []);

  // Animated styles
  const gifStyle = useAnimatedStyle(() => ({
    opacity: gifOpacity.value,
    transform: [{ scale: gifScale.value }],
  }));
  const containerShake = useAnimatedStyle(() => ({
    transform: [{ translateX: shakeX.value }],
    opacity: exitOpacity.value,
  }));
  const flashStyle = useAnimatedStyle(() => ({ opacity: flashOpacity.value }));
  const tdStyle = useAnimatedStyle(() => ({
    transform: [{ scale: tdScale.value }],
    opacity: tdOpacity.value,
  }));
  const subStyle = useAnimatedStyle(() => ({ opacity: subOpacity.value }));

  return (
    <Animated.View style={[styles.container, containerShake]}>
      {/* The clip plays in its own frame over the list; the hit flash stays inside it. */}
      <View style={styles.gifWrap} pointerEvents="none">
        <Animated.View style={[styles.frame, gifStyle]}>
          <Image
            source={tecmoGif}
            style={styles.gif}
            contentFit="contain"
            autoplay={true}
          />
          <Animated.View style={[styles.flash, flashStyle]} />
        </Animated.View>
      </View>

      {/* Text overlays */}
      <Animated.View style={[styles.tdContainer, tdStyle]}>
        <Text style={styles.tdText}>TOUCHDOWN!</Text>
      </Animated.View>

      <Animated.View style={[styles.subContainer, subStyle]}>
        <Text style={styles.subText}>✓ TASK COMPLETE</Text>
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'transparent',
  },

  gifWrap: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 3,
  },
  frame: {
    width: SW,
    height: GIF_H,
    overflow: 'hidden',
  },
  gif: {
    width: SW,
    height: GIF_H,
  },

  flash: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#FFFFFF',
    zIndex: 10,
  },

  tdContainer: {
    position: 'absolute',
    bottom: SH / 2 + GIF_H / 2 + 22,
    left: 0, right: 0,
    alignItems: 'center',
    zIndex: 20,
  },
  tdText: {
    fontFamily: 'PressStart2P',
    fontSize: 26,
    color: ANIM_COLORS.accent,
    textShadowColor: '#000',
    textShadowOffset: { width: 3, height: 3 },
    textShadowRadius: 0,
  },
  subContainer: {
    position: 'absolute',
    top: SH / 2 + GIF_H / 2 + 16,
    left: 0, right: 0,
    alignItems: 'center',
    zIndex: 20,
  },
  subText: {
    fontFamily: 'PressStart2P',
    fontSize: 9,
    color: ANIM_COLORS.cream,
    ...ANIM_CAPTION_TAG,
  },
});
