# Hosting Karakoram Trails on GitHub

GitHub Pages hosts the app for free. Pages only serves files, so two parts run elsewhere:

| Part | Where | Cost | Needed? |
|---|---|---|---|
| The app (map, trails, offline guide, recording, Garmin) | **GitHub Pages** | Free | Yes |
| AI agent (Claude or OpenAI) | **Cloudflare Worker** holding your API key | Worker free; you pay the AI provider for usage | Optional |
| Community submissions | Same Worker → **GitHub Issues** → label to publish | Free | Optional |

Without the Worker the app still works fully. To chat with OpenAI without a Worker, open **Ask → AI connection** and paste your own OpenAI key: it is saved only in that browser, so it suits your own phone, not a key you'd share with the public.

Replace `YOUR-NAME` below with your GitHub username.

---

## 1. Put the project on GitHub

1. On github.com, click **New repository**. Name it `karakoram-trails`, make it **Public** (Pages is free for public repositories), and leave it empty (no README).
2. Upload the files. Use git (or GitHub Desktop), because dragging files into the browser can skip the hidden `.github` folder, which holds the deploy workflows:

   ```bash
   cd karakoram-trails
   git init -b main
   git add .
   git commit -m "Karakoram Trails"
   git remote add origin https://github.com/YOUR-NAME/karakoram-trails.git
   git push -u origin main
   ```

## 2. Turn on GitHub Pages

1. Go to the repository → **Settings → Pages**. Under *Build and deployment*, set **Source: GitHub Actions**.
2. Go to **Actions** → **Deploy app to GitHub Pages** → **Run workflow** (later pushes deploy automatically).
3. After about a minute the app is live at **https://YOUR-NAME.github.io/karakoram-trails/**. Open it on your phone and use *Add to Home screen* / *Install app*.

**Custom domain (optional):** in Settings → Pages, enter e.g. `trails.karakorumbasecamp.com`, add the CNAME record GitHub shows at your DNS provider, and tick *Enforce HTTPS*.

## 3. Add the AI agent (optional)

You need a free Cloudflare account and Node.js on your computer.

1. Edit `worker/wrangler.toml`:
   - `ALLOWED_ORIGINS = "https://YOUR-NAME.github.io"` (add your custom domain too, comma-separated)
   - `GITHUB_REPO = "YOUR-NAME/karakoram-trails"`
   - For OpenAI, you may add `OPENAI_MODEL = "…"` under `[vars]`.
2. Deploy:

   ```bash
   cd worker
   npx wrangler login
   npx wrangler secret put OPENAI_API_KEY        # or: npx wrangler secret put ANTHROPIC_API_KEY
   npx wrangler deploy
   ```

   Wrangler prints the Worker's address, e.g. `https://karakoram-trails-api.YOUR-SUBDOMAIN.workers.dev`.
3. In `app/js/config.js`, set:

   ```js
   export const API_BASE = 'https://karakoram-trails-api.YOUR-SUBDOMAIN.workers.dev';
   ```

   Commit and push. The site redeploys and the Ask tab shows "Guide: OpenAI (…)" or "Guide: Claude (…)".

Your API key is stored as a Cloudflare secret and never appears in the repository or the browser. The Worker only answers requests from the origins in `ALLOWED_ORIGINS` and limits each visitor's requests. For stronger protection, add a rate-limiting rule in the Cloudflare dashboard and set a monthly spending limit with your AI provider.

## 4. Community submissions (optional)

1. In the repository, create two labels (**Issues → Labels → New label**): `trail-submission` and `approved-trail`.
2. Create a fine-grained token at **github.com → Settings → Developer settings → Fine-grained tokens**:
   - Repository access: *Only select repositories* → `karakoram-trails`
   - Permissions: **Issues: Read and write** (nothing else)
3. Store it in the Worker: `npx wrangler secret put GITHUB_TOKEN` (from the `worker` folder).

Now **Submit publicly** appears under My trails. Each submission becomes an issue with the trail's stats, notes and GeoJSON (you can paste that into geojson.io to view it).

- **To publish:** add the label `approved-trail`. A workflow adds the trail to `app/data/community.geojson`, commits it, redeploys the site and closes the issue. It shows on everyone's map within a couple of minutes.
- **To reject:** close the issue.

Submissions are public in the issue tracker, and the app labels the button accordingly.

## Updating the app

Edit files (for example the catalogue in `app/data/trails.json`) and push to `main`. The Pages workflow redeploys `app/` automatically. Changes to `worker/` need `npx wrangler deploy` again.

## Running everything on your own server instead

`node server/server.mjs` serves the app plus both API routes (see README). In that case leave `API_BASE = ''`.
