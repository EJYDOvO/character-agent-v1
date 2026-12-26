// The Owner-only HTTP boundary, checked the same way for every page API that
// uses it. Exact status, body and headers: sharing the code must not loosen it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer, request as httpRequest} from 'node:http';
import {ownerHttp} from '../packages/character-identity/owner-http.mjs';
import {handler as manager} from '../packages/character-manager/http.mjs';
import {handler as inspector} from '../packages/memory-inspector/http.mjs';

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const APIS = [
  {name: 'manager', build: manager, path: '/character-manager/api', limit: 256 * 1024, closed: 'Character manager unavailable', prefix: 'character',
    failures: [['Revision conflict', 409, 'Revision conflict'], ['Unauthorized x', 400, 'Unauthorized x'], ['角色卡无效', 400, '角色卡无效'], ['x'.repeat(900), 400, 'x'.repeat(500)]]},
  {name: 'inspector', build: inspector, path: '/memory-inspector/api', limit: 16384, closed: 'Inspector unavailable', prefix: 'memory',
    failures: [['Revision conflict', 409, 'Revision conflict; reload before editing'], ['Unauthorized memory context', 403, 'Request rejected by memory policy'], ['Inspector is read only', 403, 'Request rejected by memory policy'], ['/private/path', 400, 'Request rejected by memory policy']]},
];

async function serve(t, api) {
  const state = {closed: false, role: 'owner', rejection: 401, admits: 0, expireAfter: Infinity, roleAfter: undefined, calls: [], dispatch: () => ({ok: true}), address: undefined};
  let origin;
  const run = api.build({
    ownerHttp,
    origin: () => origin, isClosed: () => state.closed, dispatch: request => { state.calls.push(request); return state.dispatch(request); },
    connection: {admit(req) {
      state.admits++;
      if (req.headers.cookie !== 'fixture' || state.admits > state.expireAfter) return {rejection: state.rejection};
      return {peer: {principal: {kind: state.admits > 1 && state.roleAfter ? state.roleAfter : state.role}}};
    }},
  });
  const server = createServer((req, res) => {
    if (state.address) Object.defineProperty(req.socket, 'remoteAddress', {value: state.address, configurable: true});
    void run(req, res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const {port} = server.address(); origin = `http://127.0.0.1:${port}`;
  // node:http sends exactly these headers, unlike fetch. undefined leaves one out.
  const call = ({method = 'POST', path = api.path, body = '{}', headers = {}, during} = {}) => {
    state.admits = 0;
    const sent = {host: `127.0.0.1:${port}`, cookie: 'fixture', origin, 'content-type': 'application/json', ...headers};
    for (const key of Object.keys(sent)) if (sent[key] === undefined) delete sent[key];
    return new Promise((resolve, reject) => {
      const req = httpRequest({host: '127.0.0.1', port, method, path, headers: sent, agent: false}, async res => {
        const chunks = []; try { for await (const chunk of res) chunks.push(chunk); } catch (error) { return reject(error); }
        const text = Buffer.concat(chunks).toString('utf8'); let json; try { json = JSON.parse(text); } catch {}
        resolve({status: res.statusCode, headers: res.headers, text, json});
      });
      req.on('error', reject);
      if (!during) return req.end(method === 'GET' ? undefined : body);
      req.write(body.slice(0, 1)); setTimeout(() => { during(); req.end(body.slice(1)); }, 50);
    });
  };
  return {state, call, origin};
}

for (const api of APIS) {
  test(`${api.name}: who and where`, async t => {
    const {state, call} = await serve(t, api), refused = async (want, message, options) => {
      const r = await call(options); assert.deepEqual([r.status, r.json], [want, {error: message}], JSON.stringify(options));
    };
    for (const host of ['evil.example', 'localhost', '127.0.0.1', '127.0.0.1:1']) await refused(403, 'Local access required', {headers: {host}});
    for (const address of ['192.168.1.5', '::ffff:192.168.1.5', '10.0.0.1']) { state.address = address; await refused(403, 'Local access required', {}); }
    state.address = '::1'; assert.equal((await call()).status, 200); state.address = '::ffff:127.0.0.1'; assert.equal((await call()).status, 200); state.address = undefined;
    await refused(401, 'Open the authenticated DSH Web page first', {headers: {cookie: undefined}});
    state.rejection = 503; await refused(503, 'Open the authenticated DSH Web page first', {headers: {cookie: 'other'}}); state.rejection = 401;
    for (const role of ['guest', 'contact', 'user', undefined]) { state.role = role; await refused(403, 'Host owner required', {}); await refused(403, 'Host owner required', {method: 'GET'}); }
    state.role = 'owner'; state.closed = true; await refused(503, api.closed, {});
    assert.equal(state.calls.length, 2);
  });

  test(`${api.name}: only a same-origin JSON POST on its own path`, async t => {
    const {state, call, origin} = await serve(t, api);
    for (const options of [{method: 'GET'}, {method: 'PUT'}, {method: 'DELETE'}, {path: api.path + '/'}, {path: api.path + '/x'}, {path: '/other'}]) {
      const r = await call(options); assert.deepEqual([r.status, r.json], [404, {error: 'Not found'}], JSON.stringify(options));
    }
    for (const headers of [{origin: 'https://foreign.invalid'}, {origin: 'null'}, {origin: origin.replace('http', 'https')}, {origin: undefined, 'sec-fetch-site': 'cross-site'},
      {origin: undefined, 'sec-fetch-site': 'same-origin'}, {'content-type': 'text/plain'}, {'content-type': undefined}, {'content-type': 'application/x-www-form-urlencoded'}]) {
      const r = await call({headers}); assert.deepEqual([r.status, r.json], [403, {error: 'Same-origin JSON required'}], JSON.stringify(headers));
    }
    assert.equal(state.calls.length, 0);
    assert.equal((await call({headers: {origin: undefined}})).status, 200); // the owned Desktop relay
    assert.equal((await call({headers: {'content-type': 'application/json; charset=utf-8'}, path: api.path + '?x=1'})).status, 200);
  });

  test(`${api.name}: body limit, and authority lost while the body arrives`, async t => {
    const {state, call} = await serve(t, api), pad = size => { const r = JSON.stringify({p: ''}); return JSON.stringify({p: 'x'.repeat(size - r.length)}); };
    assert.equal((await call({body: pad(api.limit)})).status, 200);
    const large = await call({body: pad(api.limit + 1)}); assert.deepEqual([large.status, large.json], [413, {error: 'Request too large'}]);
    assert.equal(state.calls.length, 1);
    state.expireAfter = 1; let r = await call(); assert.deepEqual([r.status, r.json], [401, {error: 'Authentication expired'}]);
    state.expireAfter = Infinity; state.roleAfter = 'guest'; r = await call(); assert.deepEqual([r.status, r.json], [401, {error: 'Authentication expired'}]); state.roleAfter = undefined;
    r = await call({during: () => { state.closed = true; }}); assert.deepEqual([r.status, r.json], [503, {error: api.closed}]);
    assert.equal(state.calls.length, 1);
  });

  test(`${api.name}: headers, envelope and errors`, async t => {
    const {state, call} = await serve(t, api), envelope = extra => JSON.stringify({type: 'client-request', rpcId: 'rpc-1', method: 'api', payload: {operation: 'x'}, ...extra});
    for (const r of [await call(), await call({method: 'GET'}), await call({headers: {host: 'evil'}})]) {
      assert.deepEqual(['content-type', 'cache-control', 'x-content-type-options', 'referrer-policy', 'content-security-policy'].map(k => r.headers[k]),
        ['application/json; charset=utf-8', 'no-store', 'nosniff', 'no-referrer', CSP]);
      assert.equal(r.headers['access-control-allow-origin'], undefined);
    }
    state.calls.length = 0;
    let r = await call({body: envelope()}); assert.deepEqual([r.status, r.json, state.calls], [200, {type: 'server-response', rpcId: 'rpc-1', result: {ok: true, value: {ok: true}}}, [{operation: 'x'}]]);
    for (const extra of [{method: 'other'}, {rpcId: ''}, {rpcId: 7}, {rpcId: 'x'.repeat(129)}]) assert.equal((await call({body: envelope(extra)})).status, 400);
    assert.equal((await call({body: 'not json'})).status, 400);
    assert.equal(state.calls.length, 1);
    for (const [thrown, status, message] of api.failures) {
      state.dispatch = () => { throw Error(thrown); };
      r = await call(); assert.deepEqual([r.status, r.json], [status, {error: message}]);
      r = await call({body: envelope()}); assert.deepEqual([r.status, r.json], [200, {type: 'server-response', rpcId: 'rpc-1', result: {ok: false, error: {code: `${api.prefix}/${status}`, message}}}]);
    }
  });
}
