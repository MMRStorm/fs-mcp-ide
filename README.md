# France Student IA — MCP IDE Local (`fs-mcp-ide`)

Transforme **France Student IA** en véritable assistant IDE qui **lit, modifie tes fichiers et lance tes commandes localement** pendant que tu gardes VS Code ouvert à côté — **sans clé API**, grâce aux serveurs MCP intégrés.

---

## Démarrage ultra-rapide (30 secondes)

**Prérequis unique :** [Node.js 18+](https://nodejs.org) (gratuit).

### Option A — Sur Windows (le plus simple : double-clic)

1. Télécharge ce repo (**Code → Download ZIP**, puis décompresse) ou fais `git clone https://github.com/MMRStorm/fs-mcp-ide.git`.
2. **Double-clique sur `LANCER.bat`**.
3. Laisse-toi guider :
   - Installe les dépendances automatiquement la première fois.
   - Ouvre une fenêtre Windows pour choisir ton dossier projet (et s'en souvient pour la fois suivante).
   - Télécharge automatiquement `cloudflared` (binaire officiel Cloudflare, sans droits admin) si tu ne l'as pas encore.
   - Ouvre le tunnel HTTPS et **copie automatiquement l'URL MCP** dans ton presse-papier.
   - Ouvre une page locale sur **http://127.0.0.1:3001** avec des boutons « Copier » en 1 clic pour l'URL, le Token et le prompt.

### Option B — En ligne de commande (Windows / macOS / Linux)

```bash
git clone https://github.com/MMRStorm/fs-mcp-ide.git
cd fs-mcp-ide
npm install
npm start -- "/chemin/vers/ton-projet"
```

*(Sur macOS, installe `cloudflared` une seule fois avec `brew install cloudflared`. Tu peux aussi lancer `./start.sh` sur macOS/Linux.)*

---

## Connecter à France Student IA (une seule fois)

Dans France Student IA → **Paramètres → MCP → Ajouter un serveur** :

1. **Étape 1 — Serveur**
   - **Nom** : `mon_ide_local`
   - **URL du serveur** : colle l'URL `https://xxxx.trycloudflare.com/sse` affichée au lancement (ou sur `http://127.0.0.1:3001`).
2. **Étape 2 — Authentification**
   - Colle ton **Bearer Token** (`fs_mcp_...`) affiché au lancement (sauvegardé dans `config.json`, il ne change plus).
3. **Étape 3 — Paramètres**
   - Active le serveur MCP.

> **Astuce :** L'URL temporaire `trycloudflare.com` change à chaque redémarrage (pas le token). Il te suffit de remplacer l'URL dans Paramètres → MCP. Si tu veux une URL fixe permanente, tu peux lancer `npm run server` avec un Cloudflare Named Tunnel ou **Tailscale Funnel**.

---

## Bonus : le faire coder tout seul comme Cursor / Cline

Dans France Student IA, crée un **Projet** et colle ceci dans **Instructions personnalisées** (également copiable en 1 clic sur `http://127.0.0.1:3001`) :

```text
Tu es connecté à mon projet local via le serveur MCP mon_ide_local.
Règles de travail :
1. Commence par appeler workspace_info ou list_files pour comprendre le projet avant de coder.
2. Lis toujours un fichier avec read_file avant de le modifier.
3. Applique tes modifications directement avec edit_file (ou write_file pour les nouveaux fichiers) au lieu de me demander de copier-coller.
4. Après tes modifications, lance les vérifications/tests avec run_command et vérifie le résultat avec git_status_diff.
5. Sois concis dans tes réponses et résume simplement les fichiers modifiés.
```

---

## Outils disponibles pour l'IA

| Outil | Rôle |
|---|---|
| `workspace_info` | Dossier actif, branche Git, contenu racine |
| `list_files` | Arborescence (ignore `node_modules`, `.git`, `dist`…) |
| `read_file` | Lecture avec numéros de lignes (`startLine` / `endLine`) |
| `write_file` | Création ou remplacement complet d'un fichier |
| `edit_file` | Édition chirurgicale par remplacement exact (économise des tokens) |
| `delete_file` | Suppression d'un fichier ou dossier vide |
| `search_text` | Recherche texte / regex dans le projet |
| `git_status_diff` | `git status` + `git diff` |
| `run_command` | Lancement de commandes dev (`npm`, `node`, `pytest`, `git`, etc.) |

---

## Sécurité

* **Bearer Token obligatoire** sur `/sse`, `/messages` et `/mcp` (`401 Unauthorized` sinon).
* **Page d'aide `http://127.0.0.1:3001` strictement locale** : inaccessible depuis le tunnel public (aucun token n'est exposé sur Internet).
* **Bac à sable workspace** : tout accès hors du dossier projet (`../`) et aux fichiers sensibles (`.env`, `.key`, `.pem`, `id_rsa`) est bloqué par défaut.
* **Commandes encadrées** : mode `"allowlist"` par défaut dans `config.json` (configurable en `"all"` ou `"disabled"`).
* **Fermeture propre** : `Ctrl + C` (ou fermer la fenêtre) coupe immédiatement le serveur et le tunnel.

---

## Commandes utiles

```bash
npm start                     # Lance le serveur + sélecteur de dossier + tunnel HTTPS
npm start -- --no-tunnel      # Lance sans tunnel (si tu utilises Tailscale / ton propre proxy)
npm run server                # Lance uniquement le serveur MCP
npm test                      # Exécute les tests automatiques (auth, SSE, HTTP, sécurité)
```

## Licence

MIT
