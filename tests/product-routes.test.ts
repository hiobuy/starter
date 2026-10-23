import assert from "node:assert/strict";
import { test } from "node:test";
import { POST as search } from "../src/app/api/products/search/route";
import { POST as image } from "../src/app/api/products/search-by-image/route";
import { POST as detail } from "../src/app/api/products/detail/route";
import { POST as parse } from "../src/app/api/products/parse/route";
import { GET as publicConfig } from "../src/app/api/demo/config/route";

test("all real route handlers enforce protection before forwarding to HIOBuy", async (t) => {
  const contextKey = Symbol.for("__cloudflare-context__");
  const globals = globalThis as typeof globalThis & { [contextKey]?: unknown };
  const originalContext = globals[contextKey],
    originalFetch = globalThis.fetch;
  const originalApiKey = process.env.HIOBUY_API_KEY;
  const host = "starter.demo.hiobuy.com";
  const routes = [
    {
      action: "search",
      handler: search,
      body: { channel: "1688", keyword: "bag" },
    },
    {
      action: "search-by-image",
      handler: image,
      body: { channel: "taobao", image_url: "https://example.com/image.jpg" },
    },
    {
      action: "detail",
      handler: detail,
      body: { channel: "weidian", id: "123" },
    },
    {
      action: "parse",
      handler: parse,
      body: { url: "https://detail.1688.com/offer/123.html" },
    },
  ];
  let rateAllowed = true,
    fetches: string[] = [];
  const workerEnv = {
    DEMO_PROTECTION_ENABLED: "true",
    DEMO_PARSE_ENABLED: "true",
    TURNSTILE_SITE_KEY: "public-key",
    TURNSTILE_SECRET_KEY: "test-private-secret",
    DEMO_ALLOWED_HOSTS: host,
    DEMO_BURST_LIMITER: { limit: async () => ({ success: rateAllowed }) },
    DEMO_MINUTE_LIMITER: { limit: async () => ({ success: rateAllowed }) },
  };
  globals[contextKey] = { env: workerEnv };
  process.env.HIOBUY_API_KEY = "test-server-api-key";
  const request = (action: string, body: unknown, token?: string) =>
    new Request(`https://${host}/api/products/${action}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: `https://${host}`,
        "cf-connecting-ip": "203.0.113.5",
        ...(token ? { "x-turnstile-token": token } : {}),
      },
      body: JSON.stringify(body),
    });
  try {
    globalThis.fetch = async (url) => {
      fetches.push(String(url));
      throw new Error("must not forward");
    };
    for (const route of routes) {
      await t.test(
        `${route.action}: direct crawler request without token never reaches upstream`,
        async () => {
          fetches = [];
          const response = await route.handler(
            request(route.action, route.body),
          );
          assert.equal(response.status, 403);
          assert.equal(
            (await response.json()).error.code,
            "VERIFICATION_REQUIRED",
          );
          assert.equal(response.headers.get("cache-control"), "no-store");
          assert.deepEqual(fetches, []);
        },
      );
    }
    await t.test(
      "rate denial is 429 before token validation/upstream",
      async () => {
        rateAllowed = false;
        fetches = [];
        const response = await search(
          request("search", routes[0].body, "token"),
        );
        assert.equal(response.status, 429);
        assert.equal(response.headers.get("retry-after"), "10");
        assert.deepEqual(fetches, []);
        rateAllowed = true;
      },
    );
    for (const route of routes) {
      await t.test(
        `${route.action}: valid token permits one upstream call; replay is rejected`,
        async () => {
          let verified = false;
          fetches = [];
          globalThis.fetch = async (url, init) => {
            fetches.push(String(url));
            if (String(url).includes("/siteverify")) {
              if (verified)
                return Response.json({
                  success: false,
                  "error-codes": ["timeout-or-duplicate"],
                });
              verified = true;
              return Response.json({
                success: true,
                hostname: host,
                action: route.action,
              });
            }
            assert.equal(
              new Headers(init?.headers).get("authorization"),
              "Bearer test-server-api-key",
            );
            const payload = JSON.parse(init?.body as string);
            assert.equal(payload.response_format, "standard");
            assert.equal("turnstile_token" in payload, false);
            return Response.json({ items: [], product: { id: "123" } });
          };
          assert.equal(
            (
              await route.handler(
                request(route.action, route.body, "one-token"),
              )
            ).status,
            200,
          );
          assert.equal(
            (
              await route.handler(
                request(route.action, route.body, "one-token"),
              )
            ).status,
            403,
          );
          assert.equal(
            fetches.filter((url) => url.includes("/v1/products/")).length,
            1,
          );
        },
      );
    }
    await t.test(
      "public config exposes only the public key and enabled flag",
      async () => {
        const response = publicConfig();
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
          enabled: true,
          siteKey: "public-key",
        });
      },
    );
    await t.test(
      "public parse proxy is closed even with a valid token, before any upstream request",
      async () => {
        workerEnv.DEMO_PARSE_ENABLED = "false";
        fetches = [];
        for (const token of [undefined, "valid-token"]) {
          const response = await parse(request("parse", routes[3].body, token));
          assert.equal(response.status, 403);
          assert.equal(
            (await response.json()).error.code,
            "DEMO_ENDPOINT_DISABLED",
          );
        }
        assert.deepEqual(fetches, []);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalContext === undefined) delete globals[contextKey];
    else globals[contextKey] = originalContext;
    if (originalApiKey === undefined) delete process.env.HIOBUY_API_KEY;
    else process.env.HIOBUY_API_KEY = originalApiKey;
  }
});
