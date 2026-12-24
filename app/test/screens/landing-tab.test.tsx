// Where the app lands after onboarding (ideas-screens design 6.2: "Start our list" lands on an empty
// Ideas tab). This test runs the real expo-router navigator with the real TabsLayout (only the native
// tab view is jest-expo's stand-in) inside a Stack.Protected pair that flips the way RootShell does
// when boot becomes normal. The screens are stubs named after the real route files in
// src/app/(tabs), so a rename of a route file changes what the test sees.

import { act, renderRouter } from 'expo-router/testing-library';
import { Stack } from 'expo-router';
import { useState, type ReactElement } from 'react';
import { Text } from 'react-native';
import IdeasLayout from '../../src/app/(tabs)/(ideas)/_layout';
import { TabsLayout } from '../../src/shell/TabsLayout';
import { ThemeProvider } from '../../src/theme/theme';

const fs = jest.requireActual<{ readdirSync(p: string): string[] }>('fs');
const path = jest.requireActual<{ join(...p: string[]): string }>('path');
declare const __dirname: string;

let finishOnboarding: () => void = () => {};

function Root(): ReactElement {
  const [done, setDone] = useState(false);
  finishOnboarding = () => setDone(true);
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={!done}>
        <Stack.Screen name="onboarding" />
      </Stack.Protected>
      <Stack.Protected guard={done}>
        <Stack.Screen name="(tabs)" />
      </Stack.Protected>
    </Stack>
  );
}

function Tabs(): ReactElement {
  return (
    <ThemeProvider scheme="light">
      <TabsLayout />
    </ThemeProvider>
  );
}

type Node = {
  type: string;
  props?: Record<string, unknown>;
  children?: Array<Node | string> | null;
};

function find(node: Node | string | null | undefined, type: string): Node | undefined {
  if (node === null || node === undefined || typeof node === 'string') return undefined;
  if (node.type === type) return node;
  for (const child of node.children ?? []) {
    const hit = find(child, type);
    if (hit) return hit;
  }
  return undefined;
}

describe('the landing tab', () => {
  it('the tabs stubs cover every route file under (tabs)', () => {
    const files = fs
      .readdirSync(path.join(__dirname, '../../src/app/(tabs)'))
      .map((f) => f.replace(/\.tsx$/, ''))
      .sort();
    // The Ideas tab is a group with its own layout (the iOS stack that holds the native header).
    expect(files).toEqual(['(ideas)', '_layout', 'history', 'search', 'tonight']);
    const ideas = fs
      .readdirSync(path.join(__dirname, '../../src/app/(tabs)/(ideas)'))
      .map((f) => f.replace(/\.tsx$/, ''))
      .sort();
    expect(ideas).toEqual(['_layout', 'index']);
  });

  it('after onboarding the focused tab is the "/" route, which is the Ideas tab', async () => {
    const routes: Record<string, () => ReactElement> = {
      _layout: Root,
      onboarding: () => <Text>screen:onboarding</Text>,
      '(tabs)/_layout': Tabs,
      '(tabs)/(ideas)/_layout': IdeasLayout,
      '(tabs)/(ideas)/index': () => <Text>screen:ideas</Text>,
    };
    for (const name of ['tonight', 'history', 'search']) {
      routes[`(tabs)/${name}`] = () => <Text>{`screen:${name}`}</Text>;
    }
    const view = await renderRouter(routes, { initialUrl: '/' });
    expect(view.getPathname()).toBe('/onboarding');

    await act(async () => {
      finishOnboarding();
    });

    expect(view.getPathname()).toBe('/');
    const host = find(view.toJSON() as Node, 'RNSTabsHostIOS');
    expect(host).toBeTruthy();
    expect(host?.props?.navStateRequest).toEqual(
      expect.objectContaining({ selectedScreenKey: '(ideas)' }),
    );
    // The bar order is unchanged: Tonight, Ideas, History.
    const order = (host?.children ?? [])
      .filter((c): c is Node => typeof c !== 'string')
      .map((c) => JSON.stringify(c.props).match(/expo-router-tab:([a-z()]+):/)?.[1]);
    expect(order.slice(0, 3)).toEqual(['tonight', '(ideas)', 'history']);
  });
});
