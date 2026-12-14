import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const PORT = 3499;
const TEST_TOKEN = 'test_secret_token_123456';
const WORKSPACE = process.cwd();

const serverProc = spawn(
  process.execPath,
  ['src/server.js', '--port', String(PORT), '--token', TEST_TOKEN, '--workspace', WORKSPACE],
  { stdio: ['ignore', 'pipe', 'pipe'] }
);

let logs = '';
serverProc.stdout.on('data', (d) => (logs += d.toString()));
serverProc.stderr.on('data', (d) => (logs += d.toString()));

async function waitForHealth() {
  for (let i = 0; i < 30; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/health`);
      if (r.ok) return await r.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Server did not start in time.\n' + logs);
}

try {
  const health = await waitForHealth();
  console.log('1. Health OK:', JSON.stringify(health));

  // Test 1b: Local setup page works directly on localhost
  const localPage = await fetch(`http://127.0.0.1:${PORT}/`);
  const localHtml = await localPage.text();
  if (!localHtml.includes(TEST_TOKEN)) {
    throw new Error('Local setup page should display token on direct localhost');
  }
  console.log('1b. Direct localhost setup page OK');

  // Test 1c: Proxied request (simulating Cloudflare tunnel) must NEVER expose token
  const proxiedPage = await fetch(`http://127.0.0.1:${PORT}/`, {
    headers: { 'cf-ray': 'fake-ray-123', 'x-forwarded-for': '8.8.8.8' },
  });
  const proxiedText = await proxiedPage.text();
  if (proxiedText.includes(TEST_TOKEN)) {
    throw new Error('SECURITY FAILURE: token leaked when proxy headers present!');
  }
  console.log('1c. Proxy/tunnel secret protection OK');

  // Test 2: Unauthorized request should be 401
  const unauth = await fetch(`http://127.0.0.1:${PORT}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  if (unauth.status !== 401) {
    throw new Error(`Expected 401 for unauth request, got ${unauth.status}`);
  }
  console.log('2. Auth protection OK (401)');

  // Test 3: Streamable HTTP client
  const httpClient = new Client({ name: 'test-http', version: '1.0.0' });
  const httpTransport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${PORT}/mcp`),
    {
      requestInit: {
        headers: { Authorization: `Bearer ${TEST_TOKEN}` },
      },
    }
  );
  await httpClient.connect(httpTransport);
  const httpTools = await httpClient.listTools();
  console.log(`3. Streamable HTTP OK (${httpTools.tools.length} tools)`);

  // Call workspace_info
  const wsRes = await httpClient.callTool({ name: 'workspace_info', arguments: {} });
  if (wsRes.isError) throw new Error('workspace_info failed: ' + JSON.stringify(wsRes));
  console.log('4. workspace_info OK');

  // Test path traversal protection
  const escapeRes = await httpClient.callTool({
    name: 'read_file',
    arguments: { path: '../../Windows/win.ini' },
  });
  if (!escapeRes.isError) {
    throw new Error('Path traversal should have been blocked!');
  }
  console.log('5. Path traversal blocked OK:', escapeRes.content[0].text);

  await httpClient.close();

  // Test 4: Legacy SSE client (what France Student IA's /sse placeholder suggests)
  const sseClient = new Client({ name: 'test-sse', version: '1.0.0' });
  const sseTransport = new SSEClientTransport(new URL(`http://127.0.0.1:${PORT}/sse`), {
    eventSourceInit: {
      fetch: (url, init) =>
        fetch(url, {
          ...init,
          headers: {
            ...(init?.headers || {}),
            Authorization: `Bearer ${TEST_TOKEN}`,
          },
        }),
    },
    requestInit: {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    },
  });
  await sseClient.connect(sseTransport);
  const sseTools = await sseClient.listTools();
  console.log(`6. Legacy SSE (/sse + /messages) OK (${sseTools.tools.length} tools)`);

  const searchRes = await sseClient.callTool({
    name: 'search_text',
    arguments: { query: 'SSEServerTransport', path: 'src' },
  });
  if (searchRes.isError || !searchRes.content[0].text.includes('src/server.js')) {
    throw new Error('search_text failed: ' + JSON.stringify(searchRes));
  }
  console.log('7. search_text via SSE OK');

  await sseClient.close();
  console.log('\nALL TESTS PASSED!');
} catch (err) {
  console.error('TEST FAILED:', err);
  console.error('SERVER LOGS:\n', logs);
  process.exitCode = 1;
} finally {
  serverProc.kill();
}
