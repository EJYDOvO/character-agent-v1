// What a configured model can read. Every request here goes to a local stand-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {inflateSync} from 'node:zlib';
import {createRequire} from 'node:module';
const require = createRequire(import.meta.url);
const {catalogModel, inspectModel, testPicture, applyToHome} = require('../scripts/model-check.cjs');
const {codec} = require('../qqtk/scripts/portable.cjs');

const KEY = 'made-up-key';
async function service(t, routes) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    seen.push({path: req.url, method: req.method, auth: req.headers.authorization, body: body && JSON.parse(body)});
    const answer = routes[req.url], [status, value, headers = {}] = typeof answer === 'function' ? answer(seen.at(-1).body) : answer ?? [404, {}];
    res.writeHead(status, {'content-type': 'application/json', ...headers}); res.end(JSON.stringify(value));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
  return {seen, model: {id: 'm-1', api: 'openai-completions', baseURL: `http://127.0.0.1:${server.address().port}/v1`}};
}
const plain = [200, {object: 'list', data: [{id: 'm-1', object: 'model'}]}];
const litellm = (...infos) => [200, {data: infos.map(model_info => ({model_name: 'm-1', model_info}))}];

test('the service itself is asked first: LiteLLM and OpenRouter shapes', async t => {
  const a = await service(t, {'/v1/models': plain, '/model/info': litellm({supports_vision: true, max_input_tokens: 262144, max_output_tokens: 8192})});
  assert.deepEqual(await inspectModel({model: a.model, key: KEY}), {image: true, source: 'service', contextWindow: 262144, maxTokens: 8192, notes: []});
  assert(a.seen.every(r => r.method === 'GET' && r.auth === 'Bearer ' + KEY), 'reading only');
  const b = await service(t, {'/v1/models': [200, {data: [{id: 'm-1', context_length: 32000, architecture: {input_modalities: ['text', 'image']}, top_provider: {max_completion_tokens: null}}]}]});
  assert.deepEqual(await inspectModel({model: b.model, key: KEY}), {image: true, source: 'service', contextWindow: 32000, maxTokens: undefined, notes: []});
  const c = await service(t, {'/v1/models': plain, '/model/info': litellm({supports_vision: false})});
  assert.equal((await inspectModel({model: c.model, key: KEY, catalog: {image: true}})).image, false, 'the service beats the catalog');
  const mixed = await service(t, {'/v1/models': plain, '/model/info': litellm({supports_vision: true}, {supports_vision: false})});
  assert.equal((await inspectModel({model: mixed.model, key: KEY})).image, false, 'every deployment behind the name must read images');
});

test('without an answer from the service the catalog decides, then text only', async t => {
  const s = await service(t, {'/v1/models': plain, '/model/info': litellm({supports_vision: null})});
  const known = await inspectModel({model: s.model, key: KEY, catalog: {image: true, contextWindow: 1000, maxTokens: 10}});
  assert.deepEqual([known.image, known.source, known.contextWindow], [true, 'catalog', undefined], 'sizes differ between services and are not taken from the catalog');
  assert.deepEqual((({image, source}) => ({image, source}))(await inspectModel({model: s.model, key: KEY})), {image: null, source: null});
  const refused = await service(t, {'/v1/models': [401, {error: KEY}], '/model/info': [401, {error: KEY}]});
  const r = await inspectModel({model: refused.model, key: KEY}); assert.match(r.notes.join(), /401/); assert(!r.notes.join().includes(KEY));
});

test('the key is never sent on to another address', async t => {
  const other = await service(t, {'/stolen': plain});
  const s = await service(t, {'/v1/models': [302, {}, {location: other.model.baseURL.replace('/v1', '/stolen')}], '/model/info': [404, {}]});
  assert.equal((await inspectModel({model: s.model, key: KEY})).image, null); assert.equal(other.seen.length, 0);
});

test('one picture settles it, and only when asked for', async t => {
  const answers = reply => body => { const [text, image] = body.messages[0].content; assert.equal(image.type, 'image_url'); assert(image.image_url.url.startsWith('data:image/png;base64,')); assert(text.text.length < 200); return reply; };
  const chat = content => [200, {choices: [{message: {content}}]}], picture = () => ({...testPicture(), top: 'red', bottom: 'blue'});
  const run = async (reply, catalog) => { const s = await service(t, {'/v1/models': plain, '/v1/chat/completions': answers(reply)}); return {...await inspectModel({model: s.model, key: KEY, catalog, testImage: true, picture}), posts: s.seen.filter(r => r.method === 'POST').length}; };
  for (const [content, image] of [['Red, blue.', true], ['blue, red', false], ['I cannot see any image.', false], ['red green blue', false]]) {
    const r = await run(chat(content), {image: true}); assert.deepEqual([r.image, r.source, r.posts], [image, 'image-test', 1], content);
  }
  assert.deepEqual((({image, source}) => [image, source])(await run([400, {error: 'no images'}], {image: true})), [false, 'image-test'], 'a refused picture means text only');
  const down = await run([503, {}], {image: true}); assert.deepEqual([down.image, down.source], [true, 'catalog'], 'an outage proves nothing'); assert.match(down.notes.join(), /503/);
  const s = await service(t, {'/v1/models': plain}); await inspectModel({model: s.model, key: KEY}); assert(s.seen.every(r => r.method === 'GET'));
  const other = await inspectModel({model: {...s.model, api: 'anthropic-messages'}, key: KEY, testImage: true}); assert.match(other.notes.join(), /anthropic-messages/);
});

test('the picture really shows the two colours it is judged by', () => {
  const rgb = {red: [220, 20, 20], green: [20, 160, 40], blue: [30, 60, 220], yellow: [240, 220, 20]};
  for (let i = 0; i < 20; i++) {
    const {url, top, bottom} = testPicture(), png = Buffer.from(url.split(',')[1], 'base64'), at = png.indexOf('IDAT'), raw = inflateSync(png.subarray(at + 4, at + 4 + png.readUInt32BE(at - 4)));
    assert.notEqual(top, bottom); const stride = raw.length / 64;
    assert.deepEqual([[...raw.subarray(1, 4)], [...raw.subarray(63 * stride + 1, 63 * stride + 4)]], [rgb[top], rgb[bottom]]);
  }
});

test('the DSH catalog is searched by model name across providers', () => {
  const files = {'a.json': {g: {'chat:x/m-1': {id: 'x/M-1', type: 'chat', input: ['text', 'image'], contextWindow: 9}}}, 'b.json': {g: {'chat:t': {id: 'texty', type: 'chat', input: ['text']}, 'chat:m': {id: 'mixed', type: 'chat', input: ['text']}, 'image:m-1': {id: 'm-1', type: 'image', input: ['text']}}}, 'c.json': {g: {'chat:m': {id: 'mixed', type: 'chat', input: ['text', 'image']}}}};
  const base = 'dsh/node_modules/@earendil-works/pi-ai/dist/providers/data', archive = {tree: {}, read: name => JSON.stringify(files[name.slice(base.length + 1)])};
  let node = archive.tree; for (const part of base.split('/')) node = (node.files ??= {})[part] = {files: {}}; for (const name of [...Object.keys(files), '.manifest.json']) node.files[name] = {size: 1};
  assert.deepEqual(catalogModel(archive, 'm-1'), {image: true}); assert.deepEqual(catalogModel(archive, 'texty'), {image: false});
  assert.equal(catalogModel(archive, 'mixed'), undefined, 'providers disagree'); assert.equal(catalogModel(archive, 'unknown'), undefined);
  assert.equal(catalogModel({tree: {files: {}}}, 'm-1'), undefined, 'another DSH layout is not an error');
});

test('an installed Home gets the new input and sizes, and nothing else changes', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'model-home-')), dir = path.join(home, 'profiles/character'), y = codec(); t.after(() => fs.rmSync(home, {recursive: true, force: true}));
  fs.mkdirSync(dir, {recursive: true}); fs.writeFileSync(path.join(home, 'portable-profile.json'), JSON.stringify({profileName: 'character'}));
  const rows = [{id: 'x', config: {secret: {__jsExpr: 'process.env.A'}}}, {id: 'llm-pi-ai', config: {providers: {p: {baseURL: 'https://m.example.invalid/v1', models: [{id: 'm-1', input: ['text']}]}}}}];
  fs.writeFileSync(path.join(dir, 'cordis.patch.yml'), y.dump(rows));
  const model = {provider: 'p', id: 'm-1', input: ['text', 'image'], contextWindow: 128000, maxTokens: 8192, observedAt: '2026-12-27T00:00:00Z', capabilitySource: 'endpoint-discovery'};
  applyToHome(home, model);
  const next = y.load(fs.readFileSync(path.join(dir, 'cordis.patch.yml'), 'utf8'));
  assert.deepEqual(next[0], rows[0]); assert.deepEqual(next[1].config.providers.p.models, [{id: 'm-1', input: ['text', 'image'], contextWindow: 128000, maxTokens: 8192}]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'model-policy.json'), 'utf8')).models[0].contextWindow, 128000);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'cordis.patch.yml')).mode & 0o777, 0o600);
  assert.throws(() => applyToHome(home, {...model, id: 'other'}), /other/);
});
