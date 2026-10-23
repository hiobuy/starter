import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { DemoSecurityConfig, RateLimiter } from "./demo-security";

type DemoEnv = {
  DEMO_PROTECTION_ENABLED?: string;
  DEMO_PARSE_ENABLED?: string;
  DEMO_ALLOWED_HOSTS?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  DEMO_BURST_LIMITER?: RateLimiter;
  DEMO_MINUTE_LIMITER?: RateLimiter;
};

export function getDemoSecurityConfig(): DemoSecurityConfig {
  let env = process.env as DemoEnv;
  try {
    env = { ...process.env, ...getCloudflareContext().env } as DemoEnv;
  } catch {
    // Plain Next.js development has no Cloudflare bindings; protection defaults off only in development.
  }
  const enabled =
    env.DEMO_PROTECTION_ENABLED === undefined
      ? process.env.NODE_ENV === "production"
      : env.DEMO_PROTECTION_ENABLED !== "false";
  return {
    enabled,
    parseEnabled:
      env.DEMO_PARSE_ENABLED === undefined
        ? !enabled
        : env.DEMO_PARSE_ENABLED === "true",
    siteKey: env.TURNSTILE_SITE_KEY?.trim(),
    secretKey: env.TURNSTILE_SECRET_KEY?.trim(),
    allowedHosts: (env.DEMO_ALLOWED_HOSTS || "")
      .split(",")
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean),
    burstLimiter: env.DEMO_BURST_LIMITER,
    minuteLimiter: env.DEMO_MINUTE_LIMITER,
  };
}
