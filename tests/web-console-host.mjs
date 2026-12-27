// The Owner page in a real browser against a native Host: sign-in, the four
// views, hostile text, a switch request and a lost sign-in. Synthetic QQ
// transport and LLM; the switch is requested but never carried out.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {LlmAdapter} from '@deepseek-ai/dsh-llm';
import {fixtureLoginUrl} from './fixture-owner-cookie.mjs';
import {openChrome} from './chrome.mjs';

export const inject = ['agents', 'agentIO', 'conversationManager', 'llm', 'schedule', 'webServer', 'characterConsole', 'longTasks', 'dshMemory', 'characterWork', 'sandboxPolicy', 'characterAttention'];
const EVIL = '<img src=x onerror="window.pwned=1"><b>注入</b>';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function apply(ctx, config) {
  class Fixture extends LlmAdapter {
    async *stream() {
      yield {type: 'text-delta', index: 0, text: 'reply'};
      yield {type: 'usage', usage: {inputTokens: 1234, outputTokens: 56, cacheReadTokens: 7}};
      yield {type: 'finish', reason: {kind: 'stop'}};
    }
  }
  ctx.llm.registerAdapter(['character-manager-fixture'], new Fixture());
  ctx.effect(() => { const timer = setTimeout(() => void run(), 1200); return () => clearTimeout(timer); });

  async function run() {
    const report = {ok: false, runId: config.runId, host: config.version, qqNetwork: false, realModel: false, checks: []}, forks = [];
    let chrome;
    try {
      const qq = pathToFileURL(config.qqFixture + '/dist/').href;
      const {bootstrapGateway} = await import(qq + 'gateway/bootstrap.js'), {instances} = await import(qq + 'gateway/synthetic-bot.mjs'), {ConfigSchema} = await import(qq + 'config.js');
      const {activate} = await import('../packages/character-qq-adapter/lifecycle.mjs');
      const access = await import(pathToFileURL(config.toolkit + '/plugin-sources/dsh-identity-access/index.mjs').href);
      forks.push(await ctx.plugin(access, {stateFile: config.account + '/identity-access.json', ownerFile: config.account + '/identity-owner.json', legacyOwnerPresets: ['qq-character']}));
      const settings = ConfigSchema({appId: 'mock-app', appSecret: 'synthetic-not-a-credential', provider: 'character-manager-fixture', model: 'fixture', preset: 'character', cwd: config.cwd,
        access: {c2cMode: 'allowlist', c2cAllow: ['mock-owner'], groupMode: 'disabled'}, identityAccess: {enabled: true}});
      let runtime;
      forks.push(await ctx.plugin({name: 'synthetic-qq-gateway', inject: ['agents', 'agentIO', 'conversationManager'], async apply(inner) {
        await activate(inner, settings, (g, c, options) => bootstrapGateway(g, g.agents, c, g.logger, options)); runtime = inner.get('qqGateway');
      }}, {}));
      for (let i = 0; i < 200 && !runtime; i++) { await sleep(25); runtime = ctx.get('qqGateway'); }
      assert(runtime, 'Gateway must become active');
      const origin = ctx.webServer.getOrigin(), page = origin + '/character/';
      assert.equal((await fetch(page)).status, 401, 'no page without signing in');

      // One turn, one hostile memory and one hostile task title of the Owner.
      await instances.at(-1).push({kind: 'c2c', senderId: 'mock-owner', senderIsBot: false, messageId: 'm-1', content: '你好', attachments: []});
      const record = runtime.manager.getSessionRecord('c2c', 'mock-owner'); await record.agent.whenIdle();
      const trusted = ctx.get('characterIdentity').forSession(record.sessionId), quote = '记住 ' + EVIL;
      ctx.dshMemory.remember(trusted, {kind: 'semantic', statement: EVIL}, {sessionId: record.sessionId, eventSeq: 1, messageId: 'web-console-memory', origin: 'direct_user', quote});
      await ctx.longTasks.create(record.agent, {title: EVIL, prompt: 'PROMPT_MARK', after_seconds: 3600});

      chrome = await openChrome(config.cwd);
      const step = async (view, file, options) => { const shot = await chrome.shot(`${config.cwd}/${file}.png`, options); assert(!shot.overflow, view + ' scrolls sideways at ' + (options?.width ?? 1100)); };
      const clean = async where => {
        assert.equal(await chrome.run("window.pwned===undefined&&document.querySelectorAll('img,b,iframe').length===0"), true, 'hostile text stayed text: ' + where);
        assert.deepEqual(chrome.problems, [], 'browser errors: ' + where);
      };
      await chrome.go(fixtureLoginUrl(ctx));
      for (let i = 0; i < 200 && (await chrome.send('Network.getCookies', {urls: [origin]})).cookies.length === 0; i++) await sleep(50);
      chrome.problems.length = 0; // the native shell is not under test here
      await chrome.go(page);
      let text = await chrome.until('最近 7 天用量'); await chrome.until('a · 聊天');
      for (const want of ['已连接', '共 1 个', '1,297 token', '1,234']) assert(text.includes(want) || (await chrome.text()).includes(want), want);
      await clean('overview'); await step('overview', 'overview'); await step('overview', 'overview-dark', {dark: true}); await step('overview', 'overview-phone', {width: 390, height: 844});
      report.checks.push('Overview after a native sign-in: connection, character, task count and the reported usage of one turn');

      await chrome.click('任务'); text = await chrome.until('下次：'); assert(text.includes(EVIL)); assert(!text.includes('PROMPT_MARK')); await clean('tasks'); await step('tasks', 'tasks');
      // What the character would ask about: shown as text, cancelled from the page.
      const attention = ctx.get('characterAttention'), soon = new Date(Date.now() + 3600000).toISOString();
      attention.act(record.agent, {action: 'add', topic: EVIL, note: EVIL, due_at: soon});
      await chrome.click('任务'); text = await chrome.until('不用关心'); assert(text.includes('不一定会发')); await clean('attention'); await step('attention', 'attention'); await step('attention', 'attention-phone', {width: 390, height: 844});
      await chrome.click('不用关心'); await chrome.until('确定不用'); assert.equal(attention.list()[0].status, 'pending'); await chrome.click('确定不用'); await chrome.until('已取消'); assert.equal(attention.list()[0].status, 'cancelled'); await clean('attention cancelled');
      // The settings form with a real browser's controls.
      const visible = "getComputedStyle(document.querySelector('[aria-label=每天最多几次]').closest('.row')).display!=='none'", pick = value => chrome.run(`(()=>{const s=document.querySelector('[aria-label=主动联系]');s.value='${value}';s.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
      assert.equal(await chrome.run(visible), false, 'the numbers show with custom only'); await pick('custom'); assert.equal(await chrome.run(visible), true); await step('contact settings', 'contact-phone', {width: 390, height: 844});
      await chrome.click('保存'); await chrome.until('已保存'); assert.equal(attention.dispatch({operation: 'list'}).settings.mode, 'custom'); await pick('silent'); await chrome.click('保存');
      for (let i = 0; i < 100 && attention.dispatch({operation: 'list'}).settings.mode !== 'silent'; i++) await sleep(20); assert.equal(attention.dispatch({operation: 'list'}).settings.mode, 'silent'); await clean('contact settings');
      report.checks.push('Attention intent: shown as text, cancelled after a second click; how often the character may write is changed from the page');
      // A folder grant of the Owner Session is shown and withdrawn from the page.
      const work = ctx.get('characterWork'); work.grants.add({purpose: EVIL, folders: [config.outside.granted], hours: 1}); work.sync(record.agent);
      const open = () => ctx.sandboxPolicy.resolve({session: record.agent.session}).additionalWritableRoots ?? []; assert.deepEqual(open(), [config.outside.granted]);
      await chrome.click('任务'); text = await chrome.until('到期'); assert(text.includes(config.outside.granted) && text.includes(EVIL)); await clean('grants'); await step('grants', 'grants-phone', {width: 390, height: 844});
      await chrome.click('收回'); await chrome.until('确定收回'); assert.equal(open().length, 1); await step('grants', 'grants-confirm'); await chrome.click('确定收回'); await chrome.until('会先请你批准'); assert.deepEqual(open(), []); await clean('withdrawn');
      report.checks.push('Folder grant: shown with its real path, withdrawn after a second click, gone from the native sandbox policy at once');
      await chrome.click('记忆'); text = await chrome.until('共 1 条'); assert(text.includes(EVIL));
      await chrome.click('查看来源'); await chrome.until(quote); await clean('memory'); await step('memory', 'memory'); await step('memory', 'memory-phone', {width: 390, height: 844});
      report.checks.push('Tasks and memory with sources; hostile titles and memories stay plain text, no instruction text');

      const maintenance = config.data + '/maintenance', request = maintenance + '/character-switch.json';
      await chrome.click('角色'); await chrome.until('切换到 Bryn'); await clean('characters'); await step('characters', 'characters');
      await chrome.click('切换到 Bryn'); await chrome.until('确定切换'); await step('confirm', 'confirm');
      await chrome.click('确定切换'); await chrome.until(/watchdog/); assert(!fs.existsSync(request), 'no switch without a running watchdog');
      chrome.problems.length = 0; // the refused request is logged by the browser
      fs.writeFileSync(maintenance + '/watchdog-state.json', JSON.stringify({checkedAt: new Date().toISOString()}));
      await chrome.click('确定切换'); await chrome.until('正在切换到'); assert.equal(JSON.parse(fs.readFileSync(request, 'utf8')).to ?? JSON.parse(fs.readFileSync(request, 'utf8')).target, 'b');
      await clean('switch');
      report.checks.push('Characters: a switch is confirmed, refused with the reason while the watchdog is not running, then requested once for the chosen character');

      await chrome.send('Network.clearBrowserCookies'); await chrome.click('概览'); await chrome.until('登录已失效');
      report.checks.push('A lost sign-in is explained and shows no data');
      report.ok = true;
    } catch (error) { report.error = error.stack; } finally {
      await chrome?.close();
      for (const fork of forks.reverse()) await fork.dispose?.();
      fs.writeFileSync(config.result, JSON.stringify(report, null, 2));
    }
  }
}
