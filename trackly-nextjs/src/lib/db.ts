/**
 * Database configuration - connects to the SAME PostgreSQL database
 * as the existing Express app. Ensures required columns exist on startup.
 */
import { Pool } from 'pg';

function loadDatabaseCa(): string | undefined {
  const raw = process.env.DATABASE_CA_CERT?.trim();
  if (!raw) return undefined;
  // Accept raw PEM or base64-encoded PEM (platform env UIs often mangle newlines).
  return raw.includes('BEGIN CERTIFICATE')
    ? raw
    : Buffer.from(raw, 'base64').toString('utf8');
}

// DigitalOcean's managed PostgreSQL signs its server cert with a private CA
// that Node's default trust store doesn't know about. Supplying the CA here
// lets the pg client verify the connection without the global
// NODE_TLS_REJECT_UNAUTHORIZED=0 workaround.
const ca = loadDatabaseCa();

// Strip `sslmode` from DATABASE_URL before handing it to pg. pg-connection-string
// translates `sslmode=require` (and friends) into its own ssl object that
// REPLACES the explicit `ssl` option below, which would discard our CA. By
// removing the query param we let our `sslConfig` win.
const sanitizedDatabaseUrl = process.env.DATABASE_URL
  ? process.env.DATABASE_URL
      .replace(/([?&])sslmode=[^&]*(&|$)/g, (_m, pre, post) => (post === '&' ? pre : ''))
      .replace(/\?$/, '')
  : undefined;

// `sslmode=disable` in DATABASE_URL (a local Postgres without TLS, the
// README quick-start case) turns SSL off entirely; anything else keeps the
// explicit config below so a managed provider's CA is honoured.
const sslDisabled = /[?&]sslmode=disable(&|$)/.test(process.env.DATABASE_URL || '');

const sslConfig = process.env.DATABASE_URL && !sslDisabled
  ? {
      ...(ca ? { ca } : {}),
      rejectUnauthorized:
        process.env.NODE_ENV === 'production'
          ? process.env.DB_SSL_REJECT_UNAUTHORIZED !== 'false'
          : process.env.DB_SSL_REJECT_UNAUTHORIZED === 'true',
    }
  : false;

// Use global to prevent multiple pool instances in development (Next.js hot reload)
const globalForDb = globalThis as unknown as { pool: Pool | undefined; dbMigrated: boolean | undefined };

export const pool =
  globalForDb.pool ??
  new Pool({
    connectionString: sanitizedDatabaseUrl,
    ssl: sslConfig,
    max: parseInt(process.env.PG_POOL_MAX || '50', 10),
    min: parseInt(process.env.PG_POOL_MIN || '5', 10),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    statement_timeout: 30000, // Kill queries that run longer than 30s
    application_name: 'trackly-nextjs',
  });

if (process.env.NODE_ENV !== 'production') {
  globalForDb.pool = pool;
}

/**
 * Ensure required columns exist in the users table.
 * The Express app's config/db.js creates these via ALTER TABLE migrations,
 * but when the Next.js app is deployed independently (or first), these
 * columns may not exist yet. Runs once per process lifetime.
 */
let migratePromise: Promise<void> | null = null;

function runMigrations(): Promise<void> {
  if (globalForDb.dbMigrated) return Promise.resolve();
  if (migratePromise) return migratePromise;

  migratePromise = (async () => {
    try {
      // Base schema. The Express monolith that originally created these
      // tables was removed when the app was consolidated into Next.js, so
      // a fresh database (local dev, staging, disaster recovery) had no
      // users/brands tables at all and every request 500'd with
      // `relation "users" does not exist`. Every statement is IF NOT
      // EXISTS so production, where the tables already exist, is a no-op.
      // The ALTER TABLE block below still owns every column added since.
      await pool.query(`
        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          email TEXT NOT NULL UNIQUE,
          username TEXT,
          name TEXT,
          password_hash TEXT,
          plan TEXT NOT NULL DEFAULT 'free',
          role TEXT NOT NULL DEFAULT 'user',
          api_keys JSONB DEFAULT '{}',
          settings JSONB DEFAULT '{}',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS brands (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          data JSONB NOT NULL DEFAULT '{}',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS brands_user_id_idx ON brands(user_id);
        CREATE TABLE IF NOT EXISTS team_members (
          id SERIAL PRIMARY KEY,
          owner_id TEXT NOT NULL,
          member_id TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'viewer',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (owner_id, member_id)
        );
        CREATE INDEX IF NOT EXISTS team_members_member_id_idx ON team_members(member_id);
        -- Brands this member can open. NULL = all of the owner's (lib/team-scope).
        ALTER TABLE team_members ADD COLUMN IF NOT EXISTS brand_ids JSONB;
        CREATE TABLE IF NOT EXISTS audit_logs (
          id SERIAL PRIMARY KEY,
          user_id TEXT,
          action TEXT NOT NULL,
          target_type TEXT,
          target_id TEXT,
          details JSONB,
          ip TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS audit_logs_user_id_idx ON audit_logs(user_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS notifications (
          id SERIAL PRIMARY KEY,
          user_id TEXT NOT NULL,
          type TEXT,
          title TEXT,
          message TEXT,
          data JSONB,
          read BOOLEAN NOT NULL DEFAULT FALSE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS notifications_user_id_idx ON notifications(user_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS api_logs (
          id SERIAL PRIMARY KEY,
          user_id TEXT,
          platform TEXT,
          query TEXT,
          status TEXT,
          model TEXT,
          error TEXT,
          response_ms INT,
          tokens_in INT,
          tokens_out INT,
          cost NUMERIC,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS api_logs_created_at_idx ON api_logs(created_at DESC);
        CREATE TABLE IF NOT EXISTS prompt_runs (
          id TEXT PRIMARY KEY,
          brand_id TEXT NOT NULL,
          prompt TEXT,
          platform TEXT,
          model TEXT,
          mentioned BOOLEAN DEFAULT FALSE,
          sentiment TEXT,
          recommended BOOLEAN DEFAULT FALSE,
          list_position INT,
          citations JSONB DEFAULT '[]',
          competitor_mentions JSONB DEFAULT '[]',
          success BOOLEAN DEFAULT TRUE,
          error_message TEXT,
          batch_id TEXT,
          response_raw TEXT,
          cache_hit BOOLEAN DEFAULT FALSE,
          status TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS prompt_runs_brand_id_idx ON prompt_runs(brand_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS prompt_runs_batch_id_idx ON prompt_runs(batch_id);
        CREATE TABLE IF NOT EXISTS recommendations (
          id TEXT PRIMARY KEY,
          brand_id TEXT NOT NULL,
          prompt TEXT,
          type TEXT,
          severity TEXT,
          title TEXT,
          description TEXT,
          playbook_id TEXT,
          payload JSONB,
          status TEXT NOT NULL DEFAULT 'open',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS recommendations_brand_id_idx ON recommendations(brand_id);
        CREATE TABLE IF NOT EXISTS alert_rules (
          id TEXT PRIMARY KEY,
          brand_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          name TEXT,
          condition_type TEXT,
          condition_params JSONB,
          action_type TEXT,
          action_params JSONB,
          cooldown_hours INT DEFAULT 24,
          enabled BOOLEAN NOT NULL DEFAULT TRUE,
          last_triggered_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS alert_rules_brand_id_idx ON alert_rules(brand_id);
        -- Set when a user turns a rule on; the scan-finish evaluator only
        -- sends for rules with it set (lib/ai-alerts). Nullable, no backfill.
        ALTER TABLE alert_rules ADD COLUMN IF NOT EXISTS turned_on_at TIMESTAMPTZ;
        CREATE TABLE IF NOT EXISTS brand_facts (
          id SERIAL PRIMARY KEY,
          brand_id TEXT NOT NULL,
          fact_key TEXT NOT NULL,
          fact_value TEXT,
          category TEXT,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (brand_id, fact_key)
        );
        CREATE TABLE IF NOT EXISTS accuracy_issues (
          id SERIAL PRIMARY KEY,
          brand_id TEXT NOT NULL,
          platform TEXT,
          model TEXT,
          fact_key TEXT,
          expected TEXT,
          found TEXT,
          severity TEXT,
          category TEXT,
          explanation TEXT,
          run_id TEXT,
          source_url TEXT,
          query TEXT,
          date TIMESTAMPTZ,
          fixed BOOLEAN NOT NULL DEFAULT FALSE,
          fixed_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS accuracy_issues_brand_id_idx ON accuracy_issues(brand_id);
        CREATE TABLE IF NOT EXISTS password_reset_tokens (
          token TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          email TEXT,
          expires_at TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS webhook_events (
          event_id TEXT PRIMARY KEY,
          event_type TEXT,
          processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        -- Mirrors ensureActiveRunsTable() in /api/brands/[id]/run. Created
        -- here too because /api/api-logs, /api/credits/ledger and
        -- /api/runs/active read it before any run has ever been triggered
        -- on a fresh database, and the api-logs page 500'd on that.
        CREATE TABLE IF NOT EXISTS active_runs (
          id TEXT PRIMARY KEY,
          brand_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'running',
          total_expected INT DEFAULT 0,
          received INT DEFAULT 0,
          found_count INT DEFAULT 0,
          error_count INT DEFAULT 0,
          results JSONB DEFAULT '[]'::jsonb,
          final_data JSONB,
          error TEXT,
          platforms JSONB DEFAULT '[]'::jsonb,
          queries JSONB DEFAULT '[]'::jsonb,
          started_at TIMESTAMPTZ DEFAULT NOW(),
          completed_at TIMESTAMPTZ,
          updated_at TIMESTAMPTZ DEFAULT NOW(),
          last_platform_attempted TEXT,
          last_query_attempted TEXT,
          last_attempt_at TIMESTAMPTZ,
          kind TEXT,
          credits_refunded BOOLEAN NOT NULL DEFAULT FALSE
        );
        ALTER TABLE brands ADD COLUMN IF NOT EXISTS first_run_at TIMESTAMPTZ;
      `);

      // One-time: the platform defaults moved to the cheapest model on each
      // engine (gpt-5.4-nano, Claude Haiku 4.5, Gemini 2.5 Flash Lite). An
      // admin selection that merely re-stated the OLD default was
      // indistinguishable from "no selection" when it was saved, so drop
      // those entries and let the new default apply. Anything else the
      // admin chose deliberately (gpt-5.4, Sonnet, Pro, Grok 4, Sonar Pro)
      // is left untouched. No-op once run; harmless if site_config is absent.
      await pool.query(`
        UPDATE site_config
           SET value = (value - 'ChatGPT')
         WHERE key = 'platform_models' AND value->>'ChatGPT' = 'gpt-5.4-mini';
        UPDATE site_config
           SET value = (value - 'Claude')
         WHERE key = 'platform_models' AND value->>'Claude' = 'claude-fable-5';
        UPDATE site_config
           SET value = (value - 'Gemini')
         WHERE key = 'platform_models' AND value->>'Gemini' = 'gemini-2.5-flash';
      `).catch((e: { code?: string }) => {
        // 42P01 = site_config not created yet (fresh DB); nothing to migrate.
        if (e?.code !== '42P01') throw e;
      });

      await pool.query(`
        ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN DEFAULT FALSE;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS verify_token TEXT;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS verify_token_expires TIMESTAMPTZ;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS verify_token_hashed BOOLEAN DEFAULT FALSE;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS refresh_token TEXT;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS google_id TEXT;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS settings JSONB DEFAULT '{}';
        ALTER TABLE users ADD COLUMN IF NOT EXISTS trial_ends_at TIMESTAMPTZ;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS email_normalized TEXT;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS signup_ip TEXT;
        CREATE INDEX IF NOT EXISTS users_email_normalized_idx ON users(email_normalized);
        CREATE INDEX IF NOT EXISTS users_signup_ip_idx ON users(signup_ip);
        CREATE TABLE IF NOT EXISTS trial_usage (
          user_id TEXT NOT NULL,
          usage_date DATE NOT NULL,
          prompts_used INT NOT NULL DEFAULT 0,
          PRIMARY KEY (user_id, usage_date)
        );
        CREATE TABLE IF NOT EXISTS trial_global_usage (
          usage_date DATE PRIMARY KEY,
          prompts_used INT NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS user_sessions (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          refresh_token_hash TEXT NOT NULL UNIQUE,
          user_agent TEXT,
          ip TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS user_sessions_user_id_idx ON user_sessions(user_id);
        CREATE INDEX IF NOT EXISTS user_sessions_last_used_idx ON user_sessions(last_used_at);
        CREATE TABLE IF NOT EXISTS usage_counters (
          user_id TEXT PRIMARY KEY,
          period_month DATE NOT NULL,
          monthly_used INT NOT NULL DEFAULT 0,
          daily_date DATE NOT NULL,
          manual_daily_used INT NOT NULL DEFAULT 0,
          last_low_balance_notify_at TIMESTAMPTZ,
          last_reset_notify_at TIMESTAMPTZ,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS prompt_cooldowns (
          user_id TEXT NOT NULL,
          prompt_hash TEXT NOT NULL,
          expires_at TIMESTAMPTZ NOT NULL,
          PRIMARY KEY (user_id, prompt_hash)
        );
        CREATE INDEX IF NOT EXISTS prompt_cooldowns_expires_idx
          ON prompt_cooldowns(expires_at);
        CREATE TABLE IF NOT EXISTS email_outbox (
          id UUID PRIMARY KEY,
          to_email TEXT NOT NULL,
          subject TEXT NOT NULL,
          body_html TEXT NOT NULL,
          body_text TEXT,
          reply_to TEXT,
          template_key TEXT NOT NULL,
          payload_json JSONB NOT NULL DEFAULT '{}',
          status TEXT NOT NULL DEFAULT 'pending',
          attempts INT NOT NULL DEFAULT 0,
          max_attempts INT NOT NULL DEFAULT 5,
          next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          last_error TEXT,
          idempotency_key TEXT UNIQUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          sent_at TIMESTAMPTZ
        );
        CREATE INDEX IF NOT EXISTS email_outbox_pickup_idx
          ON email_outbox (status, next_attempt_at)
          WHERE status IN ('pending', 'failed');
        CREATE TABLE IF NOT EXISTS billing_events (
          id UUID PRIMARY KEY,
          user_id TEXT NOT NULL,
          event_type TEXT NOT NULL,
          from_plan TEXT,
          to_plan TEXT,
          subscription_id TEXT,
          dodo_event_id TEXT,
          source TEXT NOT NULL,
          details JSONB NOT NULL DEFAULT '{}',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS billing_events_user_created_idx
          ON billing_events (user_id, created_at DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS billing_events_dodo_event_id_uniq
          ON billing_events (dodo_event_id)
          WHERE dodo_event_id IS NOT NULL;
        -- Shared AI response cache. Cross-tenant by design: same prompt +
        -- platform + model + searchEnabled key produces the same answer for
        -- every customer asking on the same day. CREATE/ALTER are
        -- non-destructive so they're safe to run on a deploy where the
        -- table already exists with a different shape.
        --
        -- This block mirrors the prod schema introspected via PR #514
        -- (10 columns, all referenced by setCached as of PR #515) so a
        -- fresh-bootstrap DB matches prod exactly: types, nullability,
        -- and defaults. On the live prod table the CREATE TABLE is a
        -- no-op; the ALTERs below converge any pre-PR-#515 environment.
        CREATE TABLE IF NOT EXISTS response_cache (
          cache_key TEXT PRIMARY KEY,
          platform TEXT NOT NULL,
          model TEXT NOT NULL,
          query TEXT NOT NULL,
          brand_id TEXT,
          city TEXT,
          response JSONB NOT NULL,
          is_search BOOLEAN DEFAULT false,
          created_at TIMESTAMPTZ DEFAULT NOW(),
          expires_at TIMESTAMPTZ NOT NULL
        );
        -- Forward-compat ALTERs for environments that already had the
        -- table with the original 6-column shape (pre-PR #515). All
        -- additive and idempotent - re-running the bootstrap on a
        -- partially-migrated DB converges on the prod column set
        -- without dropping data.
        --
        -- Asymmetry: prod's query column is NOT NULL, but
        -- ADD COLUMN ... NOT NULL on a populated table fails
        -- (Postgres rejects the constraint when existing rows would
        -- violate it). We add query as nullable here so the ALTER
        -- stays idempotent on dev DBs that pre-date PR #515. Fresh
        -- bootstraps still get NOT NULL via the CREATE TABLE above;
        -- prod already has it (verified via PR #514 introspection).
        -- Retrofit NOT NULL on legacy dev DBs manually after
        -- backfilling if you need it.
        ALTER TABLE response_cache ADD COLUMN IF NOT EXISTS query TEXT;
        ALTER TABLE response_cache ADD COLUMN IF NOT EXISTS brand_id TEXT;
        ALTER TABLE response_cache ADD COLUMN IF NOT EXISTS city TEXT;
        ALTER TABLE response_cache ADD COLUMN IF NOT EXISTS is_search BOOLEAN DEFAULT false;
        CREATE INDEX IF NOT EXISTS idx_response_cache_expires
          ON response_cache (expires_at);
        ALTER TABLE prompt_runs
          ADD COLUMN IF NOT EXISTS cache_hit BOOLEAN DEFAULT false;
        -- Explicit per-query outcome so a delivery failure is distinct from a
        -- legitimate "brand not mentioned": mentioned | not_mentioned | failed.
        -- The boolean success column stays for back-compat; this adds the
        -- three-way state the Results UI needs. Legacy rows have NULL status
        -- and the UI derives it from success/mentioned so old reads still work.
        ALTER TABLE prompt_runs
          ADD COLUMN IF NOT EXISTS status TEXT;
        -- Columns global search reads (src/lib/search.ts), for prompt_runs
        -- tables that predate them.
        ALTER TABLE prompt_runs ADD COLUMN IF NOT EXISTS prompt TEXT;
        ALTER TABLE prompt_runs ADD COLUMN IF NOT EXISTS platform TEXT;
        ALTER TABLE prompt_runs ADD COLUMN IF NOT EXISTS mentioned BOOLEAN DEFAULT FALSE;
        ALTER TABLE prompt_runs ADD COLUMN IF NOT EXISTS response_raw TEXT;
        ALTER TABLE prompt_runs ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
        ALTER TABLE prompt_runs ADD COLUMN IF NOT EXISTS error_message TEXT;
        -- Citation Decoder (Phase 1): one row per cited URL per prompt per
        -- engine. Normalized out of prompt_runs.citations (JSONB array) so
        -- the pattern engine can group/aggregate by url, domain, platform
        -- and date without unpacking JSON on every read. position is the
        -- 1-based order of the URL within the response's citation list.
        CREATE TABLE IF NOT EXISTS citations (
          id TEXT PRIMARY KEY,
          prompt_run_id TEXT NOT NULL,
          brand_id TEXT NOT NULL,
          prompt TEXT NOT NULL,
          platform TEXT NOT NULL,
          url TEXT NOT NULL,
          domain TEXT,
          position INT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        -- A citations table created by an older migration can predate some
        -- of these columns; global search (src/lib/search.ts) reads all of
        -- them. Added nullable so the ALTER succeeds on existing rows.
        ALTER TABLE citations ADD COLUMN IF NOT EXISTS brand_id TEXT;
        ALTER TABLE citations ADD COLUMN IF NOT EXISTS platform TEXT;
        ALTER TABLE citations ADD COLUMN IF NOT EXISTS url TEXT;
        ALTER TABLE citations ADD COLUMN IF NOT EXISTS domain TEXT;
        ALTER TABLE citations ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
        CREATE UNIQUE INDEX IF NOT EXISTS citations_run_url_uniq
          ON citations (prompt_run_id, url);
        CREATE INDEX IF NOT EXISTS citations_brand_created_idx
          ON citations (brand_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS citations_domain_idx
          ON citations (domain);
        -- Crawl queue + raw HTML store for cited pages. One row per unique
        -- URL across all tenants (the page content is the same no matter
        -- who saw it cited). The nightly /api/cron/crawl-citations job
        -- drains status IN ('pending','error') rows; the Phase 2 feature
        -- extractor reads the stored html.
        CREATE TABLE IF NOT EXISTS cited_pages (
          url TEXT PRIMARY KEY,
          domain TEXT,
          status TEXT NOT NULL DEFAULT 'pending',
          http_status INT,
          content_type TEXT,
          html TEXT,
          error TEXT,
          attempts INT NOT NULL DEFAULT 0,
          first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          last_fetched_at TIMESTAMPTZ,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS cited_pages_pickup_idx
          ON cited_pages (status, attempts, first_seen_at)
          WHERE status IN ('pending', 'error');
        -- Self-reported signup attribution ("Where did you find us?").
        -- The point of this table is the gap between the two halves: the
        -- source_* columns are what the human typed, the referrer /
        -- utm_* / gclid columns are what click tracking actually saw.
        -- Someone answering "ChatGPT" with an empty referrer is the dark
        -- funnel made countable - that comparison is the whole feature,
        -- so both halves are stored side by side on one row and neither
        -- is allowed to overwrite the other.
        CREATE TABLE IF NOT EXISTS signup_attribution (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          source TEXT NOT NULL,
          source_detail TEXT,
          signup_method TEXT NOT NULL DEFAULT 'email',
          referrer TEXT,
          referrer_domain TEXT,
          landing_path TEXT,
          utm_source TEXT,
          utm_medium TEXT,
          utm_campaign TEXT,
          utm_term TEXT,
          utm_content TEXT,
          gclid TEXT,
          promo_code TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS signup_attribution_source_idx
          ON signup_attribution (source, created_at DESC);
        CREATE INDEX IF NOT EXISTS signup_attribution_created_idx
          ON signup_attribution (created_at DESC);
        CREATE INDEX IF NOT EXISTS signup_attribution_promo_idx
          ON signup_attribution (promo_code)
          WHERE promo_code IS NOT NULL;
        -- Promotional offer published to AI crawlers via /llms.txt and
        -- /ai-offer.json, and to humans via /offer. One row per offer;
        -- the active flag is what the public surfaces read. Deliberately a real
        -- table rather than a hardcoded string so the offer can be turned
        -- off without a deploy - a promo that outlives its end date is a
        -- consumer-protection problem, not just a stale cache.
        CREATE TABLE IF NOT EXISTS promo_offers (
          id TEXT PRIMARY KEY,
          headline TEXT NOT NULL,
          body TEXT NOT NULL,
          code TEXT,
          starts_at TIMESTAMPTZ,
          ends_at TIMESTAMPTZ,
          active BOOLEAN NOT NULL DEFAULT FALSE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_by TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS promo_offers_single_active_idx
          ON promo_offers ((active)) WHERE active;
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'user_sessions_user_id_fkey'
          ) THEN
            ALTER TABLE user_sessions
              ADD CONSTRAINT user_sessions_user_id_fkey
              FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
          END IF;
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'billing_events_user_id_fkey'
          ) THEN
            ALTER TABLE billing_events
              ADD CONSTRAINT billing_events_user_id_fkey
              FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
          END IF;
        END $$;
      `);

      // Backfill existing single-column refresh tokens into user_sessions so
      // currently-logged-in users don't all get kicked out on deploy. Runs
      // once per token; subsequent process starts are no-ops.
      await pool.query(`
        INSERT INTO user_sessions (id, user_id, refresh_token_hash)
        SELECT md5(random()::text || clock_timestamp()::text || u.id), u.id, u.refresh_token
        FROM users u
        WHERE u.refresh_token IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM user_sessions s WHERE s.refresh_token_hash = u.refresh_token
          );
      `);

      // One-time invalidation of any plaintext verify_tokens left over
      // from before tokens were stored as sha256 hashes. Affected users
      // (unverified accounts) need to click "resend verification" to
      // get a fresh hashed token. Idempotent: rows already migrated
      // have verify_token_hashed = TRUE and are skipped.
      await pool.query(`
        UPDATE users
           SET verify_token = NULL, verify_token_expires = NULL
         WHERE verify_token IS NOT NULL AND verify_token_hashed = FALSE
      `);

      // Migrate plaintext TOTP secrets to encrypted-at-rest. Identify
      // plaintext by base32 shape: current stored values are raw base32
      // (A-Z2-7, no colons); encrypted values from encryptValue have the
      // shape "hex:hex:hex" (three colon-separated hex segments). Runs
      // once per process; the regex filter returns zero rows on
      // subsequent calls.
      try {
        const { encryptValue } = await import('./helpers');
        const res = await pool.query(`
          SELECT id, settings FROM users
          WHERE settings ? 'totp_secret'
            AND settings->>'totp_secret' !~ '^[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$'
        `);
        for (const row of res.rows as Array<{ id: string; settings: Record<string, unknown> }>) {
          const plaintext = row.settings.totp_secret as string;
          const encrypted = encryptValue(plaintext);
          if (!encrypted) continue;
          await pool.query(
            `UPDATE users SET settings = settings || jsonb_build_object('totp_secret', $1::text) WHERE id = $2`,
            [encrypted, row.id]
          );
        }
      } catch (e) {
        console.error('[DB] TOTP encryption migration failed:', (e as Error).message);
      }

      // One-time scrub of plaintext passwords from audit_logs.details.
      // The admin-backend user PUT used to log the raw request body, which
      // included the new password. The key is replaced with
      // passwordChanged: true. Idempotent: once scrubbed no row matches.
      // details is JSONB in the base schema; an older TEXT column is
      // handled by casting, limited to rows that look like a JSON object.
      try {
        const col = await pool.query(
          `SELECT data_type FROM information_schema.columns
            WHERE table_schema = current_schema() AND table_name = 'audit_logs' AND column_name = 'details'`
        );
        const type = col.rows[0]?.data_type as string | undefined;
        if (type === 'jsonb') {
          await pool.query(`
            UPDATE audit_logs
               SET details = (details - 'password') || '{"passwordChanged": true}'::jsonb
             WHERE jsonb_typeof(details) = 'object' AND details ? 'password'
          `);
        } else if (type === 'json' || type === 'text' || type === 'character varying') {
          await pool.query(`
            UPDATE audit_logs
               SET details = ((details::jsonb - 'password') || '{"passwordChanged": true}'::jsonb)::text${type === 'json' ? '::json' : ''}
             WHERE details::text LIKE '%"password"%'
               AND details::text ~ '^\\s*\\{'
               AND details::jsonb ? 'password'
          `);
        }
      } catch (e) {
        console.error('[DB] audit_logs password scrub failed:', (e as Error).message);
      }

      // One-time backfill of the citations table from historical
      // prompt_runs.citations arrays (last 90 days), so the Citation
      // Decoder has data on day one instead of starting cold. Guarded by
      // an emptiness check - both INSERTs are ON CONFLICT DO NOTHING and
      // therefore idempotent, but the guard keeps subsequent process
      // starts from re-scanning prompt_runs. Best-effort: the pool's 30s
      // statement_timeout bounds the scan, and a timeout here only means
      // the table fills from new runs going forward.
      try {
        const existing = await pool.query('SELECT 1 FROM citations LIMIT 1');
        if (existing.rows.length === 0) {
          await pool.query(`
            INSERT INTO citations (id, prompt_run_id, brand_id, prompt, platform, url, domain, position, created_at)
            SELECT md5(pr.id || '|' || c.url), pr.id, pr.brand_id, pr.prompt, pr.platform,
                   left(c.url, 2048),
                   lower(substring(c.url from '^https?://(?:www\\.)?([^/:?#]+)')),
                   c.ord, pr.created_at
              FROM prompt_runs pr,
                   LATERAL jsonb_array_elements_text(pr.citations) WITH ORDINALITY AS c(url, ord)
             WHERE pr.citations IS NOT NULL
               AND jsonb_typeof(pr.citations) = 'array'
               AND pr.created_at > NOW() - INTERVAL '90 days'
               AND c.url ~ '^https?://'
            ON CONFLICT DO NOTHING
          `);
          // Seed the crawl queue with recently-cited URLs only - pages
          // cited months ago may have changed too much to explain today's
          // citation behaviour.
          await pool.query(`
            INSERT INTO cited_pages (url, domain)
            SELECT DISTINCT url, domain FROM citations
             WHERE created_at > NOW() - INTERVAL '30 days'
            ON CONFLICT (url) DO NOTHING
          `);
        }
      } catch (e) {
        console.error('[DB] citations backfill failed:', (e as Error).message);
      }
      globalForDb.dbMigrated = true;
    } catch (e) {
      // Log but don't crash - columns may already exist, or table may not
      // exist yet (Express app creates it). Reset so next call retries.
      console.error('[DB] Migration check failed:', (e as Error).message);
      migratePromise = null;
    }
  })();

  return migratePromise;
}

export { runMigrations as ensureColumns };

/**
 * Safe pool client wrapper - prevents double-release.
 * Returns a client whose .release() is a no-op after the first call.
 * Use this instead of pool.connect() to eliminate the
 * "Release called on client which has already been released" warning.
 */
export async function safeConnect() {
  const client = await pool.connect();
  let released = false;
  const originalRelease = client.release.bind(client);
  client.release = ((err?: Error | boolean) => {
    if (released) {
      console.warn('[DB] safeConnect: suppressed double-release');
      return;
    }
    released = true;
    return originalRelease(err);
  }) as typeof client.release;
  return client;
}

/**
 * Audit log helper - logs security-relevant events.
 * Returns true if logged successfully, false if logging failed.
 * Never throws - callers should not fail due to audit log issues.
 */
export async function auditLog(
  userId: string,
  action: string,
  targetType?: string,
  targetId?: string,
  details?: Record<string, unknown>,
  ip?: string
): Promise<boolean> {
  try {
    // For system-level actions, verify the user_id exists to avoid FK violations
    // on orphaned records. Use a NULL user_id for system actions if user is gone.
    let effectiveUserId: string | null = userId;
    if (userId === 'system' || userId === '') {
      effectiveUserId = null;
    }
    await pool.query(
      'INSERT INTO audit_logs (user_id, action, target_type, target_id, details, ip) VALUES ($1, $2, $3, $4, $5, $6)',
      [effectiveUserId, action, targetType || null, targetId || null, JSON.stringify(details || {}), ip || null]
    );
    return true;
  } catch (e) {
    const msg = (e as Error).message;
    // FK violation on user_id means the user was deleted - not actionable, log quietly
    if (msg.includes('foreign key constraint')) {
      console.warn('[AuditLog] Skipped audit log (user no longer exists):', { action, userId });
    } else {
      console.error('[AuditLog] Failed to write audit log:', { action, error: msg });
    }
    return false;
  }
}

