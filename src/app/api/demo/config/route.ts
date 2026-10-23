import { getDemoSecurityConfig } from "@/lib/demo-config";
import { assertSecurityConfigured } from "@/lib/demo-security";
import { jsonError } from "@/lib/api-response";

export const dynamic = "force-dynamic";

export function GET() {
  try {
    const config = getDemoSecurityConfig();
    assertSecurityConfigured(config);
    return Response.json(
      {
        enabled: config.enabled,
        siteKey: config.enabled ? config.siteKey : undefined,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return jsonError(error);
  }
}
