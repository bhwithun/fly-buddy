import { resolveTerminalName } from "./terminals";
import {
  FlightLegMissingError,
  FlightNotFoundError,
  FlightUpstreamError,
  interpretTrackpoll,
} from "./parse-flight";
import {
  flightStatsUrl,
  interpretFlightStats,
  localYmd,
  parseFlightStatsLeg,
  readNextData,
  splitFlightIdent,
  toFlightChoice,
  type FlightStatsRead,
} from "./flightstats";
import type { FlightLookupResult, FlightSnapshot } from "./types";

const CACHE_MS = 20_000;
const FLIGHTAWARE_SKIP_MS = 10 * 60 * 1000;
const FLIGHTSTATS_RETRY_MS = 400;
const FLIGHTSTATS_RETRY = new Set([402, 403, 429, 503]);
const cache = new Map<string, { at: number; value: FlightLookupResult }>();
let flightAwareBlockedUntil: number | null = null;

export function flightAwareSkipUntil(refusedAt: number, status: number) {
  if (status !== 402 && status !== 403) return null;
  return refusedAt + FLIGHTAWARE_SKIP_MS;
}

export function flightAwareIsSkipped(skipUntil: number | null, now: number) {
  return skipUntil != null && now < skipUntil;
}

export function faLegSource(input: { skipped: boolean; error: "upstream" | "not-found" | "missing" | null }): "flightaware" | "flightstats" | "error" {
  if (input.error === "not-found" || input.error === "missing") return "error";
  if (input.skipped || input.error === "upstream") return "flightstats";
  return "flightaware";
}

export const FLIGHT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

export function cleanIdent(input: string) {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
}

export function cleanLeg(input: string | null) {
  if (!input) return null;
  const leg = input.trim();
  if (/^fa:[A-Za-z0-9:._-]+$/.test(leg) && leg.length <= 160) return leg;
  if (parseFlightStatsLeg(leg)) return leg;
  return null;
}

function readBootstrap(html: string) {
  const marker = "var trackpollBootstrap = ";
  const start = html.indexOf(marker);
  if (start < 0) return null;
  const end = html.indexOf("</script>", start);
  if (end < 0) return null;
  let raw = html.slice(start + marker.length, end).trim();
  if (raw.endsWith(";")) raw = raw.slice(0, -1);
  return JSON.parse(raw) as unknown;
}

function nameTerminals(flight: FlightSnapshot) {
  flight.origin.terminalName = resolveTerminalName(flight.origin);
  flight.destination.terminalName = resolveTerminalName(flight.destination);
  return flight;
}

function remember(key: string, value: FlightLookupResult) {
  const entry = { at: Date.now(), value };
  cache.set(key, entry);
  if (value.type === "flight") cache.set(`${key.split("|")[0]}|${value.flight.legId}`, entry);
  return value;
}

function noteFlightAwareRefusal(status: number, now: number) {
  const until = flightAwareSkipUntil(now, status);
  if (until == null) return;
  flightAwareBlockedUntil = until;
}

async function fetchText(url: string, policy: { retryRefusal?: boolean; flightAware?: boolean } = {}, retried = false): Promise<string> {
  const host = new URL(url).host;
  let response: Response;
  try {
    response = await fetch(url, {
      redirect: "follow",
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
      headers: {
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        "Cache-Control": "no-cache",
        "Upgrade-Insecure-Requests": "1",
        "User-Agent": FLIGHT_USER_AGENT,
      },
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown";
    console.error("Flight lookup failed", host, reason);
    throw new FlightUpstreamError();
  }
  if (!response.ok) {
    const snippet = (await response.text()).slice(0, 500).replace(/\s+/g, " ");
    console.error(
      "Flight lookup failed",
      host,
      response.status,
      response.headers.get("cf-ray"),
      response.headers.get("content-type"),
      snippet,
    );
    if (policy.flightAware) noteFlightAwareRefusal(response.status, Date.now());
    if (policy.retryRefusal && !retried && FLIGHTSTATS_RETRY.has(response.status)) {
      await new Promise((resolve) => setTimeout(resolve, FLIGHTSTATS_RETRY_MS));
      return fetchText(url, policy, true);
    }
    throw new FlightUpstreamError();
  }
  return response.text();
}

async function lookupFlightAware(ident: string, legId: string | null, now: Date): Promise<FlightLookupResult> {
  const url = `https://www.flightaware.com/ajax/ignoreall/omnisearch/disambiguation.rvt?searchterm=${encodeURIComponent(ident)}`;
  const html = await fetchText(url, { flightAware: true });
  let data: unknown;
  try {
    data = readBootstrap(html);
  } catch {
    throw new FlightUpstreamError("FlightAware returned something I couldn't read.");
  }
  if (!data) throw new FlightNotFoundError();
  const result = interpretTrackpoll(data, { legId, now, fetchedAt: now.toISOString() });
  if (result.type === "flight") nameTerminals(result.flight);
  return result;
}

async function readFlightStatsPage(
  airline: string,
  number: string,
  date: string,
  flightId: string | null,
  legId: string | null,
  now: Date,
): Promise<FlightStatsRead> {
  const pageUrl = flightStatsUrl(airline, number, date, flightId);
  const html = await fetchText(pageUrl, { retryRefusal: true });
  const data = readNextData(html);
  if (!data) throw new FlightUpstreamError("FlightStats returned something I couldn't read.");
  return interpretFlightStats(data, {
    airline,
    number,
    requestedDate: date,
    pageUrl,
    legId,
    now,
    fetchedAt: now.toISOString(),
  });
}

async function lookupFlightStats(ident: string, legId: string | null, now: Date): Promise<FlightLookupResult> {
  const leg = legId ? parseFlightStatsLeg(legId) : null;
  const parts = leg ? { airline: leg.airline, number: leg.number } : splitFlightIdent(ident);
  if (!parts) throw new FlightNotFoundError("That flight isn't listed right now.");
  const date = leg?.date || localYmd(now);
  let read = await readFlightStatsPage(parts.airline, parts.number, date, leg?.flightId ?? null, legId, now);
  if (read.type === "follow") {
    const followed = new URL(read.url);
    read = await readFlightStatsPage(
      parts.airline,
      parts.number,
      dateFromUrl(followed) || date,
      followed.searchParams.get("flightId"),
      legId,
      now,
    );
  }
  if (read.type === "follow") throw new FlightNotFoundError("That flight isn't listed right now.");
  if (read.type === "flight") return read;
  const choices = await Promise.all(
    read.choices.map(async (choice) => {
      const choiceLeg = parseFlightStatsLeg(choice.id);
      if (!choiceLeg) return choice;
      try {
        const exact = await readFlightStatsPage(
          choiceLeg.airline,
          choiceLeg.number,
          choiceLeg.date,
          choiceLeg.flightId,
          choice.id,
          now,
        );
        if (exact.type === "flight") return toFlightChoice(exact.flight);
      } catch (error) {
        console.error("FlightStats leg failed", error instanceof Error ? error.message : error);
      }
      return choice;
    }),
  );
  return { type: "choices", ident: read.ident, choices };
}

function dateFromUrl(url: URL) {
  const year = url.searchParams.get("year");
  const month = url.searchParams.get("month");
  const day = url.searchParams.get("date");
  if (!year || !month || !day) return null;
  return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

function faLegFailure(error: unknown): "upstream" | "not-found" | "missing" | null {
  if (error instanceof FlightUpstreamError) return "upstream";
  if (error instanceof FlightNotFoundError) return "not-found";
  if (error instanceof FlightLegMissingError) return "missing";
  return null;
}

function finish(error: unknown, fallback: unknown): never {
  const faMissing = error instanceof FlightNotFoundError;
  const fsMissing = fallback instanceof FlightNotFoundError;
  if (faMissing && fsMissing) throw new FlightNotFoundError("That flight isn't listed right now.");
  throw new FlightUpstreamError();
}

export async function lookupFlight(ident: string, fresh = false, leg: string | null = null): Promise<FlightLookupResult> {
  const legId = cleanLeg(leg);
  const key = legId ? `${ident}|${legId}` : ident;
  const cached = cache.get(key);
  if (!fresh && cached && Date.now() - cached.at < CACHE_MS) return cached.value;

  const now = new Date();
  if (legId?.startsWith("fs:")) {
    const flight = await lookupFlightStats(ident, legId, now);
    return remember(key, flight);
  }
  if (legId?.startsWith("fa:")) {
    const skipped = flightAwareIsSkipped(flightAwareBlockedUntil, now.getTime());
    if (!skipped) {
      try {
        const flight = await lookupFlightAware(ident, legId, now);
        return remember(key, flight);
      } catch (error) {
        if (faLegSource({ skipped: false, error: faLegFailure(error) }) !== "flightstats") throw error;
      }
    }
    const flight = await lookupFlightStats(ident, null, now);
    return remember(key, flight);
  }
  if (flightAwareIsSkipped(flightAwareBlockedUntil, now.getTime())) {
    const flight = await lookupFlightStats(ident, null, now);
    return remember(key, flight);
  }

  try {
    const flight = await lookupFlightAware(ident, null, now);
    return remember(key, flight);
  } catch (error) {
    if (error instanceof FlightLegMissingError) throw error;
    try {
      const flight = await lookupFlightStats(ident, null, now);
      return remember(key, flight);
    } catch (fallback) {
      if (fallback instanceof FlightLegMissingError) throw fallback;
      finish(error, fallback);
    }
  }
}
