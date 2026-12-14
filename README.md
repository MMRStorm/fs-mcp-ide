# France Student IA — Serveur MCP IDE Local (`fs-mcp-ide`)

Connecte **France Student IA** (ou n'importe quel client MCP distant) directement à ton dossier de projet local pour que l'IA puisse **lire, chercher, modifier tes fichiers et lancer tes commandes de dev automatiquement** pendant que tu gardes VS Code (ou ton éditeur) ouvert à côté — sans avoir besoin de clé API.

---

## Prérequis

1. **Node.js 18+** ([nodejs.org](https://nodejs.org))
2. **Cloudflare Tunnel (`cloudflared`)** pour exposer ton serveur local en HTTPS (gratuit, sans compte requis) :
   - **Windows (PowerShell)** :
     ```powershell
     winget install Cloudflare.cloudflared
     ```
     *(Ferme puis rouvre PowerShell après l'installation.)*
   - **macOS (Homebrew)** :
     ```bash
     brew install cloudflared
     ```
   - **Linux** : voir [la documentation Cloudflare](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/).

---

## Installation

```bash
git clone https://github.com/MMRStorm/fs-mcp-ide.git
cd fs-mcp-ide
npm install
```

---

## Lancement

### Sur Windows (script tout-en-un)

Pointe le script vers le dossier du projet sur lequel tu veux travailler :

```powershell
.\start.ps1 "C:\chemin\vers\ton-projet"
```

Le script :
1. Génère automatiquement un **Bearer Token** aléatoire (sauvegardé dans `config.json`).
2. Ouvre le tunnel HTTPS Cloudflare et affiche l'URL `https://xxxx.trycloudflare.com/sse`.
3. Affiche en direct chaque outil appelé par l'IA dans le terminal.
4. Coupe proprement le tunnel dès que tu fais `Ctrl + C`.

### Sur macOS / Linux (ou manuellement)

Dans un premier terminal :
```bash
node src/server.js --workspace /chemin/vers/ton-projet
```

Dans un second terminal :
```bash
cloudflared tunnel --url http://127.0.0.1:3001
```

---

## Configuration dans France Student IA

Va dans **Paramètres → MCP → Ajouter un serveur** :

1. **Étape 1 — Serveur**
   - **Nom** : `mon_ide_local` (lettres, chiffres, `_` et `-` uniquement)
   - **URL du serveur** : colle `https://xxxx.trycloudflare.com/sse`
     *(Le serveur supporte à la fois **SSE** sur `/sse` et **Streamable HTTP** sur `/mcp` et `POST /sse`.)*
2. **Étape 2 — Authentification**
   - Renseigne le **Bearer Token** (`fs_mcp_...`) affiché dans ton terminal (et stocké dans `config.json`).
3. **Étape 3 — Paramètres**
   - Active le serveur MCP.

> **Astuce :** L'URL `trycloudflare.com` change à chaque redémarrage (le token reste identique dans `config.json`). Pour une URL fixe permanente, tu peux créer un Cloudflare Named Tunnel gratuit ou utiliser **Tailscale Funnel**.

---

## Outils exposés à l'IA

| Outil | Description |
|---|---|
| `workspace_info` | Infos projet, branche Git, liste racine |
| `list_files` | Arborescence du projet (ignore `node_modules`, `.git`, `dist`…) |
| `read_file` | Lecture de fichier avec numéros de lignes (`startLine` / `endLine`) |
| `write_file` | Création ou remplacement complet d'un fichier |
| `edit_file` | Modification ciblée par remplacement exact (économise des tokens) |
| `delete_file` | Suppression d'un fichier ou dossier vide |
| `search_text` | Recherche texte ou regex dans tout le workspace |
| `git_status_diff` | `git status` + `git diff` pour inspecter les modifications |
| `run_command` | Exécution de commandes de dev (`npm`, `node`, `pytest`, `git`, etc.) |

---

## Prompt recommandé (Instructions personnalisées)

Dans France Student IA, crée un **Projet** et colle ceci dans ses **Instructions personnalisées** pour que l'IA agisse comme un vrai agent IDE :

```text
Tu es connecté à mon projet local via le serveur MCP `mon_ide_local`.
Règles de travail :
1. Commence par appeler `workspace_info` ou `list_files` pour comprendre le projet avant de coder.
2. Lis toujours un fichier avec `read_file` avant de le modifier.
3. Applique tes modifications directement avec `edit_file` (ou `write_file` pour les nouveaux fichiers) au lieu de me demander de copier-coller.
4. Après tes modifications, lance les vérifications/tests avec `run_command` et vérifie le résultat avec `git_status_diff`.
5. Sois concis dans tes réponses et résume simplement les fichiers modifiés.
```

---

## Sécurité

Le fichier `config.json` (créé automatiquement au premier lancement, voir `config.example.json`) permet d'ajuster les réglages :

- **Authentification obligatoire** : toute requête sans Bearer Token valide reçoit `401 Unauthorized`.
- **Isolation stricte** : impossible d'accéder à des fichiers hors du dossier `workspace` (`../` bloqué).
- **Fichiers sensibles protégés par défaut** : `.env`, `.pem`, `.key`, `id_rsa` sont bloqués (modifiable via `"allowSensitiveFiles": true`).
- **Mode commandes contrôlé** : par défaut `"commandMode": "allowlist"` (autorise les commandes de dev courantes sans chaînage shell `; & |`). Modifiable en `"all"` ou `"disabled"` dans `config.json` ou avec `-CommandMode disabled`.
- **Pense à fermer le terminal (`Ctrl + C`)** quand tu as fini de coder pour couper immédiatement le tunnel public.

---

## Tests

```bash
npm test
```

## Licence

MIT
