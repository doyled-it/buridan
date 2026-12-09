import { readBodyLimited } from './body';
import { errorResponse } from './errors';
import { ipLimiterName } from './ip-limiter';
import { JSON_BODY_MAX } from './limits';
import { fromB64u } from './wire';

export { IpLimiter } from './ip-limiter';
export { Space } from './space';

/** A couple id in a path: 22 canonical base64url characters, which decode to 16 bytes. */
function isCoupleId(c: string): boolean {
  return c.length === 22 && fromB64u(c)?.length === 16;
}

async function createSpace(request: Request, env: Cloudflare.Env): Promise<Response> {
  // The per-IP limit comes first, before the body is read and before any Space is touched.
  const limiter = env.IP_LIMITER.getByName(ipLimiterName(request.headers.get('cf-connecting-ip')));
  const verdict = await limiter.take();
  if (!verdict.ok) return errorResponse('rate_limited', { retry_after_ms: verdict.retryAfterMs });

  // The Space is chosen by the couple_id in the body; peek at a copy and forward the original.
  const raw = await readBodyLimited(request.clone(), JSON_BODY_MAX);
  if (!raw) return errorResponse('too_large');
  let coupleId: unknown;
  try {
    coupleId = (JSON.parse(new TextDecoder().decode(raw)) as { couple_id?: unknown } | null)
      ?.couple_id;
  } catch {
    return errorResponse('bad_request');
  }
  if (typeof coupleId !== 'string' || !isCoupleId(coupleId)) return errorResponse('bad_request');
  return env.SPACE.getByName(coupleId).fetch(request);
}

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (request.method === 'GET' && pathname === '/health') return new Response('ok');

    if (pathname === '/v1/spaces') {
      if (request.method !== 'POST') return errorResponse('not_found');
      return createSpace(request, env);
    }

    if (pathname.startsWith('/v1/spaces/')) {
      const c = pathname.slice('/v1/spaces/'.length).split('/', 1)[0] ?? '';
      if (!isCoupleId(c)) return errorResponse('bad_request');
      // The request goes on unchanged: the Space checks signatures against its Host header.
      return env.SPACE.getByName(c).fetch(request);
    }

    return errorResponse('not_found');
  },
} satisfies ExportedHandler<Cloudflare.Env>;
