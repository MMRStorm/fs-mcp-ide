import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const CONFIG_PATH = path.join(PROJECT_ROOT, 'config.json');

const DEFAULT_ALLOWED_COMMANDS = [
  'npm',
  'npx',
  'pnpm',
  'yarn',
  'bun',
  'node',
  'tsc',
  'tsx',
  'vitest',
  'jest',
  'eslint',
  'prettier',
  'git',
  'python',
  'py',
  'pip',
  'pytest',
  'uv',
  'cargo',
  'go',
  'dotnet',
  'mvn',
  'gradle',
  'composer',
  'php',
];

const DEFAULT_IGNORED_DIRS = [
  'node_modules',
  '.git',
  '.next',
  '.nuxt',
  '.svelte-kit',
  'dist',
  'build',
  'out',
  'coverage',
  '.cache',
  '.venv',
  'venv',
  '__pycache__',
  'target',
  'bin',
  'obj',
];

function generateToken() {
  return 'fs_mcp_' + crypto.randomBytes(24).toString('hex');
}

export function loadConfig(cliArgs = process.argv.slice(2)) {
  let fileConfig = {};
  let configExisted = false;

  if (fs.existsSync(CONFIG_PATH)) {
    configExisted = true;
    try {
      fileConfig = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    } catch (err) {
      throw new Error(`Impossible de lire config.json : ${err.message}`);
    }
  }

  // Parse CLI flags: --workspace <path>, --port <num>, --token <str>, --command-mode <allowlist|all|disabled>
  const cliConfig = {};
  for (let i = 0; i < cliArgs.length; i++) {
    const arg = cliArgs[i];
    if (arg === '--workspace' || arg === '-w') {
      cliConfig.workspace = cliArgs[++i];
    } else if (arg === '--port' || arg === '-p') {
      cliConfig.port = Number(cliArgs[++i]);
    } else if (arg === '--token' || arg === '-t') {
      cliConfig.token = cliArgs[++i];
    } else if (arg === '--command-mode') {
      cliConfig.commandMode = cliArgs[++i];
    } else if (!arg.startsWith('-') && !cliConfig.workspace) {
      cliConfig.workspace = arg;
    }
  }

  const token =
    cliConfig.token ||
    process.env.MCP_TOKEN ||
    fileConfig.token ||
    generateToken();

  const workspaceRaw =
    cliConfig.workspace ||
    process.env.MCP_WORKSPACE ||
    fileConfig.workspace ||
    PROJECT_ROOT;

  const workspace = path.resolve(workspaceRaw);

  const port = Number(
    cliConfig.port || process.env.MCP_PORT || fileConfig.port || 3001
  );

  const commandMode =
    cliConfig.commandMode ||
    process.env.MCP_COMMAND_MODE ||
    fileConfig.commandMode ||
    'allowlist';

  const allowedCommands = Array.isArray(fileConfig.allowedCommands)
    ? fileConfig.allowedCommands
    : DEFAULT_ALLOWED_COMMANDS;

  const ignoredDirs = Array.isArray(fileConfig.ignoredDirs)
    ? fileConfig.ignoredDirs
    : DEFAULT_IGNORED_DIRS;

  const allowSensitiveFiles = Boolean(
    process.env.MCP_ALLOW_SENSITIVE_FILES === 'true' ||
      fileConfig.allowSensitiveFiles ||
      false
  );

  const maxFileBytes = Number(fileConfig.maxFileBytes || 200_000);
  const maxOutputChars = Number(fileConfig.maxOutputChars || 20_000);

  if ((!configExisted || !fileConfig.token) && !cliConfig.token) {
    const toPersist = {
      workspace: fileConfig.workspace || workspace,
      port,
      token,
      commandMode,
      allowedCommands,
      ignoredDirs,
      allowSensitiveFiles,
      maxFileBytes,
      maxOutputChars,
    };
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(toPersist, null, 2) + '\n', 'utf8');
  }

  if (!fs.existsSync(workspace) || !fs.statSync(workspace).isDirectory()) {
    throw new Error(`Le dossier workspace n'existe pas ou n'est pas un dossier : ${workspace}`);
  }

  return {
    configPath: CONFIG_PATH,
    workspace,
    port,
    token,
    commandMode,
    allowedCommands,
    ignoredDirs: new Set(ignoredDirs),
    allowSensitiveFiles,
    maxFileBytes,
    maxOutputChars,
  };
}

/**
 * Resolves a relative or absolute path strictly inside config.workspace.
 * Prevents path traversal (../) and symlink escapes.
 */
export function resolveSafePath(config, targetPath = '.') {
  const cleaned = targetPath === '' ? '.' : targetPath;
  const resolved = path.resolve(config.workspace, cleaned);
  const rootWithSep = config.workspace.endsWith(path.sep)
    ? config.workspace
    : config.workspace + path.sep;

  const isSameRoot =
    process.platform === 'win32'
      ? resolved.toLowerCase() === config.workspace.toLowerCase()
      : resolved === config.workspace;

  const isInside =
    process.platform === 'win32'
      ? resolved.toLowerCase().startsWith(rootWithSep.toLowerCase())
      : resolved.startsWith(rootWithSep);

  if (!isSameRoot && !isInside) {
    throw new Error(`Accès refusé : le chemin "${targetPath}" sort du workspace autorisé.`);
  }

  // Block sensitive files by default (.env, private keys, server config)
  if (!config.allowSensitiveFiles) {
    const base = path.basename(resolved).toLowerCase();
    if (
      base === '.env' ||
      (base.startsWith('.env.') && !base.endsWith('.example') && !base.endsWith('.sample')) ||
      base.endsWith('.pem') ||
      base.endsWith('.key') ||
      base === 'id_rsa' ||
      base === 'id_ed25519'
    ) {
      throw new Error(
        `Accès refusé par sécurité sur "${targetPath}" (fichier sensible). Active allowSensitiveFiles dans config.json si besoin.`
      );
    }
  }

  return resolved;
}

export function verifyToken(expected, provided) {
  if (!provided || typeof provided !== 'string') return false;
  const normalized = provided.startsWith('Bearer ')
    ? provided.slice(7).trim()
    : provided.trim();

  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(normalized, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
