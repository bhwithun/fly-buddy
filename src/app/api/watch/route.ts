import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { blobWatchStore, watchStorageConfigured } from "@/lib/watch-store";
import { applyWatchGet, applyWatchPost, isPhoneToken, PHONE_COOKIE, requestIsSameOrigin } from "@/lib/watch";

function noStore(status: number) {
  return { status, headers: { "Cache-Control": "private, no-store" } };
}

export async function GET(request: Request) {
  const result = await applyWatchGet({
    authorization: request.headers.get("authorization"),
    configured: watchStorageConfigured(),
    store: blobWatchStore,
  });
  return NextResponse.json(result.body, noStore(result.status));
}

export async function POST(request: Request) {
  const url = new URL(request.url);
  const jar = await cookies();
  const cookie = jar.get(PHONE_COOKIE)?.value;
  const configured = watchStorageConfigured();
  const sameOrigin = requestIsSameOrigin(request.headers.get("origin"), url.origin);
  const canWrite = Boolean(cookie && isPhoneToken(cookie) && configured && sameOrigin);
  let body: unknown = null;
  let bodyParsed = false;
  if (canWrite) {
    try {
      body = await request.json();
      bodyParsed = true;
    } catch {
      bodyParsed = false;
    }
  }

  const result = await applyWatchPost({
    cookie,
    sameOrigin,
    configured,
    body,
    bodyParsed,
    store: blobWatchStore,
  });
  if (result.status === 204) return new NextResponse(null, noStore(204));
  return NextResponse.json({ error: result.error }, noStore(result.status));
}
