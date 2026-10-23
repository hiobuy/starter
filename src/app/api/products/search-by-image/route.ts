import { NextResponse } from "next/server";
import { searchProductsByImage } from "@/lib/hiobuy";
import { jsonError } from "@/lib/api-response";
import { readProductRequest } from "@/lib/product-request";

export async function POST(request: Request) {
  try {
    const input = await readProductRequest(request, "search-by-image");
    const data = await searchProductsByImage(input);
    return NextResponse.json(data, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return jsonError(err);
  }
}
