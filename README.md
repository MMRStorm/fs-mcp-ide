# France Student AI — Local MCP IDE (`fs-mcp-ide`)

Turn **France Student AI** (or any remote MCP-compatible chat client) into an autonomous coding assistant that can **read, search, edit your files, and run dev commands locally** while you keep VS Code open side-by-side — **no API key required**, using built-in custom MCP servers.

---

## 30-Second Quickstart

**Only requirement:** [Node.js 18+](https://nodejs.org) (free).

### Option A — Windows (Easiest: double-click)

1. Download this repository (**Code → Download ZIP**, then extract) or run `git clone https://github.com/MMRStorm/fs-mcp-ide.git`.
2. **Double-click `START.bat`**.
3. Follow the prompts:
   - Installs dependencies automatically on first run.
   - Opens a native Windows folder picker to select your project folder (and remembers it for next time).
   - Offers to automatically download the official `cloudflared` binary into `./bin/` (no admin rights or terminal restart required).
   - Opens a free Cloudflare HTTPS tunnel and **copies the MCP URL to your clipboard**.
   - Serves a 1-click local helper page at **http://127.0.0.1:3001** with copy buttons for the URL, Bearer Token, and system prompt.

### Option B — Command Line (Windows / macOS / Linux)

```bash
git clone https://github.com/MMRStorm/fs-mcp-ide.git
cd fs-mcp-ide
npm install
npm start -- "/path/to/your-project"
```

*(On macOS, install `cloudflared` once via `brew install cloudflared`. You can also run `./start.sh` on macOS/Linux.)*

---

## Connect to France Student AI

Open **Settings → MCP → Add server**:

1. **Step 1 — Server**
   - **Name**: `local_ide`
   - **Server URL**: paste the `https://xxxx.trycloudflare.com/sse` URL shown in your terminal (or on `http://127.0.0.1:3001`).
     *(Both **SSE** on `/sse` and **Streamable HTTP** on `/mcp` and `POST /sse` are supported.)*
2. **Step 2 — Authentication**
   - Paste your **Bearer Token** (`fs_mcp_...`) shown in your terminal (saved in `config.json`, so it stays the same across restarts).
3. **Step 3 — Settings**
   - Enable the MCP server.

> **Tip:** Temporary `trycloudflare.com` URLs change whenever you restart the launcher (your token stays the same). Just paste the new URL in Settings → MCP. If you want a permanent fixed URL, run `npm run server` behind a free Cloudflare Named Tunnel or **Tailscale Funnel**.

---

## Bonus: Make It Code Autonomously Like an IDE Agent

Create a **Project** in France Student AI and paste this into **Custom Instructions** (also 1-click copyable at `http://127.0.0.1:3001`):

```text
You are connected to my local project via the MCP server local_ide.
Working rules:
1. Start by calling workspace_info or list_files to understand the project before writing code.
2. Always read a file with read_file before editing it.
3. Apply changes directly with edit_file (or write_file for new files) instead of asking me to copy-paste.
4. After making changes, run checks/tests with run_command and review your changes with git_status_diff.
5. Keep replies concise and summarize the modified files.
```

---

## Exposed MCP Tools

| Tool | Description |
|---|---|
| `workspace_info` | Active workspace path, OS, Git branch, top-level listing |
| `list_files` | Directory tree (auto-ignores `node_modules`, `.git`, `dist`, etc.) |
| `read_file` | Read files with line numbers (`startLine` / `endLine`) |
| `write_file` | Create or overwrite files (creates parent directories automatically) |
| `edit_file` | Targeted exact search-and-replace edits (saves tokens) |
| `create_directory` | Create a new directory (including nested folders) |
| `delete_file` | Delete a file or empty directory |
| `search_text` | Recursive text or regex search across the workspace |
| `git_status_diff` | `git status` + `git diff` to review edits |
| `run_command` | Run dev commands (`npm`, `node`, `pytest`, `git`, etc.) |

---

## Security

* **Mandatory Bearer Token** on `/sse`, `/messages`, and `/mcp` (returns `401 Unauthorized` otherwise).
* **Local-only helper page (`http://127.0.0.1:3001`)**: automatically blocked when reached through proxy/Cloudflare headers so secrets are never exposed over the tunnel.
* **Strict workspace sandbox**: path traversal (`../`) and sensitive files (`.env`, `.key`, `.pem`, `id_rsa`) are blocked by default.
* **Controlled command execution**: defaults to `"commandMode": "allowlist"` in `config.json` (can be switched to `"all"` or `"disabled"`).
* **Clean shutdown**: pressing `Ctrl+C` (or closing the window) immediately stops both the server and the tunnel.

---

## Useful Commands

```bash
npm start                     # Start server + folder picker + HTTPS tunnel
npm start -- --no-tunnel      # Start without tunnel (for Tailscale / custom proxy)
npm run server                # Run the MCP server directly
npm test                      # Run automated tests (auth, SSE, Streamable HTTP, security)
```

## License

MIT
