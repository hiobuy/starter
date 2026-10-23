import { DemoRequestError, type DemoAction } from "./demo-security";
import type { ProductChannel } from "./types";
import type { ProductSearchFilters } from "./hiobuy";

type SearchInput = ProductSearchFilters & {
  channel: ProductChannel;
  keyword: string;
};
type ImageInput = ProductSearchFilters & {
  channel: ProductChannel;
  keyword?: string;
  image_url?: string;
  image_base64?: string;
};
export type ProductRequests = {
  search: SearchInput;
  "search-by-image": ImageInput;
  detail: { channel: ProductChannel; id?: string; url?: string };
  parse: { channel?: ProductChannel; url: string };
};

function invalid(message: string): never {
  throw new DemoRequestError("VALIDATION_ERROR", message);
}
function text(
  body: Record<string, unknown>,
  key: string,
  max: number,
): string | undefined {
  const value = body[key];
  if (value === undefined) return;
  if (typeof value !== "string" || value.trim().length > max)
    invalid(`${key} must be a string of at most ${max} characters.`);
  return value.trim() || undefined;
}
function url(value: string | undefined, key: string) {
  if (!value) return;
  try {
    const parsed = new URL(value);
    if (
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password
    )
      throw new Error();
  } catch {
    invalid(`${key} must be an HTTP or HTTPS URL.`);
  }
}
function filters(body: Record<string, unknown>): ProductSearchFilters {
  const page = body.page ?? 1,
    pageSize = body.page_size ?? 20;
  if (
    typeof page !== "number" ||
    !Number.isInteger(page) ||
    page < 1 ||
    page > 5
  )
    invalid(
      "The public demo supports pages 1–5 only. Use your own API key for larger searches.",
    );
  if (
    typeof pageSize !== "number" ||
    !Number.isInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 20
  )
    invalid("page_size must be an integer between 1 and 20.");
  const price = (key: string) => {
    const value = body[key];
    if (value === undefined || value === "") return;
    if (
      (typeof value !== "string" && typeof value !== "number") ||
      !String(value).trim() ||
      !Number.isFinite(Number(value)) ||
      Number(value) < 0
    )
      invalid(`${key} must be a non-negative number.`);
    return Number(value);
  };
  const priceStart = price("price_start"),
    priceEnd = price("price_end");
  if (
    priceStart !== undefined &&
    priceEnd !== undefined &&
    priceStart > priceEnd
  )
    invalid("price_start must not exceed price_end.");
  const sortField = body.sort_field,
    sortOrder = body.sort_order;
  if (
    sortField !== undefined &&
    (typeof sortField !== "string" ||
      !["price", "sales", "credit"].includes(sortField))
  )
    invalid("Invalid sort_field.");
  if (
    sortOrder !== undefined &&
    (typeof sortOrder !== "string" || !["asc", "desc"].includes(sortOrder))
  )
    invalid("Invalid sort_order.");
  return {
    page,
    page_size: pageSize,
    price_start: priceStart,
    price_end: priceEnd,
    sort_field: sortField as ProductSearchFilters["sort_field"],
    sort_order: sortOrder as ProductSearchFilters["sort_order"],
  };
}

export function validateProductBody<A extends DemoAction>(
  body: Record<string, unknown>,
  action: A,
): ProductRequests[A] {
  const channels =
    action === "detail" || action === "parse"
      ? ["1688", "taobao", "weidian"]
      : ["1688", "taobao"];
  if (
    !(action === "parse" && body.channel === undefined) &&
    (typeof body.channel !== "string" || !channels.includes(body.channel))
  )
    invalid(`channel must be ${channels.join(", ")}.`);
  const channel = body.channel as ProductChannel;
  let input: ProductRequests[DemoAction];
  if (action === "search" || action === "search-by-image") {
    const keyword = text(body, "keyword", 200);
    if (action === "search") {
      if (!keyword) invalid("keyword is required.");
      input = { channel, keyword, ...filters(body) };
    } else {
      const imageUrl = text(body, "image_url", 2048);
      const imageBase64 = text(body, "image_base64", 4 * 1024 * 1024)?.replace(
        /^data:image\/[a-zA-Z0-9.+-]+;base64,/,
        "",
      );
      if (Boolean(imageUrl) === Boolean(imageBase64))
        invalid("Provide exactly one of image_url or image_base64.");
      url(imageUrl, "image_url");
      if (
        imageBase64 &&
        (!/^[A-Za-z0-9+/]+={0,2}$/.test(imageBase64) ||
          imageBase64.length % 4 !== 0)
      )
        invalid("image_base64 must contain a valid base64 image.");
      input = {
        channel,
        keyword,
        image_url: imageUrl,
        image_base64: imageBase64,
        ...filters(body),
      };
    }
  } else {
    const productUrl = text(body, "url", 2048);
    url(productUrl, "url");
    if (action === "parse") {
      if (!productUrl) invalid("url is required.");
      input = { channel, url: productUrl };
    } else {
      const id = text(body, "id", 200);
      if (!id && !productUrl) invalid("id or url is required.");
      input = { channel, id, url: productUrl };
    }
  }
  return input as ProductRequests[A];
}
