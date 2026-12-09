// The bindings of wrangler.jsonc, typed. `wrangler types` would generate the same shape.
declare namespace Cloudflare {
  interface Env {
    SPACE: DurableObjectNamespace<import('./space').Space>;
    IP_LIMITER: DurableObjectNamespace<import('./ip-limiter').IpLimiter>;
  }
}
