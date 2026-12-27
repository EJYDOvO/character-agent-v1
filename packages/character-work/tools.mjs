// Preset plugin of the Owner character: the grant and task tools, and the check that
// brings the Session's native write list up to date before anything can use it.
import {defineTool} from '@deepseek-ai/dsh-tools';

export const name = 'character-work-tools';
export const inject = ['tools', 'systemPrompt'];

export function apply(ctx) {
  // The Host service may be switched off: the character then simply has no such tools.
  ctx.inject(['characterWork'], inner => {
    const work = inner.get('characterWork');
    // Titles are the character's own words: no interpolation.
    inner.effect(() => inner.systemPrompt.context({name: 'character:results', order: 83, interpolate: false, text: ({agent} = {}) => work.context(agent)}));
    inner.on('agent/pre-step', ({agent}, next) => { work.sync(agent); return next(); });
    inner.on('tools/execute', (exec, next) => {
      if (!exec.agent) return next();
      work.sync(exec.agent);
      const denied = work.escalationDenied(exec.agent, exec);
      return denied ? {content: [{type: 'text', text: 'Error: ' + denied}], isError: true, error: {message: denied}} : next();
    });
    const register = (name, description, parameters, run) => inner.tools.register(defineTool({
      name, description, parameters, output: {schema: {type: 'string'}, render: (_args, value) => [{type: 'text', text: value}]},
      async execute(args, execution) { return JSON.stringify(await run(args, execution)); },
    }));
    register('work_grant', '请 Owner 批准写入工作目录以外的文件夹。要在别处新建、修改或移动文件时先用它，哪怕只有一个文件，一次说清要用的文件夹；只读不需要。会弹出原生审批，批准后在期限内对这些文件夹及其内容有效，重启后仍有效。产物没有指定位置时，放在当前工作目录下以任务命名的文件夹里，不需要授权。被拒绝就停下说明，不要换路径绕过。',
      {
        purpose: {type: 'string', required: true, description: '用途，一句话，Owner 会看到'},
        folders: {type: 'array', required: true, items: {type: 'string'}, description: '已存在的文件夹的绝对路径，1–5 个，范围越小越好'},
        hours: {type: 'integer', description: '有效小时数，1–720，默认 24'},
      },
      (args, exec) => work.request(exec.agent, args, {callId: exec.callId, signal: exec.signal}));
    register('work_release', '收回已批准的可写文件夹。任务做完或 Owner 要求时使用；不填 folder 表示全部收回。已经在运行的命令不受影响。',
      {folder: {type: 'string', description: '已批准的文件夹的绝对路径'}},
      (args, exec) => work.release(exec.agent, args));
    register('work_delegate', '把一件只涉及指定文件的事交给执行者，它在后台做，你可以继续聊天。执行者只能读 inputs、只能写一个产出文件夹；没有终端、网络、记忆和 QQ，看不到这段对话。默认自己做；只有要花好几分钟、需要独立完成，或想把可接触的文件限制在几个以内时才委派。需要运行命令的编码不适合。产出文件夹要在工作目录里，或先用 work_grant 批准；不填就在工作目录里新建。结束时会自动收到通知，不要轮询。',
      {
        title: {type: 'string', required: true, description: '几个字的名称，也用作默认文件夹名'},
        goal: {type: 'string', required: true, description: '要做什么，以及执行者需要知道的全部背景'},
        acceptance: {type: 'string', required: true, description: '怎样算完成，可以逐条检查'},
        inputs: {type: 'array', items: {type: 'string'}, description: '要读的文件或文件夹，最多 20 个，范围越小越好'},
        output: {type: 'string', description: '产出文件夹'},
      },
      (args, exec) => work.delegate(exec.agent, args, {signal: exec.signal}));
    register('work_task', '查看或停止交给执行者的任务。收到结束通知后用 result 取产物清单和报告，对照验收条件打开文件核对，用 work_review 记下结论，再答复用户。',
      {action: {type: 'string', required: true, enum: ['list', 'result', 'cancel']}, id: {type: 'string', description: 'result 和 cancel 必填'}},
      (args, exec) => work.task(exec.agent, args));
    register('work_review', '记下一次任务有没有达到要求。run 是 work_task 的任务 id，或 long_task_result 返回的 runId。by 写清是谁的结论：\n'
      + 'owner：用户刚刚对结果表了态，用什么说法都行，由你理解他的意思。以他最后的意思为准（“不通过，哦看错了，通过”是通过）；一句话说了几个任务，就每个任务各记一次，每次 evidence 只照抄他说到这个任务的那几个字，再按这几个字定 outcome（“会议可以，发票不行”：会议抄“会议可以”记 passed，发票抄“发票不行”记 failed）。只是提问、假设、客气、转述别人，或你拿不准指哪个任务、算不算通过时，不要记，先自然地问一句。记完照返回的 tell 告诉用户记了什么。用户说记错了就按新的意思再记；他说没有验收过，用 unverified 撤回。\n'
      + 'character：你自己核对的结论。evidence 必须是产物或工具结果里的原文（至少 4 个字），执行者的报告只能用来证明没通过；用户给过或撤回过结论的，你不能再自己下结论。不要把自己的判断记成用户的。\n'
      + '没有核对过就说还没有核对，不要说任务成功了。下次还用得上的做法或教训才写 lesson，并写明适用范围 scope；临时报错、一次性的批准不要写。',
      {
        run: {type: 'string', required: true}, outcome: {type: 'string', required: true, enum: ['passed', 'failed', 'unverified'], description: 'unverified 只用于按用户的话撤回结论'},
        by: {type: 'string', required: true, enum: ['owner', 'character']}, evidence: {type: 'string', required: true, description: 'owner：他原话里说到这个任务的几个字，照抄；character：产物或工具结果里的原文'},
        lesson: {type: 'string', description: '不超过 300 字'}, scope: {type: 'string', description: '有 lesson 时必填，不超过 60 字'},
      },
      (args, exec) => work.review(exec.agent, args));
  });
}
