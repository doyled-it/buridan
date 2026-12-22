import { deviceModel } from '../../src/runtime/platform/device-info';
import { log, setLogSink, templatePath } from '../../src/runtime/platform/log';
import type { LogRecord } from '../../src/runtime/platform/log';

let mockModelName: string | null = 'Pixel 9';
let mockOsName: string | null = 'Android';
jest.mock('expo-device', () => ({
  get modelName() {
    return mockModelName;
  },
  get osName() {
    return mockOsName;
  },
}));

describe('deviceModel', () => {
  beforeEach(() => {
    mockModelName = 'Pixel 9';
    mockOsName = 'Android';
  });

  it('is the model name', () => {
    expect(deviceModel()).toBe('Pixel 9');
  });

  it('falls back to the OS name, then to a fixed word', () => {
    mockModelName = null;
    expect(deviceModel()).toBe('Android');
    mockOsName = null;
    expect(deviceModel()).toBe('Phone');
    mockModelName = '   ';
    expect(deviceModel()).toBe('Phone');
  });

  it('is at most 64 UTF-8 bytes and never splits a character', () => {
    mockModelName = 'é'.repeat(100);
    const out = deviceModel();
    expect(new TextEncoder().encode(out).length).toBeLessThanOrEqual(64);
    expect(out).toBe('é'.repeat(32));
    mockModelName = 'x'.repeat(63) + '\u{1F600}';
    expect(deviceModel()).toBe('x'.repeat(63));
  });

  it('drops control characters', () => {
    mockModelName = 'Pi\nxel\t9\u0000';
    expect(deviceModel()).toBe('Pixel9');
  });
});

describe('log', () => {
  const seen: LogRecord[] = [];
  beforeEach(() => {
    seen.length = 0;
    setLogSink((r) => seen.push(r));
  });
  afterEach(() => setLogSink(null));

  it('records a closed event name with a path template and numbers, nothing else', () => {
    log('http_response', 'GET /v1/spaces/AAAAAAAAAAAAAAAAAAAAAA/joins/BBBBBBBBBBBBBBBBBBBBBB', {
      status: 404,
      ms: 12,
    });
    expect(seen).toEqual([
      {
        event: 'http_response',
        path: 'GET /v1/spaces/:id/joins/:id',
        status: 404,
        ms: 12,
      },
    ]);
  });

  it('does nothing when no sink is set', () => {
    setLogSink(null);
    expect(() => log('socket_opened')).not.toThrow();
    expect(seen).toEqual([]);
  });

  it('does not let a sink failure reach the caller', () => {
    setLogSink(() => {
      throw new Error('sink bug');
    });
    expect(() => log('socket_closed')).not.toThrow();
  });

  it('only numbers pass as detail', () => {
    // @ts-expect-error the detail is numbers only
    log('http_failed', undefined, { status: 'oops' });
    // @ts-expect-error a payload is not an event
    log('some free text');
    expect(seen.every((r) => r.status === undefined || typeof r.status === 'number')).toBe(true);
  });

  it('templatePath replaces id-like segments and drops query and fragment', () => {
    expect(templatePath('/v1/spaces/abcdefghijklmnopqrstuv/ops?since=5#x')).toBe(
      '/v1/spaces/:id/ops',
    );
    expect(templatePath('/v1/spaces')).toBe('/v1/spaces');
    expect(templatePath('/v1/spaces/00112233445566778899aabbccddeeff')).toBe('/v1/spaces/:id');
    expect(templatePath('POST /v1/spaces/AAAAAAAAAAAAAAAAAAAAAA/joins')).toBe(
      'POST /v1/spaces/:id/joins',
    );
  });

  it('truncates a long path template', () => {
    const out = templatePath('/' + 'a/'.repeat(200));
    expect(out.length).toBeLessThanOrEqual(120);
  });
});
