// Preset plugin of the Owner character: the tools of this package.
import {defineTool} from '@deepseek-ai/dsh-tools';

export const name = 'character-media-tools';
export const inject = ['tools'];

export function apply(ctx) {
  // The Host service may be switched off: the character then simply has no such tools.
  ctx.inject(['characterMedia'], inner => {
    const media = inner.get('characterMedia');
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
