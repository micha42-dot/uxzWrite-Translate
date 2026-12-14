# üxz | Write & Translate

I was recently asked by a friend whether something like DeepL Write or LanguageTool could be built as a free open-source web service — one she could host on her own website for herself and a few friends. Both of those tools are great, she said, but they come with paywalls, limitations, and occasional bugs. ChatGPT, Claude & Co. are fantastic for proofreading and translation, of course, yet a chat window simply isn't the clearest workspace for side-by-side editing.

So I just gave it a try … and the answer is **üxz Write & Translate**.

Of course, it isn't turnkey out of the box — you still need an API key from [OpenRouter](https://openrouter.ai/) or another supported AI provider (or connect a local Ollama / LM Studio server). A free OpenRouter, Groq, Cerebras, Google Gemini, Mistral, or Hugging Face key is completely sufficient, though, and many free models already deliver more than solid results for translations and proofreading.

---

## Features

### Side-by-Side Write Workspace
- **Correction-Only vs. Style & Correction**: Fix only spelling, grammar, and punctuation, or rewrite your draft across 8 writing styles (*Balanced*, *Casual*, *Journalistic*, *Eloquent*, *Ornate*, *Business*, *Academic*, and *Concise*).
- **Word-Level Inline Diff & Clean Text**: Switch seamlessly between color-coded inline diffs, a distraction-free clean text view, and a categorized **Before / After** changelog (*Spelling*, *Grammar*, *Punctuation*, *Style*, *Clarity*) with one-click individual revert.
- **Clickable Sentence Alternatives**: Click any sentence in Clean Text view to generate and swap in alternative phrasings on the fly.
- **Two-Person Review (*Zwei-Augen-Prinzip*)**: Optionally pass every refined text through a second model (or run a manual **Verify** pass) to catch anything the first pass missed.
- **Instant Mode & Paragraph Chunking**: Stream refinements automatically as you type or paste (configurable debounce delays), or switch to manual trigger (`Cmd/Ctrl + Enter`). Long texts can be split automatically along paragraphs and processed in parallel chunks.

### Dedicated Translate Mode
- **16 Languages Including Klingon (`tlh`)**: Auto-detect source language and translate into German, English (US/UK), French, Spanish, Italian, Dutch, Portuguese, Polish, Swedish, Turkish, Ukrainian, Japanese, Chinese, Korean — and Klingon (*tlhIngan Hol*).
- **Tone Control & Sentence Alternatives**: Choose *Neutral / Natural*, *Formal*, or *Informal*, and click sentences in the translation output for alternative renderings.

### Multi-Turn Chat & Live Web Research
- **Deep Thinking & Rich Markdown**: Multi-turn chat workspace inspired by [DeepSeek Chat Demo](https://github.com/deepseek-ai/chat-demo) with collapsible reasoning accordions (`reasoning_content`, Anthropic `thinking_delta`, `<think>...</think>`), XSS-safe Markdown + code copy, response branching (`1/2`), edit-and-resend, voice dictation, Read Aloud, file attachments, and one-click **Open in Editor** / **Translate** handoff.
- **Web search with inline citations** supports **Tavily**, **LangSearch**, **Brave Search**, **Serper (Google)**, **Exa**, and **SearXNG**. Under **Web Search APIs**, choose a default and optionally select additional configured providers. Each selected provider receives each planned query. The chat combines their results and removes duplicate source links.

### Editorial workflow

Open **Draft** in the chat to compare the writing editor with the original or a saved version. Select individual edits or apply a whole version. **Save version in chat** stores a snapshot with the conversation. The editor itself stays in memory. Use **Decisions** for instructions specific to this document. Select a passage to discuss it or request a replacement. **Findings** shows the reviewed text alongside the cited evidence.

**Fact-Check Draft** offers a quick check and deep research. The estimate assumes roughly one claim per 300 characters. Actual request counts and charges depend on the model, providers, retries, and number of claims. Deep research asks Tavily and Exa for page text when available, processes bounded excerpts and checks proposed findings in a separate call to the selected model. Other providers may return only snippets. Review cited sources before publication.

Research checkpoints are saved with the chat. Matching results can be reused for 24 hours. Turn off reuse to check again from scratch. Use **Resume research** after an interruption. Incomplete claims and sections outside the checkpoint size limit may be processed again.

**Memory** is optional. Only manually entered preferences are stored locally in the browser, separately for signed-in accounts. When enabled, relevant preferences are sent to the configured model. Source preferences may influence public searches. You can edit, disable or delete the entries. Existing conversations retain their messages and research results.

### Multi-Provider APIs & OpenRouter Alternatives
Switch providers anytime in the API drawer or the **Models** browser — per-provider keys, base URLs, and selected models are remembered independently:
- **Multi-Model Routers**: OpenRouter (incl. `openrouter/free` & Zero Data Retention routing), **Requesty** (Global + EU GDPR endpoint `router.eu.requesty.ai`), **Hugging Face Inference Router**, **Together AI**, **Groq**, and **Cerebras**.
- **Direct First-Party APIs**: **Anthropic (Claude)**, **OpenAI**, **Mistral AI (EU / Paris)**, **DeepSeek**, **Google Gemini**, and **xAI (Grok)**.
- **Local / Custom OpenAI-Compatible Endpoints**: Connect local **Ollama**, **LM Studio**, **vLLM**, or **LiteLLM** servers (API key optional).

### Glossary, Writing Rules & Controls
- **Protected Terms & Custom Rules**: Define brand names, technical terms (optionally case-sensitive), and formatting or style instructions that every rewrite and translation respects — with JSON import/export.
- **Built-in Rate-Limit & RPM Protection**: Customizable defaults for typing/paste debounce, chunk size, parallel workers, minimum request spacing, and automatic HTTP `429` retry backoff — tuned inside **Options** (`Optionen`) with full explanations.
- **Model Browser & Paid-Model Lock**: Browse models per provider, filter by free/paid tier, inspect context window and pricing, enforce **Zero Data Retention (ZDR)** on OpenRouter, and optionally lock paid models behind a password.
- **Bilingual UI (German / English) & Light/Dark Theme**: Toggle between **Deutsch** and **English** right at the top of the **Options** gear menu, plus a crisp light/dark pixel-geometric interface and local revision history with one-click restore or `.txt` / `.md` export.

---

## Quick Start (Local Development)

### Prerequisites
- Node.js 20+
- An API key for [OpenRouter](https://openrouter.ai/keys), another supported provider (e.g. Groq, Mistral, Anthropic, OpenAI, Requesty, Google Gemini), or a local Ollama / LM Studio instance

### Installation

```bash
npm install
npm run dev
```

The development server (Express API + Vite frontend) runs at `http://localhost:3000`.

### Environment Variables

See `.env.example` for all optional configuration values (Node server mode supports optional default keys for all supported providers via env vars such as `OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `MISTRAL_API_KEY`, `DEEPSEEK_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`, `CEREBRAS_API_KEY`, `TOGETHER_API_KEY`, `HF_TOKEN`, `REQUESTY_API_KEY`, `XAI_API_KEY`, and `CUSTOM_BASE_URL`):

| Variable | Description |
| --- | --- |
| `OPENROUTER_API_KEY` | Optional server-side default OpenRouter API key. If omitted, each user can configure their preferred provider & key in the app. |
| `OPENROUTER_DEFAULT_MODEL` | Default OpenRouter model ID (defaults to `openrouter/free`). |
| `SESSION_SECRET` | Secret used for AES-256-GCM encryption of credentials stored in HttpOnly session cookies (Node server mode). |
| `PAID_MODELS_PASSWORD` | Optional password required before users can select or run paid OpenRouter models (works both in Node server mode and hashed at build time for static deployments). |

---

## Architecture & Deployment Modes

üxz runs in three modes depending on how you host it:

1. **Full-Stack Node Mode (`npm run dev` / `npm start`)**  
   Requests go through `server.ts`, and user-supplied provider API keys are encrypted with AES-256-GCM inside an `HttpOnly` cookie.
2. **Static BYOK Mode (`npm run build`)**  
   Builds a pure static SPA (`dist/`) that talks directly from the user's browser to your selected provider API (Bring Your Own Key). Ready-to-use workflows are included for:
   - **GitHub Pages** (`.github/workflows/deploy-github-pages.yml`)
   - **Cloudflare Pages** (`.github/workflows/deploy-cloudflare-pages.yml` and `wrangler.toml`)
3. **Private Team Mode (Cloudflare Pages + Supabase)**  
   Lets you host a private instance for yourself and invited friends/team members with login, per-user synced **Glossary & Rules**, **History**, and **Chats** (isolated via Postgres Row-Level Security), and central LLM & Web Search API keys encrypted inside a server-side Vault — so members can use the app without ever seeing raw API keys.

```bash
# Production build
npm run build

# Start Node server after building
npm start
```

---

## Step-by-Step Guide: Private Team Mode (Cloudflare Pages + Supabase Free Tier)

You can run Private Team Mode completely on **Cloudflare Pages (Free)** + **Supabase (Free Plan — 500 MB database, 50,000 MAU, 500,000 Edge Function calls/month)**.  
*(Note: On the Supabase Free Plan, projects automatically pause after 7 days with zero database activity and wake up again within ~1 minute when someone opens the app.)*

### Step 1: Create the Supabase Project & Database Tables
1. Create a new project at [supabase.com](https://supabase.com/) (free tier is enough).
2. In your Supabase Dashboard, open **SQL Editor** → **New query**.
3. Copy the entire contents of `supabase/migrations/001_uxz_private_team.sql` from this repository, paste it in, and click **Run**.
   - This creates the user profiles table, team settings, encrypted server secrets table (`uxz_server_secrets`), and per-user tables for **Glossary & Rules** (`uxz_preferences`), **History** (`uxz_history`), and **Chats** (`uxz_chats`) with strict Row-Level Security.

### Step 2: Configure Auth URLs in Supabase
1. In the Supabase Dashboard, go to **Authentication → URL Configuration**.
2. Set **Site URL** to your future Cloudflare Pages URL (e.g. `https://uxzwrite.pages.dev` or your custom domain).
3. Under **Redirect URLs**, add `https://uxzwrite.pages.dev/**` (and `http://localhost:3000/**` if you also want to test locally).
   - Without this step, invitation emails, magic links, and password reset links will not redirect back to your site properly.

### Step 3: Deploy the `uxz-proxy` Edge Function & Vault Secret
The Edge Function `supabase/functions/uxz-proxy/index.ts` handles AI streaming, Web Search requests, and AES-256-GCM encryption/decryption of your API keys on the server.

1. Install and log into the [Supabase CLI](https://supabase.com/docs/guides/cli) on your machine, then link your project (find your Project Reference ID in Supabase under **Project Settings → General**):
   ```bash
   npx supabase login
   npx supabase link --project-ref YOUR_PROJECT_REF
   ```
2. Set the required encryption secret and allowed frontend domain(s) (see `supabase/functions/.env.example`):
   ```bash
   # Generate a random 64-char encryption key for the server-side API vault
   npx supabase secrets set UXZ_VAULT_SECRET="$(openssl rand -hex 32)"

   # Restrict CORS to your exact Cloudflare Pages URL (comma-separated if using multiple)
   npx supabase secrets set ALLOWED_ORIGINS="https://uxzwrite.pages.dev"
   ```
   *(On Windows PowerShell without `openssl`, use `[Convert]::ToHexString((1..32 | ForEach-Object { Get-Random -Maximum 256 })).ToLower()` or any random 32+ character password.)*
3. Deploy the Edge Function (`--no-verify-jwt` is required because `uxz-proxy` verifies Supabase Auth tokens and admin/approval permissions itself):
   ```bash
   npx supabase functions deploy uxz-proxy --no-verify-jwt
   ```

### Step 4: Deploy to Cloudflare Pages
In your Supabase Dashboard under **Project Settings → API**, copy your **Project URL** and your **anon / public key** (never use the `service_role` key in the frontend!).

**Option A — Directly via Cloudflare Pages Dashboard (recommended):**
1. Go to **Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git** and select your repository.
2. Build settings:
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
3. Under **Environment variables (Production & Preview)**, add:
   - `VITE_SUPABASE_URL` = `https://YOUR_PROJECT_REF.supabase.co`
   - `VITE_SUPABASE_ANON_KEY` = `your-supabase-anon-key`
4. Click **Save and Deploy**.

**Option B — Via the included GitHub Actions Workflow:**
- In your GitHub repository under **Settings → Secrets and variables → Actions**, set `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `VITE_SUPABASE_URL`, and `VITE_SUPABASE_ANON_KEY`. Pushing to `main` automatically deploys via `.github/workflows/deploy-cloudflare-pages.yml`.

### Step 5: Claim Admin & Set Up Your Team
1. Open your deployed Cloudflare Pages URL — **üxz** automatically displays the login screen.
2. Switch to **Register** (`Registrieren`) and create your first account.
   - **The very first registered user is automatically promoted to approved `admin`.**
3. Click the **Key** icon in the top bar to store your AI provider key(s) (e.g. OpenRouter, Mistral, Anthropic, OpenAI) and optional Web Search key(s) (e.g. Tavily, Brave, Exa) inside the **Team Server Vault**.
4. Click the **Team (Users)** icon in the top bar to:
   - Invite friends by email (invited users are approved immediately), or
   - Approve/revoke users who registered themselves (all subsequent self-registrations stay blocked until you approve them), or
   - Toggle whether self-registration shows as open or invite-only.

### Alternatives to Hosted Supabase Cloud
If you prefer not to rely on Supabase Cloud (or want to avoid the Free Plan's 7-day inactivity pause), you have two options that work **out of the box** with this codebase:

1. **Self-Hosted Supabase (via Docker, Coolify, or Dokploy on your own VPS)**  
   Run the official open-source Supabase stack on your own server (e.g. Hetzner, Netcup, or DigitalOcean). Everything works identically with the same `001_uxz_private_team.sql` schema, `uxz-proxy` Edge Function, `VITE_SUPABASE_URL`, and `VITE_SUPABASE_ANON_KEY` — with full data sovereignty and no auto-pause.
2. **Node Server Mode behind Cloudflare Zero Trust / Access or Authelia (no Supabase needed)**  
   Deploy the included Express backend (`npm run build && npm start`) on any Node host (Coolify, Railway, Fly.io, Render, or Docker) and put **Cloudflare Access (Zero Trust)**, **Authentik**, or **Authelia** in front of the domain for private email/OAuth login. Configure your shared AI & Web Search API keys directly as server environment variables (`OPENROUTER_API_KEY`, `TAVILY_API_KEY`, etc.) so they never reach any visitor's browser.
   *(Note: Pure alternative BaaS platforms such as **PocketBase**, **Appwrite**, or **Cloudflare Workers + D1 + Turnstile** are also viable architectures for self-hosting, though they would require swapping out the `supabaseClient` / Edge Function adapter in `src/lib/supabaseClient.ts` and `supabase/functions/uxz-proxy`.)*

---

## Privacy & Data Handling

- **No Operator Tracking**: üxz does not include analytics, advertising trackers, or operator telemetry. A dedicated **Privacy & Data Flows** view inside the app explains clearly what is stored locally in your browser or synced to your private Supabase database.
- **Hosting & Inference Providers**: Static hosting platforms (such as GitHub Pages or Cloudflare Pages) log standard HTTP access metadata, and text submitted for refinement or translation is sent only to the AI provider or local endpoint you select (with EU options via Mistral AI / Requesty EU and OpenRouter **Zero Data Retention** filtering). In Private Team Mode, provider and search API keys remain strictly server-side inside the Supabase Edge Function & encrypted Postgres vault.
