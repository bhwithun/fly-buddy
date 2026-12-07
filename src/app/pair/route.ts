import { NextResponse } from "next/server";
import { blobWatchStore, watchStorageConfigured } from "@/lib/watch-store";
import { ensureClearedWatch, isPhoneToken, PHONE_COOKIE, PHONE_COOKIE_MAX_AGE } from "@/lib/watch";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token") ?? "";
  const destination = new URL("/", url);
  if (!isPhoneToken(token)) {
    destination.searchParams.set("paired", "0");
    return NextResponse.redirect(destination);
  }

  destination.searchParams.set("paired", "1");
  const response = NextResponse.redirect(destination);
  response.cookies.set(PHONE_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: PHONE_COOKIE_MAX_AGE,
    secure: url.protocol === "https:",
  });
  try {
    await ensureClearedWatch({ token, configured: watchStorageConfigured(), store: blobWatchStore });
  } catch {
    // The cookie is already set. Storage must not block the redirect.
  }
  return response;
}
