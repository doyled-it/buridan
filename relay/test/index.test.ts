import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

describe('relay fetch handler', () => {
  it('answers GET /health with ok', async () => {
    const response = await exports.default.fetch('https://relay.test/health');
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('ok');
  });

  it('answers anything else with 404', async () => {
    expect((await exports.default.fetch('https://relay.test/nope')).status).toBe(404);
    expect(
      (await exports.default.fetch('https://relay.test/health', { method: 'POST' })).status,
    ).toBe(404);
  });
});
