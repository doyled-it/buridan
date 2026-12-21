// "Your ideas from before" with Add all (pairing-screens plan, Task 30; design 6.5). A header with Close,
// then one list: the count, the one action area, then every earlier idea as a name and a kind chip (read
// only, no per-idea add). The action area is one of: the button "Add all N to our list" (or "Add the
// remaining N to our list" after a stop), the duplicates question, the progress with Cancel, a status line
// (paused until tomorrow, stopped, read-only, failed) with the button to carry on, or the finished line,
// which replaces the button. Ideas only: no labels and no reactions ever reach this screen.
//
// Accessibility: focus moves to the heading when the screen opens and into the question when it opens,
// and back to the button when it closes (Q6). The status line is a polite live region and is announced on
// iOS; the progress count is not announced on every step, only the start and the end are (Q8). The
// progress bar is a plain filled bar with no motion, so reduced motion needs no special case (Q9).

import { useEffect, useRef, type ReactElement } from 'react';
import { AccessibilityInfo, findNodeHandle, FlatList, View, type HostInstance } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Icon, type IconName } from '../../icons/Icon';
import { COPY as IDEAS_COPY } from '../../ideas/copy';
import { KIND_ICON } from '../../ideas/components/IdeaCard';
import { KIND_LABEL } from '../../ideas/display';
import { AppText } from '../../theme/AppText';
import { fontFamilies } from '../../theme/fonts';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { announce } from '../../ui/feedback';
import { COPY } from '../copy';
import type { Earlier, EarlierPhase, EarlierRow } from '../use-earlier';

type Status = { icon: IconName; text: string; detail: string | null; tone: 'ink' | 'cut' };

/** The line that says how a run ended, or null while there is nothing to say. */
function statusFor(phase: EarlierPhase, saved: Earlier['saved']): Status | null {
  switch (phase.kind) {
    case 'done':
      return {
        icon: 'circle-check',
        text: COPY.extra.finished(phase.added, phase.skipped),
        detail: null,
        tone: 'ink',
      };
    case 'paused':
      return {
        icon: 'hourglass',
        text: COPY.earlier.paused,
        detail: COPY.extra.pausedDetail(phase.added, saved.total),
        tone: 'ink',
      };
    case 'stopped':
      return {
        icon: 'hourglass',
        text: COPY.extra.stoppedAdded(phase.added),
        detail: null,
        tone: 'ink',
      };
    case 'read_only':
      return {
        icon: 'lock',
        text: COPY.extra.readOnlyStopped(phase.added),
        detail: null,
        tone: 'ink',
      };
    case 'failed':
      return {
        icon: 'triangle-alert',
        text: COPY.extra.addFailed(phase.added),
        detail: null,
        tone: 'cut',
      };
    case 'unsure':
      return {
        icon: 'triangle-alert',
        text: COPY.extra.addUnsure(phase.added, phase.unsure),
        detail: null,
        tone: 'ink',
      };
    default:
      return null;
  }
}

function focusOn(ref: { current: HostInstance | null }): void {
  const node = findNodeHandle(ref.current);
  if (typeof node === 'number') AccessibilityInfo.setAccessibilityFocus(node);
}

function StatusLine(p: { status: Status }): ReactElement {
  const theme = useTheme();
  const { status } = p;
  // Android reads the live region itself; iOS needs the announcement.
  useEffect(() => {
    announce(status.text);
  }, [status.text]);
  return (
    <View
      testID="earlier-status"
      accessibilityLiveRegion="polite"
      style={{ flexDirection: 'row', alignItems: 'flex-start', gap: theme.space[3] }}
    >
      <View style={{ paddingTop: 2 }}>
        <Icon
          name={status.icon}
          size={22}
          color={status.tone === 'cut' ? theme.colors.cut : theme.colors.ink}
        />
      </View>
      <View style={{ flex: 1, gap: theme.space[1] }}>
        <AppText
          style={{
            fontFamily: fontFamilies.bodySemi,
            color: status.tone === 'cut' ? theme.colors.cut : theme.colors.ink,
          }}
        >
          {status.text}
        </AppText>
        {status.detail === null ? null : <AppText tone="ink2">{status.detail}</AppText>}
      </View>
    </View>
  );
}

function Progress(p: { phase: Extract<EarlierPhase, { kind: 'running' }>; onCancel: () => void }) {
  const theme = useTheme();
  const { done, total, stopping } = p.phase;
  const share = total === 0 ? 0 : Math.min(1, done / total);
  return (
    <View testID="earlier-progress" style={{ gap: theme.space[3] }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}>
        <Icon name="refresh-cw" size={20} color={theme.colors.ink2} />
        <View style={{ flex: 1 }}>
          <AppText>{COPY.extra.addProgress(done, total)}</AppText>
        </View>
      </View>
      <View
        accessibilityRole="progressbar"
        accessibilityLabel={COPY.extra.addProgress(done, total)}
        accessibilityValue={{ min: 0, max: total, now: done }}
        style={{
          height: 8,
          borderRadius: theme.radius.full,
          backgroundColor: theme.colors.surface2,
          overflow: 'hidden',
        }}
      >
        <View
          style={{
            height: 8,
            width: `${Math.round(share * 100)}%`,
            backgroundColor: theme.colors.accent,
          }}
        />
      </View>
      <Button
        label={COPY.leave.cancel}
        variant="secondary"
        loading={stopping}
        onPress={p.onCancel}
        testID="earlier-cancel"
      />
    </View>
  );
}

function Question(p: {
  phase: Extract<EarlierPhase, { kind: 'asking' }>;
  earlier: Earlier;
  questionRef: { current: HostInstance | null };
}): ReactElement {
  const theme = useTheme();
  const { phase, earlier } = p;
  return (
    <View testID="earlier-question" style={{ gap: theme.space[3] }}>
      <View ref={p.questionRef} accessible>
        <AppText style={{ fontFamily: fontFamilies.bodySemi }}>
          {COPY.earlier.alreadyOnList(phase.duplicates)}
        </AppText>
      </View>
      <View accessibilityRole="radiogroup" style={{ gap: theme.space[2] }}>
        <Chip
          role="radio"
          label={COPY.extra.skipThem}
          selected={phase.skip}
          onPress={() => earlier.chooseSkip(true)}
          testID="earlier-skip"
        />
        <Chip
          role="radio"
          label={COPY.extra.addThemAnyway}
          selected={!phase.skip}
          onPress={() => earlier.chooseSkip(false)}
          testID="earlier-keep"
        />
      </View>
      {phase.skip && phase.skipCount === 0 ? (
        <AppText testID="earlier-nothing-to-add" style={{ fontFamily: fontFamilies.bodySemi }}>
          {COPY.extra.nothingToAdd(phase.duplicates)}
        </AppText>
      ) : (
        <Button
          label={COPY.extra.addNToList(phase.skip ? phase.skipCount : phase.keepCount)}
          variant="primary"
          onPress={earlier.confirmAsk}
          testID="earlier-confirm"
        />
      )}
      <Button
        label={COPY.leave.cancel}
        variant="secondary"
        onPress={earlier.cancelAsk}
        testID="earlier-ask-cancel"
      />
    </View>
  );
}

function Row(p: { row: EarlierRow }): ReactElement {
  const theme = useTheme();
  return (
    <View testID="earlier-item" style={{ marginBottom: theme.space[2] }}>
      <Card>
        <View style={{ gap: theme.space[2], alignItems: 'flex-start' }}>
          <AppText style={{ fontFamily: fontFamilies.bodySemi }}>{p.row.name}</AppText>
          <Chip role="text" label={KIND_LABEL[p.row.kind]} icon={KIND_ICON[p.row.kind]} />
        </View>
      </Card>
    </View>
  );
}

export function AddAllPanel(p: { earlier: Earlier; onClose: () => void }): ReactElement {
  const theme = useTheme();
  const { earlier } = p;
  const { phase, saved, rows } = earlier;
  const titleRef = useRef<HostInstance>(null);
  const buttonRef = useRef<HostInstance>(null);
  const questionRef = useRef<HostInstance>(null);
  const wasAsking = useRef(false);

  // Focus moves to the heading when the screen opens (Q6).
  useEffect(() => {
    focusOn(titleRef);
  }, []);
  // ... into the duplicates question when it opens, and back to the button when it closes.
  const asking = phase.kind === 'asking';
  useEffect(() => {
    if (asking === wasAsking.current) return;
    wasAsking.current = asking;
    focusOn(asking ? questionRef : buttonRef);
  }, [asking]);

  const status = statusFor(phase, saved);
  const left = saved.total - saved.added;
  const resumable = saved.total > 0 && left > 0;
  const buttonLabel = resumable ? COPY.extra.addRest(left) : COPY.earlier.addAll(rows.length);
  const showButton =
    earlier.editable &&
    earlier.loaded &&
    rows.length > 0 &&
    (phase.kind === 'ready' ||
      phase.kind === 'paused' ||
      phase.kind === 'stopped' ||
      phase.kind === 'failed' ||
      phase.kind === 'unsure');

  const header = (
    <View style={{ gap: theme.space[4], paddingBottom: theme.space[3] }}>
      <AppText testID="earlier-count" tone="ink2">
        {COPY.extra.earlierCount(rows.length)}
      </AppText>
      {phase.kind === 'running' ? (
        <Progress phase={phase} onCancel={earlier.cancelRun} />
      ) : phase.kind === 'asking' ? (
        <Question phase={phase} earlier={earlier} questionRef={questionRef} />
      ) : (
        <View style={{ gap: theme.space[3] }}>
          {status === null ? null : <StatusLine status={status} />}
          {showButton ? (
            <Button
              label={buttonLabel}
              variant="primary"
              buttonRef={buttonRef}
              onPress={earlier.onAddAll}
              testID="earlier-add-all"
            />
          ) : null}
          {!earlier.editable && status === null ? (
            <AppText tone="ink2">{IDEAS_COPY.extra.readOnly}</AppText>
          ) : null}
        </View>
      )}
    </View>
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.colors.bg }} edges={['top', 'bottom']}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: theme.space[3],
          paddingHorizontal: theme.space[4],
          paddingVertical: theme.space[2],
        }}
      >
        <View
          ref={titleRef}
          testID="earlier-title"
          accessible
          accessibilityRole="header"
          style={{ flex: 1 }}
        >
          <AppText variant="title">{COPY.earlier.title}</AppText>
        </View>
        <Button
          label={COPY.extra.close}
          icon="x"
          variant="quiet"
          onPress={p.onClose}
          testID="earlier-close"
        />
      </View>
      {rows.length === 0 ? (
        <View
          testID="earlier-empty"
          style={{ paddingHorizontal: theme.space[4], paddingTop: theme.space[3] }}
        >
          <AppText>{COPY.extra.earlierEmpty}</AppText>
        </View>
      ) : (
        <FlatList
          testID="earlier-list"
          data={rows}
          keyExtractor={(r) => r.id}
          renderItem={({ item }) => <Row row={item} />}
          ListHeaderComponent={header}
          contentContainerStyle={{
            paddingHorizontal: theme.space[4],
            paddingBottom: theme.space[5],
          }}
        />
      )}
    </SafeAreaView>
  );
}
