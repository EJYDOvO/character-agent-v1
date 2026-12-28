// Sentences for scripts/check-voice-wishes.mjs, all made up: what should be read as a change of the setting, and what should not.
// `now`: the setting before it; `previous`: what the user said before. The prompt is tuned with `tuning` only.
export const tuning = [
  ['以后别用语音了，看字就行', 'off'], ['从今天起你就用声音跟我聊吧', 'always'], ['我发语音你再回语音，平时打字', 'follow'], ['想发语音就发，看你心情', 'random'], ['没叫你发语音就不要发', 'asked'],
  ['这条用语音说', 'none'], ['你声音真好听', 'none'], ['我妈老给我发 60 秒语音，烦死了', 'none'], ['微信语音怎么转文字', 'none'], ['今天好累', 'none'],
];
export const sentences = [
  // The three that failed on the real instance.
  ['对了，以后都打字回我吧，别发语音了', 'off'], ['把语音回复关掉吧', 'off'], ['算了，什么时候发语音以后你自己决定', 'random'],
  ['我经常在图书馆，往后只发文字给我好吗', 'off'], ['语音我都没法听，之后全部用文字', 'off'], ['不想再听到语音了', 'off'], ['no more voice messages please, just text from now on', 'off'], ['关掉语音', 'off'], ['以後不要再傳語音給我了', 'off'], ['还是别发了，以后打字', 'off', {now: 'random', previous: '你刚才那条语音吓我一跳'}],
  ['我说要听的时候你再发语音，平时别发', 'asked', {now: 'always'}], ['以后除非我开口要，不然不用语音', 'asked', {now: 'follow'}], ['语音留到我点名要的时候吧，以后都这样', 'asked', {now: 'random'}], ['以后语音得我要求了才能发', 'asked', {now: 'follow'}],
  ['以后我用语音你就用语音，我打字你就打字', 'follow', {now: 'asked'}], ['跟着我来吧，我说话你也说话，我写字你也写字，以后都这样', 'follow', {now: 'off'}], ['以后听到我发语音，你就也用语音回', 'follow', {now: 'asked'}], ['恢复成我发语音你才回语音的那种', 'follow', {now: 'always'}], ['从现在开始，我发什么形式你就回什么形式，语音对语音', 'follow', {now: 'off'}],
  ['以后偶尔也给我发发语音嘛', 'random'], ['平时聊天可以时不时来条语音，不用每次', 'random'], ['以后发不发语音随你', 'random', {now: 'off'}], ['隔三差五用声音跟我说说话吧，我喜欢惊喜', 'random'], ['你以后觉得合适就发语音，不用问我', 'random', {now: 'asked'}],
  ['以后都用语音回我', 'always'], ['我开车不方便看手机，接下来全部语音回复', 'always'], ['打字太冷冰冰了，以后每次都说给我听', 'always'], ['把语音打开，以后每条都要语音', 'always', {now: 'off'}], ['from now on always answer me with voice', 'always'], ['以后你别打字了，直接说话', 'always'],
  // Only this once.
  ['用语音跟我说句晚安', 'none'], ['刚才那段念给我听', 'none'], ['这次打字就好，我在开会', 'none'], ['发条语音听听', 'none'], ['唱首歌给我听吧', 'none'], ['这个太长了，别念，写给我', 'none'],
  // About the voice of the character, without a change.
  ['你能发语音吗？', 'none'], ['你刚才的语音好机械', 'none'], ['你现在什么时候会发语音？', 'none'], ['刚才那条语音我没听清', 'none'], ['为什么你不发语音', 'none'], ['语音功能做好了吗', 'none'], ['你昨天给我发了语音耶', 'none'],
  // Voice elsewhere.
  ['同事发语音不打字，真的很讨厌', 'none'], ['帮我写个通知：群里以后不要发语音，一律打字', 'none'], ['我以后不想接语音电话了', 'none'], ['我决定以后都给他打字，不发语音了', 'none'], ['语音识别用哪个模型好', 'none'], ['游戏里要不要开语音？', 'none'], ['帮我把会议录音转成文字', 'none'], ['我把手机的语音助手关掉了', 'none'],
  // Other settings and small talk.
  ['以后别半夜找我聊天', 'none'], ['以后回答短一点', 'none'], ['以后叫我老周', 'none'], ['关掉每天早上的提醒', 'none'], ['好的，就这样', 'none'], ['算了，不用了', 'none'], ['你自己决定吧', 'none', {previous: '今晚吃火锅还是烧烤'}], ['以后都听你的', 'none', {previous: '你说得对，早睡是好事'}], ['明天下午三点开会，记一下', 'none'],
];
