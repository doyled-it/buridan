export default {
  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (request.method === 'GET' && pathname === '/health') {
      return new Response('ok');
    }
    return new Response('not found', { status: 404 });
  },
} satisfies ExportedHandler;
