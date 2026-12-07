import { cookies } from "next/headers";
import { Suspense } from "react";
import { Tracker } from "@/components/tracker";
import { ADDRESS_COOKIE, BUFFER_COOKIE, EARLY_COOKIE, FLIGHT_COOKIE, MODE_COOKIE, TAB_COOKIE, parseDetailTab } from "@/lib/prefs";
import { ensureClearedWatch, isPhoneToken, PHONE_COOKIE } from "@/lib/watch";
import { blobWatchStore, watchStorageConfigured } from "@/lib/watch-store";

function one(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string | string[]; paired?: string | string[] }>;
}) {
  const [jar, params] = await Promise.all([cookies(), searchParams]);
  const requested = one(params.mode);
  const saved = jar.get(MODE_COOKIE)?.value;
  const initialMode = requested === "dropoff" || requested === "pickup" ? requested : saved === "dropoff" ? "dropoff" : "pickup";
  const phone = jar.get(PHONE_COOKIE)?.value ?? "";
  if (isPhoneToken(phone)) {
    try {
      await ensureClearedWatch({ token: phone, configured: watchStorageConfigured(), store: blobWatchStore });
    } catch {
      // A storage failure must not block the page.
    }
  }
  return (
    <Suspense fallback={<div className="min-h-dvh" />}>
      <Tracker
        initialFlight={jar.get(FLIGHT_COOKIE)?.value ?? ""}
        initialAddress={jar.get(ADDRESS_COOKIE)?.value ?? ""}
        initialBuffer={jar.get(BUFFER_COOKIE)?.value ?? ""}
        initialEarly={jar.get(EARLY_COOKIE)?.value ?? ""}
        initialMode={initialMode}
        initialTab={parseDetailTab(jar.get(TAB_COOKIE)?.value)}
        phonePaired={isPhoneToken(phone)}
        pairFailed={one(params.paired) === "0"}
      />
    </Suspense>
  );
}
