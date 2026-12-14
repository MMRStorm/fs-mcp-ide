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

function isDirectLocalhost(req) {
  const host = String(req.headers.host || '').toLowerCase();
  const isLocalHostHeader =
    host === `127.0.0.1:${config.port}` || host === `localhost:${config.port}`;
  const hasProxyHeaders = Boolean(
    req.headers['cf-ray'] ||
      req.headers['cf-connecting-ip'] ||
      req.headers['x-forwarded-for'] ||
      req.headers['x-forwarded-host']
  );
  const remote = req.socket?.remoteAddress || '';
  const isLoopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  return isLocalHostHeader && !hasProxyHeaders && isLoopback;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Localhost-only 1-click setup page (returns plain JSON without secrets if reached via tunnel)
app.get('/', (req, res) => {
  if (!isDirectLocalhost(req)) {
    return res.json({ status: 'ok', name: 'fs-mcp-ide' });
  }

  const publicUrl = process.env.MCP_PUBLIC_URL || '';
  const sseUrl = publicUrl ? `${publicUrl}/sse` : `http://127.0.0.1:${config.port}/sse`;
  const systemPrompt = `Tu es connecté à mon projet local via le serveur MCP mon_ide_local.
Règles de travail :
1. Commence par appeler workspace_info ou list_files pour comprendre le projet avant de coder.
2. Lis toujours un fichier avec read_file avant de le modifier.
3. Applique tes modifications directement avec edit_file (ou write_file pour les nouveaux fichiers) au lieu de me demander de copier-coller.
4. Après tes modifications, lance les vérifications/tests avec run_command et vérifie le résultat avec git_status_diff.
5. Sois concis dans tes réponses et résume simplement les fichiers modifiés.`;

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>France Student IA — MCP IDE Local</title>
  <style>
    body { font-family: system-ui, -apple-system, Segoe UI, sans-serif; background: #090d16; color: #e5e7eb; margin: 0; padding: 32px 16px; }
    .wrap { max-width: 720px; margin: 0 auto; }
    .card { background: #111827; border: 1px solid #1f2937; border-radius: 14px; padding: 20px; margin-bottom: 16px; }
    h1 { font-size: 1.4rem; margin: 0 0 8px; }
    h2 { font-size: 1rem; margin: 0 0 12px; color: #93c5fd; }
    p, li { color: #9ca3af; font-size: 0.92rem; line-height: 1.5; }
    .row { display: flex; gap: 8px; align-items: center; margin-top: 8px; }
    input, textarea { flex: 1; background: #030712; color: #f9fafb; border: 1px solid #374151; border-radius: 8px; padding: 10px 12px; font-family: ui-monospace, Consolas, monospace; font-size: 0.85rem; }
    textarea { width: 100%; box-sizing: border-box; min-height: 130px; resize: vertical; }
    button { background: #2563eb; color: #fff; border: 0; border-radius: 8px; padding: 10px 14px; font-weight: 600; cursor: pointer; white-space: nowrap; }
    button:hover { background: #1d4ed8; }
    .badge { display: inline-block; background: #064e3b; color: #6ee7b7; border-radius: 999px; padding: 3px 10px; font-size: 0.78rem; font-weight: 600; }
    .warn { background: #78350f; color: #fde68a; }
    code { background: #1f2937; padding: 2px 6px; border-radius: 5px; color: #e5e7eb; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <span class="badge ${publicUrl ? '' : 'warn'}">${publicUrl ? '● Tunnel HTTPS actif' : '● Mode local uniquement (pas de tunnel)'}</span>
      <h1>France Student IA — MCP IDE Local</h1>
      <p>Workspace actif : <code>${escapeHtml(config.workspace)}</code> · Mode commandes : <code>${escapeHtml(config.commandMode)}</code></p>
      <p style="margin-bottom:0">Cette page n’est accessible que depuis ton PC (bloquée sur le tunnel public).</p>
    </div>

    <div class="card">
      <h2>1. À coller dans France Student IA → Paramètres → MCP</h2>
      <p><strong>Nom du serveur :</strong></p>
      <div class="row">
        <input id="name" readonly value="mon_ide_local" />
        <button onclick="copyEl('name', this)">Copier</button>
      </div>
      <p style="margin-top:14px"><strong>URL du serveur (Étape 1) :</strong></p>
      <div class="row">
        <input id="url" readonly value="${escapeHtml(sseUrl)}" />
        <button onclick="copyEl('url', this)">Copier</button>
      </div>
      <p style="margin-top:14px"><strong>Bearer Token (Étape 2 — Authentification) :</strong></p>
      <div class="row">
        <input id="token" readonly value="${escapeHtml(config.token)}" />
        <button onclick="copyEl('token', this)">Copier</button>
      </div>
    </div>

    <div class="card">
      <h2>2. Instructions personnalisées (optionnel, recommandé)</h2>
      <p>Crée un Projet dans France Student IA et colle ce texte pour qu’il modifie tes fichiers automatiquement :</p>
      <textarea id="prompt" readonly>${escapeHtml(systemPrompt)}</textarea>
      <div class="row" style="justify-content:flex-end">
        <button onclick="copyEl('prompt', this)">Copier le prompt</button>
      </div>
    </div>
  </div>
  <script>
    function copyEl(id, btn) {
      const el = document.getElementById(id);
      navigator.clipboard.writeText(el.value);
      const old = btn.textContent;
      btn.textContent = 'Copié !';
      setTimeout(() => btn.textContent = old, 1500);
    }
  </script>
</body>
</html>`);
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
