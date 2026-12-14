import cors from 'cors';
import express from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { loadConfig, verifyToken } from './config.js';
import { registerIdeTools } from './tools.js';

const config = loadConfig();
const app = express();

app.set('trust proxy', 1);
app.use(cors({ origin: '*', exposedHeaders: ['Mcp-Session-Id'] }));
app.use(express.json({ limit: '4mb' }));

// Active Legacy SSE sessions: sessionId -> { transport, server }
const sseSessions = new Map();

function createMcpInstance() {
  const server = new McpServer(
    {
      name: 'fs-mcp-ide',
      version: '1.0.0',
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );
  registerIdeTools(server, config);
  return server;
}

function authMiddleware(req, res, next) {
  const headerToken =
    req.headers.authorization ||
    req.headers['x-api-key'] ||
    (typeof req.query.token === 'string' ? req.query.token : '');

  if (verifyToken(config.token, headerToken)) {
    return next();
  }

  const ts = new Date().toLocaleTimeString('fr-FR');
  console.warn(`[${ts}] ⛔ Requête refusée (token manquant ou invalide) : ${req.method} ${req.path}`);
  return res.status(401).json({
    jsonrpc: '2.0',
    error: {
      code: -32001,
      message: 'Unauthorized: invalid or missing Bearer token',
    },
    id: null,
  });
}

// Public health check (does NOT expose secrets or files)
app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    name: 'fs-mcp-ide',
    transports: ['sse (/sse + /messages)', 'streamable-http (/mcp)'],
  });
});

// ============================================================
// 1. Legacy MCP SSE Transport (GET /sse + POST /messages)
// ============================================================
app.get('/sse', authMiddleware, async (req, res) => {
  const ts = new Date().toLocaleTimeString('fr-FR');
  console.log(`[${ts}] 🔌 Nouvelle connexion SSE`);

  // Keep-alive headers for proxies/Cloudflare Tunnel
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');

  const transport = new SSEServerTransport('/messages', res);
  const server = createMcpInstance();
  sseSessions.set(transport.sessionId, { transport, server });

  const keepAlive = setInterval(() => {
    if (!res.writableEnded) {
      res.write(': keepalive\n\n');
    }
  }, 20_000);

  res.on('close', () => {
    clearInterval(keepAlive);
    sseSessions.delete(transport.sessionId);
    server.close().catch(() => {});
    const endTs = new Date().toLocaleTimeString('fr-FR');
    console.log(`[${endTs}] 🔌 Session SSE fermée (${transport.sessionId.slice(0, 8)})`);
  });

  try {
    await server.connect(transport);
  } catch (err) {
    clearInterval(keepAlive);
    sseSessions.delete(transport.sessionId);
    console.error('Erreur connexion SSE :', err);
    if (!res.headersSent) {
      res.status(500).end('SSE connection error');
    }
  }
});

app.post('/messages', authMiddleware, async (req, res) => {
  const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId : '';
  const session = sseSessions.get(sessionId);

  if (!session) {
    return res.status(404).json({
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message: 'Session SSE introuvable ou expirée.',
      },
      id: req.body?.id ?? null,
    });
  }

  try {
    await session.transport.handlePostMessage(req, res, req.body);
  } catch (err) {
    console.error('Erreur handlePostMessage :', err);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Internal server error' },
        id: req.body?.id ?? null,
      });
    }
  }
});

// ============================================================
// 2. Modern MCP Streamable HTTP Transport (POST /mcp & POST /sse fallback)
// ============================================================
async function handleStreamableHttp(req, res) {
  const server = createMcpInstance();
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless: ultra-résilient derrière un tunnel
  });

  res.on('close', () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error('Erreur Streamable HTTP :', err);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Internal server error' },
        id: req.body?.id ?? null,
      });
    }
  }
}

app.post('/mcp', authMiddleware, handleStreamableHttp);
// Fallback: si un client tente Streamable HTTP directement sur /sse
app.post('/sse', authMiddleware, handleStreamableHttp);

app.get('/mcp', authMiddleware, (_req, res) => {
  res.status(405).set('Allow', 'POST').json({
    jsonrpc: '2.0',
    error: { code: -32000, message: 'Method Not Allowed. Use POST /mcp or GET /sse.' },
    id: null,
  });
});

app.delete('/mcp', authMiddleware, (_req, res) => {
  res.status(200).json({ ok: true });
});

app.listen(config.port, '127.0.0.1', () => {
  console.log('');
  console.log('==============================================================');
  console.log('  🚀 France Student IA — Serveur MCP IDE Local prêt !');
  console.log('==============================================================');
  console.log(`  📁 Workspace     : ${config.workspace}`);
  console.log(`  🌐 Local SSE     : http://127.0.0.1:${config.port}/sse`);
  console.log(`  🌐 Local HTTP    : http://127.0.0.1:${config.port}/mcp`);
  console.log(`  🔒 Mode commandes: ${config.commandMode}`);
  console.log(`  🔑 Bearer Token  : ${config.token}`);
  console.log(`  ⚙️  Config        : ${config.configPath}`);
  console.log('==============================================================');
  console.log('  En attente des appels de France Student IA...');
  console.log('');
});
