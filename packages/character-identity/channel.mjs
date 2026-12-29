// Host-only wiring of one more chat platform for the Owner. The account must
// already be in the Owner file; a message can neither declare nor bind one.
// Reuses Conversation Manager (Sessions), Agent I/O (duplicates, order,
// delivery) and Character Identity (Owner, evidence, Outbox).
// The platform plugin verifies its own transport and calls receive().
const SCOPE = 'direct';

/**
 * @param {object} ctx Host context
 * @param {{platform: string, adapter: string, accountId: string, session: object,
 *   split: (text: string) => string[], send: (target: object, text: string, info: object) => Promise<{receipt?: string}>,
 *   classify?: Function, accepts?: Function, sendAttachment?: Function, content?: (input: object) => string}} spec
 *   session: Conversation Manager options (cwd, provider, model, sessionIdleTimeout), as for QQ
 */
export function openOwnerChannel(ctx, {platform, adapter, accountId, session = {}, split, send, classify, accepts, sendAttachment, content}) {
  const identity = ctx.get('characterIdentity'), io = ctx.get('agentIO'), conversations = ctx.get('conversationManager');
  if (!identity || !io || !conversations) throw Error('Owner channel requires characterIdentity, agentIO and conversationManager');
  const name = Object.freeze({platform, adapter, accountId}), account = identity.ownerAccount(name);
  const peer = account.conversation.id, presets = identity.allowedPresets().owner, preset = presets[0];
  const namespace = ['character', platform, adapter, accountId].map(encodeURIComponent).join(':');

  const undo = [];
  let closing;
  const close = () => closing ??= (async () => {
    const errors = [];
    for (const step of undo.reverse()) try { await step(); } catch (error) { errors.push(error); }
    if (errors.length) throw new AggregateError(errors, 'Owner channel cleanup failed');
  })();

  try {
    const manager = conversations.openAdapter(namespace, {...session, preset, context: ctx, sessionLifecycle: {enabled: false}, adapter: {
      key: (scope, id) => `${namespace}:${scope}:${id}`,
      lifecycleScope: () => false, acceptActivity: () => false, isUserInput: () => false, inputId: () => undefined,
    }});
    undo.push(() => manager.disposeAll());
    const compose = manager.composePreset;
    manager.composePreset = async function (id) {
      if (!presets.includes(id)) throw Error('Only the Owner Preset is allowed');
      const result = await compose.call(this, id);
      if (result.agentPreset !== id || !result.setup) throw Error('Character preset unavailable; fallback prohibited');
      return result;
    };

    const conversation = io.openConversation({...name, manager, scopes: {direct: SCOPE},
      admits: (scope, id) => scope === SCOPE && id === peer && identity.isActiveAccount(name),
      onInput: (record, _message, _policy, input) => {
        if (typeof manager.admitInput !== 'function') throw Error('Owner identity is not attached');
        manager.admitInput(record, input);
      }});
    undo.push(() => conversation.close());

    const to = route => ({conversation: {type: 'direct', id: peer}, replyTo: route.record?.replyTarget?.messageId});
    conversation.registerAdapter({split, classify, send: (route, text, info) => send(to(route), text, info),
      ...(sendAttachment ? {sendAttachment: (route, attachment, info) => sendAttachment(to(route), attachment, info), ...(accepts ? {accepts} : {})} : {})});
    manager.submitOutput = (record, message, {id, signal} = {}) => io.sendMessage({id, target: conversation.target(record), origin: {sessionId: record.sessionId}, message, ...(signal ? {signal} : {})});

    const notifications = conversation.openNotifications();
    undo.push(() => notifications.close());
    const detach = identity.attach({...name, scope: SCOPE, manager, notifications, diagnostics: conversation.diagnostics,
      // What this wiring enforces above; Identity checks it before every use.
      policy: () => ({preset, direct: [peer], groups: false}), targetOf: target => target?.conversationId});
    undo.push(detach);

    // Opened last: no input before the identity is attached.
    const inbound = conversation.openInbound(input => {
      if (input.conversation.type !== 'direct' || input.conversation.id !== peer || input.sender.id !== account.senderId) return {status: 'rejected', reason: 'unauthorized'};
      return conversation.handoff(input, {
        replyTarget: Object.freeze({conversationId: input.conversation.id, messageId: input.message.id}),
        content: () => (content ? content(input) : input.message.text),
      });
    });
    undo.push(() => inbound.close());
    ctx.effect(() => close);
    return Object.freeze({receive: inbound.receive, send: manager.submitOutput, manager, conversation, close});
  } catch (error) {
    void close().catch(() => {});
    throw error;
  }
}
