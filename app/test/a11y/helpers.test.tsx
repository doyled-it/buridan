// The audit must be able to fail. Each case renders one deliberate defect and expects `auditTree` to
// name it, and a clean control expects silence, so a green screens suite cannot mean a blind audit.

import { render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { Icon } from '../../src/icons/Icon';
import { accessibleName, auditTree, iconOnlyButtons, iconsIn, pressables } from './helpers';

const noop = (): void => undefined;

async function audit(ui: ReactElement, minTarget = 44): Promise<string[]> {
  await render(ui);
  return auditTree(screen.container, { minTarget });
}

describe('auditTree', () => {
  it('is silent for a named, roled, big enough control', async () => {
    expect(
      await audit(
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Go"
          onPress={noop}
          style={{ minHeight: 48, minWidth: 48 }}
        >
          <Icon name="plus" />
        </Pressable>,
      ),
    ).toEqual([]);
  });

  it('names text content as the accessible name', async () => {
    await render(
      <Pressable accessibilityRole="button" onPress={noop} style={{ minHeight: 48 }}>
        <Text>Save it</Text>
      </Pressable>,
    );
    expect(pressables(screen.container).map((p) => p.name)).toEqual(['Save it']);
    expect(auditTree(screen.container)).toEqual([]);
  });

  it('reports a pressable with no name', async () => {
    const found = await audit(
      <Pressable accessibilityRole="button" onPress={noop} style={{ minHeight: 48 }}>
        <Icon name="x" />
      </Pressable>,
    );
    expect(found).toEqual([expect.stringContaining('no accessible name')]);
  });

  it('reports a pressable with no role, but not a disabled one or one hidden from the tree', async () => {
    const found = await audit(
      <View>
        <Pressable accessibilityLabel="A" onPress={noop} style={{ minHeight: 48 }} />
        <Pressable
          accessibilityLabel="B"
          disabled
          accessibilityState={{ disabled: true }}
          onPress={noop}
          style={{ minHeight: 48 }}
        />
        <Pressable accessible={false} onPress={noop} style={{ minHeight: 48 }} />
      </View>,
    );
    expect(found).toEqual([expect.stringContaining('no accessibilityRole')]);
    expect(found[0]).toContain('"A"');
  });

  it('reports a target under the minimum, and lets hitSlop make it up', async () => {
    const small = { width: 30, height: 30 };
    const found = await audit(
      <View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Small"
          onPress={noop}
          style={small}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Slop"
          onPress={noop}
          style={small}
          hitSlop={8}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Floor"
          onPress={noop}
          style={{ minHeight: 40 }}
        />
        <Pressable accessibilityRole="button" accessibilityLabel="Layout" onPress={noop} />
      </View>,
    );
    expect(found).toHaveLength(3);
    expect(found.join('\n')).toContain('"Small": target is 30 wide');
    expect(found.join('\n')).toContain('"Small": target is 30 high');
    expect(found.join('\n')).toContain('"Floor": target is 40 high');
    expect(found.join('\n')).not.toContain('Slop');
    // The platform minimum is a parameter: 48 turns a 44 floor into a finding.
    const strict = await audit(
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Floor"
        onPress={noop}
        style={{ minHeight: 44 }}
      />,
      48,
    );
    expect(strict).toEqual([expect.stringContaining('44 high, under 48')]);
  });

  it('reports numberOfLines on any Text', async () => {
    const found = await audit(<Text numberOfLines={1}>A long name that would be cut</Text>);
    expect(found).toEqual([expect.stringContaining('numberOfLines')]);
  });

  it('reports an input with no name', async () => {
    const found = await audit(
      <View>
        <TextInput testID="bare" />
        <TextInput accessibilityLabel="Name" />
      </View>,
    );
    expect(found).toEqual([expect.stringContaining('#bare')]);
  });

  it('reports a selected control that shows it by colour alone, and accepts a check icon', async () => {
    const found = await audit(
      <View>
        <Pressable
          accessibilityRole="radio"
          accessibilityLabel="Plain"
          accessibilityState={{ checked: true }}
          onPress={noop}
          style={{ minHeight: 48 }}
        />
        <Pressable
          accessibilityRole="radio"
          accessibilityLabel="Ticked"
          accessibilityState={{ checked: true }}
          onPress={noop}
          style={{ minHeight: 48 }}
        >
          <Icon name="check" />
        </Pressable>
        <Pressable
          accessibilityRole="radio"
          accessibilityLabel="Off"
          accessibilityState={{ checked: false }}
          onPress={noop}
          style={{ minHeight: 48 }}
        />
      </View>,
    );
    expect(found).toEqual([expect.stringContaining('"Plain"')]);
    expect(found[0]).toContain('colour alone');
  });

  it('skips hidden subtrees', async () => {
    const found = await audit(
      <View importantForAccessibility="no-hide-descendants">
        <Pressable onPress={noop} />
      </View>,
    );
    expect(found).toEqual([]);
  });
});

describe('icon recognition', () => {
  it('recovers each icon name from what is drawn, one name per icon', async () => {
    const names = [
      'check',
      'x',
      'plus',
      'pencil',
      'search',
      'map-pin',
      'heart',
      'trash-2',
    ] as const;
    await render(
      <View>
        {names.map((n) => (
          <Pressable key={n} accessibilityLabel={n} accessibilityRole="button" onPress={noop}>
            <Icon name={n} />
          </Pressable>
        ))}
      </View>,
    );
    const seen = iconOnlyButtons(screen.container).map((b) => b.icons);
    expect(seen).toEqual(names.map((n) => [n]));
    expect(iconsIn(screen.container)).toHaveLength(names.length);
    expect(accessibleName(screen.container.children[0] as never)).toBe('');
  });
});
