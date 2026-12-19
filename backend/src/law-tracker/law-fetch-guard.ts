import { lookup as dnsLookup } from 'dns/promises';
import { isIP } from 'net';

/**
 * Outbound fetches for the law-change tracker. Every URL an Admin can type
 * reaches the server's network, so each hop is checked before it is fetched:
 *
 *  - https only, default port, no credentials, no IP literals;
 *  - the host must be a government domain (*.gov.in / *.nic.in) or one an
 *    Admin explicitly allow-listed;
 *  - every address the name resolves to must be public;
 *  - redirects are followed by hand (max 3) and each target re-checked;
 *  - bodies are capped in size and the request in time.
 */

export const DEFAULT_ALLOWED_SUFFIXES = ['gov.in', 'nic.in'];
export const LAW_TRACKER_USER_AGENT =
  'StatCo Law Tracker/1.0 (+https://statcosol.com)';

export class UnsafeUrlError extends Error {}

export function normalizeHost(host: string): string {
  return String(host || '')
    .trim()
    .toLowerCase()
    .replace(/\.$/, '');
}

/** True for *.gov.in / *.nic.in (and the bare suffixes) or an exact extra host. */
export function isHostAllowed(
  host: string,
  extraHosts: string[] = [],
): boolean {
  const h = normalizeHost(host);
  if (!h || isIP(h)) return false;
  if (DEFAULT_ALLOWED_SUFFIXES.some((s) => h === s || h.endsWith('.' + s)))
    return true;
  return extraHosts.map(normalizeHost).includes(h);
}

/** Validate a host an Admin wants to allow: a plain DNS name, never an IP. */
export function isValidAllowHost(host: string): boolean {
  const h = normalizeHost(host);
  if (!h || h.length > 253 || isIP(h)) return false;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local'))
    return false;
  return /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(
    h,
  );
}

export function isPrivateAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (v === 6) {
    const x = ip.toLowerCase();
    if (x === '::' || x === '::1') return true;
    const mapped = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(x) || x.startsWith('64:ff9b:');
  }
  return true;
}

export function assertSafeUrl(raw: string, extraHosts: string[] = []): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError('Not a valid URL');
  }
  if (url.protocol !== 'https:')
    throw new UnsafeUrlError('Only https:// sources are fetched');
  if (url.username || url.password)
    throw new UnsafeUrlError('URLs with credentials are not allowed');
  if (url.port && url.port !== '443')
    throw new UnsafeUrlError('Only the default https port is allowed');
  const host = normalizeHost(url.hostname.replace(/^\[|\]$/g, ''));
  if (isIP(host)) throw new UnsafeUrlError('IP addresses are not allowed');
  if (!isHostAllowed(host, extraHosts))
    throw new UnsafeUrlError(
      `Host ${host} is not a gov.in/nic.in site or an allow-listed host`,
    );
  url.hash = '';
  return url;
}

export interface GuardedFetchDeps {
  fetchImpl?: typeof fetch;
  resolve?: (host: string) => Promise<string[]>;
}

export interface GuardedFetchOptions {
  extraHosts?: string[];
  etag?: string | null;
  lastModified?: string | null;
  maxBytes?: number;
  timeoutMs?: number;
  accept?: string;
}

export interface GuardedFetchResult {
  status: number;
  notModified: boolean;
  body: Buffer;
  contentType: string;
  etag: string | null;
  lastModified: string | null;
  finalUrl: string;
}

async function defaultResolve(host: string): Promise<string[]> {
  const rows = await dnsLookup(host, { all: true, verbatim: true });
  return rows.map((r) => r.address);
}

async function readCapped(res: Response, maxBytes: number): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length') || 0);
  if (declared > maxBytes)
    throw new UnsafeUrlError(`Response larger than ${maxBytes} bytes`);
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new UnsafeUrlError(`Response larger than ${maxBytes} bytes`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

export async function guardedFetch(
  rawUrl: string,
  opts: GuardedFetchOptions = {},
  deps: GuardedFetchDeps = {},
): Promise<GuardedFetchResult> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const resolve = deps.resolve ?? defaultResolve;
  const maxBytes = opts.maxBytes ?? 8 * 1024 * 1024;
  const timeoutMs = opts.timeoutMs ?? 20_000;
  let current = rawUrl;

  for (let hop = 0; hop <= 3; hop++) {
    const url = assertSafeUrl(current, opts.extraHosts);
    const addrs = await resolve(url.hostname);
    if (!addrs.length || addrs.some(isPrivateAddress))
      throw new UnsafeUrlError(`${url.hostname} resolves to a private address`);

    const headers: Record<string, string> = {
      'user-agent': LAW_TRACKER_USER_AGENT,
      accept:
        opts.accept ??
        'text/html,application/xhtml+xml,application/pdf,application/xml,text/plain;q=0.8',
    };
    if (hop === 0 && opts.etag) headers['if-none-match'] = opts.etag;
    if (hop === 0 && opts.lastModified)
      headers['if-modified-since'] = opts.lastModified;

    const res = await fetchImpl(url.href, {
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });

    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      if (!loc) throw new Error(`HTTP ${res.status} without Location`);
      current = new URL(loc, url).href;
      continue;
    }
    const base = {
      status: res.status,
      contentType: (res.headers.get('content-type') || '').toLowerCase(),
      etag: res.headers.get('etag'),
      lastModified: res.headers.get('last-modified'),
      finalUrl: url.href,
    };
    if (res.status === 304)
      return { ...base, notModified: true, body: Buffer.alloc(0) };
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return {
      ...base,
      notModified: false,
      body: await readCapped(res, maxBytes),
    };
  }
  throw new UnsafeUrlError('Too many redirects');
}

/* ─── robots.txt ─── */

export interface RobotsRules {
  allow: string[];
  disallow: string[];
  crawlDelaySec: number | null;
}

/**
 * Minimal robots.txt reader: picks the group naming our agent ("statco"),
 * else "*"; longest matching rule wins, Allow beats Disallow on a tie.
 */
export function parseRobots(text: string, agent = 'statco'): RobotsRules {
  const groups: Array<{ agents: string[]; rules: RobotsRules }> = [];
  let cur: { agents: string[]; rules: RobotsRules } | null = null;
  let lastWasAgent = false;
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim();
    if (key === 'user-agent') {
      if (!cur || !lastWasAgent) {
        cur = {
          agents: [],
          rules: { allow: [], disallow: [], crawlDelaySec: null },
        };
        groups.push(cur);
      }
      cur.agents.push(val.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!cur) continue;
    if (key === 'allow' && val) cur.rules.allow.push(val);
    else if (key === 'disallow' && val) cur.rules.disallow.push(val);
    else if (key === 'crawl-delay' && Number.isFinite(Number(val)))
      cur.rules.crawlDelaySec = Number(val);
  }
  const mine = groups.find((g) =>
    g.agents.some((a) => a !== '*' && agent.toLowerCase().includes(a)),
  );
  const star = groups.find((g) => g.agents.includes('*'));
  return (
    mine?.rules ??
    star?.rules ?? { allow: [], disallow: [], crawlDelaySec: null }
  );
}

function ruleMatches(rule: string, path: string): boolean {
  const anchored = rule.endsWith('$');
  const body = anchored ? rule.slice(0, -1) : rule;
  const re = new RegExp(
    '^' +
      body
        .split('*')
        .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
        .join('.*') +
      (anchored ? '$' : ''),
  );
  return re.test(path);
}

export function robotsAllows(
  rules: RobotsRules,
  pathAndQuery: string,
): boolean {
  let best: { len: number; allow: boolean } | null = null;
  for (const r of rules.allow)
    if (ruleMatches(r, pathAndQuery) && (!best || r.length >= best.len))
      best = { len: r.length, allow: true };
  for (const r of rules.disallow)
    if (ruleMatches(r, pathAndQuery) && (!best || r.length > best.len))
      best = { len: r.length, allow: false };
  return best ? best.allow : true;
}
