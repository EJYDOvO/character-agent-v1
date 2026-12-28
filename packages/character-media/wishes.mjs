// Whether the user, in his own words, changes how the character uses voice from now on.
// A small question of its own to the model: asked to use a tool for it while it
// answers, the character said yes and changed nothing.

const NAMES = {off: '不发语音，只用文字', asked: '用户当时要求才发语音', follow: '用户发语音就回语音，打字就回文字', random: '像 follow 一样，另外偶尔主动发语音，什么时候发由助手决定', always: '以后都用语音回答'};
/** What the character can be set to. */
export const MODES = Object.keys(NAMES);

/** @param {string} mode the present one */
export const wishPrompt = mode => [
  '你只做分类，不回答用户。判断用户这条消息是不是在改变助手“以后什么时候用语音回复”的习惯，只输出一个英文单词。',
  ...Object.entries(NAMES).map(([name, meaning]) => `${name}：以后${meaning.replace(/^以后/, '')}。`),
  'none：不改变以后的习惯。例如只管这一次、询问或评价语音、说的是别人或别的事、没有提到助手的语音。拿不准也选 none。',
  `现在的习惯是 ${mode}。`,
].join('\n');
export const wishQuestion = ({text, previous}) => `${previous ? `用户上一条消息：${previous.slice(0, 200)}\n` : ''}用户这条消息：${text.slice(0, 1000)}`;

/** @returns {string | undefined} the mode that was asked for; nothing when none was, or for any other answer */
export const wishIn = answer => { const word = /^\W*([a-z]+)\W*$/.exec(answer.trim().toLowerCase())?.[1]; return MODES.includes(word) ? word : undefined; };
