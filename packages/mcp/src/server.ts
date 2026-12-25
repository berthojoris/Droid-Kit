import { createInterface } from 'node:readline';

import {
  DK_MCP_TOOL_DEFINITIONS,
  MCP_PACKAGE_VERSION,
  handleMcpToolRequest,
  type McpConfig,
} from './index.js';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseServerArgs = (argv: readonly string[]): McpConfig => {
  const enabled = argv.includes('--enabled');
  const projectIndex = argv.indexOf('--project');
  const candidate = projectIndex >= 0 ? argv[projectIndex + 1] : undefined;
  const projectRoot = candidate !== undefined ? candidate : process.cwd();
  return { enabled, projectRoot, readOnly: true };
};

const writeMessage = (message: Record<string, unknown>): void => {
  process.stdout.write(`${JSON.stringify(message)}\n`);
};

const main = async (): Promise<void> => {
  const config = parseServerArgs(process.argv.slice(2));
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

  for await (const line of rl) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      writeMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      continue;
    }
    if (!isRecord(parsed) || typeof parsed['method'] !== 'string') {
      writeMessage({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid Request' },
      });
      continue;
    }
    const method = parsed['method'];
    // JSON-RPC notifications carry no id and must never be answered.
    if (!('id' in parsed)) continue;
    const id = parsed['id'] ?? null;

    if (method === 'initialize') {
      writeMessage({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'dk-mcp', version: MCP_PACKAGE_VERSION },
        },
      });
      continue;
    }

    if (method === 'tools/list') {
      writeMessage({
        jsonrpc: '2.0',
        id,
        result: {
          tools: DK_MCP_TOOL_DEFINITIONS,
        },
      });
      continue;
    }

    if (method === 'tools/call') {
      const params = isRecord(parsed['params']) ? parsed['params'] : {};
      const toolName = params['name'];
      const toolArgs = isRecord(params['arguments']) ? params['arguments'] : {};
      const response = await handleMcpToolRequest(config, {
        ...toolArgs,
        tool: toolName,
        projectRoot: toolArgs['projectRoot'] ?? config.projectRoot,
      });
      writeMessage({
        jsonrpc: '2.0',
        id,
        result: {
          isError: !response.ok,
          content: [{ type: 'text', text: JSON.stringify(response) }],
        },
      });
      continue;
    }

    writeMessage({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  }
};

void main();
