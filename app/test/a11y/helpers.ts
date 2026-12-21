// A static accessibility audit over a rendered tree (the host elements React Native Testing Library
// exposes as `screen.container`). It reads props only; it never presses anything.
//
// What it checks, per host element that is a Pressable (it has `onClick` and `onResponderRelease`):
//   1. an accessible name: `accessibilityLabel` (or `aria-label`), else the visible text inside it;
//   2. an `accessibilityRole` (or `role`) when it can be pressed;
//   3. a touch target of at least the platform minimum (44 iOS, 48 Android), from `width`, `height`,
//      `minWidth`, `minHeight` and `hitSlop`;
//   4. a selected or checked state that is not carried by colour alone (a check icon is drawn).
// On every Text: no `numberOfLines` (names, titles and notes are shown in full). On every TextInput:
// an accessible name from `accessibilityLabel` or `aria-label` (Q8: a label on every input).
//
// Known blind spots (also listed in the task report):
//   - Sizes that come from layout (flex stretch, padding around text, percentages) cannot be known
//     from props. A control with no declared width, height or minimum on an axis is skipped on that
//     axis; the phone checks cover it.
//   - It does not compute contrast (the contrast test does, on the token pairs), focus order, the
//     reading order, or what a screen reader says for a composed label.
//   - Hidden subtrees (`accessibilityElementsHidden`, `importantForAccessibility="no-hide-descendants"`,
//     `aria-hidden`) are not audited, and a Pressable with `accessible={false}` is skipped (the
//     popover backdrop, which is dismissed by the menu's own escape and back handling).
//   - Icons are recognised by their drawn geometry, so an icon outside the vendored set is "unknown".

import { Platform, StyleSheet } from 'react-native';
import { ICON_NAMES, iconData, type IconName } from '../../src/icons/icon-data';

export type AuditNode = {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
  readonly children: readonly (AuditNode | string)[];
};

export type AuditOptions = {
  /** Smallest touch target in dp. Defaults to 44 on iOS and 48 on Android, from `Platform.OS`. */
  minTarget?: number;
};

export type Pressable = {
  node: AuditNode;
  /** The accessible name, or '' when there is none. */
  name: string;
  role: string | undefined;
  /** Icons drawn inside it, by name. */
  icons: (IconName | 'unknown')[];
  /** True when the control draws no text of its own. */
  iconOnly: boolean;
};

function isNode(child: AuditNode | string): child is AuditNode {
  return typeof child !== 'string';
}

function isHidden(props: Record<string, unknown>): boolean {
  return (
    props['accessibilityElementsHidden'] === true ||
    props['importantForAccessibility'] === 'no-hide-descendants' ||
    props['aria-hidden'] === true
  );
}

/** Visits every visible element, depth first; a hidden element and its subtree are skipped. */
function walk(node: AuditNode, visit: (n: AuditNode) => void): void {
  if (isHidden(node.props)) return;
  visit(node);
  for (const child of node.children) if (isNode(child)) walk(child, visit);
}

function isPressableHost(n: AuditNode): boolean {
  return (
    typeof n.props['onClick'] === 'function' && typeof n.props['onResponderRelease'] === 'function'
  );
}

function textOf(node: AuditNode): string {
  const parts: string[] = [];
  const go = (n: AuditNode): void => {
    if (isHidden(n.props)) return;
    for (const child of n.children) {
      if (typeof child === 'string') parts.push(child);
      else go(child);
    }
  };
  go(node);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function stringProp(props: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const v = props[key];
    if (typeof v === 'string' && v.trim() !== '') return v.trim();
  }
  return '';
}

/** What a screen reader would name this control: its label, else the text it draws. */
export function accessibleName(node: AuditNode): string {
  const label = stringProp(node.props, 'accessibilityLabel', 'aria-label');
  return label !== '' ? label : textOf(node);
}

function roleOf(props: Record<string, unknown>): string | undefined {
  const r = props['accessibilityRole'] ?? props['role'];
  return typeof r === 'string' && r !== '' ? r : undefined;
}

function stateOf(props: Record<string, unknown>): { disabled: boolean; on: boolean } {
  const s = (props['accessibilityState'] ?? {}) as Record<string, unknown>;
  return {
    disabled: s['disabled'] === true || props['aria-disabled'] === true,
    on: s['selected'] === true || s['checked'] === true || s['checked'] === 'mixed',
  };
}

const numbers = (text: string): string => (text.match(/-?\d*\.?\d+/g) ?? []).join(' ');

// Drawn geometry to icon name. A rendered icon is an svg whose shapes carry the same numbers as the
// vendored data, so the name is recovered from the render and not from a hand list.
const ICON_BY_SHAPE: ReadonlyMap<string, IconName> = new Map(
  ICON_NAMES.map((name) => [
    iconData[name]
      .map((s) =>
        s.tag === 'path'
          ? numbers(s.d)
          : s.tag === 'circle'
            ? numbers(`${s.cx} ${s.cy} ${s.r}`)
            : numbers(s.points),
      )
      .join('|'),
    name,
  ]),
);

function shapesOf(svg: AuditNode): string {
  const out: string[] = [];
  const go = (n: AuditNode): void => {
    const t = String(n.type);
    if (t === 'RNSVGPath') out.push(numbers(String(n.props['d'] ?? '')));
    else if (t === 'RNSVGCircle')
      out.push(
        numbers(`${String(n.props['cx'])} ${String(n.props['cy'])} ${String(n.props['r'])}`),
      );
    else if (t === 'RNSVGPolyline') out.push(numbers(String(n.props['points'] ?? '')));
    for (const child of n.children) if (isNode(child)) go(child);
  };
  go(svg);
  return out.join('|');
}

/** Every icon drawn under `node` (hidden or not: icons are decorative and hidden by design). */
export function iconsIn(node: AuditNode): (IconName | 'unknown')[] {
  const found: (IconName | 'unknown')[] = [];
  const go = (n: AuditNode): void => {
    if (String(n.type).startsWith('RNSVGSvgView')) {
      found.push(ICON_BY_SHAPE.get(shapesOf(n)) ?? 'unknown');
      return;
    }
    for (const child of n.children) if (isNode(child)) go(child);
  };
  go(node);
  return found;
}

function hasText(node: AuditNode): boolean {
  let text = false;
  const go = (n: AuditNode): void => {
    if (String(n.type) === 'Text' && textOf(n) !== '') text = true;
    for (const child of n.children) if (isNode(child)) go(child);
  };
  go(node);
  return text;
}

/** Every visible Pressable in the tree that can take a press or a screen reader's activation. */
export function pressables(tree: AuditNode): Pressable[] {
  const out: Pressable[] = [];
  walk(tree, (n) => {
    if (!isPressableHost(n) || n.props['accessible'] === false) return;
    out.push({
      node: n,
      name: accessibleName(n),
      role: roleOf(n.props),
      icons: iconsIn(n),
      iconOnly: !hasText(n),
    });
  });
  return out;
}

/** The pressables that draw an icon and no text: the ones whose name must come from a label. */
export function iconOnlyButtons(tree: AuditNode): Pressable[] {
  return pressables(tree).filter((p) => p.iconOnly && p.icons.length > 0);
}

function describe(p: Pressable): string {
  const id = p.node.props['testID'];
  const bits = [p.role ?? 'pressable', p.name !== '' ? `"${p.name}"` : '(no name)'];
  if (typeof id === 'string') bits.push(`#${id}`);
  return bits.join(' ');
}

function slop(hitSlop: unknown): { x: number; y: number } {
  if (typeof hitSlop === 'number') return { x: 2 * hitSlop, y: 2 * hitSlop };
  if (hitSlop !== null && typeof hitSlop === 'object') {
    const h = hitSlop as Record<string, unknown>;
    const n = (k: string): number => (typeof h[k] === 'number' ? (h[k] as number) : 0);
    return { x: n('left') + n('right'), y: n('top') + n('bottom') };
  }
  return { x: 0, y: 0 };
}

/**
 * The guaranteed size on one axis, or null when props do not say. An exact `width` or `height` wins;
 * otherwise a declared minimum is the floor the control promises.
 */
function axis(exact: unknown, min: unknown): number | null {
  if (typeof exact === 'number') return exact;
  if (typeof min === 'number') return min;
  return null;
}

/**
 * Audits a rendered tree and returns one line per violation; an empty list means it is clean. Pass
 * `screen.container` from React Native Testing Library.
 */
export function auditTree(tree: AuditNode, options: AuditOptions = {}): string[] {
  const minTarget = options.minTarget ?? (Platform.OS === 'ios' ? 44 : 48);
  const violations: string[] = [];

  for (const p of pressables(tree)) {
    const props = p.node.props;
    const { disabled, on } = stateOf(props);

    if (p.name === '') violations.push(`${describe(p)}: a pressable has no accessible name`);

    if (p.role === undefined && !disabled) {
      violations.push(`${describe(p)}: a pressable with onPress has no accessibilityRole`);
    }

    const style = StyleSheet.flatten(props['style'] as never) as
      Record<string, unknown> | undefined;
    if (style !== undefined) {
      const gap = slop(props['hitSlop']);
      const w = axis(style['width'], style['minWidth']);
      const h = axis(style['height'], style['minHeight']);
      // An axis the props do not size (layout decides) is skipped.
      if (w !== null && w + gap.x < minTarget) {
        violations.push(`${describe(p)}: target is ${w + gap.x} wide, under ${minTarget}`);
      }
      if (h !== null && h + gap.y < minTarget) {
        violations.push(`${describe(p)}: target is ${h + gap.y} high, under ${minTarget}`);
      }
    }

    // Colour-only state: a selected or checked control that is not a menu item draws the check icon.
    // A menu item's selected state is a role state the menu announces; it is not drawn in a colour.
    if (on && p.role !== 'menuitem' && !p.icons.includes('check')) {
      violations.push(
        `${describe(p)}: selected or checked state is shown by colour alone (no check icon)`,
      );
    }
  }

  walk(tree, (n) => {
    if (
      String(n.type) === 'TextInput' &&
      stringProp(n.props, 'accessibilityLabel', 'aria-label') === ''
    ) {
      const id = n.props['testID'];
      violations.push(
        `TextInput${typeof id === 'string' ? ` #${id}` : ''}: an input has no accessible name`,
      );
    }
    if (String(n.type) === 'Text' && n.props['numberOfLines'] !== undefined) {
      violations.push(
        `Text "${textOf(n).slice(0, 40)}": numberOfLines is set, so a name, title or note is cut off`,
      );
    }
  });

  return violations;
}
