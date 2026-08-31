/**
 * Platform credential specifications — which credential kinds each platform
 * accepts, which fields they consist of, and how they can be VERIFIED for
 * real against the platform's official API.
 *
 * The guidance text documents the genuine, official way to obtain each
 * credential (developer consoles / OAuth playgrounds / bot fathers). Nothing
 * here automates account login, bypasses CAPTCHA/OTP/2FA, or scrapes — the
 * vault only ever holds credentials the operator supplies through official
 * channels.
 */

import type { CredentialKind, FieldSpec, KindSpec, PlatformSpec } from "./types.js";

function f(name: string, label: string, opts: { required?: boolean; secret?: boolean; placeholder?: string } = {}): FieldSpec {
  return {
    name,
    label,
    required: opts.required ?? true,
    secret: opts.secret ?? true,
    placeholder: opts.placeholder,
  };
}

const GOOGLE_OAUTH_GUIDANCE = [
  "Open console.cloud.google.com → create (or select) a project.",
  "Enable the API you need (e.g. YouTube Data API v3 for youtube, Gmail API for gmail) under 'APIs & Services → Library'.",
  "OAuth consent screen → add yourself as a test user, then create an OAuth 2.0 Client ID (type: Web or Desktop) under 'Credentials'.",
  "Open developers.google.com/oauthplayground → gear icon → 'Use your own OAuth credentials' → paste the client ID/secret.",
  "Select the scopes you need, authorize, and exchange the code — copy the REFRESH token (it stays valid until you revoke it).",
  "Changing your Google account password does NOT normally invalidate this refresh token; if you revoke sessions or delete the OAuth client, just paste a new refresh token here.",
];

const kind = (spec: KindSpec): KindSpec => spec;

export const PLATFORM_SPECS: Record<string, PlatformSpec> = {
  youtube: {
    key: "youtube",
    label: "YouTube",
    note: "Uploading requires an OAuth refresh token with the youtube.upload scope. An API key alone only reads public data.",
    kinds: [
      kind({
        kind: "oauth_refresh",
        title: "OAuth refresh token (full publishing)",
        description: "Google OAuth client + refresh token — the agent refreshes access tokens itself and can upload videos through the official YouTube Data API v3.",
        fields: [
          f("client_id", "Client ID", { secret: false, placeholder: "1234567890-abc.apps.googleusercontent.com" }),
          f("client_secret", "Client secret"),
          f("refresh_token", "Refresh token"),
        ],
        verifyMode: "google_oauth",
        guidance: GOOGLE_OAUTH_GUIDANCE,
      }),
      kind({
        kind: "api_key",
        title: "API key (public data only)",
        description: "Google API key — verifies quota and reads public data. It CANNOT upload videos; keep it for read-only analytics.",
        fields: [f("api_key", "API key", { placeholder: "AIza…" })],
        verifyMode: "youtube_api_key",
        guidance: ["console.cloud.google.com → APIs & Services → Credentials → 'Create credentials → API key'.", "Restrict the key to the YouTube Data API v3."],
      }),
      kind({
        kind: "access_token",
        title: "Access token (short-lived)",
        description: "A pre-obtained access token — expires within ~1 hour, so prefer the refresh-token kind.",
        fields: [f("access_token", "Access token")],
        verifyMode: "google_oauth",
        guidance: ["Get one from the OAuth playground token exchange (temporary — prefer oauth_refresh)."],
      }),
    ],
  },
  instagram: {
    key: "instagram",
    label: "Instagram",
    note: "Publishing uses the official Instagram Graph API — it requires a Business/Creator account linked to a Facebook Page.",
    kinds: [
      kind({
        kind: "access_token",
        title: "Graph API long-lived token",
        description: "Long-lived user token (≈60 days) with instagram_content_publish + the linked IG business user id.",
        fields: [
          f("access_token", "Long-lived access token"),
          f("ig_user_id", "IG business user ID", { secret: false, placeholder: "1784…" }),
        ],
        verifyMode: "graph_instagram",
        guidance: [
          "Convert the Instagram account to Business/Creator and link it to a Facebook Page (Instagram app settings).",
          "developers.facebook.com → Tools → Graph API Explorer → select your app → 'User or Page' token with pages_show_list, instagram_basic, instagram_content_publish permissions.",
          "Exchange the short-lived token for a long-lived one: GET graph.facebook.com/v21.0/oauth/access_token?grant_type=fb_exchange_token&… (≈60 days validity).",
          "Find the IG user id: GET graph.facebook.com/v21.0/me/accounts?fields=instagram_business_account.",
          "When the token expires or you change the account password, generate a fresh one here — takes under a minute.",
        ],
      }),
    ],
  },
  gmail: {
    key: "gmail",
    label: "Gmail",
    note: "Read-only Gmail intelligence (campaign/account emails) through the official Gmail API v1.",
    kinds: [
      kind({
        kind: "oauth_refresh",
        title: "OAuth refresh token (read-only)",
        description: "Google OAuth client + refresh token with the gmail.readonly scope.",
        fields: [
          f("client_id", "Client ID", { secret: false }),
          f("client_secret", "Client secret"),
          f("refresh_token", "Refresh token"),
        ],
        verifyMode: "google_oauth",
        guidance: GOOGLE_OAUTH_GUIDANCE,
      }),
    ],
  },
  whop: {
    key: "whop",
    label: "Whop",
    note: "Your own Whop account: email+password drives a REAL browser login (persistent session) for campaign discovery, joining and proof submission. API keys are separate (dashboard-scoped).",
    kinds: [
      kind({
        kind: "api_key",
        title: "API key",
        description: "Bearer API key from the Whop dashboard.",
        fields: [f("api_key", "API key")],
        verifyMode: "whop",
        guidance: ["whop.com → your dashboard → Settings → API Keys → 'Generate new key'.", "Paste it here; the Verify button performs a real authenticated GET /user call."],
      }),
      kind({
        kind: "username_password",
        title: "Your Whop account login",
        description:
          "The email + password of YOUR Whop account. The agent signs into whop.com in a real browser with a persistent profile — campaigns are then discovered, joined and submitted as you. If Whop asks for a CAPTCHA/email-code/2FA once, you complete it in the login window (npm run login:whop) and the session persists.",
        fields: [
          f("username", "Whop account email", { secret: false, placeholder: "you@example.com" }),
          f("password", "Whop account password"),
        ],
        verifyMode: "browser_session",
        guidance: [
          "Whop account me password set hona chahiye (Whop → Settings → password). Google/Apple sign-in wale accounts: pehle password set karo.",
          "Paste email+password here — the agent picks them up immediately (no restart).",
          "Accounts page → Test Login chalao: agent real browser me whop.com par sign-in try karega.",
          "Agar Whop CAPTCHA / email code / 2FA maange — agent kabhi bypass NAHI karta. Ek baar `npm run login:whop` window me complete karo, session persist ho jayegi.",
        ],
      }),
    ],
  },
  x: {
    key: "x",
    label: "X (Twitter)",
    note: "Official X API v2 endpoints only.",
    kinds: [
      kind({
        kind: "access_token",
        title: "User access token",
        description: "OAuth 2.0 user access token with tweet.read scope (used as a Bearer token).",
        fields: [f("access_token", "User access token")],
        verifyMode: "twitter_me",
        guidance: ["developer.x.com → Project & App → set up OAuth 2.0 (User authentication settings).", "Generate the access token & refresh token for your user; paste the ACCESS token here."],
      }),
      kind({
        kind: "api_key",
        title: "App-only Bearer token",
        description: "App-only Bearer token (read-only, app-level — no user context).",
        fields: [f("api_key", "Bearer token")],
        verifyMode: "twitter_me",
        guidance: ["developer.x.com → your App → 'Keys and tokens' → Bearer Token."],
      }),
    ],
  },
  linkedin: {
    key: "linkedin",
    label: "LinkedIn",
    note: "Official LinkedIn APIs with OpenID Connect profile verification.",
    kinds: [
      kind({
        kind: "access_token",
        title: "Access token",
        description: "Member access token from 'Sign In with LinkedIn using OpenID Connect'.",
        fields: [f("access_token", "Access token")],
        verifyMode: "linkedin_me",
        guidance: ["developer.linkedin.com → Create app → add the 'Sign In with LinkedIn using OpenID Connect' product.", "Complete the OAuth 2.0 authorization code flow (e.g. via the API docs 'Token inspector' or your own redirect) and paste the member token here."],
      }),
    ],
  },
  facebook: {
    key: "facebook",
    label: "Facebook",
    note: "Graph API — page-level posting uses Page access tokens.",
    kinds: [
      kind({
        kind: "access_token",
        title: "Page access token",
        description: "Long-lived Page token with pages_manage_posts.",
        fields: [f("access_token", "Page access token")],
        verifyMode: "graph_facebook",
        guidance: ["developers.facebook.com → Tools → Graph API Explorer → Page token with pages_manage_posts, pages_read_engagement.", "Extend to a long-lived page token via the documented oauth/access_token exchange."],
      }),
    ],
  },
  tiktok: {
    key: "tiktok",
    label: "TikTok",
    note: "Official Content Posting API requires an approved app; this verifies the token via /v2/user/info.",
    kinds: [
      kind({
        kind: "access_token",
        title: "User access token",
        description: "TikTok user access token (open APIs).",
        fields: [f("access_token", "Access token")],
        verifyMode: "tiktok_me",
        guidance: ["developers.tiktok.com → your app → Content Posting API product.", "Complete the OAuth flow for your account and paste the user access token here."],
      }),
    ],
  },
  discord: {
    key: "discord",
    label: "Discord",
    note: "Bot token for official Discord API v10.",
    kinds: [
      kind({
        kind: "api_key",
        title: "Bot token",
        description: "Application bot token — verified with a real GET /users/@me call.",
        fields: [f("api_key", "Bot token")],
        verifyMode: "discord_me",
        guidance: ["discord.com/developers/applications → your application → Bot → 'Reset Token' → copy.", "Never share it; reset it here whenever needed."],
      }),
    ],
  },
  telegram: {
    key: "telegram",
    label: "Telegram",
    note: "Bot token from @BotFather for the official Bot API.",
    kinds: [
      kind({
        kind: "api_key",
        title: "Bot token",
        description: "Bot token — verified with a real getMe call.",
        fields: [f("api_key", "Bot token", { placeholder: "123456:ABC-DEF…" })],
        verifyMode: "telegram_me",
        guidance: ["Telegram → @BotFather → /newbot (or /mybots → API Token).", "If you revoke and regenerate the token, paste the new one here."],
      }),
    ],
  },
  reddit: {
    key: "reddit",
    label: "Reddit",
    note: "Stored for official script-app API access only (password grant). The agent never automates interactive logins, never bypasses 2FA.",
    kinds: [
      kind({
        kind: "username_password",
        title: "Account credentials",
        description: "Username + password for Reddit 'script' apps (official password grant). If 2FA is enabled on the account this will not work — use an OAuth refresh/script token approach instead.",
        fields: [
          f("username", "Username", { secret: false }),
          f("password", "Password"),
        ],
        verifyMode: "none",
        guidance: ["reddit.com/prefs/apps → create an app of type 'script'.", "Reddit script apps authenticate with HTTP Basic (app credentials) + your username/password via the official /api/v1/access_token endpoint.", "If you change your Reddit password, update this credential — one paste, immediate effect."],
      }),
    ],
  },
  smtp: {
    key: "smtp",
    label: "Email (SMTP)",
    note: "Outgoing email credentials, verified with a real SMTP AUTH LOGIN handshake.",
    kinds: [
      kind({
        kind: "username_password",
        title: "SMTP login",
        description: "Username + password (use an App Password where the provider requires it) + server host/port.",
        fields: [
          f("username", "Username / email", { secret: false, placeholder: "you@gmail.com" }),
          f("password", "Password / app password"),
          f("host", "SMTP host", { secret: false, placeholder: "smtp.gmail.com" }),
          f("port", "Port", { secret: false, placeholder: "465" }),
        ],
        verifyMode: "smtp",
        guidance: ["Gmail: enable 2-Step Verification → myaccount.google.com/apppasswords → create one for Mail.", "Outlook/other providers: use their documented app password for SMTP.", "The Verify button performs a genuine TLS + AUTH LOGIN handshake against the server."],
      }),
    ],
  },
};

/** Generic spec used for `custom:<name>` platforms — any kind, no assumptions. */
export function customPlatformSpec(platformKey: string): PlatformSpec {
  const label = platformKey.replace(/^custom:/, "").replace(/_/g, " ");
  return {
    key: platformKey,
    label: label.charAt(0).toUpperCase() + label.slice(1),
    note: "Custom platform — the agent has no built-in integration; credentials are stored securely for future/manual-assisted use.",
    kinds: [
      kind({
        kind: "api_key",
        title: "API key",
        description: "A single secret key/token.",
        fields: [f("api_key", "API key / token")],
        verifyMode: "none",
        guidance: ["Paste the credential the platform's developer documentation asks for."],
      }),
      kind({
        kind: "access_token",
        title: "Access token",
        description: "A bearer-style access token plus optional extra identifiers.",
        fields: [f("access_token", "Access token"), f("account_id", "Account / user id", { required: false, secret: false })],
        verifyMode: "none",
        guidance: ["Paste the access token exactly as the platform issues it."],
      }),
      kind({
        kind: "username_password",
        title: "Username & password",
        description: "Account login pair (used only through official, documented programmatic logins — never interactive login automation).",
        fields: [f("username", "Username / email", { secret: false }), f("password", "Password")],
        verifyMode: "none",
        guidance: ["Change the password on the platform first, then paste the new one here — the agent picks it up immediately."],
      }),
      kind({
        kind: "custom_json",
        title: "Custom JSON",
        description: "Arbitrary key/value pairs as JSON.",
        fields: [f("json", "JSON value", { placeholder: '{"api_key":"…","region":"us-east-1"}' })],
        verifyMode: "none",
        guidance: ["Provide a JSON object; the agent integrations that accept custom JSON will read the fields they document."],
      }),
    ],
  };
}

export function getPlatformSpec(platform: string): PlatformSpec {
  return PLATFORM_SPECS[platform] ?? customPlatformSpec(platform);
}

export function getKindSpec(platform: string, kind: CredentialKind): KindSpec | null {
  return getPlatformSpec(platform).kinds.find((k) => k.kind === kind) ?? null;
}

/** All platforms the UI offers, in display order. */
export function listPlatformSpecs(): PlatformSpec[] {
  return Object.values(PLATFORM_SPECS);
}
