// The Owner's /switch command in QQ. Who may use it is checked before it gets
// here (Identity). Running work is shown first; the answer names it by the
// revision that was shown, so work that started since is never stopped unseen.
const USAGE = '用法：/switch 角色 id';
const KIND = {background: '后台任务', executor: '执行者'};
const HOW = {wait: 'wait', 等待: 'wait', cancel: 'cancel', 停止: 'cancel'};

/** @param {{characters: () => {id: string, name: string, current: boolean, archived: boolean, error?: string}[], switcher: Switcher}} parts */
export function switchCommand({characters, switcher}) {
  let shown;
  const present = (target, seen, note = '') => {
    shown = {id: target.id, revision: seen.revision};
    return `${note}还有 ${seen.tasks.length} 项任务在运行：\n${seen.tasks.map(t => `- ${t.title}（${KIND[t.kind]}）`).join('\n')}\n\n`
      + `等它们完成再切换：/switch ${target.id} wait\n停止它们并切换：/switch ${target.id} cancel`;
  };
  return async ({args = []}) => {
    const known = characters().filter(c => !c.archived), named = id => known.find(c => c.id === id)?.name ?? id;
    const [id, how, ...rest] = args;
    if (id === undefined) {
      const waiting = switcher.waiting();
      return [`当前角色：${known.find(c => c.current)?.name ?? '未知'}`, ...known.filter(c => !c.current && !c.error).map(c => `可切换：${c.id}（${c.name}）`),
        ...(waiting ? [`等任务完成后会切换到 ${named(waiting.target)}。不想等了：/switch off`, ...(waiting.problem ? [`暂时没能切换：${waiting.problem}`] : [])] : []), USAGE].join('\n');
    }
    if (rest.length || how !== undefined && !Object.hasOwn(HOW, how)) return USAGE;
    const target = known.find(c => c.id === id);
    if (!target) {
      if (id === 'off' && how === undefined) return (await switcher.cancelWait()).ok ? '好，不切换了。任务继续运行。' : '没有等待中的切换。';
      return `没有这个角色：${id}\n发 /switch 查看可以切换的角色。`;
    }
    const seen = await switcher.preflight();
    if (seen.tasks.length && (how === undefined || shown?.id !== id)) return present(target, seen);
    if (seen.tasks.length && shown.revision !== seen.revision) return present(target, seen, '任务有变化，请重新选择。\n');
    let done;
    try { done = await switcher.switch({id, revision: seen.revision, ...(how ? {policy: HOW[how]} : {})}); } catch (error) { return `没有切换：${error.message}`; }
    shown = undefined;
    if (done.status === 'waiting') return `好，任务完成后切换到 ${target.name}，最多等 24 小时。不想等了：/switch off`;
    return `正在切换到 ${target.name}，QQ 会断开约 30 秒。${seen.reminders.length ? `当前角色的 ${seen.reminders.length} 条提醒如果在切走期间到点，切回来时会补发一次。` : ''}`;
  };
}
