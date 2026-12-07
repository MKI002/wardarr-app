// A command may ask not to be redirected: a moved endpoint must not turn a POST
// into some other request that "succeeds" without doing anything.
import { MockAgent } from 'undici';
import { describe, expect, it } from 'vitest';
import { createHttpClient } from '../src/net/httpClient.js';

function setup() {
  const mock = new MockAgent({ connections: 1 });
  mock.disableNetConnect();
  const pool = mock.get('http://media.example.com');
  pool.intercept({ path: '/Sessions/a/Playing/Stop', method: 'POST' }).reply(302, '', {
    headers: { location: '/login' },
  });
  pool.intercept({ path: '/login', method: 'GET' }).reply(200, '<html>login</html>');
  return createHttpClient({ baseUrl: 'http://media.example.com', timeoutMs: 2000, dispatcher: mock });
}

describe('redirects', () => {
  it('are followed by default (a POST turns into a GET after a 302)', async () => {
    const res = await setup().request({ method: 'POST', path: '/Sessions/a/Playing/Stop' });
    expect(res.status).toBe(200);
    expect(res.text).toContain('login');
  });

  it('are handed back as the answer when the request says so', async () => {
    const res = await setup().request({
      method: 'POST',
      path: '/Sessions/a/Playing/Stop',
      followRedirects: false,
    });
    expect(res.status).toBe(302);
  });
});
