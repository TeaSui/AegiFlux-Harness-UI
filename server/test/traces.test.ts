import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Home, iso, lines, rec, start, T0 } from './fixture.ts';

const event = <T extends object>(type: string, payload: T, ms = 0) => ({ type, payload, timestamp: iso(T0 + ms) });
const usage = event('event_msg', { type: 'token_count', info: {
  total_token_usage: { total_tokens: 150 },
  last_token_usage: { input_tokens: 120, cached_input_tokens: 30, output_tokens: 30, reasoning_output_tokens: 10 },
} }, 1200);
const native = [
  event('session_meta', { id: 'same', cwd: '/work/alpha', model_provider: 'aegisops_deepseek' }),
  event('turn_context', { model: 'deepseek-flash', approval_policy: 'on-request' }),
  event('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Check migrations' }] }),
  event('event_msg', { type: 'user_message', message: 'Check migrations' }),
  event('response_item', { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: 'npm test' }), call_id: 'same' }, 200),
];
const result = event('response_item', { type: 'function_call_output', call_id: 'same', output: 'Process exited with code 1\nOutput:\nfailed' }, 1000);

function fixture() {
  const h = new Home();
  const opts = { codexHome: join(h.root, 'codex'), qoderHome: join(h.root, 'qoder') };
  const file = join(opts.codexHome, 'sessions/2026/11/20/rollout-same.jsonl');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, lines(native));
  return { h, opts, file };
}

test('Codex append, response mirrors, usage refresh, incremental restart, archived move and source pointers', async () => {
  const { h, opts, file } = fixture();
  let c = await start(h, opts);
  const path = '/api/sessions/codex%3Asame';
  try {
    const before = await c.get(path);
    assert.equal(before.prompts, 1);
    assert.equal(before.deepseek, true);
    assert.equal(before.project, '-work-alpha');
    assert.equal(before.resumeCommand, null);
    assert.equal((await c.get(path + '/timeline')).items.at(-1).status, 'pending');
    await c.close();
    h.append(file, [result, usage, usage]);
    c = await start(h, opts);
    const after = await c.get(path);
    assert.equal(after.apiCalls, 1);
    assert.equal((await c.get('/api/sessions?q=codex%3Asame')).total, 1);
    assert.equal((await c.get(path + '/trace?latest=1&limit=1')).items[0].kind, 'model');
    assert.equal(after.usage.input, 90);
    assert.equal(after.usage.cacheRead, 30);
    assert.equal(after.usage.output, 30);
    assert.equal(after.cost.unpricedCalls, 1);
    assert.equal(after.toolErrors, 1);
    assert.deepEqual(after.models, ['deepseek-flash']);
    assert.equal((await c.get('/api/sessions?host=codex&deepseek=1&issues=1&q=npm&shape=1')).total, 1);
    const trace = await c.get(path + '/trace?failures=1');
    assert.equal(trace.items.length, 1);
    const tool = trace.items[0];
    assert.equal(tool.detail, 'npm test');
    assert.equal(tool.durationMs, 800);
    assert.equal(tool.resultLine, 6);
    assert.equal((await c.get(path + '/timeline')).items.at(-1).status, 'error');
    assert.equal((await c.get('/api/audit/ledger?outcome=error')).total, 1);
    assert.equal((await c.get(path + '/trace?limit=1')).more, true);
    assert.equal((await c.get(path + '/trace?kind=model')).items[0].tokens, 150);
    assert.equal((await c.getRes(path + '/trace?kind=other')).status, 400);
    const archive = join(opts.codexHome, 'archived_sessions');
    mkdirSync(archive);
    renameSync(file, join(archive, 'rollout-same.jsonl'));
    await c.app.index();
    const record = await c.get('/api/records/' + tool.file + '/5');
    assert.match(record.path, /^archived_sessions/);
    assert.match(JSON.stringify(record), /exec_command/);
    assert.equal((await c.get('/api/sessions')).total, 1);
    assert.equal((await c.get('/api/projects?control=1')).items.length, 0);
    assert.equal((await c.get(path + '/path')).file, tool.file);
  } finally {
    await c.close();
    h.destroy();
  }
});

test('Overlapping host ids, provider activity, trace export, source masking and cost groups', async () => {
  const { h, opts } = fixture();
  const b = { sid: 'same', at: T0 };
  const chat = (model: string) => [
    rec.prompt(b, 'Deploy API_KEY=example_private_value'),
    rec.assistant(b, { id: 'same', model, usage: { output: 12 }, content: [rec.toolUse('same', 'Bash', { command: 'ls' })] }),
    rec.toolResult(b, 'same'),
  ];
  h.transcript('-work-alpha', b.sid, chat('deepseek-v4-pro[1m]'));
  const qoder = join(opts.qoderHome, 'projects/-work-alpha/same.jsonl');
  mkdirSync(dirname(qoder), { recursive: true });
  writeFileSync(qoder, lines(chat('m-priced')));
  const c = await start(h, opts);
  try {
    const all = await c.get('/api/sessions?shape=1');
    assert.equal(all.total, 3);
    assert.equal((await c.get('/api/sessions?deepseek=1')).total, 2);
    assert.equal((await c.get('/api/sessions?host=claude&deepseek=1')).total, 1);
    assert.equal((await c.getRes('/api/sessions?host=unknown')).status, 400);
    const { sources } = await c.get('/api/sources');
    assert.deepEqual(sources.map((s: any) => s.sessions), [1, 1, 1, 2]);
    assert.equal((await c.get('/api/sources?from=' + (T0 + 10000))).sources[1].sessions, 0);
    const base = '/api/sessions/qoder%3Asame';
    assert.equal((await c.get(base)).usage.output, 12);
    assert.equal((await c.get(base + '/timeline')).items.at(-1).status, 'ok');
    const exported = await c.get(base + '/trace/export');
    assert.equal(exported.session.host, 'qoder');
    assert.doesNotMatch(JSON.stringify(exported), /example_private_value/);
    assert.equal((await c.get('/api/audit/activity')).items[0].list, 'trace');
    const series = await c.get('/api/cost/series?group=host&from=' + T0 + '&to=' + (T0 + 2000));
    assert.equal(series.groups.length, 2);
    assert.equal(series.totals.output, 24);
  } finally {
    await c.close();
    h.destroy();
  }
});

test('No cross-root symlinks, including replacement after the index pass', async () => {
  const { h, opts, file } = fixture();
  mkdirSync(opts.qoderHome);
  symlinkSync(join(h.claudeHome, 'projects'), join(opts.qoderHome, 'projects'));
  h.transcript('p', 'one', [rec.prompt({ sid: 'one' }, 'private')]);
  const c = await start(h, opts);
  try {
    assert.equal((await c.get('/api/sessions?host=qoder')).total, 0);
    const { file: id } = await c.get('/api/sessions/codex%3Asame/timeline');
    renameSync(file, file + '.old');
    symlinkSync(h.path('p', 'one'), file);
    assert.equal((await c.getRes('/api/records/' + id + '/1')).status, 404);
    assert.equal((await c.getRes('/api/sessions/codex%3Asame/timeline')).status, 404);
  } finally {
    await c.close();
    h.destroy();
  }
});

test('Native Codex response and usage mirror count once, expose cache and turn timing, and track patch moves', async () => {
  const { h, opts, file } = fixture();
  h.append(file, [result, event('token_usage_record', {
    response_id: 'resp_1', usage: usage.payload.info.last_token_usage, thread_token_usage: { total_tokens: 150 },
  }, 1199), usage, event('response_item', {
    type: 'custom_tool_call', name: 'apply_patch', call_id: 'p1',
    input: '*** Begin Patch\n*** Update File: a.ts\n*** Move to: b.ts\n*** Add File: ../outside.ts\n*** End Patch',
  }, 1300), event('response_item', { type: 'custom_tool_call_output', call_id: 'p1', output: 'Success' }, 1400),
  event('event_msg', { type: 'task_complete', duration_ms: 1500, time_to_first_token_ms: 113 }, 1500)]);
  const c = await start(h, opts);
  try {
    const base = '/api/sessions/codex%3Asame';
    const models = (await c.get(base + '/trace?kind=model')).items;
    assert.equal(models.length, 1);
    assert.equal(models[0].callId, 'codex:same:resp_1');
    assert.equal(models[0].cacheRead, 30);
    const turn = (await c.get(base + '/trace?kind=turn')).items[0];
    assert.equal(turn.start, T0);
    assert.equal(turn.firstTokenMs, 113);
    assert.deepEqual((await c.get(base + '/files')).items.map((r: any) => r.path),
      ['/work/alpha/a.ts', '/work/alpha/b.ts', '/work/outside.ts']);
    assert.equal((await c.get('/api/audit/findings?host=codex&deepseek=1')).total, 1);
    assert.equal((await c.get('/api/audit/ledger?host=claude')).total, 0);
    assert.equal((await c.get('/api/audit/ledger?host=codex&deepseek=1')).total, 2);
  } finally {
    await c.close();
    h.destroy();
  }
});

test('Qoder tool denials are scoped to the matching result, and subagent spans retain their source', async () => {
  const h = new Home();
  const qoderHome = join(h.root, 'qoder');
  const project = join(qoderHome, 'projects/q');
  const agents = join(project, 'thread/subagents');
  mkdirSync(agents, { recursive: true });
  const b = { sid: 'thread', at: T0 };
  writeFileSync(join(project, 'thread.jsonl'), lines([
    rec.prompt(b, 'Check permissions'),
    rec.assistant(b, { id: 'q', content: [rec.toolUse('a', 'Bash', { command: 'ls' }), rec.toolUse('b', 'Bash', { command: 'pwd' })] }),
    { type: 'user', timestamp: iso(T0 + 100), tool_result_meta: [{ id: 'a', non_execution_kind: 'user-rejected' }],
      message: { content: ['a', 'b'].map(id => ({ type: 'tool_result', tool_use_id: id, content: 'done' })) } },
  ]));
  writeFileSync(join(agents, 'agent-child.jsonl'), lines([rec.assistant(b, { id: 'child', usage: { input: 100 } })]));
  const c = await start(h, { qoderHome });
  try {
    const path = '/api/sessions/qoder%3Athread';
    const results = (await c.get(path + '/trace?kind=tool')).items;
    assert.deepEqual(results.map((r: any) => r.status), ['denied', 'ok']);
    assert.equal((await c.get(path + '/timeline')).items[1].status, 'denied');
    const spans = (await c.get(path + '/trace?agent=child')).items;
    assert.equal(spans.length, 1);
    assert.equal(spans[0].tokens, 100);
    assert.equal(spans[0].agent, 'child');
    assert.equal((await c.get('/api/audit/ledger?host=qoder&outcome=denied')).total, 1);
  } finally {
    await c.close();
    h.destroy();
  }
});

test('Qoder threads can reuse response and tool ids without losing usage or pairing the wrong result', async () => {
  const h = new Home();
  const qoderHome = join(h.root, 'qoder');
  const project = join(qoderHome, 'projects/q');
  const agents = join(project, 'session/subagents');
  mkdirSync(agents, { recursive: true });
  const b = { sid: 'session', at: T0 };
  for (const child of [false, true]) {
    const path = child ? join(agents, 'agent-child.jsonl') : join(project, 'session.jsonl');
    writeFileSync(path, lines([
      rec.assistant(b, { id: 'response', usage: { output: child ? 7 : 3 }, content: [rec.toolUse('tool', 'Bash', { command: child ? 'pwd' : 'ls' })] }),
      rec.toolResult({ ...b, at: T0 + 500 }, 'tool', { error: child }),
    ]));
  }
  const c = await start(h, { qoderHome });
  try {
    const base = '/api/sessions/qoder%3Asession';
    const session = await c.get(base);
    assert.equal(session.usage.output, 10);
    assert.equal(session.toolCalls, 2);
    const trace = (await c.get(base + '/trace?kind=tool')).items;
    for (const child of [false, true]) {
      const agent = child ? 'child' : null;
      const span = trace.find((item: any) => item.agent === agent);
      const timeline = (await c.get(base + '/timeline' + (child ? '?agent=child' : ''))).items[0];
      assert.equal(span.status, child ? 'error' : 'ok');
      assert.equal(span.callId, timeline.id);
      assert.equal(span.resultLine, 2);
    }
  } finally {
    await c.close();
    h.destroy();
  }
});

test('Codex uses the command exit status even when stdout contains a different sample status', async () => {
  const { h, opts, file } = fixture();
  h.append(file, [
    event('response_item', { type: 'function_call_output', call_id: 'same', output: 'Process exited with code 0\nOutput:\nExit code: 1' }, 1000),
    event('response_item', { type: 'function_call', name: 'shell', call_id: 'two', arguments: '{"command":["false"]}' }, 1100),
    event('response_item', { type: 'function_call_output', call_id: 'two', output: JSON.stringify({ output: '', metadata: { exit_code: 1 } }) }, 1200),
  ]);
  const c = await start(h, opts);
  try {
    const path = '/api/sessions/codex%3Asame';
    const tools = (await c.get(path + '/trace?kind=tool')).items;
    assert.deepEqual(tools.map((t: any) => t.status), ['ok', 'error']);
    assert.deepEqual((await c.get(path + '/timeline')).items.filter((t: any) => t.kind === 'tool').map((t: any) => t.status), ['ok', 'error']);
  } finally {
    await c.close();
    h.destroy();
  }
});
