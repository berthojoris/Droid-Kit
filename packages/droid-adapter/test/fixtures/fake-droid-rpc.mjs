// Minimal stand-in for `droid exec --input-format stream-jsonrpc`.
// It speaks only the documented framing and is driven by the prompt text, so
// integration tests exercise the real child-process and line-framing path.
import process from 'node:process';

const API_VERSION = '1.0.0';
let buffer = '';
let selectedPermission = '';
let initParams = {};

const send = (message) => {
  process.stdout.write(
    `${JSON.stringify({ jsonrpc: '2.0', factoryApiVersion: API_VERSION, ...message })}\n`,
  );
};

const respond = (id, result) => {
  send({ type: 'response', id, result });
};

const fail = (id, code, message) => {
  send({ type: 'response', id, error: { code, message } });
};

const notify = (notification) => {
  send({
    type: 'notification',
    method: 'droid.session_notification',
    params: { sessionId: 'sess_fixture', notification },
  });
};

const complete = (reason) => {
  notify({
    type: 'agent_turn_completed',
    reason,
    tokenUsage: { inputTokens: 11, outputTokens: 7 },
  });
};

const handle = (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    process.stderr.write('fixture received malformed json\n');
    return;
  }
  if (message === null || typeof message !== 'object') return;

  if (message.type === 'response' && message.id === 'perm-1') {
    selectedPermission = message.result?.selectedOption ?? 'none';
    notify({
      type: 'create_message',
      message: {
        id: 'perm-message',
        role: 'assistant',
        content: [{ type: 'text', text: `selected:${selectedPermission}` }],
      },
    });
    complete('completed');
    return;
  }

  if (message.type !== 'request') return;

  if (message.method === 'droid.initialize_session') {
    if (process.env.OMD_FIXTURE_MODE === 'initialize-hold') return;
    initParams = message.params ?? {};
    respond(message.id, { sessionId: 'sess_fixture', protocolVersion: '1.509.0' });
    return;
  }
  if (message.method === 'droid.load_session') {
    respond(message.id, { sessionId: message.params?.sessionId ?? 'sess_fixture' });
    return;
  }
  if (message.method === 'droid.update_session_settings') {
    respond(message.id, {});
    return;
  }
  if (message.method === 'droid.interrupt_session') {
    respond(message.id, {});
    complete('cancelled');
    return;
  }
  if (message.method !== 'droid.add_user_message') {
    fail(message.id, -32601, `unexpected method ${String(message.method)}`);
    return;
  }

  const text = String(message.params?.text ?? '');
  const scenario = text.startsWith('scenario:') ? text.slice('scenario:'.length) : 'happy';
  respond(message.id, {});

  if (scenario === 'happy') {
    setTimeout(() => {
      notify({
        type: 'assistant_text_delta',
        messageId: 'msg-1',
        textDelta: 'hello ',
      });
      notify({
        type: 'assistant_text_delta',
        messageId: 'msg-1',
        textDelta: 'from fixture',
      });
      notify({ type: 'assistant_text_complete', messageId: 'msg-1' });
      notify({
        type: 'tool_call',
        toolUse: { id: 'tool-1', name: 'Read' },
      });
      notify({ type: 'tool_result', toolUseId: 'tool-1', isError: false });
      complete('completed');
    }, 5);
    return;
  }

  if (scenario === 'permission') {
    setTimeout(() => {
      send({
        type: 'request',
        id: 'perm-1',
        method: 'droid.request_permission',
        params: {
          toolName: 'Bash',
          options: ['proceed_once', 'cancel'],
        },
      });
    }, 5);
    return;
  }

  if (scenario === 'settings') {
    notify({
      type: 'create_message',
      message: {
        id: 'settings-message',
        role: 'assistant',
        content: [{ type: 'text', text: JSON.stringify(initParams) }],
      },
    });
    complete('completed');
    return;
  }

  if (scenario === 'protocol-error') {
    setTimeout(() => {
      process.stdout.write('{broken json\n');
    }, 5);
    return;
  }

  if (scenario === 'exit-before-result') {
    setTimeout(() => {
      process.exit(0);
    }, 5);
    return;
  }

  if (scenario === 'hold') return;

  fail(message.id, -32602, `unknown scenario ${scenario}`);
};

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let index = buffer.indexOf('\n');
  while (index >= 0) {
    const line = buffer.slice(0, index).replace(/\r$/, '');
    buffer = buffer.slice(index + 1);
    if (line.length > 0) handle(line);
    index = buffer.indexOf('\n');
  }
});
process.stdin.on('end', () => {
  if (buffer.length > 0) handle(buffer);
});
