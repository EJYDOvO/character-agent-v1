// Preset plugin of the Owner character: the tools of this package.
import {defineTool} from '@deepseek-ai/dsh-tools';

export const name = 'character-media-tools';
export const inject = ['tools', 'systemPrompt'];

export function apply(ctx) {
  // The Host service may be switched off: the character then simply has no such tools.
  ctx.inject(['characterMedia'], inner => {
    const media = inner.get('characterMedia');
    inner.effect(() => inner.systemPrompt.context({name: 'character:voice', order: 83, interpolate: false, text: () => media.speaking.context()}));
    inner.tools.register(defineTool({
      name: 'voice_reply',
      description: '用你的声音给用户发一条语音，代替文字回复。只在用户要求语音时用，除非用户让你自己决定。text 写成口语，最多 200 字，不写链接、代码、表格和动作描写。发出后不要用文字重复同样的话；没有成功时程序会自动改发文字。用户要改语音习惯时只填 mode。',
      parameters: {
        text: {type: 'string', description: '要说的话'},
        mode: {type: 'string', enum: ['off', 'asked', 'free'], description: '按用户的要求设：off 不发语音，asked 用户要求时才发（默认），free 由你决定'},
      },
      output: {schema: {type: 'string'}, render: (_args, value) => [{type: 'text', text: value}]},
      async execute({text, mode}, exec) {
        if (!exec.agent) throw Error('Owning session required');
        if ((text === undefined) === (mode === undefined)) throw Error('text 和 mode 填一个');
        return mode === undefined ? media.speaking.say(exec.agent, text, {signal: exec.signal}) : media.speaking.setMode(mode);
      },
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
      name: 'read_material',
      description: '读 PDF、录音、视频文件，或视频网站的链接：取出 PDF 每页的文字、视频的字幕，没有字幕就在本机把声音转成文字，还可以截取画面。结果写明读了哪一段、文字从哪来、哪些没读到；引用它时带上页码或时间，没读到的部分要告诉用户，不要猜。长材料分几次读。',
      parameters: {
        source: {type: 'string', required: true, description: '文件路径，或视频页面的网址'},
        from: {type: 'string', description: '从哪里开始：PDF 写页码，录音和视频写时间，如 "12:30"。默认从头'},
        to: {type: 'string', description: '到哪里为止，写法同 from'},
        pictures: {type: 'array', items: {type: 'string'}, description: '要看画面的时间点，最多 6 个，只在文字说不清时用；图片存到工作目录的 pictures 文件夹'},
      },
      output: {schema: {type: 'string'}, render: (_args, value) => [{type: 'text', text: value}]},
      async execute(args, exec) {
        if (!exec.agent) throw Error('Owning session required');
        return media.materials.read(args, {workspace: media.workspaceOf(exec.agent.session), signal: exec.signal});
      },
    }));
  });
}
