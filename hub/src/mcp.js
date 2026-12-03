// The hub's MCP endpoint (stage 3): JSON-RPC over one POST, enough of the protocol for `agy` to list
// and call the read-only tools in hub-tools.js. No SDK, no sessions, no streaming: every reply is a
// single JSON object. Only the home assistant's agy calls it (`agy mcp add … hub <url>`).
import { config } from './config.js';
import { bearer, tokenMatches } from './bearer-auth.js';

const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
const text = (t, isError = false) => ({ content: [{ type: 'text', text: t }], isError });

/** One JSON-RPC message → its response, or null for a notification (answer HTTP 202). Never throws. */
export async function handleMcp(message, tools) {
  if (!message || typeof message !== 'object' || typeof message.method !== 'string') {
    return fail(null, -32600, 'Invalid Request');
  }
  const { id, method, params } = message;
  if (id === undefined || id === null) return null;
  switch (method) {
    case 'initialize':
      return ok(id, {
        protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'cloud-claude-hub', version: config.version },
      });
    case 'ping':
      return ok(id, {});
    case 'tools/list':
      return ok(id, { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case 'tools/call': {
      const tool = tools.find((t) => t.name === params?.name);
      if (!tool) return ok(id, text(`Unknown tool: ${params?.name}`, true));
      try {
        const r = await tool.call(params?.arguments && typeof params.arguments === 'object' ? params.arguments : {});
        return ok(id, text(String(r?.text ?? ''), Boolean(r?.isError)));
      } catch (err) {
        return ok(id, text(`Tool failed: ${err?.message || err}`, true));
      }
    }
    default:
      return fail(id, -32601, `Method not found: ${method}`);
  }
}

/** The POST /mcp route. `token` is HUB_MCP_TOKEN: an empty one refuses everyone. */
export function mcpHandler({ tools, token }) {
  return async (req, res) => {
    if (!token || !tokenMatches(bearer(req.headers?.authorization), token)) return res.status(401).json({ error: 'unauthorized' });
    const reply = await handleMcp(req.body, tools);
    if (reply === null) return res.status(202).end();
    return res.json(reply);
  };
}
