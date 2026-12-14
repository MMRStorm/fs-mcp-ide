import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const BIN_DIR = path.join(PROJECT_ROOT, 'bin');

function findCloudflared() {
  const localBin = path.join(
    BIN_DIR,
    process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'
  );
  if (fs.existsSync(localBin)) return localBin;

  const checkCmd = process.platform === 'win32' ? 'where.exe' : 'which';
  const res = spawnSync(checkCmd, ['cloudflared'], { encoding: 'utf8' });
  if (res.status === 0 && res.stdout.trim()) {
    return res.stdout.trim().split(/\r?\n/)[0];
  }

  if (process.platform === 'win32') {
    const winDefault = 'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe';
    if (fs.existsSync(winDefault)) return winDefault;
  }

  return null;
}

function getCloudflaredDownloadUrl() {
  const base = 'https://github.com/cloudflare/cloudflared/releases/latest/download/';
  if (process.platform === 'win32') {
    return process.arch === 'ia32'
      ? `${base}cloudflared-windows-386.exe`
      : `${base}cloudflared-windows-amd64.exe`;
  }
  if (process.platform === 'linux') {
    if (process.arch === 'arm64') return `${base}cloudflared-linux-arm64`;
    return `${base}cloudflared-linux-amd64`;
  }
  return null; // macOS uses brew or tgz
}

function downloadFile(url, destPath) {
  return new Promise((resolve, reject) => {
    const request = (currentUrl, redirects = 0) => {
      if (redirects > 5) return reject(new Error('Trop de redirections'));
      https
        .get(currentUrl, { headers: { 'User-Agent': 'fs-mcp-ide' } }, (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            return request(res.headers.location, redirects + 1);
          }
          if (res.statusCode !== 200) {
            res.resume();
            return reject(new Error(`Erreur HTTP ${res.statusCode} lors du téléchargement`));
          }
          fs.mkdirSync(path.dirname(destPath), { recursive: true });
          const tmpPath = destPath + '.tmp';
          const file = fs.createWriteStream(tmpPath);
          res.pipe(file);
          file.on('finish', () => {
            file.close(() => {
              fs.renameSync(tmpPath, destPath);
              if (process.platform !== 'win32') {
                fs.chmodSync(destPath, 0o755);
              }
              resolve(destPath);
            });
          });
          file.on('error', (err) => {
            fs.rmSync(tmpPath, { force: true });
            reject(err);
          });
        })
        .on('error', reject);
    };
    request(url);
  });
}

function openWindowsFolderPicker(initialDir) {
  if (process.platform !== 'win32') return null;
  const escapedInit = (initialDir || '').replace(/'/g, "''");
  const psScript = `
    Add-Type -AssemblyName System.Windows.Forms
    $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
    $dialog.Description = 'Choisis le dossier de ton projet a connecter a France Student IA'
    $dialog.UseDescriptionForTitle = $true
    if (Test-Path '${escapedInit}') { $dialog.SelectedPath = '${escapedInit}' }
    $result = $dialog.ShowDialog()
    if ($result -eq [System.Windows.Forms.DialogResult]::OK) {
      Write-Output $dialog.SelectedPath
    }
  `;
  const res = spawnSync('powershell.exe', ['-NoProfile', '-STA', '-Command', psScript], {
    encoding: 'utf8',
  });
  const selected = (res.stdout || '').trim();
  return selected || null;
}

async function pickWorkspaceInteractive(currentConfig, cliHadWorkspace) {
  if (cliHadWorkspace) return currentConfig.workspace;
  if (!process.stdin.isTTY) return currentConfig.workspace;

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const isDefaultSelf =
      path.resolve(currentConfig.workspace).toLowerCase() === PROJECT_ROOT.toLowerCase();

    console.log('');
    console.log('==============================================================');
    console.log('  📁 Choix du dossier projet (workspace)');
    console.log('==============================================================');

    if (isDefaultSelf) {
      console.log('  Aucun dossier projet configuré pour le moment.');
      if (process.platform === 'win32') {
        const answer = (
          await rl.question('  Appuie sur [Entrée] pour ouvrir le sélecteur de dossier (ou colle un chemin) : ')
        ).trim();
        if (answer) {
          return path.resolve(answer.replace(/^["']|["']$/g, ''));
        }
        const picked = openWindowsFolderPicker(process.env.USERPROFILE || PROJECT_ROOT);
        if (picked) return picked;
        console.log(`  Aucun dossier choisi → utilisation de : ${currentConfig.workspace}`);
        return currentConfig.workspace;
      } else {
        const answer = (
          await rl.question(`  Chemin de ton dossier projet [Entrée = ${currentConfig.workspace}] : `)
        ).trim();
        return answer ? path.resolve(answer.replace(/^["']|["']$/g, '')) : currentConfig.workspace;
      }
    } else {
      console.log(`  Dernier projet utilisé : ${currentConfig.workspace}`);
      const answer = (
        await rl.question('  [Entrée] garder ce dossier | [c] en choisir un autre | ou colle un chemin : ')
      ).trim();

      if (!answer) return currentConfig.workspace;
      if (answer.toLowerCase() === 'c') {
        if (process.platform === 'win32') {
          const picked = openWindowsFolderPicker(currentConfig.workspace);
          if (picked) return picked;
        } else {
          const newPath = (await rl.question('  Nouveau chemin du dossier projet : ')).trim();
          if (newPath) return path.resolve(newPath.replace(/^["']|["']$/g, ''));
        }
        return currentConfig.workspace;
      }
      return path.resolve(answer.replace(/^["']|["']$/g, ''));
    }
  } finally {
    rl.close();
  }
}

async function ensureCloudflared() {
  let cfPath = findCloudflared();
  if (cfPath) return cfPath;

  const url = getCloudflaredDownloadUrl();
  if (!url) {
    console.log('\n⚠️  cloudflared introuvable.');
    if (process.platform === 'darwin') {
      console.log('   Installe-le avec : brew install cloudflared');
    }
    return null;
  }

  console.log('\n🌐 cloudflared n’est pas encore installé (nécessaire pour le tunnel HTTPS gratuit).');
  if (process.stdin.isTTY) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const ans = (
      await rl.question('   Télécharger automatiquement le binaire officiel Cloudflare dans ./bin/ ? [O/n] : ')
    )
      .trim()
      .toLowerCase();
    rl.close();
    if (ans === 'n' || ans === 'non') return null;
  }

  const dest = path.join(
    BIN_DIR,
    process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'
  );
  console.log('   Téléchargement en cours (environ 35 Mo, une seule fois)...');
  try {
    await downloadFile(url, dest);
    console.log('   ✅ cloudflared prêt !\n');
    return dest;
  } catch (err) {
    console.error(`   ❌ Échec du téléchargement : ${err.message}`);
    console.log('   Tu peux l’installer manuellement avec : winget install Cloudflare.cloudflared\n');
    return null;
  }
}

function saveWorkspaceToConfig(configPath, workspace) {
  try {
    if (!fs.existsSync(configPath)) return;
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    raw.workspace = workspace;
    fs.writeFileSync(configPath, JSON.stringify(raw, null, 2) + '\n', 'utf8');
  } catch {
    // Non-blocking
  }
}

function startTunnel(cfPath, port) {
  return new Promise((resolve) => {
    const proc = spawn(
      cfPath,
      ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate'],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );

    let resolved = false;
    const timeout = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        resolve({ proc, url: null });
      }
    }, 15_000);

    const onData = (chunk) => {
      const text = chunk.toString();
      const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (match && !resolved) {
        resolved = true;
        clearTimeout(timeout);
        resolve({ proc, url: match[0] });
      }
    };

    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('exit', () => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timeout);
        resolve({ proc: null, url: null });
      }
    });
  });
}

function copyToClipboard(text) {
  if (process.platform === 'win32') {
    spawnSync('clip.exe', [], { input: text, encoding: 'utf8' });
    return true;
  }
  if (process.platform === 'darwin') {
    const r = spawnSync('pbcopy', [], { input: text, encoding: 'utf8' });
    return r.status === 0;
  }
  return false;
}

async function main() {
  const cliArgs = process.argv.slice(2);
  const noTunnel = cliArgs.includes('--no-tunnel');
  const filteredArgs = cliArgs.filter((a) => a !== '--no-tunnel');

  const cliHadWorkspace = filteredArgs.some(
    (arg, idx) =>
      arg === '--workspace' ||
      arg === '-w' ||
      (!arg.startsWith('-') && (idx === 0 || !['--port', '-p', '--token', '-t', '--command-mode'].includes(filteredArgs[idx - 1])))
  );

  const initialConfig = loadConfig(filteredArgs);
  const chosenWorkspace = await pickWorkspaceInteractive(initialConfig, cliHadWorkspace);

  if (!fs.existsSync(chosenWorkspace) || !fs.statSync(chosenWorkspace).isDirectory()) {
    console.error(`\n❌ Dossier introuvable : ${chosenWorkspace}`);
    process.exit(1);
  }

  saveWorkspaceToConfig(initialConfig.configPath, chosenWorkspace);

  let tunnelProc = null;
  let publicUrl = null;

  if (!noTunnel) {
    const cfPath = await ensureCloudflared();
    if (cfPath) {
      console.log('🔗 Ouverture du tunnel HTTPS Cloudflare...');
      const tunnel = await startTunnel(cfPath, initialConfig.port);
      tunnelProc = tunnel.proc;
      publicUrl = tunnel.url;
    }
  }

  const env = {
    ...process.env,
    MCP_WORKSPACE: chosenWorkspace,
    MCP_PORT: String(initialConfig.port),
    MCP_PUBLIC_URL: publicUrl || '',
  };

  const serverProc = spawn(process.execPath, [path.join(__dirname, 'server.js'), ...filteredArgs, '--workspace', chosenWorkspace], {
    stdio: 'inherit',
    env,
  });

  if (publicUrl) {
    const sseUrl = `${publicUrl}/sse`;
    const copied = copyToClipboard(sseUrl);
    setTimeout(() => {
      console.log('==============================================================');
      console.log('  ✅ PRÊT À CONNECTER DANS FRANCE STUDENT IA (Paramètres → MCP)');
      console.log('==============================================================');
      console.log(`  1. Nom            : mon_ide_local`);
      console.log(`  2. URL du serveur : ${sseUrl}${copied ? '  (copiée !)' : ''}`);
      console.log(`  3. Bearer Token   : ${initialConfig.token}`);
      console.log('--------------------------------------------------------------');
      console.log(`  💡 Page d’aide 1-clic (copier URL/Token/Prompt) :`);
      console.log(`     http://127.0.0.1:${initialConfig.port}`);
      console.log('==============================================================');
      console.log('  Appuie sur Ctrl+C pour tout arrêter proprement.');
      console.log('');
    }, 400);
  }

  const cleanup = () => {
    if (tunnelProc && !tunnelProc.killed) {
      tunnelProc.kill();
    }
    if (serverProc && !serverProc.killed) {
      serverProc.kill();
    }
  };

  process.on('SIGINT', () => {
    console.log('\n🛑 Arrêt du serveur MCP et fermeture du tunnel...');
    cleanup();
    process.exit(0);
  });

  process.on('SIGTERM', () => {
    cleanup();
    process.exit(0);
  });

  serverProc.on('exit', (code) => {
    if (tunnelProc && !tunnelProc.killed) tunnelProc.kill();
    process.exit(code ?? 0);
  });
}

main().catch((err) => {
  console.error('❌ Erreur fatale :', err.message);
  process.exit(1);
});
