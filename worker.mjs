function error(status,message) {
  return Response.json({error:message},{status,headers:{'Cache-Control':'no-store'}});
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api') return error(404,'Not found.');
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    let upstream;
    try {
      upstream = new URL(env.VMS_API_ORIGIN);
      if (upstream.protocol !== 'https:' || upstream.username || upstream.password || upstream.pathname !== '/' || upstream.search || upstream.hash) throw new Error('Invalid upstream');
      upstream.pathname = url.pathname;
      upstream.search = url.search;
    } catch { return error(503,'Reception API is not configured.'); }
    const headers = new Headers(request.headers);
    for (const name of ['host','forwarded','x-forwarded-host','x-forwarded-proto','x-forwarded-for']) headers.delete(name);
    try {
      const response = await fetch(new Request(upstream, {method:request.method,headers,body:['GET','HEAD'].includes(request.method)?undefined:request.body,duplex:'half',redirect:'manual'}));
      if (response.status >= 300 && response.status < 400) return error(502,'Unexpected reception API redirect.');
      const output = new Response(response.body,response);
      output.headers.set('Cache-Control','no-store');
      return output;
    } catch { return error(502,'Reception API is unavailable.'); }
  }
};
