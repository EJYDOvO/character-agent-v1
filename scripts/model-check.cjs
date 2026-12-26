// What the configured model can read. The service is asked first, then the
// catalog shipped with DSH; one small test picture settles it, only on request.
// Nothing here runs at Host start, and no reply text or key is ever returned.
const fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib');

const CATALOG = 'dsh/node_modules/@earendil-works/pi-ai/dist/providers/data';
const size = value => Number.isSafeInteger(value) && value > 0 ? value : undefined;
const nameOf = id => id.slice(id.lastIndexOf('/') + 1).toLowerCase();

/** `{image}` when every provider in DSH's catalog agrees about this model name, else undefined. */
function catalogModel(archive, id) {
  let folder = archive.tree;
  for (const part of CATALOG.split('/')) folder = folder?.files?.[part];
  const found = new Set();
  for (const file of Object.keys(folder?.files ?? {})) {
    if (!file.endsWith('.json') || file.startsWith('.')) continue;
    for (const group of Object.values(JSON.parse(archive.read(`${CATALOG}/${file}`)))) for (const model of Object.values(group)) {
      if (model?.type === 'chat' && Array.isArray(model.input) && nameOf(model.id) === nameOf(id)) found.add(model.input.includes('image'));
    }
  }
  return found.size === 1 ? {image: [...found][0]} : undefined;
}

const COLOURS = {red: [220, 20, 20], green: [20, 160, 40], blue: [30, 60, 220], yellow: [240, 220, 20]};
/** A 64×64 PNG with one colour above another, so a model that never saw it is unlikely to guess right. */
function testPicture() {
  const names = Object.keys(COLOURS), top = names.splice(Math.floor(Math.random() * names.length), 1)[0], bottom = names[Math.floor(Math.random() * names.length)];
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), head = Buffer.alloc(4), tail = Buffer.alloc(4);
    head.writeUInt32BE(data.length); tail.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([head, body, tail]);
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(64, 0); header.writeUInt32BE(64, 4); header[8] = 8; header[9] = 2;
  const line = name => Buffer.from([0, ...Array(64).fill(COLOURS[name]).flat()]);
  const pixels = Buffer.concat(Array.from({length: 64}, (_, y) => line(y < 32 ? top : bottom)));
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
  return {url: 'data:image/png;base64,' + png.toString('base64'), top, bottom};
}

/**
 * @param {{model: {id: string, api?: string, baseURL: string}, key: string, catalog?: {image: boolean}, testImage?: boolean}} options
 * @returns {Promise<{image: boolean|null, source: 'image-test'|'service'|'catalog'|null, contextWindow?: number, maxTokens?: number, notes: string[]}>}
 */
async function inspectModel({model, key, catalog, testImage = false, picture = testPicture}) {
  const base = model.baseURL.replace(/\/+$/, ''), notes = [], result = {image: null, source: null, contextWindow: undefined, maxTokens: undefined, notes};
  // A redirect is not followed: it would carry the key to another address.
  async function ask(url, what, init = {}) {
    try {
      const response = await fetch(url, {...init, headers: {authorization: 'Bearer ' + key, ...init.headers}, redirect: 'manual', signal: AbortSignal.timeout(60000)});
      return {status: response.status, body: response.ok ? await response.json().catch(() => undefined) : undefined};
    } catch { notes.push(what + '：连不上或超时'); return {}; }
  }
  const from = (image, contextWindow, maxTokens) => {
    if (typeof image === 'boolean') Object.assign(result, {image, source: 'service'});
    result.contextWindow ??= size(contextWindow); result.maxTokens ??= size(maxTokens);
  };
  const list = await ask(base + '/models', '模型列表');
  if ([401, 403].includes(list.status)) notes.push(`模型列表：服务拒绝了密钥（${list.status}）`);
  const entry = Array.isArray(list.body?.data) ? list.body.data.find(m => m?.id === model.id) : undefined;
  if (Array.isArray(list.body?.data) && !entry) notes.push(`模型列表里没有 ${model.id}`);
  const modes = entry?.architecture?.input_modalities;// OpenRouter
  if (entry) from(Array.isArray(modes) ? modes.includes('image') : undefined, entry.context_length, entry.top_provider?.max_completion_tokens);
  if (result.image === null) {
    const info = (await ask(base.replace(/\/v1$/, '') + '/model/info', '模型信息')).body?.data;// LiteLLM; other services answer 404
    const deployments = Array.isArray(info) ? info.filter(m => m?.model_name === model.id && m.model_info).map(m => m.model_info) : [];
    // Requests may reach any deployment behind the name, so the weakest one counts.
    const least = field => { const all = deployments.map(m => size(m[field])); return all.length && all.every(Boolean) ? Math.min(...all) : undefined; };
    const vision = deployments.map(m => m.supports_vision);
    from(vision.includes(false) ? false : vision.length && vision.every(v => v === true) ? true : undefined, least('max_input_tokens'), least('max_output_tokens'));
  }
  if (result.image === null && catalog) Object.assign(result, {image: catalog.image, source: 'catalog'});
  if (!testImage) return result;
  if ((model.api ?? 'openai-completions') !== 'openai-completions') { notes.push(`图片测试：还不支持 ${model.api} 接口`); return result; }
  const {url, top, bottom} = picture();
  const {status, body} = await ask(base + '/chat/completions', '图片测试', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({model: model.id, max_tokens: 1000,
    messages: [{role: 'user', content: [{type: 'text', text: 'The picture has two colours. Name the top colour, then the bottom colour. Answer with two English words only.'}, {type: 'image_url', image_url: {url}}]}]})});
  const reply = body?.choices?.[0]?.message?.content;
  if (typeof reply === 'string' && reply.trim()) {
    const said = reply.toLowerCase().match(/red|green|blue|yellow/g) ?? [];
    Object.assign(result, {image: said.length === 2 && said[0] === top && said[1] === bottom, source: 'image-test'});
  } else if ([400, 415, 422].includes(status)) Object.assign(result, {image: false, source: 'image-test'});
  else if (status) notes.push(`图片测试：没有得到结论（${status}）`);
  return result;
}

/** Write the model's input and sizes into an installed, stopped Home. */
function applyToHome(home, model) {
  const {codec, versions} = require('../qqtk/scripts/portable.cjs'), y = codec(), {profileName} = JSON.parse(fs.readFileSync(path.join(home, 'portable-profile.json'), 'utf8'));
  const dir = path.join(home, 'profiles', profileName), file = path.join(dir, 'cordis.patch.yml');
  let rows = y.load(fs.readFileSync(file, 'utf8')), policy;
  const target = rows.find(row => row.id === 'llm-pi-ai')?.config?.providers?.[model.provider]?.models?.find(m => m.id === model.id);
  if (!target) throw Error(`安装目录里没有模型 ${model.id}`);
  target.input = model.input;
  if (model.contextWindow !== undefined && model.maxTokens !== undefined) ({rows, policy} = require('../qqtk/scripts/model-capabilities.cjs').propose(rows, {provider: model.provider, models: [model], profile: profileName, testedRuntime: versions.dsh, observedAt: model.observedAt, source: model.capabilitySource ?? 'reviewed-manual'}));
  replace(file, y.dump(rows));
  if (policy) replace(path.join(dir, 'model-policy.json'), JSON.stringify(policy, null, 2));
}
function replace(file, text) { fs.writeFileSync(file + '.new', text, {mode: 0o600}); fs.renameSync(file + '.new', file); }

module.exports = {catalogModel, testPicture, inspectModel, applyToHome, replace};
