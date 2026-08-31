# AmolOS-Agent — Local Setup Guide (Apne Computer Par Kaise Chalayein)

AmolOS-Agent ek autonomous content-rewards operations platform hai: campaigns research karta hai, content generate/check karta hai, official APIs se publish karta hai, proof submit karta hai, rewards track karta hai — sab kuch honest statuses ke saath (koi bhi cheez fake nahi hoti).

---

## 1. Kya-Kya Chahiye (Requirements)

| Cheez | Kyun | Kahan se |
|---|---|---|
| **Node.js v24+** | Runtime (engines field me >=24 required) | https://nodejs.org (LTS 24) |
| **npm 10+** | Node ke saath aata hai | Node install hote hi mil jata hai |
| **git** (optional) | Code versioning ke liye | https://git-scm.com |
| **ffmpeg** (optional) | Audio/video inspection + ASR features ke liye | https://ffmpeg.org/download.html |

Check karne ke liye:

```bash
node -v    # v24.x ya usse upar dikhna chahiye
npm -v
```

> Windows par better-sqlite3 (database driver) ke prebuilt binaries aate hain, to normal `npm install` chal jata hai. Agar native build error aaye to "Visual Studio Build Tools" (Desktop C++ workload) install kar lena.

---

## 2. Code Apne Computer Par Kaise Layein

Do tarike hain:

1. **Folder copy**: Pura project folder (zip karke) apne computer par copy kar do — `node_modules`, `.next`, `.next-prod`, `data/`, `dev.log`, `.env*` ko copy karne ki zaroorat NAHI hai (ye sab fresh ban jayega).
2. **Git se**: Agar tumne is project ko apne GitHub par push kiya hai:
   ```bash
   git clone <tumhara-repo-url>
   cd amolos-agent
   ```

---

## 3. Setup — Step by Step

> 💡 **Windows / Mac / Linux — sab scripts ab cross-platform hain.** Purane version me `npm run dev` Unix-only `tee` command use karta tha (Windows par error: `'tee' is not recognized`). Latest code me ye fix ho chuka hai — naya code apne computer par le lo (Section 2), phir niche ke steps follow karo.

Project root folder ke andar (jahan `package.json` hai) ye commands chalao:

### Step 1 — Dependencies install karo

```bash
npm install
```

### Step 2 — Ek command setup (RECOMMENDED)

```bash
npm run setup
```

Ye `.env` file bana degi **asli random secrets** ke saath (AUTH_SECRET, DB_ENCRYPTION_KEY) + ek **strong random admin password** — jo screen par print ho jayega. Bas wahi username/password se login karna.

- Agar `.env` pehle se hai → kuch nahi chhedta, sirf bata deta hai
- Purani values (.env.runtime wali) ho → wahi adopt karta hai, data safe rehta hai

**Manual tareeka** (agar khud likhna ho): project root me `.env` naam ki file banao — **BEFORE first start**:

```env
ADMIN_USERNAME=amol
ADMIN_PASSWORD=TumharaApnaStrong!Password
```

> Ye sirf **pehli baar** database banne par use hota hai — tab ye credentials seed ho jaate hain.
> Na `.env` banao na `npm run setup` chalao — tab dev default `admin` / `AmolAdmin!2026` se admin ban jata hai (self-healing) — baad me ek command se change kar sakte ho (Section 4 dekho).

Baaki secrets (`AUTH_SECRET`, `DB_ENCRYPTION_KEY`) ki zaroorat nahi likhni — agar missing hain to system khud generate karke `.env.runtime` (gitignored) me save kar leta hai. Chaaho to apne bhi de sakte ho:

```env
# optional (32+ chars / 64 hex chars)
AUTH_SECRET=<random-lambi-string>
DB_ENCRYPTION_KEY=<64-hex-chars>
```

### Step 3 — Database initialize karo (ya skip karo — auto hota hai)

```bash
npm run db:push
```

Ye `data/amolos.db` (SQLite) bana deta hai — migrations + admin seed. **Actually ye step optional hai**: agent ya dashboard pehli baar start hote hi ye sab khud kar dete hain (self-healing boot).

### Step 4 — DO terminals me start karo (dono chahiye)

**Terminal 1 — Agent (engine jo actual kaam karta hai):**

```bash
npm run agent
```

**Terminal 2 — Dashboard (web UI):**

```bash
npm run dev
```

### Step 5 — Browser me kholo

```
http://localhost:3000
```

Login page khulega → apna username/password daalo → dashboard.

---

## 4. Username / Password — Sab Kuch Jo Tumhe Pata Hona Chahiye

### Har baar daalna padega kya?

**NAHI.** Login ek baar karo — session **24 ghante** tak yaad rehta hai (browser cookie). `SESSION_TTL_HOURS` se badal sakte ho `.env` me:

```env
SESSION_TTL_HOURS=168   # 1 hafta
```

### Default password kya hai?

- Tumne Step 2 me apna `.env` likha → **wahi** username/password.
- Nahi likha → `admin` / `AmolAdmin!2026`.

### Password/username kabhi bhi change karna ho to?

Ek command, bas (purana password ki zaroorat NAHI — ye forgotten-password reset tool bhi hai):

```bash
# Interactive (sab kuch pooch lega):
npm run admin:password

# Ya seedha:
npm run admin:password -- --password NayaStrong!Pass2026

# Username bhi saath me badalna ho:
npm run admin:password -- --user admin --set-username amol --password NayaStrong!Pass2026
```

Change ke baad dashboard me logout karke naye credentials se login kar lo. Har change audit-log me record hota hai (password kabhi log/plaintext me nahi likha jata).

> ⚠️ **Important:** `.env` me `ADMIN_PASSWORD` badalne se purana login password change NAHI hota (wo database me hash ke roop me pada hai). Hamesha upar wala command use karo.

### YouTube/Instagram/platform ke passwords (agent wale)?

Ye login se alag hain — **dashboard → Credentials page** use karo (`http://localhost:3000/credentials`):

- Koi bhi platform, koi bhi time: add / replace / disable / delete
- Password ya token change hua? Naya waha paste kar do — **agent next job turant naya use karta hai, restart kuch nahi karna padta**
- "Verify" button real platform endpoint se check karta hai credential sahi hai ya nahi
- Agar agent ko 401/403 milta hai to credential auto-INVALID mark hota hai aur notification aata hai

---

## 5. Autopilot — One Click, Full Pipeline 🚀

Dashboard ke **Autopilot** page par jao aur **▶ RUN** dabao. Agent khud ye sab karega (best available campaign par):

1. **Select** — best CANDIDATE campaign chunta hai (score + past lessons ke saath)
2. **Join** — whop.com campaign ho to agent TUMHARE logged-in browser session se REAL join karta hai (free checkout automatic, paid par approval maangta hai); doosre sources par AutonomyGovernor rules ke hisaab se join (level 4 + trust/total floors clear hone par automatic)
3. **Requirements** — requirement doc/rules compile + research
4. **Plan** — LLM se content strategy (video prompt ke saath)
5. **Generate** — real Z.AI se video create
6. **Verify** — self-inspection (technical + vision + audio, PASS chahiye)
7. **Publish** — tumhare account par YouTube API se upload (Credentials page ka token use hota hai)
8. **Submit** — video link + proof evidence ka complete submission package
9. **Learn** — galtiyon se lessons; agli run me wahi source/campaign deprioritize hota hai

**Important (honesty):**
- **Autonomy level 4** (Settings me) chahiye full-auto ke liye — warna join/publish par manzuri maangega
- **YouTube credential** Credentials page par add karo (upload ke liye)
- **Whop submission** — Whop ka koi official public submission API nahi hai. Ab agent tumhare logged-in browser session se campaign page par submission form dhundhta hai (milta hai to proof link wahan submit); form nahi milta to complete package ready rehta hai aur aakhri submit tumhare liye (fake success kabhi nahi)
- Koi stage par dikkat aaye (rate limit, credential missing) → run **pause** hota hai exact instructions ke saath → problem fix karke **Resume** dabao — completed stages dobara nahi honge

Agent worker **ONLINE** hona chahiye (`npm run agent` — page par status dikhta hai).

---

## 5b. Tumhara Apna Whop Account — Agent Tumhari ID Se Kaam Karta Hai 🔑

Ab agent **tumhare personal Whop account se login karke** campaign join karta hai, discover karta hai aur proof submit karta hai — REAL browser me, tumhari email+password se:

### Ek Baar Setup (5 minute)

1. **Whop account me password set karo** — whop.com → Settings → password (Google/Apple sign-in wale accounts pehle password set karein)
2. **Credentials page** → Whop → "Your Whop account login" → apni email + password daalo (AES-256 encrypted, agent turant pick karta hai — restart nahi)
3. **Browser install** (ek baar): `npm run browser:install` — Chromium download hota hai
4. **Accounts page** → **Test login now** dabao — agent real browser me whop.com par sign-in try karega
5. Agar Whop **CAPTCHA / email-code / 2FA** maange — agent kabhi bypass NAHI karta. Bas terminal me chalao:
   ```bash
   npm run login:whop
   ```
   Ek browser window khulegi — **khud login complete karo (ek baar)** — session `data/browser-profiles/whop` me save ho jaati hai aur uske baad agent headless chalta rehta hai. ✅

### Uske Baad Kya Automatic Hota Hai

- **Join**: Whop campaign par (whop.com wala sourceUrl) agent real browser me join button dabata hai — **FREE checkout automatic**, PAID checkout kabhi nahi (payment approval checkpoint ban jaata hai)
- **Discover**: JS-rendered listing pages (jaise whop.com pages) ab real browser me render hoke scan hoti hain — naye campaigns khud milte hain
- **Submit**: campaign page par submission form mila to proof link wahi submit hota hai; form nahi mila to honest manual-package (pehle jaisa)
- **Login check**: har 30 minute me session zinda hai ya nahi — expiry par khud re-login

### YouTube / Instagram (Honest Note)

YouTube/Instagram khud password-automation **block** karte hain (device verification + 2FA) — duniya me har real tool (Buffer, Metricool...) wahan **official API + one-time OAuth** use karta hai. Wahi yahan bhi hai: **Credentials page** par refresh token ek baar paste karo (guided steps di hain) → uske baad agent tumhare channel se automatic upload karta hai. Fake login kabhi nahi.

### Kuch Bhi Galat Lage To

- `Accounts` page par har platform ka **login status + last check + evidence** dikhta hai (LOGGED IN / NEEDS ONE-TIME STEP / REJECTED / BROWSER MISSING...)
- `Checkpoints` page par pending one-time steps (CAPTCHA/OTP/payment approval) aate hain — complete karke Autopilot **Resume**
- Screenshot evidence `data/browser-evidence/` me save hoti hai — har pause ka proof
- Browser layer band karna ho: Settings → `browser.enabled = false`

---

## 6. Optional Configuration (`.env`)

| Variable | Kya karta hai | Default |
|---|---|---|
| `ZAI_API_KEY` | Real AI generation (LLM/image) ke liye Z.AI API key | absent → AI features honest skip |
| `OLLAMA_BASE_URL` / `OLLAMA_MODEL` | Local Ollama fallback LLM | `http://localhost:11434` / `llama3.1` |
| `SESSION_TTL_HOURS` | Login kitne ghante yaad rahe | `24` |
| `DATABASE_PATH` | SQLite file ka path | `./data/amolos.db` |
| `YOUTUBE_CLIENT_ID` / `INSTAGRAM_CLIENT_ID` etc. | OAuth app credentials (Google/Meta console se) | optional — vault UI bhi use kar sakte ho |

Platform credentials (OAuth tokens, API keys, SMTP) `.env` me daalne ki zaroorat nahi — Credentials page se manage karo, wahi recommended tareeka hai.

---

## 7. Common Problems (Troubleshooting)

| Problem | Fix |
|---|---|
| `'tee' is not recognized` (`npm run dev` par) | Purana code hai — latest code lo (ye fix ho chuka hai; ab `node scripts/dev-server.mjs` chalta hai jo Windows par bhi kaam karta hai) |
| `npm start` → `AUTH_SECRET: Required; DB_ENCRYPTION_KEY: Required; ADMIN_PASSWORD: Required` | Ye **production mode ka fail-fast** hai (self-healing sirf dev me hoti hai). Local par `npm run dev` use karo; production chahiye to pehle `npm run setup` chalao (`.env` ban jayegi), phir `npm run build && npm start` |
| `npm start` → "production build nahi mila" | Pehle `npm run build` chalao — build `.next-prod` me banta hai, dev server ka `.next` alag rehta hai |
| Browser layer "BROWSER MISSING" | `npm run browser:install` chalao (Chromium download hota hai, ek baar) |
| Whop login "NEEDS ONE-TIME STEP" | `npm run login:whop` chalao, window me ek baar login/CAPTCHA/code complete karo — session persist ho jaati hai |
| Whop login "REJECTED" | Credentials page par email/password replace karo (Whop account ka password hi hona chahiye) |
| `Unsupported engine` / Node version error | Node.js 24+ install karo |
| better-sqlite3 build fail (Windows) | `npm install --global windows-build-tools` ya VS Build Tools (C++ workload) |
| Port 3000 busy | `npm run dev -- -p 3001` |
| Login nahi ho raha | `npm run admin:password` se password reset karo |
| Dashboard khali/DB corrupt lage | `data/` folder delete karke `npm run db:push` — fresh DB ban jayega (data loss hoga, code nahi) |
| AI generation skip ho raha hai | `.env` me `ZAI_API_KEY` daalo ya Ollama chalao |

---

## 8. Production Me Lena Ho To

```bash
npm run setup     # .env bana degi (agar nahi hai) — secrets + admin password
npm run build
npm run start
npm run agent     # engine alag process me
```

Production me self-healing secrets **off** ho jaate hain — sab kuch explicitly set karna padta hai (isliye `npm run setup` ya apni `.env` zaroori hai). Chaaho to `.env` me ye bhi tune kar sakte ho:

```env
NODE_ENV=production
SESSION_TTL_HOURS=12
```
