import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSecurityConfigured,
  checkDemoRequest,
  DemoRequestError,
  ipRateKey,
  readLimitedJson,
  verifyDemoToken,
  type DemoSecurityConfig,
} from "../src/lib/demo-security";
import { validateProductBody } from "../src/lib/product-validation";

const host = "starter.demo.hiobuy.com";
const allowed = { limit: async () => ({ success: true }) };
function config(extra: Partial<DemoSecurityConfig> = {}): DemoSecurityConfig {
  return {
    enabled: true,
    siteKey: "public-site-key",
    secretKey: "private-test-secret",
    allowedHosts: [host],
    burstLimiter: allowed,
    minuteLimiter: allowed,
    ...extra,
  };
}
function request(
  headers: Record<string, string> = {},
  body = '{"channel":"1688","keyword":"bag"}',
) {
  return new Request(`https://${host}/api/products/search`, {
    method: "POST",
    headers: {
      origin: `https://${host}`,
      "cf-connecting-ip": "203.0.113.10",
      "content-type": "application/json",
      "x-turnstile-token": "single-use-token",
      ...headers,
    },
    body,
  });
}
function error(code: string, status: number) {
  return (value: unknown) =>
    value instanceof DemoRequestError &&
    value.code === code &&
    value.status === status;
}

test("configuration fails closed for each missing dependency", () => {
  for (const extra of [
    { siteKey: undefined },
    { secretKey: undefined },
    { allowedHosts: [] },
    { burstLimiter: undefined },
    { minuteLimiter: undefined },
  ]) {
    assert.throws(
      () => assertSecurityConfigured(config(extra)),
      error("DEMO_UNAVAILABLE", 503),
    );
  }
});
test("local opt-out does not require Cloudflare bindings", async () => {
  const local = { enabled: false, allowedHosts: [] };
  await checkDemoRequest(new Request("http://localhost/"), local);
  await verifyDemoToken(
    new Request("http://localhost/"),
    "search",
    local,
    async () => {
      throw new Error("must not call");
    },
  );
});
test("foreign origins, missing origin, foreign hosts and cross-site fetches are rejected before limits", async () => {
  let calls = 0;
  const limiter = {
    limit: async () => {
      calls++;
      return { success: true };
    },
  };
  for (const headers of [
    { origin: "https://attacker.example" },
    { origin: "" },
    { "sec-fetch-site": "cross-site" },
  ] as Record<string, string>[]) {
    await assert.rejects(
      checkDemoRequest(request(headers), config({ burstLimiter: limiter })),
      error("FORBIDDEN", 403),
    );
  }
  await assert.rejects(
    checkDemoRequest(request(), config({ allowedHosts: ["other.example"] })),
    error("FORBIDDEN", 403),
  );
  assert.equal(calls, 0);
});
test("missing/malformed Cloudflare IP cannot be replaced with X-Forwarded-For", async () => {
  for (const ip of ["", "fake", "203.0.113.10, 203.0.113.11"]) {
    await assert.rejects(
      checkDemoRequest(
        request({ "cf-connecting-ip": ip, "x-forwarded-for": "203.0.113.10" }),
        config(),
      ),
      error("FORBIDDEN", 403),
    );
  }
});
test("IPv6 /64 grouping and IPv4-mapped IPv6 normalization", () => {
  assert.equal(
    ipRateKey("2001:db8:1234:5678::1"),
    ipRateKey("2001:0db8:1234:5678:abcd:1234:0:ffff"),
  );
  assert.notEqual(
    ipRateKey("2001:db8:1234:5678::1"),
    ipRateKey("2001:db8:1234:5679::1"),
  );
  assert.equal(ipRateKey("::ffff:203.0.113.10"), ipRateKey("203.0.113.10"));
});
test("all four product paths share one IP counter regardless of forwarded IP", async () => {
  const keys: string[] = [];
  const limiter = {
    limit: async ({ key }: { key: string }) => {
      keys.push(key);
      return { success: true };
    },
  };
  for (const path of ["search", "detail", "parse", "search-by-image"]) {
    await checkDemoRequest(
      new Request(
        `https://${host}/api/products/${path}`,
        request({ "x-forwarded-for": path }),
      ),
      config({ burstLimiter: limiter }),
    );
  }
  assert.equal(new Set(keys).size, 1);
});
test("burst/minute denial return 429 and appropriate retry delays", async () => {
  const denied = { limit: async () => ({ success: false }) };
  for (const [extra, seconds] of [
    [{ burstLimiter: denied }, 10],
    [{ minuteLimiter: denied }, 60],
  ] as const) {
    await assert.rejects(
      checkDemoRequest(request(), config(extra)),
      (err: unknown) =>
        error("DEMO_RATE_LIMITED", 429)(err) &&
        (err as DemoRequestError).retryAfter === seconds,
    );
  }
});
test("limiter failures fail closed", async () => {
  await assert.rejects(
    checkDemoRequest(
      request(),
      config({
        burstLimiter: {
          limit: async () => {
            throw new Error("internal secret");
          },
        },
      }),
    ),
    error("DEMO_UNAVAILABLE", 503),
  );
});
test("missing/oversized verification tokens do not call Siteverify", async () => {
  let calls = 0;
  const verify = async () => {
    calls++;
    return Response.json({ success: true });
  };
  for (const token of ["", "a".repeat(2049)])
    await assert.rejects(
      verifyDemoToken(
        request({ "x-turnstile-token": token }),
        "search",
        config(),
        verify,
      ),
      error("VERIFICATION_REQUIRED", 403),
    );
  assert.equal(calls, 0);
});
test("Siteverify receives token, secret, CF IP and timeout; matching action/host passes", async () => {
  const verify: typeof fetch = async (url, init) => {
    assert.equal(
      url,
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
    );
    const form = init?.body as URLSearchParams;
    assert.equal(form.get("secret"), "private-test-secret");
    assert.equal(form.get("response"), "single-use-token");
    assert.equal(form.get("remoteip"), "203.0.113.10");
    assert.ok(init?.signal);
    return Response.json({ success: true, hostname: host, action: "search" });
  };
  await verifyDemoToken(request(), "search", config(), verify);
});
test("invalid/replayed tokens, wrong host/action and malformed results fail closed", async () => {
  for (const result of [
    null,
    {},
    { success: false, "error-codes": ["timeout-or-duplicate"] },
    { success: true, hostname: "attacker.example", action: "search" },
    { success: true, hostname: host, action: "detail" },
  ]) {
    await assert.rejects(
      verifyDemoToken(request(), "search", config(), async () =>
        Response.json(result),
      ),
      error("VERIFICATION_FAILED", 403),
    );
  }
});
test("verification transport errors and non-JSON results return sanitized 503", async () => {
  for (const verify of [
    async () => {
      throw new Error("secret network details");
    },
    async () => new Response("unavailable", { status: 503 }),
    async () => new Response("not json"),
  ]) {
    await assert.rejects(
      verifyDemoToken(request(), "search", config(), verify),
      error("VERIFICATION_UNAVAILABLE", 503),
    );
  }
});
test("bounded JSON parsing checks actual bytes without Content-Length", async () => {
  await assert.rejects(
    readLimitedJson(request({}, '"' + "a".repeat(100) + '"'), 20),
    error("PAYLOAD_TOO_LARGE", 413),
  );
  await assert.rejects(
    readLimitedJson(request({ "content-length": "999" }), 20),
    error("PAYLOAD_TOO_LARGE", 413),
  );
  assert.deepEqual(await readLimitedJson(request(), 1024), {
    channel: "1688",
    keyword: "bag",
  });
});
test("invalid JSON types/content types return 400/415", async () => {
  for (const body of ["null", "[]", "42", '"hello"', "{", ""])
    await assert.rejects(
      readLimitedJson(request({}, body), 1024),
      error("VALIDATION_ERROR", 400),
    );
  await assert.rejects(
    readLimitedJson(request({ "content-type": "text/plain" }), 1024),
    error("UNSUPPORTED_MEDIA_TYPE", 415),
  );
});
test("demo rejects bulk pagination, malformed strings, sorts and prices", () => {
  for (const extra of [
    { page: 6 },
    { page: 0 },
    { page: 1.5 },
    { page: "1" },
    { page_size: 999 },
    { page_size: 0 },
    { keyword: {} },
    { keyword: "a".repeat(201) },
    { sort_field: ["price"] },
    { sort_order: "sideways" },
    { price_start: -1 },
    { price_start: [] },
    { price_start: 20, price_end: 10 },
  ]) {
    assert.throws(
      () =>
        validateProductBody(
          { channel: "1688", keyword: "bag", ...extra },
          "search",
        ),
      error("VALIDATION_ERROR", 400),
    );
  }
  assert.equal(
    validateProductBody(
      { channel: "taobao", keyword: " bag ", page: 5, page_size: 20 },
      "search",
    ).keyword,
    "bag",
  );
});
test("detail/parse/image inputs are validated; extra proxy parameters are discarded", () => {
  for (const action of ["detail", "parse", "search-by-image"] as const)
    assert.throws(
      () => validateProductBody({ channel: "1688" }, action),
      error("VALIDATION_ERROR", 400),
    );
  for (const url of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "https://user:secret@example.com",
  ])
    assert.throws(
      () => validateProductBody({ channel: "1688", url }, "parse"),
      error("VALIDATION_ERROR", 400),
    );
  const detail = validateProductBody(
    {
      channel: "weidian",
      id: "123",
      language: "evil",
      response_format: "upstream",
    },
    "detail",
  );
  assert.equal(detail.id, "123");
  assert.equal("response_format" in detail, false);
  assert.equal(
    validateProductBody(
      { channel: "1688", image_base64: "data:image/jpeg;base64,YWJj" },
      "search-by-image",
    ).image_base64,
    "YWJj",
  );
  for (const extra of [
    { image_base64: "!invalid!" },
    { image_base64: "YWJj", image_url: "https://example.com/a.jpg" },
  ])
    assert.throws(
      () =>
        validateProductBody({ channel: "1688", ...extra }, "search-by-image"),
      error("VALIDATION_ERROR", 400),
    );
});
