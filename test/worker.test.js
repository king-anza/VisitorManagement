import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker.mjs';

test('Worker forwards same-origin API to a fixed HTTPS backend without caching or following redirects', async () => {
  const env={VMS_API_ORIGIN:'https://api.example.test',ASSETS:{fetch:async()=>new Response('shell')}};
  const stub=mock.method(globalThis,'fetch',async request=>{
    assert.equal(request.url,'https://api.example.test/api/auth/login?test=1');
    assert.equal(request.headers.get('origin'),'https://flow.example.test');
    assert.equal(request.headers.get('cookie'),'vms_session=synthetic');
    assert.equal(request.headers.get('x-forwarded-host'),null);
    assert.equal(request.redirect,'manual');
    assert.deepEqual(await request.json(),{username:'fictional'});
    return Response.json({ok:true},{headers:{'Set-Cookie':'vms_session=synthetic; Secure; HttpOnly'}});
  });
  try {
    const response=await worker.fetch(new Request('https://flow.example.test/api/auth/login?test=1',{method:'POST',headers:{Origin:'https://flow.example.test',Cookie:'vms_session=synthetic','X-Forwarded-Host':'untrusted.example.test'},body:JSON.stringify({username:'fictional'})}),env);
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.match(response.headers.get('set-cookie'),/Secure/);
    assert.equal(await (await worker.fetch(new Request('https://flow.example.test/sign-in'),env)).text(),'shell');
    assert.equal(stub.mock.callCount(),1);
  } finally {stub.mock.restore();}
});
