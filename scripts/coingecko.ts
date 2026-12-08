/**
 * CoinGecko / GeckoTerminal API client.
 *
 * TWO MODES — same response shape (JSON:API), same caller code:
 *
 *  1. WITH an Analyst key (COINGECKO_API_KEY set):
 *     base = https://pro-api.coingecko.com/api/v3, header x-cg-pro-api-key,
 *     paths under /onchain. This is the production mode for the hackathon.
 *
 *  2. WITHOUT a key (skeleton mode):
 *     base = https://api.geckoterminal.com/api/v2, no header, paths under
 *     /networks. GeckoTerminal is CoinGecko's own onchain terminal and
 *     serves the same pool data in the same JSON:API shape.
 *
 * WHY mode 2 exists: as of 2026-12-08 the keyless CoinGecko API returns
 * HTTP 401 ("Requests without API key are not allowed for this endpoint")
 * even for onchain endpoints the prep doc listed as public
 * (new_pools, dexes). Verified live from this machine. The skeleton
 * therefore cannot fetch any onchain data keyless from api.coingecko.com.
 * GeckoTerminal is the honest stopgap: real onchain data, same fields,
 * and only the intake module knows the source — survival, aggregation
 * and UI are unchanged when the key arrives and mode 1 takes over.
 *
 * POLITENESS: keyless mode waits 15 s between requests (GeckoTerminal
 * free tier allows 30/min; CoinGecko keyless was ~5/min). With a key the
 * delay drops to 200 ms. 429 responses are honoured via Retry-After with
 * exponential backoff, max 3 retries. Never retry blindly.
 */

const PRO_BASE = "https://pro-api.coingecko.com/api/v3";
const GT_BASE = "https://api.geckoterminal.com/api/v2";

export interface ApiConfig {
  baseUrl: string;
  isPro: boolean;
  apiKey: string | null;
  delayMs: number;
}

export function getApiConfig(): ApiConfig {
  const apiKey = process.env.COINGECKO_API_KEY?.trim() || null;
  const baseOverride = process.env.COINGECKO_BASE_URL?.trim() || null;
  const delayOverride = Number(process.env.COINGECKO_DELAY_MS ?? NaN);
  if (apiKey) {
    return {
      baseUrl: baseOverride ?? PRO_BASE,
      isPro: true,
      apiKey,
      delayMs: Number.isFinite(delayOverride) ? delayOverride : 200,
    };
  }
  return {
    baseUrl: baseOverride ?? GT_BASE,
    isPro: false,
    apiKey: null,
    delayMs: Number.isFinite(delayOverride) ? delayOverride : 15_000,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let lastCallAt = 0;

/** One polite, retried GET. Returns parsed JSON. Throws on final failure. */
export async function apiGet<T>(
  path: string,
  config: ApiConfig = getApiConfig(),
): Promise<T> {
  const url = config.baseUrl.replace(/\/$/, "") + path;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (config.isPro && config.apiKey) headers["x-cg-pro-api-key"] = config.apiKey;

  for (let attempt = 0; attempt <= 3; attempt++) {
    const wait = config.delayMs - (Date.now() - lastCallAt);
    if (wait > 0) await sleep(wait);
    lastCallAt = Date.now();

    const res = await fetch(url, { headers });
    if (res.status === 429) {
      const retryAfter = Number(res.headers.get("retry-after") ?? 60);
      const backoff = Math.min(60_000 * 2 ** attempt, 300_000);
      const delay = Math.max(retryAfter * 1000, backoff);
      console.warn(`429 on ${path} — waiting ${Math.round(delay / 1000)}s (attempt ${attempt + 1}/4)`);
      await sleep(delay);
      continue;
    }
    if (res.status >= 500) {
      const backoff = 5_000 * 2 ** attempt;
      console.warn(`${res.status} on ${path} — retrying in ${backoff / 1000}s (attempt ${attempt + 1}/4)`);
      await sleep(backoff);
      continue;
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`GET ${path} → HTTP ${res.status}: ${body.slice(0, 300)}`);
    }
    return (await res.json()) as T;
  }
  throw new Error(`GET ${path} failed after retries`);
}

/** Onchain path prefix: /onchain on Pro, none on GeckoTerminal. */
export function onchainPath(config: ApiConfig, sub: string): string {
  return config.isPro ? `/onchain${sub}` : sub;
}

// ---------------------------------------------------------------------------
// JSON:API response shapes (identical on both backends)
// ---------------------------------------------------------------------------

export interface PoolAttributes {
  address: string;
  name: string;
  pool_created_at: string;
  base_token_price_usd: string | null;
  fdv_usd: string | null;
  market_cap_usd: string | null;
  reserve_in_usd: string | null;
  volume_usd: Record<string, string>;
  transactions: Record<string, { buys: number; sells: number }>;
  price_change_percentage: Record<string, string>;
}

export interface IncludedItem {
  id: string;
  type: string;
  attributes: Record<string, unknown>;
}

export interface PoolsResponse {
  data: { id: string; type: string; attributes: PoolAttributes }[];
  included?: IncludedItem[];
  meta?: { page?: { total?: number } };
}

export interface PoolResponse {
  data: { id: string; type: string; attributes: PoolAttributes };
  included?: IncludedItem[];
}

export interface DexesResponse {
  data: { id: string; type: string; attributes: { name: string } }[];
}

export interface TokenInfoResponse {
  data: {
    id: string;
    type: string;
    attributes: {
      address: string;
      name: string;
      symbol: string;
      coingecko_coin_id: string | null;
      categories?: string[];
      gt_category_ids?: string[];
      gt_score?: number | null;
      mint_authority?: string | null;
      freeze_authority?: string | null;
      is_honeypot?: string | null;
    };
  };
}

export interface OhlcvResponse {
  data: { attributes: { ohlcv_list: [number, number, number, number, number, number][] } };
}

// ---------------------------------------------------------------------------
// Endpoint wrappers
// ---------------------------------------------------------------------------

export async function getNewPools(
  page = 1,
  config: ApiConfig = getApiConfig(),
): Promise<PoolsResponse> {
  return apiGet<PoolsResponse>(
    onchainPath(config, `/networks/solana/new_pools?include=base_token,dex&page=${page}`),
    config,
  );
}

export async function getTrendingPools(
  page = 1,
  config: ApiConfig = getApiConfig(),
): Promise<PoolsResponse> {
  return apiGet<PoolsResponse>(
    onchainPath(config, `/networks/solana/trending_pools?include=base_token,dex&page=${page}`),
    config,
  );
}

export async function getPool(
  poolAddress: string,
  config: ApiConfig = getApiConfig(),
): Promise<PoolResponse> {
  return apiGet<PoolResponse>(
    onchainPath(config, `/networks/solana/pools/${poolAddress}?include=base_token,dex`),
    config,
  );
}

export async function getPoolOhlcv(
  poolAddress: string,
  limit = 30,
  config: ApiConfig = getApiConfig(),
): Promise<OhlcvResponse> {
  return apiGet<OhlcvResponse>(
    onchainPath(config, `/networks/solana/pools/${poolAddress}/ohlcv/day?aggregate=1&limit=${limit}`),
    config,
  );
}

export async function getDexes(config: ApiConfig = getApiConfig()): Promise<DexesResponse> {
  return apiGet<DexesResponse>(onchainPath(config, `/networks/solana/dexes`), config);
}

/**
 * Megafilter — Pro / Analyst+ ONLY. Throws without a key: the endpoint
 * returns 401 for keyless/demo callers, so fail loudly instead of
 * silently fetching nothing.
 *
 * Age cohorts are expressed as pool age in hours relative to "now"
 * (pool_created_hour_min / pool_created_hour_max). Live probe 2026-12-08:
 * the age window is honoured (returned pools all fall inside it) and
 * `sort=pool_created_at_desc` walks from the window's young edge, so
 * callers must stratify (see intake-megafilter.ts) instead of paging
 * 1..N and believing the sample covers the whole window.
 * Note: `checks=good_gt_score` returns almost nothing for old cohorts
 * (probed 2026-12-08: 7d → 5 pools, 30d → 0 pools) — it is a control
 * pass in intake-megafilter.ts, not the main intake filter.
 */
export interface MegafilterParams {
  minHours: number;
  maxHours: number;
  reserveMinUsd?: number;
  checks?: string;
  sort?: string;
  page?: number;
}

export async function getMegafilter(
  params: MegafilterParams,
  config: ApiConfig = getApiConfig(),
): Promise<PoolsResponse> {
  if (!config.isPro) {
    throw new Error("megafilter requires an Analyst key (COINGECKO_API_KEY); keyless/demo callers get HTTP 401");
  }
  const q = new URLSearchParams({
    networks: "solana",
    sort: params.sort ?? "pool_created_at_desc",
    include: "base_token,quote_token,dex,network",
    pool_created_hour_min: String(params.minHours),
    pool_created_hour_max: String(params.maxHours),
    reserve_in_usd_min: String(params.reserveMinUsd ?? 10),
    page: String(params.page ?? 1),
  });
  if (params.checks) q.set("checks", params.checks);
  return apiGet<PoolsResponse>(`/onchain/pools/megafilter?${q.toString()}`, config);
}

export async function getTokenInfo(
  mint: string,
  config: ApiConfig = getApiConfig(),
): Promise<TokenInfoResponse> {
  return apiGet<TokenInfoResponse>(
    onchainPath(config, `/networks/solana/tokens/${mint}/info`),
    config,
  );
}

/** Batch prices + liquidity for up to 30 token addresses in one call.
 *  Normalised to { mint: { priceUsd, volumeUsdH24, change24h } }.
 *  Handles both the Pro and the GeckoTerminal JSON:API shapes
 *  (data.attributes.token_prices / h24_volume_usd). */
export async function getTokenPrices(
  mints: string[],
  config: ApiConfig = getApiConfig(),
): Promise<Record<string, { priceUsd: number | null; volumeUsdH24: number | null; change24h: number | null }>> {
  const joined = mints.join(",");
  const path = config.isPro
    ? `/onchain/simple/networks/solana/token_price/${joined}?include_24hr_vol=true&include_24hr_change=true`
    : `/simple/networks/solana/token_price/${joined}?include_24hr_vol=true&include_24hr_change=true`;
  const res = await apiGet<{
    data?: { attributes?: Record<string, Record<string, string>> };
  }>(path, config);
  const attrs = res.data?.attributes ?? {};
  const prices = attrs.token_prices ?? {};
  const vols = attrs.h24_volume_usd ?? {};
  const changes = (attrs as Record<string, Record<string, string>>).h24_change ?? {};
  const out: Record<string, { priceUsd: number | null; volumeUsdH24: number | null; change24h: number | null }> = {};
  for (const mint of mints) {
    out[mint] = {
      priceUsd: toNum(prices[mint]),
      volumeUsdH24: toNum(vols[mint]),
      change24h: toNum(changes[mint]),
    };
  }
  return out;
}

// ---------------------------------------------------------------------------
// Parsing helpers — turn JSON:API pool rows into plain numbers
// ---------------------------------------------------------------------------

export interface ParsedPool {
  poolAddress: string;
  poolCreatedAt: string;
  name: string;
  baseTokenPriceUsd: number | null;
  reserveInUsd: number | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  volumeUsdH24: number | null;
  txH24: number | null;
  mint: string | null;
  symbol: string | null;
  tokenName: string | null;
  dexId: string | null;
  dexName: string | null;
}

function toNum(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function parsePool(
  row: PoolsResponse["data"][number] | PoolResponse["data"],
  included: IncludedItem[] = [],
): ParsedPool {
  const a = row.attributes;
  // Identify base token / dex through the row's relationships — the
  // included array holds base AND quote tokens for many pools, so picking
  // "any token" would silently attach the wrong mint (often SOL).
  const rel = (row as { relationships?: Record<string, { data?: { id?: string; type?: string } }> })
    .relationships;
  const baseTokenId = rel?.base_token?.data?.id ?? null;
  const dexRelId = rel?.dex?.data?.id ?? null;

  let mint: string | null = null;
  let symbol: string | null = null;
  let tokenName: string | null = null;
  let dexId: string | null = null;
  let dexName: string | null = null;
  for (const item of included) {
    if (item.type === "token" && baseTokenId && item.id === baseTokenId) {
      mint = String(item.attributes.address ?? "");
      symbol = (item.attributes.symbol as string) ?? null;
      tokenName = (item.attributes.name as string) ?? null;
    }
    if (item.type === "dex" && dexRelId && item.id === dexRelId) {
      dexId = item.id;
      dexName = (item.attributes.name as string) ?? null;
    }
  }
  // Fallback when relationships are absent: first token in `included`
  // whose address is not the well-known SOL/USDC quote mints.
  if (!mint) {
    const quoteMints = new Set([
      "So11111111111111111111111111111111111111112",
      "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    ]);
    const first = included.find(
      (i) => i.type === "token" && !quoteMints.has(String(i.attributes.address ?? "")),
    );
    if (first) {
      mint = String(first.attributes.address ?? "");
      symbol = (first.attributes.symbol as string) ?? null;
      tokenName = (first.attributes.name as string) ?? null;
    }
  }
  if (!dexId) {
    const firstDex = included.find((i) => i.type === "dex");
    if (firstDex) {
      dexId = firstDex.id;
      dexName = (firstDex.attributes.name as string) ?? null;
    }
  }
  const txH24 = a.transactions?.h24;
  return {
    poolAddress: a.address,
    poolCreatedAt: a.pool_created_at,
    name: a.name,
    baseTokenPriceUsd: toNum(a.base_token_price_usd),
    reserveInUsd: toNum(a.reserve_in_usd),
    fdvUsd: toNum(a.fdv_usd),
    marketCapUsd: toNum(a.market_cap_usd),
    volumeUsdH24: toNum(a.volume_usd?.h24),
    txH24: txH24 ? txH24.buys + txH24.sells : null,
    mint: mint || null,
    symbol,
    tokenName,
    dexId,
    dexName,
  };
}
