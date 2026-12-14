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
  return `${text.slice(0, maxChars)}\n\n... [truncated: ${omitted} additional characters]`;
}

function toPosixRelative(workspace, fullPath) {
  const rel = path.relative(workspace, fullPath);
  return rel === '' ? '.' : rel.split(path.sep).join('/');
}

function logTool(name, details = '') {
  const ts = new Date().toLocaleTimeString('en-US', { hour12: false });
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
      'Command execution is disabled (commandMode="disabled" in config.json).'
    );
  }
  if (config.commandMode === 'all') {
    return;
  }

  const trimmed = command.trim();
  if (!trimmed) {
    throw new Error('Empty command.');
  }

  if (/[;&|`$<>]/.test(trimmed)) {
    throw new Error(
      'Shell chaining/redirection operators (;, &, |, `, $, <, >) are blocked in allowlist mode. Run a single command or set commandMode to "all" in config.json.'
    );
  }

  const firstToken = trimmed.split(/\s+/)[0].toLowerCase().replace(/\.exe$|\.cmd$|\.bat$/, '');
  const allowed = config.allowedCommands.map((c) => c.toLowerCase());
  if (!allowed.includes(firstToken)) {
    throw new Error(
      `Command "${firstToken}" is not allowed in allowlist mode. Allowed commands: ${config.allowedCommands.join(', ')}`
    );
  }
}

export function registerIdeTools(server, config) {
  // 1. workspace_info
  server.registerTool(
    'workspace_info',
    {
      title: 'Workspace Info',
      description:
        'Shows the active project path, OS, Git branch (if any), and top-level directory listing. Call this tool first to inspect the project.',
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
        `Workspace: ${config.workspace}`,
        `OS: ${process.platform} (${process.arch})`,
        `Node: ${process.version}`,
        `Git branch: ${gitBranch}`,
        `Command mode: ${config.commandMode}`,
        '',
        'Root entries:',
        ...topEntries.map((e) => `  - ${e}`),
      ].join('\n');

      return { content: [{ type: 'text', text: info }] };
    }
  );

  // 2. list_files
  server.registerTool(
    'list_files',
    {
      title: 'List Files',
      description:
        'Lists files and folders in the workspace (automatically ignores node_modules, .git, dist, etc.).',
      inputSchema: {
        path: z
          .string()
          .optional()
          .describe('Relative subdirectory to list (defaults to "." for root).'),
        maxDepth: z
          .number()
          .int()
          .min(0)
          .max(8)
          .optional()
          .describe('Maximum recursion depth (default: 3).'),
        maxEntries: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe('Maximum number of entries returned (default: 200).'),
      },
    },
    async ({ path: relDir = '.', maxDepth = 3, maxEntries = 200 }) => {
      logTool('list_files', `${relDir} (depth=${maxDepth})`);
      const target = resolveSafePath(config, relDir);
      const stat = await fs.stat(target);
      if (!stat.isDirectory()) {
        return {
          isError: true,
          content: [{ type: 'text', text: `"${relDir}" is not a directory.` }],
        };
      }

      const results = [];
      await walkDir(config, target, { maxDepth, maxEntries }, results);
      const header =
        results.length >= maxEntries
          ? `Showing first ${maxEntries} entries in "${relDir}" (limit reached):\n`
          : `${results.length} entries in "${relDir}":\n`;

      return {
        content: [{ type: 'text', text: header + results.join('\n') }],
      };
    }
  );

  // 3. read_file
  server.registerTool(
    'read_file',
    {
      title: 'Read File',
      description:
        'Reads a file from the workspace with line numbers. Use startLine and endLine for large files.',
      inputSchema: {
        path: z.string().describe('Relative path of the file to read.'),
        startLine: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('First line to read (1-based, inclusive).'),
        endLine: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('Last line to read (1-based, inclusive).'),
      },
    },
    async ({ path: relFile, startLine, endLine }) => {
      logTool('read_file', `${relFile}${startLine ? `:${startLine}-${endLine ?? 'end'}` : ''}`);
      const target = resolveSafePath(config, relFile);
      const stat = await fs.stat(target);
      if (!stat.isFile()) {
        return {
          isError: true,
          content: [{ type: 'text', text: `"${relFile}" is not a file.` }],
        };
      }
      if (stat.size > config.maxFileBytes * 3) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `File too large (${stat.size} bytes). Read it in chunks or increase maxFileBytes in config.json.`,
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

      const header = `File: ${toPosixRelative(config.workspace, target)} (lines ${start}-${end} of ${allLines.length})\n---\n`;
      return {
        content: [{ type: 'text', text: truncate(header + numbered.join('\n'), config.maxOutputChars) }],
      };
    }
  );

  // 4. write_file
  server.registerTool(
    'write_file',
    {
      title: 'Create or Overwrite File',
      description:
        'Creates a new file (including parent directories if needed) or replaces an existing file. Prefer edit_file for small targeted changes.',
      inputSchema: {
        path: z.string().describe('Relative path of the file to write.'),
        content: z.string().describe('Full file content.'),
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
            text: `${existed ? 'Updated' : 'Created'} file: ${toPosixRelative(config.workspace, target)} (${lines} lines, ${Buffer.byteLength(content, 'utf8')} bytes).`,
          },
        ],
      };
    }
  );

  // 5. edit_file
  server.registerTool(
    'edit_file',
    {
      title: 'Edit File (Exact Replace)',
      description:
        'Replaces one or more exact text blocks in an existing file. Faster, safer, and uses fewer tokens than write_file.',
      inputSchema: {
        path: z.string().describe('Relative path of the file to edit.'),
        edits: z
          .array(
            z.object({
              oldText: z.string().describe('Exact text to match in the file.'),
              newText: z.string().describe('Replacement text.'),
              replaceAll: z
                .boolean()
                .optional()
                .describe('If true, replace every occurrence (default: false, requires a unique match).'),
            })
          )
          .min(1)
          .describe('List of replacements to apply sequentially.'),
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
            content: [{ type: 'text', text: `Invalid edit #${i + 1}: oldText cannot be empty.` }],
          };
        }

        const count = working.split(normOld).length - 1;
        if (count === 0) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: `Edit #${i + 1} not found in "${relFile}". Verify the exact text using read_file.`,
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
                text: `Edit #${i + 1} is ambiguous in "${relFile}" (${count} matches found). Include more surrounding context or set replaceAll: true.`,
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
            text: `Applied ${edits.length} edit(s) to ${toPosixRelative(config.workspace, target)}.`,
          },
        ],
      };
    }
  );

  // 6. create_directory
  server.registerTool(
    'create_directory',
    {
      title: 'Create Directory',
      description:
        'Creates a new directory (including nested parent directories) inside the workspace.',
      inputSchema: {
        path: z.string().describe('Relative path of the directory to create (e.g., "Astra" or "src/utils").'),
      },
    },
    async ({ path: relDir }) => {
      logTool('create_directory', relDir);
      const target = resolveSafePath(config, relDir);
      await fs.mkdir(target, { recursive: true });
      return {
        content: [
          {
            type: 'text',
            text: `Directory ready: ${toPosixRelative(config.workspace, target)}`,
          },
        ],
      };
    }
  );

  // 7. delete_file
  server.registerTool(
    'delete_file',
    {
      title: 'Delete File or Empty Directory',
      description: 'Deletes a file or an empty directory inside the workspace.',
      inputSchema: {
        path: z.string().describe('Relative path of the file or empty directory to delete.'),
      },
    },
    async ({ path: relTarget }) => {
      logTool('delete_file', relTarget);
      const target = resolveSafePath(config, relTarget);
      if (target.toLowerCase() === config.workspace.toLowerCase()) {
        return {
          isError: true,
          content: [{ type: 'text', text: 'Cannot delete the workspace root directory.' }],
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
            text: `Deleted: ${toPosixRelative(config.workspace, target)}`,
          },
        ],
      };
    }
  );

  // 7. search_text
  server.registerTool(
    'search_text',
    {
      title: 'Search Code',
      description:
        'Searches for a string or regular expression across all text files in the workspace.',
      inputSchema: {
        query: z.string().min(1).describe('Text or regex pattern to search for.'),
        path: z
          .string()
          .optional()
          .describe('Relative subdirectory to search in (default: ".").'),
        isRegex: z
          .boolean()
          .optional()
          .describe('Interpret query as a regular expression (default: false).'),
        caseSensitive: z
          .boolean()
          .optional()
          .describe('Case-sensitive search (default: false).'),
        maxResults: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe('Maximum number of matching lines to return (default: 50).'),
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
          content: [{ type: 'text', text: `Invalid regex: ${err.message}` }],
        };
      }

      const results = [];
      await searchInDir(config, target, regex, maxResults, results);

      if (results.length === 0) {
        return {
          content: [{ type: 'text', text: `No matches for "${query}" in "${relDir}".` }],
        };
      }

      const text = `${results.length} match(es)${results.length >= maxResults ? ' (limit reached)' : ''}:\n${results.join('\n')}`;
      return {
        content: [{ type: 'text', text: truncate(text, config.maxOutputChars) }],
      };
    }
  );

  // 8. git_status_diff
  server.registerTool(
    'git_status_diff',
    {
      title: 'Git Status & Diff',
      description:
        'Runs `git status --short --branch` and optionally `git diff` to inspect current changes in the workspace.',
      inputSchema: {
        includeDiff: z
          .boolean()
          .optional()
          .describe('Include `git diff` output (default: true).'),
        staged: z
          .boolean()
          .optional()
          .describe('Show staged diff (`--cached`) instead of unstaged diff.'),
      },
    },
    async ({ includeDiff = true, staged = false }) => {
      logTool('git_status_diff', `includeDiff=${includeDiff}, staged=${staged}`);
      try {
        const { stdout: statusOut } = await execAsync('git status --short --branch', {
          cwd: config.workspace,
          timeout: 10000,
        });

        let out = `=== git status ===\n${statusOut.trim() || '(clean)'}`;

        if (includeDiff) {
          const diffCmd = staged ? 'git diff --cached' : 'git diff';
          const { stdout: diffOut } = await execAsync(diffCmd, {
            cwd: config.workspace,
            timeout: 10000,
            maxBuffer: 2 * 1024 * 1024,
          });
          out += `\n\n=== ${diffCmd} ===\n${diffOut.trim() || '(no diff)'}`;
        }

        return {
          content: [{ type: 'text', text: truncate(out, config.maxOutputChars) }],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Git error: ${err.stderr || err.message}` }],
        };
      }
    }
  );

  // 9. run_command
  server.registerTool(
    'run_command',
    {
      title: 'Run Command',
      description:
        'Runs a development command (build, tests, linter, git, etc.) inside the workspace and returns stdout/stderr.',
      inputSchema: {
        command: z.string().min(1).describe('Command to run (e.g., "npm test", "node index.js").'),
        cwd: z
          .string()
          .optional()
          .describe('Relative subdirectory to run the command in (default: workspace root).'),
        timeoutSeconds: z
          .number()
          .int()
          .min(1)
          .max(120)
          .optional()
          .describe('Timeout in seconds (default: 30, max: 120).'),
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

        const parts = [`Exit code: 0`];
        if (stdout?.trim()) parts.push(`--- STDOUT ---\n${stdout.trimEnd()}`);
        if (stderr?.trim()) parts.push(`--- STDERR ---\n${stderr.trimEnd()}`);
        if (!stdout?.trim() && !stderr?.trim()) parts.push('(no output)');

        return {
          content: [{ type: 'text', text: truncate(parts.join('\n\n'), config.maxOutputChars) }],
        };
      } catch (err) {
        const parts = [
          `Exit code: ${err.code ?? 'error'}`,
          err.killed ? '(terminated by timeout)' : null,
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
