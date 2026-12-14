import { exec } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { resolveSafePath } from './config.js';

const execAsync = promisify(exec);

function truncate(text, maxChars) {
  if (text.length <= maxChars) return text;
  const omitted = text.length - maxChars;
  return `${text.slice(0, maxChars)}\n\n... [tronqué : ${omitted} caractères supplémentaires]`;
}

function toPosixRelative(workspace, fullPath) {
  const rel = path.relative(workspace, fullPath);
  return rel === '' ? '.' : rel.split(path.sep).join('/');
}

function logTool(name, details = '') {
  const ts = new Date().toLocaleTimeString('fr-FR');
  console.log(`[${ts}] 🔧 ${name}${details ? ` — ${details}` : ''}`);
}

async function walkDir(config, dirPath, options, results, depth = 0) {
  if (depth > options.maxDepth || results.length >= options.maxEntries) return;

  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  entries.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  for (const entry of entries) {
    if (results.length >= options.maxEntries) break;
    if (entry.isDirectory() && config.ignoredDirs.has(entry.name)) continue;

    const fullPath = path.join(dirPath, entry.name);
    const relPath = toPosixRelative(config.workspace, fullPath);

    if (entry.isDirectory()) {
      results.push(`${relPath}/`);
      if (depth + 1 <= options.maxDepth) {
        await walkDir(config, fullPath, options, results, depth + 1);
      }
    } else {
      results.push(relPath);
    }
  }
}

async function searchInDir(config, dirPath, regex, maxResults, results) {
  if (results.length >= maxResults) return;

  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (results.length >= maxResults) break;
    if (entry.isDirectory()) {
      if (config.ignoredDirs.has(entry.name)) continue;
      await searchInDir(config, path.join(dirPath, entry.name), regex, maxResults, results);
      continue;
    }

    const fullPath = path.join(dirPath, entry.name);
    try {
      const stat = await fs.stat(fullPath);
      if (stat.size > config.maxFileBytes) continue;

      const buf = await fs.readFile(fullPath);
      // Skip likely binary files
      if (buf.includes(0)) continue;

      const text = buf.toString('utf8');
      const lines = text.split(/\r?\n/);
      const relPath = toPosixRelative(config.workspace, fullPath);

      for (let i = 0; i < lines.length; i++) {
        if (results.length >= maxResults) break;
        regex.lastIndex = 0;
        if (regex.test(lines[i])) {
          results.push(`${relPath}:${i + 1}: ${lines[i].trim().slice(0, 240)}`);
        }
      }
    } catch {
      // Ignore unreadable files
    }
  }
}

function validateCommand(config, command) {
  if (config.commandMode === 'disabled') {
    throw new Error(
      'Exécution de commandes désactivée (commandMode="disabled" dans config.json).'
    );
  }
  if (config.commandMode === 'all') {
    return;
  }

  // Allowlist mode: check the first token and block shell chaining operators
  const trimmed = command.trim();
  if (!trimmed) {
    throw new Error('Commande vide.');
  }

  // Reject dangerous shell chaining / redirections in allowlist mode
  if (/[;&|`$<>]/.test(trimmed)) {
    throw new Error(
      'Opérateurs shell (;, &, |, `, $, <, >) bloqués en mode allowlist. Utilise une commande simple ou passe commandMode à "all" dans config.json.'
    );
  }

  const firstToken = trimmed.split(/\s+/)[0].toLowerCase().replace(/\.exe$|\.cmd$|\.bat$/, '');
  const allowed = config.allowedCommands.map((c) => c.toLowerCase());
  if (!allowed.includes(firstToken)) {
    throw new Error(
      `Commande "${firstToken}" non autorisée en mode allowlist. Commandes autorisées : ${config.allowedCommands.join(', ')}`
    );
  }
}

export function registerIdeTools(server, config) {
  // 1. workspace_info
  server.registerTool(
    'workspace_info',
    {
      title: 'Infos du workspace',
      description:
        'Affiche le chemin du projet actif, le système, les fichiers à la racine et la branche Git éventuelle. Appelle cet outil en premier pour découvrir le projet.',
      inputSchema: {},
    },
    async () => {
      logTool('workspace_info');
      const topEntries = [];
      await walkDir(config, config.workspace, { maxDepth: 1, maxEntries: 100 }, topEntries);

      let gitBranch = 'non-git';
      try {
        const { stdout } = await execAsync('git rev-parse --abbrev-ref HEAD', {
          cwd: config.workspace,
          timeout: 5000,
        });
        gitBranch = stdout.trim();
      } catch {
        // Not a git repo or git unavailable
      }

      const info = [
        `Workspace : ${config.workspace}`,
        `OS : ${process.platform} (${process.arch})`,
        `Node : ${process.version}`,
        `Branche Git : ${gitBranch}`,
        `Mode commandes : ${config.commandMode}`,
        '',
        'Contenu racine :',
        ...topEntries.map((e) => `  - ${e}`),
      ].join('\n');

      return { content: [{ type: 'text', text: info }] };
    }
  );

  // 2. list_files
  server.registerTool(
    'list_files',
    {
      title: 'Lister les fichiers',
      description:
        'Liste les fichiers et dossiers dans le workspace (ignore automatiquement node_modules, .git, dist, etc.).',
      inputSchema: {
        path: z
          .string()
          .optional()
          .describe('Sous-dossier relatif à lister (par défaut "." pour la racine).'),
        maxDepth: z
          .number()
          .int()
          .min(0)
          .max(8)
          .optional()
          .describe('Profondeur maximale de récursion (défaut : 3).'),
        maxEntries: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe('Nombre maximum d’entrées retournées (défaut : 200).'),
      },
    },
    async ({ path: relDir = '.', maxDepth = 3, maxEntries = 200 }) => {
      logTool('list_files', `${relDir} (depth=${maxDepth})`);
      const target = resolveSafePath(config, relDir);
      const stat = await fs.stat(target);
      if (!stat.isDirectory()) {
        return {
          isError: true,
          content: [{ type: 'text', text: `"${relDir}" n'est pas un dossier.` }],
        };
      }

      const results = [];
      await walkDir(config, target, { maxDepth, maxEntries }, results);
      const header =
        results.length >= maxEntries
          ? `Affichage des ${maxEntries} premières entrées dans "${relDir}" (limite atteinte) :\n`
          : `${results.length} entrées dans "${relDir}" :\n`;

      return {
        content: [{ type: 'text', text: header + results.join('\n') }],
      };
    }
  );

  // 3. read_file
  server.registerTool(
    'read_file',
    {
      title: 'Lire un fichier',
      description:
        'Lit le contenu d’un fichier du workspace avec numéros de lignes. Utilise startLine et endLine pour les gros fichiers.',
      inputSchema: {
        path: z.string().describe('Chemin relatif du fichier à lire.'),
        startLine: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('Première ligne à lire (1-indexée, inclus).'),
        endLine: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('Dernière ligne à lire (1-indexée, inclus).'),
      },
    },
    async ({ path: relFile, startLine, endLine }) => {
      logTool('read_file', `${relFile}${startLine ? `:${startLine}-${endLine ?? 'end'}` : ''}`);
      const target = resolveSafePath(config, relFile);
      const stat = await fs.stat(target);
      if (!stat.isFile()) {
        return {
          isError: true,
          content: [{ type: 'text', text: `"${relFile}" n'est pas un fichier.` }],
        };
      }
      if (stat.size > config.maxFileBytes * 3) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Fichier trop volumineux (${stat.size} octets). Lis-le par morceaux ou augmente maxFileBytes.`,
            },
          ],
        };
      }

      const content = await fs.readFile(target, 'utf8');
      const allLines = content.split(/\r?\n/);
      const start = Math.max(1, startLine ?? 1);
      const end = Math.min(allLines.length, endLine ?? allLines.length);

      const numbered = [];
      for (let i = start; i <= end; i++) {
        numbered.push(`${i}: ${allLines[i - 1]}`);
      }

      const header = `Fichier : ${toPosixRelative(config.workspace, target)} (lignes ${start}-${end} sur ${allLines.length})\n---\n`;
      return {
        content: [{ type: 'text', text: truncate(header + numbered.join('\n'), config.maxOutputChars) }],
      };
    }
  );

  // 4. write_file
  server.registerTool(
    'write_file',
    {
      title: 'Créer ou remplacer un fichier',
      description:
        'Crée un nouveau fichier (et ses dossiers parents si besoin) ou remplace entièrement un fichier existant. Pour une petite modification, préfère edit_file.',
      inputSchema: {
        path: z.string().describe('Chemin relatif du fichier à écrire.'),
        content: z.string().describe('Contenu complet du fichier.'),
      },
    },
    async ({ path: relFile, content }) => {
      logTool('write_file', `${relFile} (${content.length} chars)`);
      const target = resolveSafePath(config, relFile);
      await fs.mkdir(path.dirname(target), { recursive: true });
      const existed = fsSync.existsSync(target);
      await fs.writeFile(target, content, 'utf8');
      const lines = content.split(/\r?\n/).length;

      return {
        content: [
          {
            type: 'text',
            text: `${existed ? 'Fichier mis à jour' : 'Fichier créé'} : ${toPosixRelative(config.workspace, target)} (${lines} lignes, ${Buffer.byteLength(content, 'utf8')} octets).`,
          },
        ],
      };
    }
  );

  // 5. edit_file
  server.registerTool(
    'edit_file',
    {
      title: 'Modifier un fichier (remplacement exact)',
      description:
        'Remplace un ou plusieurs blocs de texte exacts dans un fichier existant. Plus rapide et plus sûr que write_file.',
      inputSchema: {
        path: z.string().describe('Chemin relatif du fichier à modifier.'),
        edits: z
          .array(
            z.object({
              oldText: z.string().describe('Texte exact à trouver dans le fichier.'),
              newText: z.string().describe('Texte de remplacement.'),
              replaceAll: z
                .boolean()
                .optional()
                .describe('Si true, remplace toutes les occurrences (défaut : false, exige une occurrence unique).'),
            })
          )
          .min(1)
          .describe('Liste des remplacements à appliquer séquentiellement.'),
      },
    },
    async ({ path: relFile, edits }) => {
      logTool('edit_file', `${relFile} (${edits.length} edit(s))`);
      const target = resolveSafePath(config, relFile);
      let content = await fs.readFile(target, 'utf8');
      const hadCrlf = content.includes('\r\n');
      let working = hadCrlf ? content.replace(/\r\n/g, '\n') : content;

      for (let i = 0; i < edits.length; i++) {
        const { oldText, newText, replaceAll = false } = edits[i];
        const normOld = oldText.replace(/\r\n/g, '\n');
        const normNew = newText.replace(/\r\n/g, '\n');

        if (!normOld) {
          return {
            isError: true,
            content: [{ type: 'text', text: `Edit #${i + 1} invalide : oldText ne peut pas être vide.` }],
          };
        }

        const count = working.split(normOld).length - 1;
        if (count === 0) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: `Edit #${i + 1} introuvable dans "${relFile}". Vérifie le texte exact avec read_file.`,
              },
            ],
          };
        }
        if (count > 1 && !replaceAll) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: `Edit #${i + 1} ambigu dans "${relFile}" (${count} occurrences trouvées). Ajoute plus de lignes de contexte ou mets replaceAll: true.`,
              },
            ],
          };
        }

        working = replaceAll
          ? working.split(normOld).join(normNew)
          : working.replace(normOld, normNew);
      }

      const finalContent = hadCrlf ? working.replace(/\n/g, '\r\n') : working;
      await fs.writeFile(target, finalContent, 'utf8');

      return {
        content: [
          {
            type: 'text',
            text: `${edits.length} modification(s) appliquée(s) avec succès dans ${toPosixRelative(config.workspace, target)}.`,
          },
        ],
      };
    }
  );

  // 6. delete_file
  server.registerTool(
    'delete_file',
    {
      title: 'Supprimer un fichier ou dossier vide',
      description: 'Supprime un fichier ou un dossier vide dans le workspace.',
      inputSchema: {
        path: z.string().describe('Chemin relatif du fichier ou dossier vide à supprimer.'),
      },
    },
    async ({ path: relTarget }) => {
      logTool('delete_file', relTarget);
      const target = resolveSafePath(config, relTarget);
      if (target.toLowerCase() === config.workspace.toLowerCase()) {
        return {
          isError: true,
          content: [{ type: 'text', text: 'Impossible de supprimer la racine du workspace.' }],
        };
      }

      const stat = await fs.stat(target);
      if (stat.isDirectory()) {
        await fs.rmdir(target);
      } else {
        await fs.unlink(target);
      }

      return {
        content: [
          {
            type: 'text',
            text: `Supprimé : ${toPosixRelative(config.workspace, target)}`,
          },
        ],
      };
    }
  );

  // 7. search_text
  server.registerTool(
    'search_text',
    {
      title: 'Rechercher dans le code',
      description:
        'Recherche une chaîne ou expression régulière dans tous les fichiers texte du workspace.',
      inputSchema: {
        query: z.string().min(1).describe('Texte ou motif regex à rechercher.'),
        path: z
          .string()
          .optional()
          .describe('Sous-dossier relatif dans lequel chercher (défaut : ".").'),
        isRegex: z
          .boolean()
          .optional()
          .describe('Interpréter query comme une expression régulière (défaut : false).'),
        caseSensitive: z
          .boolean()
          .optional()
          .describe('Sensible à la casse (défaut : false).'),
        maxResults: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe('Nombre maximum de lignes retournées (défaut : 50).'),
      },
    },
    async ({
      query,
      path: relDir = '.',
      isRegex = false,
      caseSensitive = false,
      maxResults = 50,
    }) => {
      logTool('search_text', `"${query}" in ${relDir}`);
      const target = resolveSafePath(config, relDir);
      const escaped = isRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const flags = caseSensitive ? 'g' : 'gi';
      let regex;
      try {
        regex = new RegExp(escaped, flags);
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Regex invalide : ${err.message}` }],
        };
      }

      const results = [];
      await searchInDir(config, target, regex, maxResults, results);

      if (results.length === 0) {
        return {
          content: [{ type: 'text', text: `Aucun résultat pour "${query}" dans "${relDir}".` }],
        };
      }

      const text = `${results.length} correspondance(s)${results.length >= maxResults ? ' (limite atteinte)' : ''} :\n${results.join('\n')}`;
      return {
        content: [{ type: 'text', text: truncate(text, config.maxOutputChars) }],
      };
    }
  );

  // 8. git_status_diff
  server.registerTool(
    'git_status_diff',
    {
      title: 'Git status & diff',
      description:
        'Affiche `git status --short` et optionnellement le diff des modifications en cours dans le workspace.',
      inputSchema: {
        includeDiff: z
          .boolean()
          .optional()
          .describe('Inclure `git diff` (défaut : true).'),
        staged: z
          .boolean()
          .optional()
          .describe('Afficher le diff stagé (`--cached`) au lieu du diff non stagé.'),
      },
    },
    async ({ includeDiff = true, staged = false }) => {
      logTool('git_status_diff', `includeDiff=${includeDiff}, staged=${staged}`);
      try {
        const { stdout: statusOut } = await execAsync('git status --short --branch', {
          cwd: config.workspace,
          timeout: 10000,
        });

        let out = `=== git status ===\n${statusOut.trim() || '(propre)'}`;

        if (includeDiff) {
          const diffCmd = staged ? 'git diff --cached' : 'git diff';
          const { stdout: diffOut } = await execAsync(diffCmd, {
            cwd: config.workspace,
            timeout: 10000,
            maxBuffer: 2 * 1024 * 1024,
          });
          out += `\n\n=== ${diffCmd} ===\n${diffOut.trim() || '(aucun diff)'}`;
        }

        return {
          content: [{ type: 'text', text: truncate(out, config.maxOutputChars) }],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Erreur Git : ${err.stderr || err.message}` }],
        };
      }
    }
  );

  // 9. run_command
  server.registerTool(
    'run_command',
    {
      title: 'Exécuter une commande',
      description:
        'Exécute une commande de développement (build, tests, linter, git, etc.) dans le dossier du workspace et retourne stdout/stderr.',
      inputSchema: {
        command: z.string().min(1).describe('Commande à exécuter (ex: "npm test", "node index.js").'),
        cwd: z
          .string()
          .optional()
          .describe('Sous-dossier relatif où exécuter la commande (défaut : racine du workspace).'),
        timeoutSeconds: z
          .number()
          .int()
          .min(1)
          .max(120)
          .optional()
          .describe('Timeout en secondes (défaut : 30, max : 120).'),
      },
    },
    async ({ command, cwd = '.', timeoutSeconds = 30 }) => {
      logTool('run_command', `${command} (cwd=${cwd})`);
      try {
        validateCommand(config, command);
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: err.message }],
        };
      }

      const workDir = resolveSafePath(config, cwd);

      try {
        const { stdout, stderr } = await execAsync(command, {
          cwd: workDir,
          timeout: timeoutSeconds * 1000,
          maxBuffer: 2 * 1024 * 1024,
        });

        const parts = [`Code de sortie : 0`];
        if (stdout?.trim()) parts.push(`--- STDOUT ---\n${stdout.trimEnd()}`);
        if (stderr?.trim()) parts.push(`--- STDERR ---\n${stderr.trimEnd()}`);
        if (!stdout?.trim() && !stderr?.trim()) parts.push('(aucune sortie)');

        return {
          content: [{ type: 'text', text: truncate(parts.join('\n\n'), config.maxOutputChars) }],
        };
      } catch (err) {
        const parts = [
          `Code de sortie : ${err.code ?? 'erreur'}`,
          err.killed ? '(interrompu par timeout)' : null,
          err.stdout?.trim() ? `--- STDOUT ---\n${err.stdout.trimEnd()}` : null,
          err.stderr?.trim() ? `--- STDERR ---\n${err.stderr.trimEnd()}` : null,
          !err.stdout?.trim() && !err.stderr?.trim() ? err.message : null,
        ].filter(Boolean);

        return {
          isError: true,
          content: [{ type: 'text', text: truncate(parts.join('\n\n'), config.maxOutputChars) }],
        };
      }
    }
  );
}
