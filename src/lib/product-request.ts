import { getDemoSecurityConfig } from "./demo-config";
import {
  checkDemoRequest,
  DemoRequestError,
  readLimitedJson,
  verifyDemoToken,
  type DemoAction,
} from "./demo-security";
import { validateProductBody } from "./product-validation";

export async function readProductRequest<A extends DemoAction>(
  request: Request,
  action: A,
) {
  const config = getDemoSecurityConfig();
  // The website opens pasted product URLs through /detail. Its unused /parse
  // proxy is closed on public deployments, including slow, token-solving bots.
  if (action === "parse" && !config.parseEnabled) {
    throw new DemoRequestError(
      "DEMO_ENDPOINT_DISABLED",
      "Link parsing is not available through the public demo API. Use the website's product-link search or your own HIOBuy API key.",
      403,
    );
  }
  await checkDemoRequest(request, config);
  const body = await readLimitedJson(
    request,
    action === "search-by-image" ? 4 * 1024 * 1024 : 16 * 1024,
  );
  const input = validateProductBody(body, action);
  await verifyDemoToken(request, action, config);
  return input;
}
