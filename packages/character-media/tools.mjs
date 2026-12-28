// Preset plugin of the Owner character: the tools of this package.
import {defineTool} from '@deepseek-ai/dsh-tools';
import {versionOf} from './materials.mjs';

export const name = 'character-media-tools';
export const inject = ['tools', 'systemPrompt'];

export function apply(ctx) {
  // The Host service may be switched off: the character then simply has no such tools.
  ctx.inject(['characterMedia'], inner => {
    const media = inner.get('characterMedia');
    inner.effect(() => inner.systemPrompt.context({name: 'character:voice', order: 83, interpolate: false, text: () => media.speaking.context()}));
    inner.tools.register(defineTool({
      name: 'voice_reply',
      description: '用你的声音给用户发一条语音，代替文字回复。只在用户要求语音时用，除非用户让你自己决定。text 写成口语，最多 200 字，不写链接、代码、表格和动作描写。发出后不要用文字重复同样的话；没有成功时程序会自动改发文字。',
      parameters: {
        text: {type: 'string', required: true, description: '要说的话'},
      },
      output: {schema: {type: 'string'}, render: (_args, value) => [{type: 'text', text: value}]},
      async execute({text}, exec) {
        if (!exec.agent) throw Error('Owning session required');
        return media.speaking.say(exec.agent, text, {signal: exec.signal});
      },
    }));
    // A tool of its own: as an option of voice_reply the model took it for a wish to remember, or only said yes.
    inner.tools.register(defineTool({
      name: 'voice_setting',
      description: '设置以后要不要用语音回复。用户对以后发不发语音提出要求时，先调用它再回答。这是程序的开关：不调用就没有改变，记进长期记忆也不起作用。',
      parameters: {mode: {type: 'string', required: true, enum: ['off', 'asked', 'free'], description: 'off 不发语音，只用文字；asked 用户要求时才发；free 由你决定什么时候发'}},
      output: {schema: {type: 'string'}, render: (_args, value) => [{type: 'text', text: value}]},
      async execute({mode}, exec) { if (!exec.agent) throw Error('Owning session required'); return media.speaking.setMode(mode); },
    }));
    if (media.screen) inner.tools.register(defineTool({
      name: 'take_screenshot',
      description: '截一张这台 Mac 主屏幕的图，存到工作目录的 pictures 文件夹。每次都会先请用户批准。只在用户要你看屏幕，或者不看就做不了当前的事时用；不能点击和输入。',
      parameters: {purpose: {type: 'string', required: true, description: '为什么要看，一句话，用户批准时会看到'}},
      output: {schema: {type: 'string'}, render: (_args, value) => [{type: 'text', text: value}]},
      async execute(args, exec) {
        if (!exec.agent) throw Error('Owning session required');
        return media.screen.take(exec.agent, args, {workspace: media.workspaceOf(exec.agent.session), callId: exec.callId, signal: exec.signal});
      },
    }));
    inner.tools.register(defineTool({
      name: 'write_report',
      description: '根据读过的材料写一份有出处的报告（PDF 和 Word）。先用 read_material、web_fetch 或 read 读完材料，再调用。每条结论都要附材料里的原文，程序会到工具返回的内容里核对，并自动加上页码或时间，对不上就不写。读失败的材料也要列进 materials，报告会写明缺了什么。不需要出处的文档用 office 技能。',
      parameters: {
        title: {type: 'string', required: true, description: '标题，也用作文件名'},
        materials: {type: 'array', required: true, items: {type: 'string'}, description: '用户给的全部材料，写法和读它时一样（路径或网址），最多 20 份'},
        points: {type: 'array', required: true, description: '结论，重要的在前，最多 60 条', items: {type: 'object', additionalProperties: false, properties: {
          section: {type: 'string', description: '小标题；和上一条相同就不重复'},
          text: {type: 'string', required: true, description: '一条结论。推断要写明是推断'},
          sources: {type: 'array', required: true, description: '出处，1–5 个', items: {type: 'object', additionalProperties: false, properties: {
            material: {type: 'integer', required: true, description: 'materials 里的第几份，从 1 开始'},
            quote: {type: 'string', required: true, description: '照抄的原文，连同标点和正负号，6–200 字'},
          }}},
        }}},
      },
      output: {schema: {type: 'string'}, render: (_args, value) => [{type: 'text', text: value}]},
      async execute(args, exec) {
        if (!exec.agent) throw Error('Owning session required');
        return media.reports.write(exec.agent.session, args, {workspace: media.workspaceOf(exec.agent.session), signal: exec.signal});
      },
    }));
    inner.tools.register(defineTool({
      name: 'read_material',
      description: '读 PDF、录音、视频文件，或视频网站的链接：取出 PDF 每页的文字、视频的字幕，没有字幕就在本机把声音转成文字，还可以截取画面。结果写明读了哪一段、文字从哪来、哪些没读到；引用它时带上页码或时间，没读到的部分要告诉用户，不要猜。长材料分几次读。',
      parameters: {
        source: {type: 'string', required: true, description: '文件路径，或视频页面的网址'},
        from: {type: 'string', description: '从哪里开始：PDF 写页码，录音和视频写时间，如 "12:30"。默认从头'},
        to: {type: 'string', description: '到哪里为止，写法同 from'},
        pictures: {type: 'array', items: {type: 'string'}, description: '要看画面的时间点，最多 6 个，只在文字说不清时用；图片存到工作目录的 pictures 文件夹'},
      },
      // The version stays in the log and is not shown to the model: write_report needs it.
      output: {schema: {type: 'object', additionalProperties: false, properties: {text: {type: 'string', required: true}, version: {type: 'string'}}}, render: (_args, value) => [{type: 'text', text: value.text}], presentationMeta: (_args, {version}) => version ? {version} : {}},
      async execute(args, exec) {
        if (!exec.agent) throw Error('Owning session required');
        // Before reading: a change in the meantime must show.
        const workspace = media.workspaceOf(exec.agent.session), version = (await versionOf(String(args.source ?? '').trim(), workspace))?.version;
        return {text: await media.materials.read(args, {workspace, signal: exec.signal}), ...(version ? {version} : {})};
      },
    }));
  });
}
