// Preset plugin of the Owner character: one tool to note what is worth asking
// about later, and what the character has said on its own since.
import {defineTool} from '@deepseek-ai/dsh-tools';

export const name = 'character-attention-tools';
export const inject = ['tools', 'systemPrompt'];

export function apply(ctx) {
  // The Host service may be switched off: the character then simply has no such tool.
  ctx.inject(['characterAttention'], inner => {
    const attention = inner.get('characterAttention');
    // The text is the character's own earlier message: no interpolation.
    inner.effect(() => inner.systemPrompt.context({name: 'character:contacts', order: 82, interpolate: false, text: ({agent} = {}) => attention.context(agent)}));
    inner.tools.register(defineTool({
      name: 'character_attention',
      description: '记下以后值得主动关心用户的事，例如用户说“明天下午面试”，就记在面试结束后问一句（不是开始时）。到时会按频率和休息时段决定，由你当时再判断要不要发消息，所以不要向用户承诺一定会问。用户要求准时提醒时用定时提醒，不用这个。事情取消或已经聊过就 cancel；用户说不想被问起、以后别再问时，cancel 并设 never_again；已经发出去的话题也可以，填 topic 就行。用户说以后少找他、多找他或别主动找他时，用 mode；说不要自己找话题时，用 mode 并设 topics 为 off。',
      parameters: {
        action: {type: 'string', required: true, enum: ['add', 'list', 'change', 'cancel', 'mode']},
        topic: {type: 'string', description: '话题，几个字，如“面试”。add 必填；cancel 设了 never_again 时可以代替 id'},
        note: {type: 'string', description: '到时开口需要的背景，一两句，如“第二轮，在下午三点，他有点紧张”。到时你只看得到这里写的和最近的聊天。最多 200 字'},
        due_at: {type: 'string', description: '最早什么时候关心，要在事情结束以后：开始时间加上大约需要的时长，不清楚时长就多留一些。带时区的时间，如 2030-01-02T18:00:00+08:00。add 必填，90 天以内'},
        expires_at: {type: 'string', description: '过了这个时间就不必再问，默认 due_at 后 24 小时，最多 7 天'},
        id: {type: 'string', description: 'change 和 cancel 必填；never_again 可以只填 topic'},
        revision: {type: 'integer', description: 'change 和 cancel 必填，来自 list 或上次结果'},
        never_again: {type: 'boolean', description: '只用于 cancel：以后不再问这个话题，也不再记录；等着的同类条目一起取消'},
        mode: {type: 'string', enum: ['silent', 'low', 'natural', 'active'], description: '只用于 mode，按用户的要求设：silent 不主动联系，low 每天最多 1 次，natural 2 次，active 4 次。提醒和任务通知不受影响'},
        until: {type: 'string', description: '只用于 mode，设 silent 或 low 时必填。用户说了期限（如“这两天别找我”“今晚别吵我”）就填结束时间，到时自动恢复原来的频率；没说期限填 none。带时区的时间，90 天以内'},
        topics: {type: 'string', enum: ['off', 'think'], description: '只用于 mode：off 只问记下的事；think 空闲时也可以自己想一个话题'},
      },
      output: {schema: {type: 'string'}, render: (_args, value) => [{type: 'text', text: value}]},
      async execute(args, execution) {
        if (!execution.agent) throw Error('Owning session required');
        return JSON.stringify(attention.act(execution.agent, args));
      },
    }));
  });
}
