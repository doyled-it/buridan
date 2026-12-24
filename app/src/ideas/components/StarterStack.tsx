// The starter stack (ideas-screens design 6.6): one card at a time with Keep, Skip, Back and Done.
// Once, after the first 20 decisions, a card shaped keep-going prompt takes the place of the next card
// (starter-more design); it has Keep going and Done for now instead of Keep and Skip, and no swipe.
// `StarterStack` draws the card (or the end of the pack) in the scrolling area; `StarterFooter`
// pins the buttons below it, so they stay on screen however large the text is. Swipe right keeps and
// left skips, and every swipe is also a button. Reduced motion drops the slide for a cross-fade.
//
// The behaviour lives in `useStarterStack`; nothing here reads a reaction.

import { useEffect, useMemo, useRef, type ReactElement } from 'react';
import { Animated, PanResponder, View, type AccessibilityActionEvent } from 'react-native';
import type { FieldValue, IdeaView, StarterIdea } from '@buridan/core';
import { Icon } from '../../icons/Icon';
import { AppText } from '../../theme/AppText';
import { useLargeText, useReducedMotion, useTheme } from '../../theme/theme';
import { Buri } from '../../ui/Buri';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { cardA11yLabel, cardChips } from '../card-model';
import { COPY } from '../copy';
import { KIND_LABEL } from '../display';
import type { StarterStackModel } from '../use-starter-stack';
import { KIND_ICON } from './IdeaCard';
import { Skeleton } from './Skeleton';

/** Horizontal travel before the card claims a touch from a scroll view. Same rule as SwipeRow. */
const CAPTURE_SLOP = 8;
/** The share of the card width a drag must pass, or the release speed (points per ms), to count. */
const COMMIT_FRACTION = 0.3;
const COMMIT_VELOCITY = 0.5;
const ENTER_OFFSET = 48;
const MOVE_MS = 160;

/**
 * What a released drag does: right keeps, left skips, a short slow drag does neither. `dx` is the
 * horizontal travel (positive is rightward), `vx` the release velocity, `width` the card width.
 */
export function swipeAction(dx: number, vx: number, width: number): 'keep' | 'skip' | null {
  const far = width > 0 && Math.abs(dx) > width * COMMIT_FRACTION;
  const fast = Math.abs(vx) >= COMMIT_VELOCITY && dx !== 0 && Math.sign(dx) === Math.sign(vx);
  if (!far && !fast) return null;
  return dx > 0 ? 'keep' : 'skip';
}

/** A starter card as the idea view the card model reads. It is never put in the data model. */
function viewOf(card: StarterIdea): IdeaView {
  return {
    id: card.key,
    kind: card.kind,
    addedBy: 0,
    deleted: false,
    fields: { ...card.fields } as Record<string, FieldValue>,
    changed: {},
    labels: [],
  };
}

function PromptCard(): ReactElement {
  const theme = useTheme();
  const large = useLargeText();
  return (
    <View testID="starter-prompt">
      <Card>
        <View style={{ gap: theme.space[3], alignItems: 'flex-start' }}>
          {large ? null : <Buri pose="empty" size={120} />}
          <AppText
            testID="starter-prompt-title"
            variant={large ? 'title' : 'heading'}
            accessibilityRole="header"
          >
            {COPY.extra.starterPrompt.title}
          </AppText>
          <AppText tone="ink2">{COPY.extra.starterPrompt.body}</AppText>
        </View>
      </Card>
    </View>
  );
}

function CardFace(p: { card: StarterIdea; position: number; total: number }): ReactElement {
  const theme = useTheme();
  const large = useLargeText();
  const view = useMemo(() => viewOf(p.card), [p.card]);
  const chips = useMemo(() => cardChips(view, null, []), [view]);
  const name = String(p.card.fields.name ?? '');
  const label = `${COPY.extra.starterCard(p.position, p.total)}. ${cardA11yLabel({
    view,
    chips: chips.kind,
    mine: null,
    bothLove: false,
    byline: null,
  })}`;
  return (
    <View testID="starter-card" accessible accessibilityLabel={label}>
      <Card>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: theme.space[3] }}>
          {large ? null : (
            <View
              testID="kind-tile"
              style={{
                width: 56,
                height: 56,
                borderRadius: 16,
                backgroundColor: theme.colors.surface2,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Icon name={KIND_ICON[p.card.kind]} size={28} color={theme.colors.ink} />
            </View>
          )}
          <View style={{ flex: 1, minWidth: 0, gap: theme.space[2], alignItems: 'flex-start' }}>
            <AppText testID="starter-name" variant={large ? 'title' : 'heading'}>
              {name}
            </AppText>
            <View
              style={{
                flexDirection: 'row',
                flexWrap: 'wrap',
                gap: theme.space[2],
                alignItems: 'center',
              }}
            >
              <Chip role="text" label={KIND_LABEL[p.card.kind]} />
              {chips.kind.map((c) => (
                <Chip key={c.key} role="text" label={c.text} />
              ))}
            </View>
          </View>
        </View>
      </Card>
    </View>
  );
}

export function StarterStack({ stack }: { stack: StarterStackModel }): ReactElement {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;
  const stackRef = useRef(stack);
  stackRef.current = stack;
  const x = useRef(new Animated.Value(0)).current;
  const fade = useRef(new Animated.Value(1)).current;
  const widthRef = useRef(320);
  // Which way the last action sent the card: a keep leaves to the right, anything else to the left.
  const direction = useRef<1 | -1>(1);
  const shownKey = useRef<string | null>(null);
  const cardKey = stack.card?.key ?? null;

  const act = (what: 'keep' | 'skip' | 'back'): void => {
    direction.current = what === 'keep' ? 1 : -1;
    stackRef.current[what]();
  };

  // A new card enters: it slides in from the side the last card left, or fades in under reduced motion.
  useEffect(() => {
    const first = shownKey.current === null;
    shownKey.current = cardKey;
    if (first || cardKey === null) return;
    if (reducedRef.current) {
      x.setValue(0);
      fade.setValue(0);
      Animated.timing(fade, { toValue: 1, duration: MOVE_MS, useNativeDriver: true }).start();
    } else {
      fade.setValue(1);
      x.setValue(direction.current * ENTER_OFFSET);
      Animated.timing(x, { toValue: 0, duration: MOVE_MS, useNativeDriver: true }).start();
    }
    return () => {
      x.stopAnimation();
      fade.stopAnimation();
    };
  }, [cardKey, stack.prompt, x, fade]);

  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        // Capture phase, and only for a mostly horizontal drag, so a vertical drag still scrolls.
        onMoveShouldSetPanResponderCapture: (_e, g) =>
          Math.abs(g.dx) > Math.abs(g.dy) && Math.abs(g.dx) > CAPTURE_SLOP,
        onPanResponderTerminationRequest: () => false,
        onPanResponderMove: (_e, g) => {
          if (!reducedRef.current) x.setValue(g.dx);
        },
        onPanResponderRelease: (_e, g) => {
          const what = swipeAction(g.dx, g.vx, widthRef.current);
          if (what === null) {
            if (reducedRef.current) x.setValue(0);
            else
              Animated.timing(x, { toValue: 0, duration: MOVE_MS, useNativeDriver: true }).start();
            return;
          }
          act(what);
        },
        onPanResponderTerminate: () => x.setValue(0),
      }),
    // `act` reads refs only.
    [x],
  );

  const onAction = (event: AccessibilityActionEvent): void => {
    if (event.nativeEvent.actionName === 'keep') act('keep');
    else if (event.nativeEvent.actionName === 'skip') act('skip');
  };

  const intro = (
    <View style={{ gap: theme.space[1], paddingBottom: theme.space[3] }}>
      <AppText tone="ink2">{COPY.starter.intro}</AppText>
      <AppText testID="starter-progress" variant="caption" tone="ink2">
        {stack.prompt
          ? COPY.extra.starterPaused(
              stack.progress.decided,
              stack.progress.total,
              stack.progress.kept,
            )
          : COPY.extra.starterProgress(
              stack.progress.position,
              stack.progress.total,
              stack.progress.kept,
            )}
      </AppText>
    </View>
  );

  let body: ReactElement;
  if (!stack.ready) {
    body = (
      <View accessible accessibilityLabel={COPY.extra.starterLoading} testID="starter-loading">
        <Skeleton />
      </View>
    );
  } else if (stack.prompt && stack.card !== null) {
    // The same slide or cross fade as a card, without the swipe.
    body = (
      <Animated.View
        testID="starter-prompt-motion"
        style={reduced ? { opacity: fade } : { transform: [{ translateX: x }] }}
      >
        <PromptCard />
      </Animated.View>
    );
  } else if (stack.card === null) {
    body = (
      <View
        testID="starter-end"
        style={{ alignItems: 'flex-start', gap: theme.space[4], paddingVertical: theme.space[4] }}
      >
        <Buri pose="empty" size={200} />
        <AppText variant="heading" accessibilityRole="header">
          {COPY.starter.end(stack.progress.total)}
        </AppText>
      </View>
    );
  } else {
    body = (
      <Animated.View
        testID="starter-card-motion"
        onLayout={(e) => {
          widthRef.current = e.nativeEvent.layout.width;
        }}
        accessibilityActions={
          stack.canAdd
            ? [
                { name: 'keep', label: COPY.keep },
                { name: 'skip', label: COPY.skip },
              ]
            : [{ name: 'skip', label: COPY.skip }]
        }
        onAccessibilityAction={onAction}
        style={reduced ? { opacity: fade } : { transform: [{ translateX: x }] }}
        {...pan.panHandlers}
      >
        <CardFace
          card={stack.card}
          position={stack.progress.position}
          total={stack.progress.total}
        />
      </Animated.View>
    );
  }

  return (
    <View testID="starter-scroll" style={{ paddingTop: theme.space[2] }}>
      {stack.card === null && stack.ready ? null : intro}
      {body}
    </View>
  );
}

export function StarterFooter({
  stack,
  onDone,
  onDoneForNow,
}: {
  stack: StarterStackModel;
  /** Android: the Done buttons. iOS passes nothing, as Done is a header item there. */
  onDone?: () => void;
  /** Done for now on the keep-going prompt: the same as Done, on both platforms. */
  onDoneForNow: () => void;
}): ReactElement {
  const theme = useTheme();
  const atEnd = stack.ready && stack.card === null;
  if (atEnd) {
    return onDone === undefined ? (
      <View />
    ) : (
      <Button testID="starter-done" label={COPY.done} onPress={onDone} />
    );
  }
  if (stack.prompt) {
    return (
      <View style={{ gap: theme.space[2] }}>
        <Button
          testID="starter-continue"
          label={COPY.extra.starterPrompt.keepGoing}
          minHeight={56}
          onPress={stack.continueStarter}
        />
        <Button
          testID="starter-finish"
          variant="secondary"
          label={COPY.extra.starterPrompt.doneForNow}
          onPress={onDoneForNow}
        />
        <View style={{ flexDirection: 'row' }}>
          <Button
            testID="starter-back"
            variant="quiet"
            icon="arrow-left"
            label={COPY.backToLast}
            disabled={!stack.canUndo || stack.pending}
            onPress={stack.back}
          />
        </View>
      </View>
    );
  }
  const off = !stack.ready;
  return (
    <View style={{ gap: theme.space[2] }}>
      <Button
        testID="starter-keep"
        icon="check"
        label={COPY.keep}
        loading={stack.pending}
        disabled={off || !stack.canAdd}
        minHeight={56}
        onPress={stack.keep}
      />
      <Button
        testID="starter-skip"
        variant="secondary"
        label={COPY.skip}
        disabled={off}
        onPress={stack.skip}
      />
      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          gap: theme.space[2],
        }}
      >
        <Button
          testID="starter-back"
          variant="quiet"
          icon="arrow-left"
          label={COPY.backToLast}
          disabled={off || !stack.canUndo}
          onPress={stack.back}
        />
        {onDone === undefined ? null : (
          <Button testID="starter-done" variant="quiet" label={COPY.done} onPress={onDone} />
        )}
      </View>
    </View>
  );
}
