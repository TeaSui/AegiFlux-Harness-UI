import { useEffect, useState } from 'react';
import { qs, useApi } from '../api';
import { ago, compact, duration, fullTime, int, modelName, money, projectName, when } from '../format';
import { Empty, Icon, Link, Problem, Source, navigate, setQuery } from '../ui';
import { ShapeKey, ShapeStrip } from '../visuals';
import './traces.css';

const plural = (n: number, noun: string) => compact(n) + ' ' + noun + (n === 1 ? '' : 's');
const labels = { claude: 'Claude', codex: 'Codex', qoder: 'Qoder', deepseek: 'DeepSeek' };
type Key = keyof typeof labels;
type Summary = {
  key: Key; available: boolean | null; sessions: number; latest: number; tokens: number;
  calls: number; tools: number; issues: number; activity: number[];
};
type TraceRow = {
  id: string; title: string; host: Key; deepseek: boolean; project: string; cwd: string | null; models: string[];
  durationMs: number | null; lastTs: number | null; toolCalls: number; toolDenied: number; apiErrors: number;
  toolErrors: number; hookFailures: number; shape: number[]; live: boolean; unpricedCalls: number; cost: number;
  apiCalls: number; usage: Record<string, number>;
};
type Span = {
  file: number; agent: string | null; line: number; resultLine: number | null; start: number; ts: number;
  durationMs: number | null; kind: string; name: string; status: string | null; tokens: number | null;
  input: number; output: number; cacheRead: number; cacheWrite: number; firstTokenMs: number | null;
  detail: string | null; cost: number | null; callId: string | null; removed: number;
};

export function Host({ host, deepseek }: { host: Key; deepseek: boolean }) {
  return <span className="trace-host" data-host={host}><i />{labels[host]}{deepseek && <strong>DeepSeek</strong>}</span>;
}

export function SourceFilter({ query }: { query: URLSearchParams }) {
  return <>
    <select className="field" value={query.get('host') ?? ''} onChange={e => setQuery({ host: e.target.value || null, offset: null })} aria-label="Host">
      <option value="">All hosts</option><option value="claude">Claude</option><option value="codex">Codex</option><option value="qoder">Qoder</option>
    </select>
    <button className="btn" aria-pressed={query.get('deepseek') === '1'}
      onClick={() => setQuery({ deepseek: query.get('deepseek') === '1' ? null : '1', offset: null })}>DeepSeek</button>
  </>;
}

function Signal({ source, start, step, selected, onClick }: {
  source: Summary; start: number; step: number; selected: boolean; onClick: () => void;
}) {
  const { key, sessions, activity, available } = source;
  const max = Math.max(1, ...activity);
  return (
    <button className="signal" data-host={key} onClick={onClick} aria-pressed={selected}>
      <span className="signal-label"><i />{labels[key]}<small>{key === 'deepseek' ? 'Provider' : 'Host'}</small></span>
      <span className="signal-value"><b>{compact(sessions)}</b> {sessions === 1 ? 'session' : 'sessions'}</span>
      <svg viewBox="0 0 216 40" preserveAspectRatio="none" role="img" aria-label={labels[key] + ' sessions by last activity'}>
        {activity.map((v, i) => {
          const h = v ? Math.max(4, v / max * 38) : 2;
          return <rect key={i} x={6 * i} y={40 - h} width="4" height={h} rx="1" opacity={v ? 1 : 0.22}>
            <title>{fullTime(start + step * i)} · {v} sessions</title>
          </rect>;
        })}
      </svg>
      <span className="signal-stats">{source.calls ? compact(source.tokens) + ' tokens' : '— tokens'}<span>{plural(source.tools, 'tool')}</span></span>
      <span className="signal-stats">{available === false ? 'Folder missing' : source.latest ? ago(source.latest) : 'No activity'}
        <span className={source.issues ? 'trace-error' : ''}>{plural(source.issues, 'issue')}</span>
      </span>
    </button>
  );
}

export function Traces({ query }: { query: URLSearchParams }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const requestedDays = Number(query.get('days'));
  const days = [1, 7, 30].includes(requestedDays) ? requestedDays : 0;
  const from = days ? now - days * 86_400_000 : null;
  const requestedSource = query.get('source');
  const source = requestedSource && Object.hasOwn(labels, requestedSource) ? requestedSource as Key : null;
  const q = query.get('q') ?? '';
  const [input, setInput] = useState(q);
  useEffect(() => setInput(q), [q]);
  useEffect(() => {
    if (input.trim() === q || input.trim().length === 1) return;
    const timer = setTimeout(() => setQuery({ q: input.trim() || null, offset: null }), 250);
    return () => clearTimeout(timer);
  }, [input, q]);
  const offset = Number(query.get('offset')) || 0;
  const limit = 25;
  const summary = useApi<{ sources: Summary[]; start: number; step: number }>('/api/sources' + qs({ from }), 'all');
  const filters = { host: source === 'deepseek' ? null : source, deepseek: source === 'deepseek', q, from, issues: query.get('issues'), sort: query.get('sort') };
  const list = useApi<{ total: number; items: TraceRow[] }>('/api/sessions' + qs({ ...filters, limit, offset, shape: true }), 'all');
  const total = list.data?.total ?? 0;
  const select = (source: string | null) => setQuery({ source, offset: null });
  const filtered = !!(source || q || filters.issues || from);
  return (
    <div className="page traces">
      <div className="page-head">
        <div><h1>Traces</h1><p className="lede">Sessions by last activity. DeepSeek sessions also appear under their host.</p></div>
        <div className="seg" aria-label="Activity range" role="group">
          {[[1, '24h'], [7, '7d'], [30, '30d'], [0, 'All time']].map(([d, label]) =>
            <button key={d} aria-pressed={days === d} onClick={() => setQuery({ days: d ? String(d) : null, offset: null })}>{label}</button>)}
        </div>
      </div>
      <Problem error={summary.error ?? list.error} />
      <div className="signals">
        {summary.data?.sources.map(s => <Signal key={s.key} source={s} start={summary.data!.start} step={summary.data!.step}
          selected={source === s.key} onClick={() => select(source === s.key ? null : s.key)} />)}
      </div>
      <div className="trace-heading">
        <h2>{source ? labels[source] : 'All'} traces <span>{int(total)}</span></h2>
        <Link to={'/sessions' + qs({ ...filters, days: days || null, from: null })}>Advanced filters →</Link>
      </div>
      <div className="filters">
        <input data-filter className="field grow" type="search" aria-label="Search traces" placeholder="Search prompts, replies, commands or IDs   /" value={input} onChange={e => setInput(e.target.value)} />
        <button className="btn" aria-pressed={!!filters.issues} onClick={() => setQuery({ issues: filters.issues ? null : '1', offset: null })}>Issues only</button>
        <select className="field" aria-label="Trace order" value={filters.sort ?? ''} onChange={e => setQuery({ sort: e.target.value || null, offset: null })}>
          <option value="">Latest first</option><option value="duration">Longest first</option><option value="cost">Highest cost</option>
        </select>
        {filtered && <button className="linkish" onClick={() => { setInput(''); navigate('/'); }}>Reset</button>}
      </div>
      {input.trim().length === 1 && <p className="muted">Enter at least two characters to search.</p>}
      <div className="panel trace-list">
        <div className="trace-grid trace-head"><span>Session / project</span><span>Host / model</span><span>Activity</span><span>Tokens</span><span>Duration</span><span>Last seen</span></div>
        {list.data?.items.map(s => {
          const issues = s.apiErrors + s.toolErrors + s.toolDenied + s.hookFailures;
          return <button className="trace-grid trace-row" data-row key={s.id} onClick={() => navigate('/sessions/' + encodeURIComponent(s.id) + '?view=trace')}>
            <span><b title={s.title}>{s.title}</b><small>{projectName(s.cwd, s.project)} · {plural(s.toolCalls, 'tool')}</small></span>
            <span><Host host={s.host} deepseek={s.deepseek} /><small>{s.models.length ? modelName(s.models[0]) : 'Unknown model'}</small></span>
            <span className="trace-shape"><ShapeStrip shape={s.shape} /><small className={issues ? 'trace-error' : ''}>{issues ? plural(issues, 'issue') : 'No issues'}</small></span>
            <span>{s.apiCalls ? compact(Object.values(s.usage).reduce((a, b) => a + b, 0)) : '—'}<small>{!s.apiCalls ? '—' : s.unpricedCalls === s.apiCalls ? 'Unpriced' : money(s.cost) + (s.unpricedCalls ? '+' : '')}</small></span>
            <span>{duration(s.durationMs)}</span><span title={fullTime(s.lastTs)}>{s.live ? 'Running' : s.lastTs && now - s.lastTs < 120000 ? ago(s.lastTs, now) : when(s.lastTs)}</span>
          </button>;
        })}
        {!total && !list.loading && !list.error && (filtered ? <Empty title="No matching traces">Change the range or reset the filters.</Empty> :
          <Empty title="Waiting for the first transcript">
            <p>Run a session in your CLI. This page updates as new records arrive.</p>
            <div className="source-guide"><code>~/.claude/projects</code><code>~/.codex/sessions</code><code>~/.qoder/projects</code></div>
            <p>Use --claude-home, --codex-home or --qoder-home for custom locations. DeepSeek is detected from the model or provider.</p>
          </Empty>)}
        {list.loading && !list.data && <p className="muted">Reading traces…</p>}
      </div>
      <div className="trace-heading"><ShapeKey />
        <div className="filters">
          {offset > 0 && <button className="btn small" onClick={() => setQuery({ offset: String(Math.max(0, offset - limit)) })}>Previous</button>}
          {total > offset + limit && <button className="btn small" onClick={() => setQuery({ offset: String(offset + limit) })}>Next</button>}
        </div>
      </div>
    </div>
  );
}

const kinds = ['tool', 'model', 'prompt', 'hook', 'turn', 'api_error', 'permission_mode', 'compaction'];
export function Waterfall({ id, agent }: { id: string; agent: string | null }) {
  const [kind, setKind] = useState('');
  const [failures, setFailures] = useState(false);
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [latest, setLatest] = useState(false);
  const limit = 100;
  const path = '/api/sessions/' + encodeURIComponent(id) + '/trace';
  const { data, error, loading } = useApi<{ items: Span[]; session: { firstTs: number; lastTs: number }; more: boolean }>(
    path + qs({ agent, kind, failures, limit, offset, latest }), ids => ids.includes(id));
  const items = data?.items ?? [];
  const origin = data?.session.firstTs ?? 0;
  const range = Math.max(1, (data?.session.lastTs ?? 0) - origin);
  const reset = () => { setOffset(0); setSelected(null); };
  return (
    <section className="panel waterfall">
      <div className="filters">
        <h2 className="grow">Waterfall</h2>
        <select className="field" aria-label="Event type" value={kind} onChange={e => { setKind(e.target.value); reset(); }}>
          <option value="">All events</option>{kinds.map(k => <option key={k} value={k}>{k.replace('_', ' ')}</option>)}
        </select>
        <button className="btn" aria-pressed={latest} onClick={() => { setLatest(!latest); reset(); }}>Latest first</button>
        <button className="btn" aria-pressed={failures} onClick={() => { setFailures(!failures); reset(); }}>Issues only</button>
        <a className="btn" href={path + '/export'} onClick={e => {
          if (!window.confirm('Export the first 10,000 events from the whole session as JSON? Masking may miss sensitive data.')) e.preventDefault();
        }}><Icon name="download" size={15} />Export JSON</a>
      </div>
      <Problem error={error} />
      <div className="trace-id">Trace ID <code>{id}</code></div>
      <div className="span-grid span-scale"><span>Event / thread</span>
        <span>{[0, .5, 1].map(f => <span key={f}>{duration(f * range)}</span>)}</span><span>Elapsed</span>
      </div>
      {items.map((s, i) => {
        const key = [s.file, s.line, s.kind, s.callId || s.name].join(':');
        const failed = s.kind === 'api_error' || ['error', 'denied', 'blocked'].includes(s.status ?? '');
        const left = Math.max(0, Math.min(100, (s.start - origin) / range * 100));
        const width = Math.min(100 - left, (s.durationMs ?? 0) / range * 100);
        return <div className={'span-block' + (failed ? ' failed' : '')} key={i} data-kind={s.kind}>
          <button className="span-grid span-row" data-row aria-expanded={selected === key} onClick={() => setSelected(selected === key ? null : key)}>
            <span><b>{s.name}</b><small>{s.kind.replace('_', ' ')} {s.status === 'pending' ? '· no result' : s.status && '· ' + s.status} · {s.agent ?? 'main'}</small></span>
            <span className="span-track"><i style={{ left: left + '%', width: width + '%' }} /></span>
            <span>{duration(s.durationMs)}{s.tokens !== null && <small>{compact(s.tokens)} tokens</small>}</span>
          </button>
          {selected === key && <div className="span-detail">
            <div>{fullTime(s.ts)} · {s.removed ? 'Source removed' : <><Source file={s.file} line={s.line} />{s.resultLine && <> → <Source file={s.file} line={s.resultLine} /></>}</>}</div>
            {s.callId && <code>{s.callId}</code>}
            {s.detail && <pre>{s.detail}</pre>}
            {s.firstTokenMs !== null && <span>Time to first token · {duration(s.firstTokenMs)}</span>}
            {s.tokens !== null && <span>{int(s.input)} input · {int(s.output)} output · {int(s.cacheRead)} cache read · {int(s.cacheWrite)} cache write</span>}
            {s.tokens !== null && <span>{int(s.tokens)} tokens · {s.cost === null ? 'Unpriced' : money(s.cost)}</span>}
          </div>}
        </div>;
      })}
      {!items.length && !loading && <Empty title="No matching events" />}
      <div className="trace-heading">
        <span className="muted">Markers indicate events without a measured duration. Bars show recorded or paired intervals.</span>
        {offset > 0 && <button className="btn small" onClick={() => { setOffset(offset - limit); setSelected(null); }}>Previous</button>}
        {data?.more && <button className="btn small" onClick={() => { setOffset(offset + limit); setSelected(null); }}>Next</button>}
      </div>
    </section>
  );
}
