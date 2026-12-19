// A session is a trace. Only tools have paired start/end records. Hook and turn
// summaries carry elapsed time at completion. Model usage is a point, not latency.
import type { Db } from './db.ts';
import { notFound } from './http.ts';
import { preview } from './redact.ts';
import { available, HOSTS, type Root } from './sources.ts';

export function sourcesSummary(db: Db, roots: Root[], from: number | null, now: number) {
  const first = (db.prepare('SELECT MIN(last_ts) t FROM sessions WHERE last_ts > 0').get() as { t: number | null }).t;
  const start = from ?? Math.min(first ?? now, now - 86_400_000);
  const bins = 36;
  const step = Math.max(1, (now - start) / bins);
  const rows = db.prepare(`SELECT host, deepseek, COUNT(*) sessions, MAX(last_ts) latest,
    MIN(35, MAX(0, CAST((last_ts - ?) / ? AS INTEGER))) bucket,
    SUM(tool_calls) tools, SUM(tool_errors + tool_denied + api_errors + hook_failures) issues,
    SUM(input + output + cache_read + cache_w5 + cache_w1) tokens, SUM(api_calls) calls
    FROM sessions WHERE (? IS NULL OR last_ts >= ?) GROUP BY host, deepseek, bucket`).all(start, step, from, from) as
    Array<{host: string; deepseek: number; sessions: number; latest: number | null; bucket: number | null; tools: number; issues: number; tokens: number; calls: number}>;
  const sources = [...HOSTS, 'deepseek'].map(key => {
    const selected = rows.filter(r => key === 'deepseek' ? r.deepseek : r.host === key);
    const activity = Array<number>(bins).fill(0);
    const totals = { sessions: 0, tools: 0, issues: 0, tokens: 0, calls: 0 };
    let latest = 0;
    for (const row of selected) {
      for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] += row[k];
      if (row.bucket !== null) activity[row.bucket] += row.sessions;
      latest = Math.max(latest, row.latest ?? 0);
    }
    return { key, available: key === 'deepseek' ? null : roots.some(r => r.host === key && available(r)), latest, activity, ...totals };
  });
  return { start, step, sources };
}

export const KINDS = ['tool', 'model', 'prompt', 'hook', 'turn', 'api_error', 'permission_mode', 'compaction'] as const;
const SPANS = `WITH spans AS (
  SELECT file_id file, line, ts, duration_ms durationMs, 'tool' kind, name, status, target detail,
    result_line resultLine, NULL tokens, NULL cost, id callId, NULL input, NULL output, NULL cacheRead, NULL cacheWrite, NULL firstTokenMs
    FROM tool_calls WHERE session_id = ?
  UNION ALL SELECT file_id, line, ts, NULL, 'model', COALESCE(model, 'Unknown model'), NULL, skill, NULL,
    input + output + cache_read + cache_w5 + cache_w1, cost, message_id, input, output, cache_read, cache_w5 + cache_w1, NULL FROM api_calls WHERE session_id = ?
  UNION ALL SELECT file_id, line, ts, NULL, 'prompt', origin, NULL, text, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL FROM prompts WHERE session_id = ?
  UNION ALL SELECT file_id, line, ts, duration_ms, kind, COALESCE(name, kind), status, detail, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, CASE WHEN kind = 'turn' THEN b END FROM events WHERE session_id = ?
) SELECT spans.*, f.agent_id agent, f.missing removed FROM spans JOIN files f ON f.id = spans.file
  WHERE (? IS NULL OR kind = ?) AND (? IS NULL OR agent_id = ?) AND (? = 0 OR kind = 'api_error' OR status IN ('error','blocked','denied'))
  `;

export function trace(db: Db, id: string, kind: string | null, agent: string | null, failures: boolean, offset: number, limit: number, latest = false) {
  const session = db.prepare('SELECT id, host, deepseek, first_ts firstTs, last_ts lastTs FROM sessions WHERE id = ?').get(id);
  if (!session) throw notFound();
  const direction = latest ? 'DESC' : 'ASC';
  const order = ['ts', 'file', 'line', 'kind', 'callId'].map(k => k + ' ' + direction).join(', ');
  const rows = db.prepare(SPANS + ' ORDER BY ' + order + ' LIMIT ? OFFSET ?').all(id, id, id, id, kind, kind, agent, agent, Number(failures), limit + 1, offset);
  const items = rows.slice(0, limit).map(r => ({
    ...r, name: preview(String(r.name), 200), detail: r.detail ? preview(String(r.detail), 600) : null,
    callId: r.callId ? preview(String(r.callId), 240) : null,
    start: r.kind !== 'tool' && r.durationMs ? Number(r.ts) - Number(r.durationMs) : r.ts,
  }));
  return { session, items, offset, more: rows.length > limit };
}
