// Preset plugin of the Owner character: one tool to note what is worth asking about later.
import {defineTool} from '@deepseek-ai/dsh-tools';

export const name = 'character-attention-tools';
export const inject = ['tools'];

export function apply(ctx) {
  // The Host service may be switched off: the character then simply has no such tool.
  ctx.inject(['characterAttention'], inner => {
    const attention = inner.get('characterAttention');
    inner.tools.register(defineTool({
      name: 'character_attention',
      description: '记下以后值得主动关心用户的事，例如用户说“明天下午面试”，就记在面试结束后问一句。目前只记录，到点不会发消息，不要向用户承诺会主动联系。用户要求准时提醒时用定时提醒，不用这个。事情取消或已经聊过就 cancel；用户说不想被问起时，cancel 并设 never_again。',
      parameters: {
        action: {type: 'string', required: true, enum: ['add', 'list', 'change', 'cancel']},
        topic: {type: 'string', description: '话题，几个字，如“面试”。add 必填'},
        due_at: {type: 'string', description: '最早什么时候关心，带时区的时间，如 2030-01-02T18:00:00+08:00。add 必填，90 天以内'},
        expires_at: {type: 'string', description: '过了这个时间就不必再问，默认 due_at 后 24 小时，最多 7 天'},
        id: {type: 'string', description: 'change 和 cancel 必填'},
        revision: {type: 'integer', description: 'change 和 cancel 必填，来自 list 或上次结果'},
        never_again: {type: 'boolean', description: '只用于 cancel：以后也不再记录这个话题'},
      },
      output: {schema: {type: 'string'}, render: (_args, value) => [{type: 'text', text: value}]},
      async execute(args, execution) {
        if (!execution.agent) throw Error('Owning session required');
        return JSON.stringify(attention.act(execution.agent, args));
      },
    }));
  });
}
