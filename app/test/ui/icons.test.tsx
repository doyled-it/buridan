import { render, screen } from '@testing-library/react-native';
import * as ReactNative from 'react-native';
import { View } from 'react-native';
import { Icon } from '../../src/icons/Icon';
import { ICON_NAMES, iconData, type IconName } from '../../src/icons/icon-data';
import { Buri } from '../../src/ui/Buri';

declare const __dirname: string;
const path = jest.requireActual<{
  resolve(...p: string[]): string;
  join(...p: string[]): string;
}>('path');
const fs = jest.requireActual<{
  readdirSync(
    p: string,
    o: { withFileTypes: true },
  ): { name: string; isDirectory(): boolean; isFile(): boolean }[];
  readFileSync(p: string, e: 'utf8'): string;
  existsSync(p: string): boolean;
}>('fs');

const SRC = path.resolve(__dirname, '../../src');

const WANTED: IconName[] = [
  'utensils-crossed',
  'footprints',
  'clapperboard',
  'brush-cleaning',
  'package',
  'cooking-pot',
  'map-pin',
  'undo-2',
  'heart',
  'thumbs-up',
  'ban',
  'smile-plus',
  'check',
  'plus',
  'search',
  'tag',
  'trash-2',
  'pencil',
  'chevron-right',
  'chevron-left',
  'x',
  'link',
  'lightbulb',
  'moon',
  'history',
  'triangle-alert',
  'sparkles',
  'arrow-left',
  'hourglass',
  'refresh-cw',
  'users',
  'lock',
  'shield-check',
  'scan-line',
  'camera',
  'circle-check',
  'smartphone',
  'qr-code',
  'wifi',
];

const PAIRING_ICONS: IconName[] = [
  'hourglass',
  'refresh-cw',
  'users',
  'lock',
  'shield-check',
  'scan-line',
  'camera',
  'circle-check',
  'smartphone',
  'qr-code',
  'wifi',
];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (entry.isFile() && /\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe('icons', () => {
  it('every IconName has path data', () => {
    expect([...ICON_NAMES].sort()).toEqual([...WANTED].sort());
    for (const name of ICON_NAMES) {
      const shapes = iconData[name];
      expect(shapes.length).toBeGreaterThan(0);
      for (const shape of shapes) {
        if (shape.tag === 'path') expect(shape.d.length).toBeGreaterThan(0);
      }
    }
  });

  it('every pairing icon name resolves to path data', () => {
    for (const name of PAIRING_ICONS) {
      expect(ICON_NAMES).toContain(name);
      const shapes = iconData[name];
      expect(shapes?.length ?? 0).toBeGreaterThan(0);
      for (const shape of shapes ?? []) {
        if (shape.tag === 'path') expect(shape.d.length).toBeGreaterThan(0);
      }
    }
  });

  it('gen-icons --check passes', () => {
    const { execFileSync } = jest.requireActual<{
      execFileSync(file: string, args: string[], o: { encoding: 'utf8' }): string;
    }>('child_process');
    const script = path.resolve(__dirname, '../../scripts/gen-icons.mjs');
    const out = execFileSync(process.execPath, [script, '--check'], { encoding: 'utf8' });
    expect(out).toMatch(/icon-data\.ts is current/);
  });

  it('Icon renders an svg with the requested size', async () => {
    await render(<Icon name="heart" size={32} color="#112233" accessibilityLabel="Love" />);
    const svg = screen.getByRole('image', { name: 'Love' });
    expect(svg.props.width).toBe(32);
    expect(svg.props.height).toBe(32);
  });

  it('a decorative Icon is hidden from accessibility and a labelled one is exposed as an image', async () => {
    await render(
      <>
        <Icon name="plus" testID="decorative" />
        <Icon name="check" accessibilityLabel="Selected" testID="labelled" />
      </>,
    );
    expect(screen.queryByTestId('decorative', { includeHiddenElements: false })).toBeNull();
    expect(screen.getByTestId('decorative', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.queryAllByRole('image', { name: 'Selected' })).toHaveLength(1);
    expect(screen.getByRole('image', { name: 'Selected' })).toBeTruthy();
  });

  it('ISC-LICENSE.txt exists and names Lucide', () => {
    const file = path.join(SRC, 'icons/ISC-LICENSE.txt');
    expect(fs.existsSync(file)).toBe(true);
    const text = fs.readFileSync(file, 'utf8');
    expect(text).toMatch(/Lucide/);
    expect(text).toMatch(/ISC License/);
  });

  it('no file under app/src imports lucide-react-native', () => {
    for (const file of sourceFiles(SRC)) {
      expect([file, fs.readFileSync(file, 'utf8').includes('lucide-react-native')]).toEqual([
        file,
        false,
      ]);
    }
  });
});

describe('Buri', () => {
  it('Buri empty renders at 120 and warns nothing', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await render(<Buri pose="empty" size={120} accessibilityLabel="Buri" />);
      const svg = screen.getByRole('image', { name: 'Buri' });
      expect(svg.props.width).toBe(120);
      expect(warn).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });

  // The empty-state mane is one continuous shape: the forelock bridge is part of the same path as the
  // neck mane. The app draws the donkey shape for shape from docs/design/mascot/buridan-empty.svg, so
  // the mane path in the app must be the one in the artwork.
  it('Buri empty draws the same mane path as the artwork, bridge included', async () => {
    const svg = fs.readFileSync(
      path.resolve(__dirname, '../../../docs/design/mascot/buridan-empty.svg'),
      'utf8',
    );
    const compact = (d: string): string => d.replace(/([A-Z]) /g, '$1');
    const mane = /d="(M [^"]*L 160 84 L166 74[^"]*)"/.exec(svg);
    const maneD = mane?.[1] ?? '';
    expect(maneD).not.toBe('');
    // One path, not a tuft plus a separate neck strip: it starts in the forelock (x below 150).
    expect(Number(/^M ([\d.]+)/.exec(maneD)?.[1])).toBeLessThan(150);
    for (const scheme of ['light', 'dark'] as const) {
      jest.spyOn(ReactNative, 'useColorScheme').mockReturnValue(scheme);
      await render(<Buri pose="empty" size={220} accessibilityLabel={`Buri ${scheme}`} />);
      expect(compact(JSON.stringify(screen.toJSON()))).toContain(compact(maneD));
      jest.restoreAllMocks();
    }
  });

  it('Buri mark renders at 64', async () => {
    await render(<Buri pose="mark" size={64} accessibilityLabel="Buri mark" />);
    expect(screen.getByRole('image', { name: 'Buri mark' }).props.width).toBe(64);
  });

  it('Buri unmounts without leaving timers', async () => {
    jest.useFakeTimers();
    try {
      // The test renderer leaves a few timers of its own on every render, so compare with a plain
      // View rendered the same way: Buri must add none beyond that.
      const start = jest.getTimerCount();
      const plain = await render(<View />);
      await plain.unmount();
      const afterPlain = jest.getTimerCount();
      const view = await render(<Buri pose="empty" size={120} />);
      await view.unmount();
      expect(jest.getTimerCount() - afterPlain).toBe(afterPlain - start);
    } finally {
      jest.useRealTimers();
    }
  });
});
