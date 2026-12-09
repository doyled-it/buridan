// Tells the Workers types which module is the Worker's main module, so that
// `exports.default.fetch` is typed in tests.
declare namespace Cloudflare {
  interface GlobalProps {
    mainModule: typeof import('../src/index');
    durableNamespaces: 'Space' | 'IpLimiter';
  }
}
