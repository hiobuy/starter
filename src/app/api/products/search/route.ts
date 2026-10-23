import { NextResponse } from "next/server";
import { searchProducts } from "@/lib/hiobuy";
import { jsonError } from "@/lib/api-response";
import { readProductRequest } from "@/lib/product-request";

export async function POST(request: Request) {
  try {
    const input = await readProductRequest(request, "search");
    const data = await searchProducts(input);
    return NextResponse.json(data, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return jsonError(err);
  }
}
