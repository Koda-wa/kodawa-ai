/* global process */
// A stand-in agent app for tests: speaks the Agent Client Protocol over stdio like `agy acp` does.
let buf = '';
let nextId = 1000;
const asks = new Map();
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
const update = (sessionId, u) => out({ method: 'session/update', params: { sessionId, update: u } });
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (!m.method && asks.has(m.id)) {
      asks.get(m.id)(m.result);
      asks.delete(m.id);
      continue;
    }
    if (m.method === 'initialize') out({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
    else if (m.method === 'session/new')
      out({ id: m.id, result: { sessionId: 's1', models: { availableModels: [{ modelId: 'fast', name: 'Fast model' }], currentModelId: 'fast' }, modes: { availableModes: [{ id: 'default' }, { id: 'auto' }] } } });
    else if (m.method === 'session/set_model' || m.method === 'session/set_mode') out({ id: m.id, result: {} });
    else if (m.method === 'session/prompt') {
      const text = m.params.prompt.map((p) => p.text ?? '').join(' ');
      update('s1', { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read note.txt', kind: 'read', status: 'in_progress' });
      update('s1', { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' });
      const id = ++nextId;
      asks.set(id, (result) => {
        const picked = result?.outcome?.optionId ?? 'none';
        update('s1', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `picked ${picked}; ` } });
        update('s1', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `heard: ${text.slice(-20)}` } });
        out({ id: m.id, result: { stopReason: 'end_turn', usage: { inputTokens: 120, outputTokens: 8, cachedReadTokens: 20 } } });
      });
      out({ id, method: 'session/request_permission', params: { sessionId: 's1', toolCall: { toolCallId: 't2', title: 'Run npm test' }, options: [{ optionId: 'yes', name: 'Allow once', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] } });
    }
  }
});
