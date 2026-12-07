import { airportCoordinates } from "./airport-coords";
import { downsample, greatCircle } from "./geo";
import type {
  AirportStop,
  FlightChoice,
  FlightLookupResult,
  FlightSnapshot,
  FlightStatus,
  LatLon,
  TimeSet,
} from "./types";

export class FlightNotFoundError extends Error {
  constructor(message = "FlightAware doesn't have that flight right now.") {
    super(message);
    this.name = "FlightNotFoundError";
  }
}

export class FlightUpstreamError extends Error {
  constructor(message = "The lookup didn't respond. Try again in a moment.") {
    super(message);
    this.name = "FlightUpstreamError";
  }
}

type Raw = Record<string, unknown>;

function record(value: unknown): Raw | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Raw;
}

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : null;
}

function unix(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return value > 1e12 ? Math.round(value / 1000) : Math.round(value);
}

function timeSet(value: unknown): TimeSet {
  const raw = record(value);
  return {
    scheduled: unix(raw?.scheduled),
    estimated: unix(raw?.estimated),
    actual: unix(raw?.actual),
  };
}

function timeZone(value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;
  const zone = raw.replace(/^:/, "");
  try {
    Intl.DateTimeFormat("en-US", { timeZone: zone }).format(new Date());
    return zone;
  } catch {
    return null;
  }
}

function latLonPair(value: unknown): LatLon | null {
  if (!Array.isArray(value) || value.length < 2) return null;
  const lon = value[0];
  const lat = value[1];
  if (typeof lat !== "number" || typeof lon !== "number") return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

function airport(value: unknown): AirportStop {
  const raw = record(value);
  const point = latLonPair(raw?.coord);
  const iata = text(raw?.iata);
  const icao = text(raw?.icao);
  const filled = point ?? airportCoordinates(iata ?? "");
  return {
    code: iata || icao || "—",
    name: text(raw?.friendlyName) || "Unknown airport",
    location: text(raw?.friendlyLocation) || "",
    lat: filled?.lat ?? null,
    lon: filled?.lon ?? null,
    terminal: text(raw?.terminal),
    terminalName: null,
    gate: text(raw?.gate),
    timeZone: timeZone(raw?.TZ),
  };
}

function best(times: TimeSet): number | null {
  return times.actual ?? times.estimated ?? times.scheduled;
}

const STATUS_LABEL: Record<FlightStatus, string> = {
  scheduled: "Scheduled",
  taxiing: "Taxiing",
  enroute: "En route",
  arrived: "Arrived",
  cancelled: "Cancelled",
  diverted: "Diverted",
  unknown: "Status unknown",
};

function statusOf(flight: Raw, arrival: TimeSet, landing: TimeSet, departure: TimeSet, takeoff: TimeSet): FlightStatus {
  const label = (text(flight.flightStatus) || "").toLowerCase();
  if (flight.cancelled === true || label.includes("cancel")) return "cancelled";
  if (flight.diverted === true || label.includes("divert")) return "diverted";
  if (label.includes("arriv") || arrival.actual != null || landing.actual != null) return "arrived";
  if (label.includes("taxi") || (departure.actual != null && takeoff.actual == null)) return "taxiing";
  if (
    label.includes("en route") ||
    label.includes("enroute") ||
    label.includes("airborne") ||
    label.includes("departed") ||
    (takeoff.actual != null && landing.actual == null)
  ) {
    return "enroute";
  }
  if (latLonPair(flight.coord) && landing.actual == null && arrival.actual == null) return "enroute";
  if (!text(flight.flightStatus) && best(departure) == null && best(arrival) == null) return "unknown";
  return "scheduled";
}

function routeOf(waypoints: unknown, origin: AirportStop, destination: AirportStop): LatLon[] {
  const filed = Array.isArray(waypoints)
    ? downsample(
        waypoints
          .map((point) => latLonPair(point))
          .filter((point): point is LatLon => point != null),
        180,
      )
    : [];
  if (filed.length >= 2) return filed;
  if (origin.lat != null && origin.lon != null && destination.lat != null && destination.lon != null) {
    return greatCircle({ lat: origin.lat, lon: origin.lon }, { lat: destination.lat, lon: destination.lon });
  }
  return filed;
}

function trackOf(value: unknown): { points: LatLon[]; last: Raw | null } {
  if (!Array.isArray(value)) return { points: [], last: null };
  const points: LatLon[] = [];
  let last: Raw | null = null;
  for (const entry of value) {
    const raw = record(entry);
    const point = latLonPair(raw?.coord);
    if (!point) continue;
    points.push(point);
    last = raw;
  }
  return { points: downsample(points, 280), last };
}

function hasIdent(flight: Raw) {
  return typeof flight.ident === "string" || typeof flight.displayIdent === "string" || typeof flight.iataIdent === "string";
}

function normalizeFlight(flight: Raw): Raw {
  const next: Raw = { ...flight };
  if (typeof next.ident !== "string") next.ident = text(next.displayIdent) || text(next.iataIdent) || "Flight";
  if (!record(next.links) && text(next.permaLink)) next.links = { permanent: next.permaLink };
  if (!record(next.aircraft) && text(next.aircraftTypeFriendly)) {
    next.aircraft = { friendlyType: next.aircraftTypeFriendly };
  }
  return next;
}

function faLeg(flight: Raw) {
  const id = text(flight.flightId) || text(flight.ident) || "flight";
  return id.startsWith("fa:") ? id : `fa:${id}`;
}

function civilDay(unix: number, timeZone: string | null) {
  const zone = timeZone || "UTC";
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(unix * 1000));
    const year = parts.find((part) => part.type === "year")?.value;
    const month = parts.find((part) => part.type === "month")?.value;
    const day = parts.find((part) => part.type === "day")?.value;
    if (year && month && day) return `${year}-${month}-${day}`;
  } catch {
    // Invalid zone; use UTC below.
  }
  return new Date(unix * 1000).toISOString().slice(0, 10);
}

function shiftDay(day: string, delta: number) {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date + delta)).toISOString().slice(0, 10);
}

function collectFlights(data: unknown) {
  const root = record(data);
  const flights = record(root?.flights);
  if (!flights) return { full: [] as Raw[], all: [] as Raw[] };
  const full = Object.entries(flights)
    .map(([key, value]) => {
      const flight = record(value);
      if (!flight || !hasIdent(flight)) return null;
      const next = normalizeFlight(flight);
      if (!text(next.flightId)) next.flightId = key;
      return next;
    })
    .filter((flight): flight is Raw => flight != null);

  const byId = new Map<string, Raw>();
  for (const flight of full) byId.set(faLeg(flight), flight);
  for (const flight of full) {
    const log = record(flight.activityLog);
    const rows = Array.isArray(log?.flights) ? log.flights : [];
    for (const row of rows) {
      const item = record(row);
      if (!item || !hasIdent(item)) continue;
      const next = normalizeFlight(item);
      if (!text(next.flightId)) continue;
      if (!text(next.iataIdent) && text(flight.iataIdent)) next.iataIdent = flight.iataIdent;
      if (!record(next.airline) && record(flight.airline)) next.airline = flight.airline;
      if (!text(next.friendlyIdent) && text(flight.friendlyIdent)) next.friendlyIdent = flight.friendlyIdent;
      const id = faLeg(next);
      if (!byId.has(id)) byId.set(id, next);
    }
  }
  return { full, all: [...byId.values()] };
}

function flightTimes(flight: Raw) {
  const origin = airport(flight.origin);
  const destination = airport(flight.destination);
  const departure = timeSet(flight.gateDepartureTimes);
  const takeoff = timeSet(flight.takeoffTimes);
  const landing = timeSet(flight.landingTimes);
  const arrival = timeSet(flight.gateArrivalTimes);
  const status = statusOf(flight, arrival, landing, departure, takeoff);
  return { origin, destination, departure, takeoff, landing, arrival, status };
}

function isAroundToday(flight: Raw, now: Date) {
  const times = flightTimes(flight);
  const nowSec = Math.floor(now.getTime() / 1000);
  const originToday = civilDay(nowSec, times.origin.timeZone);
  const destToday = civilDay(nowSec, times.destination.timeZone);
  const depAt = best(times.departure) ?? best(times.takeoff);
  const arrAt = best(times.arrival) ?? best(times.landing);
  if (depAt != null && civilDay(depAt, times.origin.timeZone) === originToday) return true;
  if (arrAt != null && civilDay(arrAt, times.destination.timeZone) === destToday) return true;
  if ((times.status === "enroute" || times.status === "taxiing") && depAt != null) {
    const departed = civilDay(depAt, times.origin.timeZone);
    if (departed === originToday || departed === shiftDay(originToday, -1)) return true;
  }
  return false;
}

function toChoice(flight: Raw): FlightChoice {
  const times = flightTimes(flight);
  return {
    id: faLeg(flight),
    ident: text(flight.iataIdent) || text(flight.ident) || "Flight",
    originCode: times.origin.code,
    originCity: times.origin.location || times.origin.name,
    destinationCode: times.destination.code,
    destinationCity: times.destination.location || times.destination.name,
    departure: best(times.departure) ?? best(times.takeoff),
    departureZone: times.origin.timeZone,
    status: times.status,
    statusLabel: STATUS_LABEL[times.status],
  };
}

function sortChoices(choices: FlightChoice[]) {
  return [...choices].sort(
    (a, b) => (a.departure ?? Number.MAX_SAFE_INTEGER) - (b.departure ?? Number.MAX_SAFE_INTEGER),
  );
}

export class FlightLegMissingError extends Error {
  constructor(message = "That departure isn't listed anymore.") {
    super(message);
    this.name = "FlightLegMissingError";
  }
}

export function interpretTrackpoll(
  data: unknown,
  options: { legId?: string | null; now?: Date; fetchedAt?: string } = {},
): FlightLookupResult {
  const { full, all } = collectFlights(data);
  if (!all.length) throw new FlightNotFoundError();
  const now = options.now ?? new Date();
  const fetchedAt = options.fetchedAt ?? now.toISOString();
  const wanted = options.legId ? (options.legId.startsWith("fa:") ? options.legId : `fa:${options.legId}`) : null;
  if (wanted) {
    const match = all.find((flight) => faLeg(flight) === wanted);
    if (!match) throw new FlightLegMissingError();
    return { type: "flight", flight: snapshotFromRaw(match, fetchedAt) };
  }

  const relevant = all.filter((flight) => isAroundToday(flight, now));
  const fallback = full.filter((flight) => flight.historical !== true);
  const pool = relevant.length ? relevant : fallback;
  if (!pool.length) throw new FlightNotFoundError();
  if (pool.length === 1) return { type: "flight", flight: snapshotFromRaw(pool[0], fetchedAt) };
  const choices = sortChoices(pool.map(toChoice));
  return { type: "choices", ident: choices[0]?.ident || "Flight", choices };
}

export function parseTrackpoll(data: unknown, fetchedAt = new Date().toISOString()): FlightSnapshot {
  const result = interpretTrackpoll(data, { fetchedAt, now: new Date(fetchedAt) });
  if (result.type !== "flight") {
    throw new Error("More than one flight matches. Choose a departure.");
  }
  return result.flight;
}

function snapshotFromRaw(flight: Raw, fetchedAt: string): FlightSnapshot {
  const origin = airport(flight.origin);
  const destination = airport(flight.destination);
  const departure = timeSet(flight.gateDepartureTimes);
  const takeoff = timeSet(flight.takeoffTimes);
  const landing = timeSet(flight.landingTimes);
  const arrival = timeSet(flight.gateArrivalTimes);
  const status = statusOf(flight, arrival, landing, departure, takeoff);

  const scheduled = arrival.scheduled ?? landing.scheduled;
  const compared = arrival.actual ?? arrival.estimated ?? landing.actual ?? landing.estimated;
  const delayMinutes =
    scheduled != null && compared != null ? Math.round((compared - scheduled) / 60) : null;
  const statusText = (text(flight.flightStatus) || "").toLowerCase();
  const delayed =
    status !== "cancelled" &&
    (statusText.includes("delay") || (delayMinutes != null && delayMinutes >= 5));
  const early = status !== "cancelled" && delayMinutes != null && delayMinutes <= -5;

  const { points: track, last } = trackOf(flight.track);
  const live = latLonPair(flight.coord);
  const moving = status === "enroute" || status === "taxiing";
  const positionPoint = live ?? (moving ? (track.at(-1) ?? null) : null);
  const altitudeFt =
    typeof flight.altitude === "number"
      ? flight.altitude
      : typeof last?.alt === "number"
        ? last.alt
        : null;
  const groundspeedKt =
    typeof flight.groundspeed === "number"
      ? flight.groundspeed
      : typeof last?.gs === "number"
        ? last.gs
        : null;
  const heading = typeof flight.heading === "number" ? flight.heading : null;

  const airlineRaw = record(flight.airline);
  const ident = text(flight.iataIdent) || text(flight.ident) || "Flight";
  const callsign = text(flight.ident) || ident;
  const links = record(flight.links);
  const permanent = text(links?.permanent);
  const flightAwareUrl = permanent
    ? permanent.startsWith("http")
      ? permanent
      : `https://www.flightaware.com${permanent.startsWith("/") ? permanent : `/${permanent}`}`
    : `https://www.flightaware.com/live/flight/${encodeURIComponent(callsign)}`;

  const aircraftRaw = record(flight.aircraft);

  return {
    ident,
    callsign,
    friendlyName: text(flight.friendlyIdent) || ident,
    airline: text(airlineRaw?.shortName) || text(airlineRaw?.fullName),
    aircraft: text(aircraftRaw?.friendlyType),
    status,
    statusLabel: STATUS_LABEL[status],
    delayed,
    early,
    delayMinutes,
    origin,
    destination,
    departure,
    arrival: {
      scheduled: arrival.scheduled ?? landing.scheduled,
      estimated: arrival.estimated ?? landing.estimated,
      actual: arrival.actual ?? landing.actual,
    },
    arrivalIsGate: arrival.scheduled != null || arrival.estimated != null || arrival.actual != null,
    landing,
    position:
      positionPoint && moving
        ? {
            lat: positionPoint.lat,
            lon: positionPoint.lon,
            altitudeFt: moving ? altitudeFt : null,
            groundspeedKt: moving ? groundspeedKt : null,
            heading,
          }
        : null,
    track,
    route: routeOf(flight.waypoints, origin, destination),
    flightAwareUrl,
    source: "flightaware",
    legId: faLeg(flight),
    fetchedAt,
  };
}
