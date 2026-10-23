import { isIP } from "node:net";

export type DemoAction = "search" | "search-by-image" | "detail" | "parse";
export type RateLimiter = {
  limit(input: { key: string }): Promise<{ success: boolean }>;
};
export type DemoSecurityConfig = {
  enabled: boolean;
  parseEnabled?: boolean;
  siteKey?: string;
  secretKey?: string;
  allowedHosts: string[];
  burstLimiter?: RateLimiter;
  minuteLimiter?: RateLimiter;
};

export class DemoRequestError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
    public retryAfter?: number,
  ) {
    super(message);
    this.name = "DemoRequestError";
  }
}

export function assertSecurityConfigured(config: DemoSecurityConfig) {
  if (
    config.enabled &&
    (!config.siteKey ||
      !config.secretKey ||
      !config.allowedHosts.length ||
      !config.burstLimiter ||
      !config.minuteLimiter)
  ) {
    throw new DemoRequestError(
      "DEMO_UNAVAILABLE",
      "Demo protection is temporarily unavailable. Please try again later.",
      503,
    );
  }
}

/** Group IPv6 addresses by /64 so rotating the interface address does not reset limits. */
export function ipRateKey(ip: string): string {
  if (isIP(ip) === 4) return `starter:v1:${ip}`;
  if (isIP(ip) !== 6)
    throw new DemoRequestError(
      "FORBIDDEN",
      "Unable to verify this request.",
      403,
    );
  // Expand an embedded IPv4 address before expanding ::.
  const normalized = ip
    .toLowerCase()
    .replace(
      /(\d+)\.(\d+)\.(\d+)\.(\d+)$/,
      (_, a, b, c, d) =>
        `${((Number(a) << 8) | Number(b)).toString(16)}:${((Number(c) << 8) | Number(d)).toString(16)}`,
    );
  const [left, right] = normalized.split("::");
  const start = left ? left.split(":") : [];
  const end = right ? right.split(":") : [];
  const parts =
    right === undefined
      ? start
      : [...start, ...Array(8 - start.length - end.length).fill("0"), ...end];
  // IPv4-mapped IPv6 is still one IPv4 client, not a shared ::/64 network.
  if (
    parts.slice(0, 5).every((part) => parseInt(part, 16) === 0) &&
    parseInt(parts[5], 16) === 0xffff
  ) {
    const a = parseInt(parts[6], 16),
      b = parseInt(parts[7], 16);
    return `starter:v1:${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  }
  return `starter:v1:${parts
    .slice(0, 4)
    .map((part) => parseInt(part, 16).toString(16))
    .join(":")}::/64`;
}

/** Run before reading a potentially large body or contacting either upstream service. */
export async function checkDemoRequest(
  request: Request,
  config: DemoSecurityConfig,
) {
  if (!config.enabled) return;
  assertSecurityConfigured(config);
  const url = new URL(request.url);
  if (
    !config.allowedHosts.includes(url.hostname) ||
    request.headers.get("origin") !== url.origin ||
    (request.headers.has("sec-fetch-site") &&
      request.headers.get("sec-fetch-site") !== "same-origin")
  ) {
    throw new DemoRequestError(
      "FORBIDDEN",
      "Please use the demo website to make this request.",
      403,
    );
  }
  // Cloudflare supplies this header. Never trust X-Forwarded-For or a browser-provided identifier.
  const ip = request.headers.get("cf-connecting-ip") || "";
  const key = ipRateKey(ip);
  try {
    if (!(await config.burstLimiter!.limit({ key })).success) {
      throw new DemoRequestError(
        "DEMO_RATE_LIMITED",
        "Too many demo requests. Please wait 10 seconds and try again.",
        429,
        10,
      );
    }
    if (!(await config.minuteLimiter!.limit({ key })).success) {
      throw new DemoRequestError(
        "DEMO_RATE_LIMITED",
        "Demo limit reached. Please wait one minute, or use your own HIOBuy API key in your application.",
        429,
        60,
      );
    }
  } catch (error) {
    if (error instanceof DemoRequestError) throw error;
    throw new DemoRequestError(
      "DEMO_UNAVAILABLE",
      "Demo protection is temporarily unavailable. Please try again later.",
      503,
    );
  }
}

export async function verifyDemoToken(
  request: Request,
  action: DemoAction,
  config: DemoSecurityConfig,
  verifyFetch: typeof fetch = fetch,
) {
  if (!config.enabled) return;
  assertSecurityConfigured(config);
  const token = request.headers.get("x-turnstile-token")?.trim();
  if (!token || token.length > 2048) {
    throw new DemoRequestError(
      "VERIFICATION_REQUIRED",
      "Please complete the security check and try again.",
      403,
    );
  }
  let result: { success?: boolean; hostname?: string; action?: string };
  try {
    const response = await verifyFetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      {
        method: "POST",
        body: new URLSearchParams({
          secret: config.secretKey!,
          response: token,
          remoteip: request.headers.get("cf-connecting-ip") || "",
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok) throw new Error("Verification service unavailable");
    result = await response.json();
  } catch {
    throw new DemoRequestError(
      "VERIFICATION_UNAVAILABLE",
      "The security check is temporarily unavailable. Please try again.",
      503,
    );
  }
  // Siteverify rejects expired and reused tokens. Bind each token to its hostname AND API action.
  if (
    result?.success !== true ||
    result.hostname !== new URL(request.url).hostname ||
    result.action !== action
  ) {
    throw new DemoRequestError(
      "VERIFICATION_FAILED",
      "Security check expired or failed. Please try again.",
      403,
    );
  }
}

export async function readLimitedJson(
  request: Request,
  maxBytes: number,
): Promise<Record<string, unknown>> {
  if (
    request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
    "application/json"
  ) {
    throw new DemoRequestError(
      "UNSUPPORTED_MEDIA_TYPE",
      "Content-Type must be application/json.",
      415,
    );
  }
  const length = request.headers.get("content-length");
  if (length && (!/^\d+$/.test(length) || Number(length) > maxBytes)) {
    throw new DemoRequestError(
      "PAYLOAD_TOO_LARGE",
      "Request is too large for the public demo.",
      413,
    );
  }
  if (!request.body)
    throw new DemoRequestError(
      "VALIDATION_ERROR",
      "A JSON object is required.",
    );
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new DemoRequestError(
          "PAYLOAD_TOO_LARGE",
          "Request is too large for the public demo.",
          413,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    const body: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new Error("Invalid body");
    return body as Record<string, unknown>;
  } catch {
    throw new DemoRequestError(
      "VALIDATION_ERROR",
      "A valid JSON object is required.",
    );
  }
}
