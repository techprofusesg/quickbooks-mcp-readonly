/**
 * Minimal read-only client for the QuickBooks Online Accounting API v3.
 * Only HTTP GET requests are ever sent (entity reads and GET /query). There are no create, update or delete calls.
 * Credentials come only from environment variables; nothing is hardcoded.
 */

const BASES: Record<string, string> = {
  production: "https://quickbooks.api.intuit.com",
  sandbox: "https://sandbox-quickbooks.api.intuit.com",
};


export type QueryValue = string | number | boolean | undefined;

export class QuickBooksApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "QuickBooksApiError";
  }
}

export interface QuickBooksConfig {
  accessToken: string;
  realmId: string;
  environment: string;
  apiBase: string;
  minorVersion?: string;
}

// HTTPS is required, except plain HTTP to the local machine (used only by the test suite's mock server).
const okUrl = (u: string) => u.startsWith("https://") || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(u);

/** Reads configuration from environment variables and validates it. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): QuickBooksConfig {
  const accessToken = (env.QBO_ACCESS_TOKEN ?? "").trim();
  if (!accessToken) throw new Error("QBO_ACCESS_TOKEN is required.");

  const realmId = (env.QBO_REALM_ID ?? "").trim();
  if (!/^\d{1,30}$/.test(realmId)) throw new Error("QBO_REALM_ID is required and must be numeric (the QuickBooks company ID).");

  const environment = (env.QBO_ENVIRONMENT ?? "production").trim().toLowerCase();
  if (!BASES[environment]) throw new Error(`Unknown QBO_ENVIRONMENT "${environment}". Use production or sandbox.`);

  const apiBase = (env.QBO_API_BASE ?? BASES[environment]).trim().replace(/\/+$/, "");
  if (!okUrl(apiBase)) throw new Error("QBO_API_BASE must be an https:// URL.");

  const minorVersion = env.QBO_MINOR_VERSION?.trim() || undefined;
  if (minorVersion && !/^\d{1,3}$/.test(minorVersion)) throw new Error("QBO_MINOR_VERSION must be numeric.");

  return { accessToken, realmId, environment, apiBase, minorVersion };
}

/** Escapes a value for use inside a single-quoted QuickBooks query string literal. */
export function quoteLiteral(value: string): string {
  return "'" + value.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
}

export class QuickBooksClient {
  constructor(private readonly cfg: QuickBooksConfig) {}

  private async request(path: string, query: Record<string, QueryValue>): Promise<Record<string, unknown>> {
    const url = new URL(`${this.cfg.apiBase}/v3/company/${this.cfg.realmId}${path}`);
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
    }
    if (this.cfg.minorVersion) url.searchParams.set("minorversion", this.cfg.minorVersion);

    const res = await fetch(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${this.cfg.accessToken}`, Accept: "application/json" },
    });

    const body = (await res.json().catch(() => ({}))) as Record<string, unknown> & {
      Fault?: { Error?: { Message?: string; Detail?: string; code?: string }[] };
      fault?: { error?: { message?: string; detail?: string }[] };
    };

    if (!res.ok || body.Fault || body.fault) {
      const errs = body.Fault?.Error ?? [];
      const detail =
        errs.map((e) => [e.Message, e.Detail].filter(Boolean).join(": ")).join("; ") ||
        body.fault?.error?.map((e) => e.message).join("; ") ||
        res.statusText;
      let hint = "";
      if (res.status === 401) {
        hint = " The access token may have expired or be invalid (QuickBooks access tokens last one hour). Check QBO_ACCESS_TOKEN.";
      } else if (res.status === 403) {
        hint = " Check QBO_REALM_ID and that the token is allowed to read this company's data.";
      } else if (res.status === 429) {
        hint = " QuickBooks rate limit reached. Wait a minute and try again.";
      }
      throw new QuickBooksApiError(`QuickBooks request failed (${res.status}): ${detail}.${hint}`, res.status);
    }
    return body;
  }

  /** GET /v3/company/{realmId}/{entity}/{id} */
  async read(entity: "invoice" | "customer", id: string): Promise<Record<string, unknown>> {
    if (!/^\d+$/.test(id)) throw new QuickBooksApiError("Entity ID must be numeric.");
    return this.request(`/${entity}/${id}`, {});
  }

  /** GET /v3/company/{realmId}/query?query=SELECT ... (read-only; the statement is built by this server). */
  async query(statement: string): Promise<Record<string, unknown>> {
    if (!/^SELECT \* FROM (Invoice|Customer|Item)\b/.test(statement) || /;/.test(statement)) {
      throw new QuickBooksApiError("Refused: only SELECT queries on Invoice, Customer and Item are allowed.");
    }
    const body = await this.request("/query", { query: statement });
    return (body.QueryResponse ?? {}) as Record<string, unknown>;
  }
}
