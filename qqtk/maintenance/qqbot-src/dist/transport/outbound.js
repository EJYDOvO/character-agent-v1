import { formatToolResult } from "./tool-presenter.js";
import { parseEvent, extractTurnError, } from "./events.js";
/** 不展示给用户的轮次错误码（底层传输/网络错误，对用户无意义，且常被重试兜住） */
const SILENT_TURN_ERROR_CODES = new Set(['STREAM_CLOSED']);
/** What the tools people meet most are called in a failure note; any other keeps its own name. */
const TOOL_LABELS = { write: '写文件', edit: '改文件', read: '读文件', bash: '运行命令', schedule_create: '设置提醒', schedule_edit: '修改提醒' };
/** Why a tool failed, in the user's words. The raw code is shown only for one that is not listed. */
const FAILURE_REASONS = [
    [/^SANDBOX_ESCALATION_REJECTED$/, '你没有批准'],
    [/^SANDBOX_ESCALATION_(CANCELLED|UNAVAILABLE)$/, '没有等到你的批准'],
    [/^(FS_)?SANDBOX_DENIED$/, '没有权限访问这个位置'],
    [/^FS_PERMISSION_DENIED$/, '系统不允许访问这个位置'],
    [/^(ENOENT|FS_NOT_FOUND)$/, '找不到这个文件或文件夹'],
    [/^FS_TOO_LARGE$/, '文件太大'],
    [/^FS_NOT_(TEXT|REGULAR_FILE)$/, '不是能读写的文本文件'],
    [/^FS_(STALE_VERSION|NOT_OBSERVED|PATCH_MISMATCH)$/, '文件内容已经变了，需要重新读取'],
    [/TIMEOUT/, '等待超时'],
    [/^(SANDBOX_ESCALATION_INVALID_ARGUMENT|INVALID_(ARGS|ARGUMENT|TOOL_ARGUMENTS|REQUEST))$/, '角色用错了工具参数'],
];
function failureReason(code) {
    return FAILURE_REASONS.find(([pattern]) => pattern.test(code ?? ''))?.[1] ?? `工具出错（${code ?? 'UNKNOWN'}）`;
}
/** The file a call writes: one file written does not settle another that was not. */
function writtenFile(call) {
    if (call.name !== 'write' && call.name !== 'edit')
        return undefined;
    try {
        const file = JSON.parse(call.args)?.file_path;
        return typeof file === 'string' ? file : undefined;
    }
    catch {
        return undefined;
    }
}
/**
 * 出站路由器：持有会话级状态，按事件类型分发到处理器
 */
class OutboundRouter {
    toolCalls = new Map();
    /** Per Session: the tool failures of its current Turn that nothing has settled yet. */
    failures = new Map();
    manager;
    bot;
    config;
    logger;
    toolsRegistry;
    constructor(manager, bot, config, logger, toolsRegistry) {
        this.manager = manager;
        this.bot = bot;
        this.config = config;
        this.logger = logger;
        this.toolsRegistry = toolsRegistry;
    }
    /** 事件分发入口 */
    route(session, raw) {
        const event = parseEvent(raw);
        if (event === undefined)
            return;
        const record = this.manager.findBySessionId(session.header.id);
        if (record === undefined)
            return;
        // Trusted identity of the native event behind each logical message: its
        // durable Session sequence and Turn. A repeated event keeps the same seq.
        const origin = { seq: raw.seq, turn: raw.data?.turn };
        const step = raw.data?.step;
        switch (event.type) {
            case 'assistant/chunk':
                // Not a settlement: the reply is sent only from its settled
                // assistant/message (current Hosts publish deltas on
                // agent/assistant-stream instead, and an abandoned attempt
                // settles none). Accumulated deltas may be partial, repeated
                // across retries or joined differently from the final blocks.
                break;
            case 'assistant/message':
                // A partial settled because the Turn was cancelled (/stop, removal)
                // is not delivered: cancellation stops output that has not started.
                if (raw.data?.interrupted === true)
                    break;
                this.onMessage(record, event, origin);
                break;
            case 'tool/call':
                this.onToolCall(event);
                break;
            case 'tool/result':
                this.onToolResult(record, event, origin, step);
                break;
            case 'turn/end':
                this.onTurnEnd(session.header.id, record, event, origin);
                break;
        }
    }
    /** 完整 assistant 消息：以结算正文为准，整条交给 Unified Agent I/O */
    onMessage(record, event, origin) {
        const textParts = [];
        for (const block of event.content) {
            if (block.type === 'text' && block.text)
                textParts.push(block.text);
        }
        const fullText = textParts.join('\n');
        if (!fullText.trim())
            return;
        void this.send(record, fullText, 'sendMarkdown', { ...origin, kind: 'assistant' });
    }
    /** 工具调用：仅记录，不发送（避免刷屏，等待结果） */
    onToolCall(event) {
        this.toolCalls.set(event.callId, { name: event.name, args: event.arguments });
    }
    /** 工具结果：成功结果按开关；错误先记下，本轮结束仍未做成才说明 */
    onToolResult(record, event, origin, step) {
        const call = this.toolCalls.get(event.callId);
        this.toolCalls.delete(event.callId);
        if (call === undefined)
            return;
        this.trackFailure(record, call, event, origin, step);
        if (event.error !== undefined || !this.config.showToolResults)
            return;
        const text = formatToolResult(call.name, call.args, event.raw, this.toolsRegistry, record.agent);
        if (!text)
            return;
        void this.send(record, text, 'sendToolResult', { ...origin, kind: 'tool' });
    }
    /** A success of the same work in a later step settles its failure: calls of one step were asked for together, so none of them is a second try. A refusal without an error object settles nothing. */
    trackFailure(record, call, event, origin, step) {
        let state = this.failures.get(record.sessionId);
        if (state === undefined || state.turn !== origin.turn)
            this.failures.set(record.sessionId, state = { turn: origin.turn, open: new Map() });
        const file = writtenFile(call);
        const key = file === undefined ? call.name : `file:${file}`;
        const message = event.raw?.message;
        if (event.error !== undefined)
            state.open.set(key, { name: call.name, file, code: event.error?.code, step });
        else if (message?.isError !== true && message?.content?.[0]?.isError !== true && (step === undefined || state.open.get(key)?.step !== step))
            state.open.delete(key);
    }
    /** What this Turn left undone, as one message. Nothing for a Turn the user stopped. */
    reportFailures(sessionId, record, event, origin) {
        const state = this.failures.get(sessionId);
        this.failures.delete(sessionId);
        if (state === undefined || state.turn !== origin.turn || state.open.size === 0 || ['aborted', 'interrupted'].includes(event.reason.kind))
            return;
        const lines = [...state.open.values()].map(({ name, file, code }) => `${TOOL_LABELS[name] ?? `\`${name}\``}${file === undefined ? '' : ` \`${file.split(/[\\/]/).pop()}\``}：${failureReason(code)}`);
        void this.send(record, `⚠️ 这一步没有做成\n${lines.join('\n')}`, 'sendToolResult', { ...origin, kind: 'tool' });
    }
    /** 轮次结束：说明没做成的步骤；异常结束时告知用户（未结算的增量不补发） */
    onTurnEnd(sessionId, record, event, origin) {
        this.reportFailures(sessionId, record, event, origin);
        const failure = extractTurnError(event.reason);
        if (failure !== undefined && !SILENT_TURN_ERROR_CODES.has(failure.code)) {
            void this.send(record, `⚠️ 本轮异常结束\n\`${failure.code}\`: ${failure.message}`, 'sendTurnEndError', { ...origin, kind: 'turn-error' });
        }
        this.logger.debug('im-qqbot: turn/end');
    }
    /** 统一发送：整条逻辑消息连同原生事件身份（seq/turn/kind）交给 gateway 注入的 deliverText（Unified Agent I/O）；分片、限额与错误分类在 QQ 文本 Adapter */
    send(record, text, tag, origin) {
        return this.bot.deliverText(record, text, tag, origin);
    }
}
/**
 * 创建出站事件处理器
 *
 * 返回一个 handler 函数，应注册到 ctx.on('session/event', handler)。
 * toolsRegistry 用于工具结果的结构化展示。
 */
export function createOutboundHandler(manager, bot, config, logger, toolsRegistry) {
    const router = new OutboundRouter(manager, bot, config, logger, toolsRegistry);
    return (session, event) => router.route(session, event);
}
//# sourceMappingURL=outbound.js.map
