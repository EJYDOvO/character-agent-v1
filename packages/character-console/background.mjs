// Model calls that no Session records: memory work, waiting hints, the
// interruption judgement and anything else a plugin asks for on its own. Only
// counts are kept, never content, for one year. Session calls carry a Session
// id and no purpose; they are in the Session log and are not counted here.
import {usageAmounts} from './usage.mjs';
import {DatabaseSync} from 'node:sqlite';

const HOUR = 3600000, KEEP_HOURS = 365 * 24;

/** `character()` names the running character; `warn` is told once when the file cannot be used. */
export function backgroundUsage({file, character, now = Date.now, warn = () => {}}) {
  let db, warned = false;
  const fail = () => { if (!warned) warn('Background model usage cannot be recorded'); warned = true; };
  const expire = () => {
    for (const table of ['usage', 'reasoning']) db.prepare('DELETE FROM ' + table + ' WHERE hour<?').run(Math.floor(now() / HOUR) - KEEP_HOURS);
  };
  try {
    db = new DatabaseSync(file, {timeout: 1000});
    db.exec(`CREATE TABLE IF NOT EXISTS usage(hour INTEGER, characterId TEXT, purpose TEXT, provider TEXT, model TEXT,
      calls INTEGER, unreported INTEGER, input INTEGER, output INTEGER, cacheRead INTEGER, cacheWrite INTEGER,
      PRIMARY KEY(hour, characterId, purpose, provider, model)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS reasoning(hour INTEGER, characterId TEXT, purpose TEXT, provider TEXT, model TEXT,
      reasoning INTEGER, reasoningCalls INTEGER, PRIMARY KEY(hour, characterId, purpose, provider, model)) WITHOUT ROWID`);
    expire();
  } catch { try { db?.close(); } catch { /* not open */ } db = undefined; fail(); }
  function record({provider, model, purpose, messages}, usage) {
    if (!db) return;
    try {
      const amounts = usageAmounts(usage);
      const why = purpose ?? messages?.at(-1)?.source?.kind ?? 'unknown';
      expire();
      const key = [Math.floor(now() / HOUR), character() ?? '', String(why).slice(0, 64), provider, model];
      if (amounts[7]) db.exec('BEGIN IMMEDIATE');
      db.prepare(`INSERT INTO usage VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO UPDATE SET calls=calls+excluded.calls, unreported=unreported+excluded.unreported,
        input=input+excluded.input, output=output+excluded.output, cacheRead=cacheRead+excluded.cacheRead, cacheWrite=cacheWrite+excluded.cacheWrite`)
        .run(...key, ...amounts.slice(0, 6));
      if (amounts[7]) {
        db.prepare(`INSERT INTO reasoning VALUES(?,?,?,?,?,?,?) ON CONFLICT DO UPDATE SET
          reasoning=reasoning+excluded.reasoning, reasoningCalls=reasoningCalls+1`).run(...key, amounts[6], 1);
        db.exec('COMMIT');
      }
    } catch { if (db.isTransaction) db.exec('ROLLBACK'); fail(); }
  }
  async function* counted(options, stream) {
    let usage;
    try { for await (const chunk of stream) { if (chunk?.type === 'usage') usage = chunk.usage; yield chunk; } } finally { record(options, usage); }
  }
  return {
    /** Listener for DSH's `llm/stream`: the caller receives the stream unchanged. */
    watch: (options, next) => (options.sessionId !== undefined && options.purpose === undefined ? next() : counted(options, next())),
    /** Usage rows as usage.mjs reports them, or null when the file cannot be read. */
    rows() {
      if (!db) return null;
      try {
        return db.prepare('SELECT * FROM usage LEFT JOIN reasoning USING(hour,characterId,purpose,provider,model)').all().map(({characterId, reasoning, reasoningCalls, ...row}) => ({...row, ...(reasoningCalls ? {reasoning, reasoningCalls} : {}), characterId: characterId || null, sessionId: null, taskId: null, kind: 'background', background: true, delegated: false}));
      } catch { fail(); return null; }
    },
    close() { db?.close(); db = undefined; }, // a call still running then is not counted
  };
}
