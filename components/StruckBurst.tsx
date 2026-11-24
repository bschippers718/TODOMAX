import { memo, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { Shard } from './animations/kit/pieces';
import { CardFrame } from './StruckCard';

/** A shard flies for 900 ms; leave the layer up a little longer than that. */
export const BURST_MS = 1000;

const PIECES = 28;

/**
 * A struck card blown to bits: blocks in the card's own colours thrown up
 * and out from where it sat, then falling off the page. Drawn above the
 * list so nothing clips it. Touches pass straight through.
 */
function StruckBurstInner({ frame, colors }: { frame: CardFrame; colors: string[] }) {
  const pieces = useMemo(() => {
    const out = [];
    for (let i = 0; i < PIECES; i++) {
      // Spread along the card, each thrown away from the middle and mostly up.
      const t = (i + Math.random() * 0.8) / PIECES;
      const lean = (t - 0.5) * 1.5;
      out.push({
        key: i,
        x: frame.x + frame.width * t,
        y: frame.y + frame.height * (0.25 + Math.random() * 0.5),
        angle: -Math.PI / 2 + lean + (Math.random() - 0.5) * 0.5,
        speed: 190 + Math.random() * 260,
        size: 9 + Math.round(Math.random() * 11),
        tall: Math.random() < 0.3,
        color: colors[i % colors.length],
        delay: Math.round(Math.random() * 50),
      });
    }
    return out;
  }, [frame, colors]);

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {pieces.map((p) => (
        <Shard key={p.key} delay={p.delay} originX={p.x} originY={p.y} angle={p.angle} speed={p.speed} color={p.color} size={p.size} tall={p.tall} />
      ))}
    </View>
  );
}

export const StruckBurst = memo(StruckBurstInner);
