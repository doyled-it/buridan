import { DEV_RELAY_ID, buildRuntimeConfig, runtimeConfig } from '../../src/runtime/config';

declare const __dirname: string;

describe('runtime config', () => {
  it('has an empty production entry and no dev entry outside dev builds', () => {
    const c = buildRuntimeConfig({ dev: false, devRelayUrl: 'http://localhost:8787' });
    expect(c.relays[0]).toBe('');
    expect(Object.keys(c.relays)).toEqual(['0']);
    expect(c.dev).toBe(false);
    expect(c.relayId).toBe(0);
  });

  it('adds the dev entry only when dev is true and a URL is given', () => {
    const on = buildRuntimeConfig({ dev: true, devRelayUrl: 'http://localhost:8787' });
    expect(on.relays[DEV_RELAY_ID]).toBe('http://localhost:8787');
    expect(on.relays[0]).toBe('');
    expect(on.dev).toBe(true);
    expect(on.relayId).toBe(DEV_RELAY_ID);

    const noUrl = buildRuntimeConfig({ dev: true, devRelayUrl: undefined });
    expect(noUrl.relays[DEV_RELAY_ID]).toBeUndefined();
    expect(noUrl.relayId).toBe(0);
    expect(buildRuntimeConfig({ dev: true, devRelayUrl: '' }).relays[DEV_RELAY_ID]).toBeUndefined();
  });

  it('reads the environment only through the literal forms Metro inlines', () => {
    const fs = jest.requireActual<{ readFileSync(p: string, enc: 'utf8'): string }>('fs');
    const path = jest.requireActual<{ join(...p: string[]): string }>('path');
    const text = fs.readFileSync(path.join(__dirname, '../../src/runtime/config.ts'), 'utf8');
    expect(text).toContain("process.env.EXPO_PUBLIC_BURIDAN_DEV_RELAY === '1'");
    expect(text).toContain('process.env.EXPO_PUBLIC_BURIDAN_DEV_RELAY_URL');
    expect(text).not.toMatch(/process\.env\[/);
    expect(text).not.toMatch(/https?:\/\/[a-z0-9.-]+\.[a-z]{2,}/i);
  });

  it('is not dev and has no relay when the variables are unset', () => {
    const c = runtimeConfig();
    expect(c.dev).toBe(false);
    expect(c.relays[0]).toBe('');
    expect(c.relayId).toBe(0);
  });
});
