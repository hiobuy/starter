# HIOBuy Product API Starter

## Scope and structure

- This Next.js example searches marketplace products and reads product details. Use the full [HIOBuy Store](https://github.com/hiobuy/open-source-store) project for checkout and fulfillment.
- `src/app/api/products/` contains the browser-facing Route Handlers. `src/lib/hiobuy.ts` is the server-side HIOBuy client. Product components consume the Route Handlers rather than calling HIOBuy directly.
- Keep the demo protection behavior in the existing product routes. Read the README before changing the Cloudflare demo, Turnstile verification, or rate limiting.

## Development and verification

- Use `pnpm install --frozen-lockfile`; copy `.env.example` to the ignored `.env.local` and run `pnpm dev`.
- `HIOBUY_API_KEY` is a server-only credential. Use placeholders or test fixtures in examples and automated checks. Keep it out of browser code, `NEXT_PUBLIC_*`, logs, and Git. Run `pnpm test` for request and demo security checks, and `pnpm build` for the Next.js production build.
- `pnpm build:cloudflare` builds the Workers artifact while excluding local secrets. Use the [deployment instructions](./README.md#deployment) for runtime secrets and bindings; `pnpm deploy` publishes to Cloudflare.

## HIOBuy contract

- Read the [API documentation](https://hiobuy.com/en/api-docs), [OpenAPI JSON](https://api.hiobuy.com/openapi.json), and [documentation index](https://hiobuy.com/llms.txt). REST integrations use the public `/v1/` operations. Follow the current channel and plan rules; product queries use real marketplace data.
- Use the matching channel and canonical product ID from search for subsequent detail requests. Keep Product API trial and fulfillment Test Mode separate. Test procurement and shipping against mocks or a confirmed Test Mode binding before enabling production flows in another application.
