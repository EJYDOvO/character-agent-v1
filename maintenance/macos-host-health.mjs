// Loaded into the owned DSH CLI via the supervisor's local profile overlay.
export const name = 'macos-supervisor-health';
export const inject = ['agents', 'webServer'];

export function hostIdle(agents) {
  return agents.every(({status, inbox}) => status === 'idle' && inbox?.hasPending !== true
    && inbox?.nextTurn?.length === 0 && inbox?.nextStep?.length === 0);
}

export function apply(ctx) {
  if (typeof process.send !== 'function' || !process.connected) {
    throw Error('macOS health plugin requires a connected supervisor');
  }
  ctx.effect(() => {
    const origin = new URL(ctx.webServer.getOrigin()).origin;
    const status = () => hostIdle(ctx.agents.list());
    const send = message => {
      if (process.connected) process.send(message, () => {});
    };
    let loginUrl;
    const report = () => {
      const entries = [];
      ctx.emit(ctx.webServer, 'webserver/entry-url', origin + '/', entries);
      const entry = entries.find(({url}) => {
        const candidate = new URL(url);
        return candidate.origin === origin && candidate.pathname === '/' && candidate.searchParams.has('token');
      });
      if (entry?.url !== loginUrl) {
        loginUrl = entry?.url;
        send({type: 'entry', url: loginUrl ?? null});
      }
      send({type: 'health', idle: status(), origin});
    };
    const onMessage = message => {
      if (message?.type !== 'stop-when-idle') return;
      // Recheck now, in the Host, instead of trusting an earlier heartbeat.
      if (!status()) return send({type: 'busy'});
      process.kill(process.pid, 'SIGTERM');
    };
    process.on('message', onMessage);
    report();
    const timer = setInterval(report, 500);
    timer.unref();
    return () => {
      clearInterval(timer);
      process.off('message', onMessage);
    };
  });
}
