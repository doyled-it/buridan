import * as SecureStore from 'expo-secure-store';
import * as SQLite from 'expo-sqlite';
import {
  createJoinIntent,
  joinIntent,
  resetJoinIntentForTests,
} from '../../src/pairing/join-intent';

declare const __dirname: string;
const path = jest.requireActual<{ join(...p: string[]): string }>('path');
const fs = jest.requireActual<{ readFileSync(p: string, e: 'utf8'): string }>('fs');

// Spies on the two places the app writes to disk: the keychain and the SQLite opener. The intent
// is memory-only on purpose, so neither may be touched.
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY',
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));
jest.mock('expo-sqlite', () => ({
  openDatabaseAsync: jest.fn(),
  openDatabaseSync: jest.fn(),
  deleteDatabaseAsync: jest.fn(),
}));

beforeEach(() => {
  resetJoinIntentForTests();
  jest.clearAllMocks();
});

describe('join intent', () => {
  it('take returns true once then false', () => {
    const intent = createJoinIntent();
    intent.set();
    expect(intent.take()).toBe(true);
    expect(intent.take()).toBe(false);
  });

  it('take is false when nothing was set', () => {
    expect(createJoinIntent().take()).toBe(false);
  });

  it('peek does not consume', () => {
    const intent = createJoinIntent();
    expect(intent.peek()).toBe(false);
    intent.set();
    expect(intent.peek()).toBe(true);
    expect(intent.peek()).toBe(true);
    expect(intent.take()).toBe(true);
    expect(intent.peek()).toBe(false);
  });

  it('set twice is one intent', () => {
    const intent = createJoinIntent();
    intent.set();
    intent.set();
    expect(intent.take()).toBe(true);
    expect(intent.take()).toBe(false);
  });

  it('two instances do not share state', () => {
    const a = createJoinIntent();
    const b = createJoinIntent();
    a.set();
    expect(b.peek()).toBe(false);
  });

  it('the module singleton works and resets for tests', () => {
    joinIntent.set();
    expect(joinIntent.peek()).toBe(true);
    resetJoinIntentForTests();
    expect(joinIntent.peek()).toBe(false);
    expect(joinIntent.take()).toBe(false);
  });

  it('nothing is written to storage', () => {
    const intent = createJoinIntent();
    intent.set();
    intent.peek();
    intent.take();
    joinIntent.set();
    joinIntent.peek();
    joinIntent.take();
    for (const fn of [
      SecureStore.getItemAsync,
      SecureStore.setItemAsync,
      SecureStore.deleteItemAsync,
      SQLite.openDatabaseAsync,
      SQLite.openDatabaseSync,
      SQLite.deleteDatabaseAsync,
    ]) {
      expect(fn).not.toHaveBeenCalled();
    }
  });

  it('the module source imports no storage and uses no clock or timer', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../src/pairing/join-intent.ts'), 'utf8');
    expect(src).not.toMatch(/^\s*import\b/m);
    expect(src).not.toMatch(/\brequire\s*\(/);
    expect(src).not.toMatch(/expo-secure-store|expo-sqlite|AsyncStorage|localStorage/);
    expect(src).not.toMatch(/Date\.now|setTimeout|setInterval/);
  });
});
