// Native transcripts stay in place. The indexer and on-demand readers use the same
// projection so a normalized event always points back to its original file and line.
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { realPathInside } from './lines.ts';
import { preview } from './redact.ts';

export const HOSTS = ['claude', 'codex', 'qoder'] as const;
export type Host = typeof HOSTS[number];
export type Homes = { claudeHome: string; codexHome?: string; qoderHome?: string };
export type Root = { host: Host; home: string; path: string };
export type Discovered = { host: Host; path: string; project: string; sessionId: string; agentId: string | null };

export function roots({ claudeHome, codexHome, qoderHome }: Homes): Root[] {
  const list: Root[] = [{ host: 'claude', home: claudeHome, path: join(claudeHome, 'projects') }];
  if (codexHome) for (const dir of ['sessions', 'archived_sessions']) list.push({ host: 'codex', home: codexHome, path: join(codexHome, dir) });
  if (qoderHome) list.push({ host: 'qoder', home: qoderHome, path: join(qoderHome, 'projects') });
  return list;
}

export function available(root: Root) {
  try {
    return lstatSync(root.path).isDirectory() && realPathInside(root.path, root.home);
  } catch {
    return false;
  }
}

function isDirectory(path: string) {
  try { return lstatSync(path).isDirectory(); } catch { return false; }
}

function entries(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

export function discover(root: Root): Discovered[] {
  if (!available(root)) return [];
  const out: Discovered[] = [];
  const { host } = root;
  if (host === 'codex') {
    // Codex puts rollouts in YYYY/MM/DD, or directly in archived_sessions.
    function scan(dir: string, depth: number) {
      for (const e of entries(dir)) {
        const path = join(dir, e.name);
        if (e.isDirectory() && depth < 3 && /^\d{2,4}$/.test(e.name)) scan(path, depth + 1);
        if (!e.isFile() || !/^rollout-.*\.jsonl$/.test(e.name)) continue;
        const stem = e.name.slice(8, -6);
        const id = stem.match(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i)?.[0] ?? stem;
        out.push({ host, path, project: 'codex', sessionId: 'codex:' + id, agentId: null });
      }
    }
    scan(root.path, 0);
  } else {
    const prefix = host === 'claude' ? '' : 'qoder:';
    for (const p of entries(root.path)) {
      if (!p.isDirectory()) continue;
      const project = p.name;
      for (const e of entries(join(root.path, project))) {
        const path = join(root.path, project, e.name);
        if (e.isFile() && e.name.endsWith('.jsonl')) {
          out.push({ host, path, project, sessionId: prefix + e.name.slice(0, -6), agentId: null });
        } else if (e.isDirectory()) {
          const dir = join(path, 'subagents');
          if (!isDirectory(dir) || !realPathInside(dir, root.path)) continue;
          for (const a of entries(dir)) {
            if (a.isFile() && a.name.endsWith('.jsonl')) out.push({ host, path: join(dir, a.name), project,
              sessionId: prefix + e.name, agentId: a.name.slice(0, -6).replace(/^agent-/, '') });
          }
        }
      }
    }
  }
  return out;
}

// Only small non-content fields cross incremental pass boundaries.
export type DecoderState = { model?: string; deepseek?: boolean; total?: number; turnStart?: number; parent?: string };
const string = (s: unknown) => typeof s === 'string' ? s : '';
const count = (n: unknown) => Number.isSafeInteger(n) && Number(n) >= 0 ? Number(n) : 0;
const modelName = (s: unknown) => preview(string(s), 160);

function tool(name: string, args: any) {
  let input = args;
  if (typeof args === 'string') {
    try { input = JSON.parse(args); } catch { input = { input: args }; }
  }
  if (['exec_command', 'shell_command', 'shell', 'local_shell'].includes(name)) {
    const command = input?.cmd ?? input?.command;
    return { name: 'Bash', input: { ...input, command: Array.isArray(command) ? command.at(-1) : command } };
  }
  if (name === 'apply_patch') {
    const patch = string(input?.input ?? input?.patch ?? args);
    const paths = new Set<string>();
    for (const match of patch.matchAll(/^\*\*\* (?:(?:Update|Add|Delete) File|Move to): (.+)$/gm)) {
      paths.add(match[1]);
      if (paths.size === 1000) break;
    }
    return { name: 'Edit', input: { patch, file_path: [...paths][0], paths: [...paths] } };
  }
  if (name === 'spawn_agent') return { name: 'Agent', input: { ...input, description: input?.message, subagent_type: input?.agent_type } };
  return { name: preview(name, 200), input };
}

// Codex has used both JSON envelopes and plain-text execution headers.
// An exit code printed by the program itself is part of stdout.
function commandFailed(content: string) {
  if (content.startsWith('{')) {
    try {
      const code = JSON.parse(content)?.metadata?.exit_code;
      if (Number.isInteger(code)) return code !== 0;
    } catch {
      // Ordinary command output can start with a brace.
    }
  }
  const header = content.slice(0, 1024).split(/^Output:\s*$/m, 1)[0];
  const exit = /^(?:Process exited with code |Exit code: )(-?\d+)\b/m.exec(header);
  return exit ? Number(exit[1]) !== 0 : /^failed to (?:apply|parse)/i.test(content);
}

export function normalize(rec: any, file: { host: Host; session_id: string; agent_id: string | null }, line: number, state: DecoderState): any {
  // A Qoder subagent has its own transcript and may restart its ID sequence.
  const scope = file.agent_id === null ? file.session_id : 'agent:' + file.session_id + ':' + file.agent_id;
  const scoped = (id: string) => scope + ':' + id;
  if (file.host !== 'codex') {
    const m = rec.message;
    if (rec.type === 'assistant' && m) {
      if (typeof m.model === 'string' && m.model !== '<synthetic>') state.model = modelName(m.model);
      if (/deepseek/i.test(state.model ?? '')) state.deepseek = true;
    }
    if (file.host === 'qoder' && m) {
      if (rec.type === 'assistant' && m.usage) m.id = scoped(string(m.id) || string(rec.uuid) || String(line));
      if (rec.tool_use_result) rec.toolUseResult = rec.tool_use_result;
      const meta = Array.isArray(rec.tool_result_meta) ? new Map(rec.tool_result_meta.map((x: any) => [x?.id, x?.non_execution_kind])) : null;
      if (Array.isArray(m.content)) for (const b of m.content) {
        if (b?.type === 'tool_use' && typeof b.id === 'string') b.id = scoped(b.id);
        if (b?.type === 'tool_result' && typeof b.tool_use_id === 'string') {
          const reason = meta?.get(b.tool_use_id);
          if (typeof reason === 'string') b.denial = preview(reason, 80);
          b.tool_use_id = scoped(b.tool_use_id);
        }
      }
    }
    return rec;
  }
  const p = rec.payload ?? {};
  const base = { timestamp: rec.timestamp };
  const assistant = (content: unknown[], extra = {}) => ({ ...base, type: 'assistant', message: { content, model: state.model, ...extra } });
  const user = (content: unknown) => ({ ...base, type: 'user', message: { content } });
  const usage = (u: any, total: unknown, responseId?: string) => {
    if (Number.isSafeInteger(total)) {
      if (total === state.total) return { ...base, type: 'system' };
      state.total = Number(total);
    }
    const input = count(u.input_tokens);
    const cached = Math.min(input, count(u.cached_input_tokens));
    return assistant([], { id: scoped(responseId || 'usage:' + line), usage: {
      input_tokens: input - cached, cache_read_input_tokens: cached, output_tokens: count(u.output_tokens),
    } });
  };
  switch (rec.type) {
    case 'world_state':
      return { ...base, type: 'system' };
    case 'token_usage_record':
      // Native rollouts can contain both a response record and a mirrored token_count.
      if (p.usage && Number.isSafeInteger(p.thread_token_usage?.total_tokens))
        return usage(p.usage, p.thread_token_usage.total_tokens, string(p.response_id));
      break;
    case 'session_meta': {
      if (/deepseek/i.test(string(p.model_provider))) state.deepseek = true;
      if (p.model) state.model = modelName(p.model);
      if (/deepseek/i.test(state.model ?? '')) state.deepseek = true;
      const parent = string(p.source?.subagent?.thread_spawn?.parent_thread_id);
      if (/^[\w-]{1,100}$/.test(parent)) state.parent = 'codex:' + parent;
      return { ...base, type: 'system', cwd: preview(string(p.cwd), 1000), version: preview(string(p.cli_version), 50),
        entrypoint: preview(string(p.originator) || 'codex', 120), gitBranch: preview(string(p.git?.branch), 200) };
    }
    case 'turn_context':
      if (p.model) state.model = modelName(p.model);
      if (/deepseek/i.test(state.model ?? '')) state.deepseek = true;
      return { ...base, type: 'permission-mode', permissionMode: preview(string(p.approval_policy), 80) || undefined };
    case 'compacted':
      return { ...base, type: 'system', subtype: 'compact_boundary' };
    case 'response_item': {
      if (p.type === 'message' && Array.isArray(p.content)) {
        const text = p.content.map((b: any) => string(b?.text)).filter(Boolean).join('\n');
        if (p.role === 'assistant') return assistant([{ type: 'text', text }]);
        if (p.role === 'user' && !/^<(?:environment_context|permissions instructions|INSTRUCTIONS)>|^# AGENTS\.md instructions/.test(text)) return user(text);
      }
      if (['function_call', 'custom_tool_call', 'local_shell_call'].includes(p.type)) {
        const id = scoped(string(p.call_id ?? p.id) || String(line));
        return assistant([{ type: 'tool_use', id, ...tool(string(p.name) || 'local_shell', p.arguments ?? p.input ?? p.action) }]);
      }
      if (['function_call_output', 'custom_tool_call_output'].includes(p.type) && p.call_id) {
        const content = typeof p.output === 'string' ? p.output : JSON.stringify(p.output ?? '');
        const denied = /^(?:user rejected|rejected by user|approval denied)/i.test(content);
        const failed = p.is_error === true || p.status === 'failed' || commandFailed(content);
        return { ...user([{ type: 'tool_result', tool_use_id: scoped(p.call_id), content, is_error: failed }]), toolDenialKind: denied ? 'rejected' : undefined };
      }
      break;
    }
    case 'event_msg': {
      if (p.type === 'error') return { ...assistant([{ type: 'text', text: string(p.message) }]), isApiErrorMessage: true, error: 'codex_error' };
      if (p.type === 'task_started') state.turnStart = Date.parse(rec.timestamp);
      if (p.type === 'task_complete') {
        const durationMs = Number.isSafeInteger(p.duration_ms) ? count(p.duration_ms) : state.turnStart ? Math.max(0, Date.parse(rec.timestamp) - state.turnStart) : null;
        delete state.turnStart;
        return { ...base, type: 'system', subtype: 'turn_duration', durationMs, timeToFirstTokenMs: p.time_to_first_token_ms };
      }
      // event_msg also mirrors text and tool outputs. Only response_item owns those.
      if (p.type === 'token_count' && p.info?.last_token_usage) {
        return usage(p.info.last_token_usage, p.info.total_token_usage?.total_tokens);
      }
      break;
    }
    default:
      return { ...base, type: 'codex:' + preview(string(rec.type), 80) };
  }
  return { ...base, type: 'system' };
}
