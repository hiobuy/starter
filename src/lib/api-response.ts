import { NextResponse } from "next/server";
import { HiobuyApiError } from "@/lib/hiobuy";
import { DemoRequestError } from "@/lib/demo-security";

export function jsonError(err: unknown) {
  if (err instanceof DemoRequestError) {
    return NextResponse.json(
      { error: { code: err.code, message: err.message } },
      {
        status: err.status,
        headers: {
          "Cache-Control": "no-store",
          ...(err.retryAfter ? { "Retry-After": String(err.retryAfter) } : {}),
        },
      },
    );
  }
  if (err instanceof HiobuyApiError) {
    return NextResponse.json(
      {
        error: {
          code: err.code || "HIOBUY_ERROR",
          message: err.message,
          request_id: err.requestId,
        },
      },
      { status: err.status, headers: { "Cache-Control": "no-store" } },
    );
  }

  console.error(err);
  return NextResponse.json(
    {
      error: {
        code: "INTERNAL_ERROR",
        message:
          "The demo request could not be completed. Please try again later.",
      },
    },
    { status: 500, headers: { "Cache-Control": "no-store" } },
  );
}
