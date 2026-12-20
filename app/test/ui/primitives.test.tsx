import { fireEvent, render, screen } from '@testing-library/react-native';
import { createRef, type ReactElement } from 'react';
import {
  AccessibilityInfo,
  StyleSheet,
  Text,
  type StyleProp,
  type TextInputInstance,
} from 'react-native';
import { ThemeProvider } from '../../src/theme/theme';
import { hit } from '../../src/theme/tokens';
import { Button } from '../../src/ui/Button';
import { Card } from '../../src/ui/Card';
import { Chip } from '../../src/ui/Chip';
import { TextField } from '../../src/ui/TextField';
import { mockFontScale, restoreFontScale } from '../support/text-scale';

jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

const HIDDEN = { includeHiddenElements: true } as const;

function wrap(ui: ReactElement): ReactElement {
  return <ThemeProvider scheme="light">{ui}</ThemeProvider>;
}

function flat(style: unknown): Record<string, unknown> {
  return StyleSheet.flatten(style as StyleProp<object>) as Record<string, unknown>;
}

/** The resolved style of the element with this test id (a Pressable's reflects its pressed state). */
function styleOf(testID: string): Record<string, unknown> {
  return flat(screen.getByTestId(testID).props.style);
}

/** Starts a touch on the element, so a Pressable reports pressed. */
async function pressIn(testID: string): Promise<void> {
  await fireEvent(screen.getByTestId(testID), 'responderGrant', {
    nativeEvent: { pageX: 0, pageY: 0, touches: [], changedTouches: [] },
    persist: () => undefined,
  });
}

afterEach(restoreFontScale);

describe('Button', () => {
  it('Button primary has minHeight 56 and others at least hit', async () => {
    const heights: Record<string, number> = {};
    for (const variant of ['primary', 'secondary', 'quiet', 'destructive'] as const) {
      const { unmount } = await render(
        wrap(<Button label={variant} variant={variant} onPress={() => undefined} testID="b" />),
      );
      heights[variant] = styleOf('b').minHeight as number;
      await unmount();
    }
    expect(heights.primary).toBeGreaterThanOrEqual(56);
    for (const variant of ['secondary', 'quiet', 'destructive']) {
      expect(heights[variant]).toBeGreaterThanOrEqual(hit);
    }
  });

  it('a disabled Button ignores onPress but calls onDisabledPress', async () => {
    const onPress = jest.fn();
    const onDisabledPress = jest.fn();
    await render(
      wrap(
        <Button
          label="Save"
          disabled
          onPress={onPress}
          onDisabledPress={onDisabledPress}
          testID="save"
        />,
      ),
    );
    const button = screen.getByTestId('save');
    expect(button.props.accessibilityState).toMatchObject({ disabled: true });
    expect(button.props.accessible).not.toBe(false);
    await fireEvent.press(button);
    expect(onPress).not.toHaveBeenCalled();
    expect(onDisabledPress).toHaveBeenCalledTimes(1);
  });

  it('a loading Button ignores a second press', async () => {
    const onPress = jest.fn();
    const { rerender } = await render(
      wrap(<Button label="Save" onPress={onPress} testID="save" />),
    );
    await fireEvent.press(screen.getByTestId('save'));
    expect(onPress).toHaveBeenCalledTimes(1);
    await rerender(wrap(<Button label="Save" loading onPress={onPress} testID="save" />));
    const button = screen.getByTestId('save');
    await fireEvent.press(button);
    await fireEvent.press(button);
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(button.props.accessibilityLabel).toBe('Save');
    expect(button.props.accessibilityState).toMatchObject({ busy: true });
    expect(screen.queryByText('Save')).toBeNull();
  });

  it('wraps its label at large text with no fixed height', async () => {
    mockFontScale(2);
    await render(
      wrap(
        <Button
          label="A rather long button label that must wrap"
          onPress={() => undefined}
          testID="b"
        />,
      ),
    );
    expect(styleOf('b').height).toBeUndefined();
    expect(
      screen.getByText('A rather long button label that must wrap').props.numberOfLines,
    ).toBeUndefined();
  });

  it('presses through with an icon', async () => {
    const onPress = jest.fn();
    await render(wrap(<Button label="Add" icon="plus" onPress={onPress} testID="add" />));
    await fireEvent.press(screen.getByTestId('add'));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});

describe('Chip', () => {
  it('Chip radio exposes role radio with checked state and shows a check icon when selected', async () => {
    const onPress = jest.fn();
    const { rerender } = await render(
      wrap(<Chip label="Eat" role="radio" selected onPress={onPress} testID="chip" />),
    );
    let chip = screen.getByTestId('chip');
    expect(chip.props.accessibilityRole).toBe('radio');
    expect(chip.props.accessibilityState).toMatchObject({ checked: true });
    expect(screen.getByTestId('chip-check', HIDDEN)).toBeTruthy();
    expect(styleOf('chip').backgroundColor).toBe('#fae39f');
    await fireEvent.press(chip);
    expect(onPress).toHaveBeenCalledTimes(1);

    await rerender(wrap(<Chip label="Eat" role="radio" onPress={onPress} testID="chip" />));
    chip = screen.getByTestId('chip');
    expect(chip.props.accessibilityState).toMatchObject({ checked: false });
    expect(screen.queryByTestId('chip-check', HIDDEN)).toBeNull();
    expect(styleOf('chip').backgroundColor).not.toBe('#fae39f');
  });

  it('Chip checkbox exposes checked', async () => {
    await render(wrap(<Chip label="Date night" role="checkbox" selected testID="chip" />));
    const chip = screen.getByTestId('chip');
    expect(chip.props.accessibilityRole).toBe('checkbox');
    expect(chip.props.accessibilityState).toMatchObject({ checked: true });
  });

  it('a button chip has no checked state and a text chip is not pressable', async () => {
    const onPress = jest.fn();
    const { rerender } = await render(
      wrap(
        <Chip label="Add label" role="button" icon="plus" dashed onPress={onPress} testID="c" />,
      ),
    );
    const chip = screen.getByTestId('c');
    expect(chip.props.accessibilityRole).toBe('button');
    expect(chip.props.accessibilityState?.checked).toBeUndefined();
    expect(styleOf('c').borderStyle).toBe('dashed');
    await rerender(wrap(<Chip label="Thai" role="text" testID="c" />));
    expect(screen.getByTestId('c').props.accessibilityRole).toBeUndefined();
    expect(screen.getByText('Thai')).toBeTruthy();
  });

  it('a disabled Chip ignores presses and exposes disabled', async () => {
    const onPress = jest.fn();
    await render(wrap(<Chip label="Eat" role="radio" disabled onPress={onPress} testID="chip" />));
    const chip = screen.getByTestId('chip');
    expect(chip.props.accessibilityState).toMatchObject({ disabled: true, checked: false });
    await fireEvent.press(chip);
    expect(onPress).not.toHaveBeenCalled();
  });
});

describe('TextField', () => {
  it('TextField links its label, shows the error text with an icon and sets accessibilityHint', async () => {
    await render(
      wrap(
        <TextField
          label="Name"
          value=""
          onChangeText={() => undefined}
          error="Give it a name"
          hint="What is it?"
          testID="name"
        />,
      ),
    );
    const input = screen.getByTestId('name');
    expect(input.props.accessibilityLabel).toBe('Name');
    expect(input.props.accessibilityHint).toContain('Give it a name');
    expect(screen.getByText('Name', HIDDEN)).toBeTruthy();
    expect(screen.getByText('Give it a name')).toBeTruthy();
    expect(screen.getByTestId('name-error-icon', HIDDEN)).toBeTruthy();
    expect(screen.queryByText('What is it?')).toBeNull();
  });

  it('announces a new error once and not again while it is unchanged', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
    const field = (error?: string) =>
      wrap(<TextField label="Name" value="" onChangeText={() => undefined} error={error} />);
    const { rerender } = await render(field());
    expect(announce).not.toHaveBeenCalled();
    await rerender(field('Give it a name'));
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenLastCalledWith('Give it a name');
    await rerender(field('Give it a name'));
    expect(announce).toHaveBeenCalledTimes(1);
    await rerender(field('Too long'));
    expect(announce).toHaveBeenCalledTimes(2);
    expect(announce).toHaveBeenLastCalledWith('Too long');
    await rerender(field());
    expect(announce).toHaveBeenCalledTimes(2);
    announce.mockRestore();
  });

  it('shows the hint when there is no error', async () => {
    await render(
      wrap(
        <TextField
          label="Notes"
          value=""
          onChangeText={() => undefined}
          hint="Optional"
          testID="n"
        />,
      ),
    );
    expect(screen.getByText('Optional')).toBeTruthy();
    expect(screen.queryByTestId('n-error-icon', HIDDEN)).toBeNull();
    expect(screen.getByTestId('n').props.accessibilityHint).toBe('Optional');
  });

  it('TextField counts code points: 120 emoji is at the limit, 121 shows no more input', async () => {
    const emoji = '\u{1F600}';
    const at = emoji.repeat(120);
    const onChangeText = jest.fn();
    await render(
      wrap(
        <TextField
          label="Name"
          value={at}
          onChangeText={onChangeText}
          maxCodePoints={120}
          testID="f"
        />,
      ),
    );
    const input = screen.getByTestId('f');
    // 120 code points is 240 UTF-16 units; a .length based limit would cut it.
    expect(input.props.value).toBe(at);
    await fireEvent.changeText(input, at);
    expect(onChangeText).toHaveBeenLastCalledWith(at);
    // 121 is trimmed to 120 and no more input is taken.
    await fireEvent.changeText(input, at + emoji);
    expect(onChangeText).toHaveBeenLastCalledWith(at);
    expect(Array.from(onChangeText.mock.calls.at(-1)?.[0] as string)).toHaveLength(120);
    // A paste far over the limit is trimmed on a code point, never inside a surrogate pair.
    await fireEvent.changeText(input, at + emoji.repeat(50));
    expect(onChangeText).toHaveBeenLastCalledWith(at);
  });

  it('a value shorter than the limit passes through unchanged', async () => {
    const onChangeText = jest.fn();
    await render(
      wrap(
        <TextField
          label="Name"
          value=""
          onChangeText={onChangeText}
          maxCodePoints={5}
          testID="f"
        />,
      ),
    );
    await fireEvent.changeText(screen.getByTestId('f'), 'abc');
    expect(onChangeText).toHaveBeenCalledWith('abc');
  });

  it('forwards the ref to the TextInput and supports multiline and autoFocus', async () => {
    const ref = createRef<TextInputInstance>();
    await render(
      wrap(
        <TextField
          ref={ref}
          label="Notes"
          value=""
          onChangeText={() => undefined}
          multiline
          autoFocus
          testID="f"
        />,
      ),
    );
    expect(ref.current).not.toBeNull();
    const input = screen.getByTestId('f');
    expect(input.props.multiline).toBe(true);
    expect(input.props.autoFocus).toBe(true);
  });

  it('wraps its label at large text and sets no fixed height', async () => {
    mockFontScale(2);
    await render(
      wrap(
        <TextField
          label="A long label that wraps"
          value=""
          onChangeText={() => undefined}
          testID="f"
        />,
      ),
    );
    expect(screen.getByText('A long label that wraps', HIDDEN).props.numberOfLines).toBeUndefined();
    expect(styleOf('f').height).toBeUndefined();
  });
});

describe('Card', () => {
  it('renders its children in a themed surface with the 22 radius', async () => {
    await render(
      wrap(
        <Card testID="card">
          <Text>Inside</Text>
        </Card>,
      ),
    );
    expect(screen.getByText('Inside')).toBeTruthy();
    const style = styleOf('card');
    expect(style.borderRadius).toBe(22);
    expect(style.backgroundColor).toBe('#fdfeff');
  });
});

describe('pressed and focus styles', () => {
  it('every primitive has a pressed style', async () => {
    await render(wrap(<Button label="Go" onPress={() => undefined} testID="p" />));
    const resting = styleOf('p');
    await pressIn('p');
    expect(styleOf('p')).not.toEqual(resting);
    await screen.unmount();

    await render(wrap(<Chip label="Eat" role="radio" onPress={() => undefined} testID="p" />));
    const chipResting = styleOf('p');
    await pressIn('p');
    expect(styleOf('p')).not.toEqual(chipResting);
    await screen.unmount();

    await render(
      wrap(<Chip label="Eat" role="radio" selected onPress={() => undefined} testID="p" />),
    );
    const selectedResting = styleOf('p');
    await pressIn('p');
    expect(styleOf('p')).not.toEqual(selectedResting);
  });

  it('shows a focus style on a focused Button, Chip and TextField', async () => {
    await render(wrap(<Button label="Go" onPress={() => undefined} testID="b" />));
    expect(styleOf('b').outlineWidth ?? 0).toBe(0);
    await fireEvent(screen.getByTestId('b'), 'focus');
    expect(styleOf('b').outlineWidth).toBeGreaterThan(0);
    await screen.unmount();

    await render(wrap(<Chip label="Go" role="radio" onPress={() => undefined} testID="c" />));
    expect(styleOf('c').outlineWidth ?? 0).toBe(0);
    await fireEvent(screen.getByTestId('c'), 'focus');
    expect(styleOf('c').outlineWidth).toBeGreaterThan(0);
    await screen.unmount();

    await render(
      wrap(<TextField label="Name" value="" onChangeText={() => undefined} testID="t" />),
    );
    const rest = styleOf('t');
    await fireEvent(screen.getByTestId('t'), 'focus');
    expect(styleOf('t').borderColor).not.toBe(rest.borderColor);
  });
});
