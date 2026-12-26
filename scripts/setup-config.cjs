// The answers a new installation needs, and the private portable config made
// from them. Credentials are never asked for: the Owner writes them to .env.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const template = path.resolve(__dirname, '../characters/template');

const optional = check => value => value === '' ? undefined : check(value);
const text = value => { if (!value || /[<>\s]/.test(value) || value === '*') throw Error('不能为空，也不能含空格或尖括号'); return value; };
const positive = value => { const n = Number(value); if (!Number.isSafeInteger(n) || n < 1) throw Error('需要正整数'); return n; };
function endpoint(value) {
  let url; try { url = new URL(value); } catch { throw Error('不是有效的网址'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error('需要 http(s) 网址，不能带账号、密钥或参数');
  return value;
}
// A path typed or dropped into the terminal may be quoted or start with ~.
function existingFile(value) {
  const file = path.resolve(value.replace(/^(['"])(.*)\1$/, '$2').replace(/^~(?=[\\/])/, os.homedir()));
  if (!fs.statSync(file, {throwIfNoEntry: false})?.isFile()) throw Error('找不到这个文件：' + file);
  return file;
}
// Asked in this order; "when" skips a question the earlier answers settled.
const FIELDS = [
  {flag: 'character-id', ask: '角色编号（小写字母、数字、连字符；记忆按它保存，以后不要改）', parse: v => { if (!/^[a-z0-9-]{1,48}$/.test(v)) throw Error('只能用 1–48 位小写字母、数字和连字符'); return v; }},
  {flag: 'card', ask: '角色卡文件的路径（留空：先复制一份模板给你填写）', parse: optional(existingFile)},
  {flag: 'model-url', ask: '模型接口地址（例如 https://…/v1）', parse: endpoint},
  {flag: 'model-id', ask: '模型名称', parse: text},
  {flag: 'model-context', ask: '模型的上下文长度（token 数，不确定就留空）', parse: optional(positive), optional: true},
  {flag: 'model-max-tokens', ask: '模型的单次最大输出（token 数）', parse: positive, when: a => a['model-context'] !== undefined},
  {flag: 'qq-app-id', ask: 'QQ 机器人的 AppID（留空：不接 QQ，只用网页）', parse: optional(text), optional: true},
  {flag: 'qq-owner-id', ask: '你在这个机器人下的 OpenID（只有这个账号能使用）', parse: text, when: a => a['qq-app-id'] !== undefined},
];

/**
 * Answers from flags, then from `ask` (one question at a time). Without `ask`
 * every missing answer is reported together.
 * @param {Record<string, string|undefined>} flags
 * @param {{ask?: (field: {flag: string, ask: string}) => string|Promise<string>, say?: (line: string) => void}} io
 */
async function collect(flags, {ask, say = () => {}}) {
  const answers = {}, missing = [];
  for (const field of FIELDS) {
    if (field.when && !field.when(answers)) continue;
    if (flags[field.flag] !== undefined) {
      try { answers[field.flag] = field.parse(flags[field.flag]); } catch (error) { throw Error(`--${field.flag}：${error.message}`); }
    } else if (ask) {
      for (;;) try { answers[field.flag] = field.parse((await ask(field)).trim()); break; } catch (error) { say(error.message); }
    } else if (!field.optional) missing.push(field);
  }
  if (missing.length) throw Error('缺少这些设置：\n' + missing.map(f => `  --${f.flag}  ${f.ask}`).join('\n'));
  return answers;
}

/** Write the private config. An existing file is never replaced. */
function writeConfig(file, a, {runtimeRoot, catalog}) {
  const beside = name => { const f = a.card && path.join(path.dirname(a.card), name); return f && fs.existsSync(f) ? f : undefined; };
  const rules = {system: beside('rules.md'), reminder: beside('reminder.md')}, context = a['model-context'];
  const config = {
    runtimeRoot, profileName: 'character', card: a.card, rules, characterId: a['character-id'],
    dataDirectory: 'character', projectId: 'personal', memoryMode: 'off',
    model: {provider: 'configured-provider', id: a['model-id'], api: 'openai-completions', baseURL: a['model-url'], apiKeyEnv: 'MODEL_API_KEY',
      // Not measured yet: the key is filled in later, then `dsh-character.cjs model --test-image` settles it.
      input: catalog?.image ? ['text', 'image'] : ['text'], inputSource: {source: catalog ? 'catalog' : 'default', at: new Date().toISOString()},
      ...(context === undefined ? {} : {contextWindow: context, maxTokens: a['model-max-tokens'], observedAt: new Date().toISOString()})},
    // portable requires both identifiers even while QQ is off.
    qq: {enabled: a['qq-app-id'] !== undefined, appId: a['qq-app-id'] ?? 'not-configured', ownerId: a['qq-owner-id'] ?? 'not-configured', appSecretEnv: 'QQ_APP_SECRET'},
    interaction: {enabled: true},
    skillsDirectory: 'skills', // beside this file; the character sees what is put there
    inspector: {enabled: true, writable: false}, // the memory view of the management page
  };
  fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700});
  fs.mkdirSync(path.join(path.dirname(file), 'skills'), {recursive: true, mode: 0o700});
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n', {flag: 'wx', mode: 0o600});
}

const templateCard = {
  /** Copy the template card and its rules into `dir`, keeping files already there. */
  copy(dir) {
    fs.mkdirSync(dir, {recursive: true, mode: 0o700});
    for (const name of ['card.yaml', 'rules.md', 'reminder.md']) {
      try { fs.copyFileSync(path.join(template, name), path.join(dir, name), fs.constants.COPYFILE_EXCL); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    return path.join(dir, 'card.yaml');
  },
  unedited: file => fs.readFileSync(file).equals(fs.readFileSync(path.join(template, 'card.yaml'))),
};
module.exports = {FIELDS, collect, writeConfig, templateCard};
