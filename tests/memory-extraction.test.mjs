import test from 'node:test';
import assert from 'node:assert/strict';
import {modelJson, parseExtraction} from '../packages/character-memory-core/extraction.mjs';

const memory = {kind: 'semantic', statement: '用户住在杭州', message: 1, quote: '我住杭州'}, answer = JSON.stringify({memories: [memory], merges: []}, null, 1);

test('a remark of the model around its answer does not cost the whole batch', () => {
  for (const text of [answer, '```json\n' + answer + '\n```', '```' + answer + '```', '```json\n' + answer + '\n```\n\n*(注：消息 2 推翻了消息 1，{建议}覆盖。)*', '整理如下：\n```json\n' + answer + '\n```\n']) assert.deepEqual(parseExtraction(text).memories, [memory], text);
  const code = {memories: [{...memory, statement: '用 ```ls``` 看文件'}]}; assert.deepEqual(modelJson('```json\n' + JSON.stringify(code) + '\n```\n说明'), code, 'a fence inside a sentence is no end');
});
test('an answer that is not one JSON value is still refused', () => {
  for (const text of ['', '没有需要保存的', '{"memories":[]', '```json\n{"memories":[\n```', '{"memories":[]} {"memories":[]}']) assert.throws(() => parseExtraction(text), SyntaxError, text);
  assert.throws(() => parseExtraction('```json\n{"memories":{}}\n```\n说明'), /Invalid extraction/);
});
