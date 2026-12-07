import { airportCoordinates } from "./airport-coords";
import { downsample } from "./geo";
import { FlightLegMissingError, FlightNotFoundError } from "./parse-flight";
import { resolveTerminalName } from "./terminals";
import type {
  AirportStop,
  FlightChoice,
  FlightLookupResult,
  FlightSnapshot,
  FlightStatus,
  LatLon,
  TimeSet,
} from "./types";

type Raw = Record<string, unknown>;

const STATUS_LABEL: Record<FlightStatus, string> = {
  scheduled: "Scheduled",
  taxiing: "Taxiing",
  enroute: "En route",
  arrived: "Arrived",
  cancelled: "Cancelled",
  diverted: "Diverted",
  unknown: "Status unknown",
};

/** ICAO airline codes this app actually sees, mapped to the IATA code FlightStats expects. */
const ICAO_IATA: Record<string, string> = {
  AAL: "AA",
  ACA: "AC",
  ASA: "AS",
  ASH: "YV",
  AWI: "ZW",
  DAL: "DL",
  EDV: "9E",
  ENY: "MQ",
  FFT: "F9",
  GJS: "G7",
  HAL: "HA",
  JBU: "B6",
  JIA: "OH",
  JZA: "QK",
  NKS: "NK",
  PDT: "PT",
  QXE: "QX",
  RPA: "YX",
  SCX: "SY",
  SKW: "OO",
  SWA: "WN",
  UAL: "UA",
  WJA: "WS",
};

export type FlightNumber = {
  airline: string;
  number: string;
};

export function splitFlightIdent(ident: string): FlightNumber | null {
  const match = /^([A-Z]{2,3})(\d{1,4})$/.exec(ident);
  if (!match) return null;
  const code = match[1];
  const number = match[2];
  if (code.length === 2) return { airline: code, number };
  const iata = ICAO_IATA[code];
  if (!iata) return null;
  return { airline: iata, number };
}

export function flightStatsUrl(airline: string, number: string, date: string, flightId?: string | null) {
  const [year, month, day] = date.split("-");
  const url = new URL(`https://www.flightstats.com/v2/flight-tracker/${airline}/${number}`);
  url.searchParams.set("year", year);
  url.searchParams.set("month", month);
  url.searchParams.set("date", day);
  if (flightId) url.searchParams.set("flightId", flightId);
  return url.toString();
}

export function localYmd(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export type FlightStatsLeg = {
  flightId: string;
  date: string;
  airline: string;
  number: string;
};

export function parseFlightStatsLeg(legId: string): FlightStatsLeg | null {
  const match = /^fs:(\d+):(\d{4}-\d{2}-\d{2}):([A-Z0-9]{2}):(\d{1,4})$/.exec(legId);
  if (!match) return null;
  return { flightId: match[1], date: match[2], airline: match[3], number: match[4] };
}

export function flightStatsLegId(flightId: string, date: string, airline: string, number: string) {
  return `fs:${flightId}:${date}:${airline}:${number}`;
}

function record(value: unknown): Raw | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Raw;
}

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : null;
}

function unixIso(value: unknown): number | null {
  if (typeof value !== "string" || !value) return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.round(parsed / 1000);
}

export function readNextData(html: string): unknown | null {
  const marker = "__NEXT_DATA__ = ";
  const start = html.indexOf(marker);
  if (start < 0) return null;
  let index = start + marker.length;
  while (index < html.length && html[index] !== "{") index += 1;
  if (html[index] !== "{") return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let cursor = index; cursor < html.length; cursor += 1) {
    const char = html[cursor];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(index, cursor + 1)) as unknown;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function trackerOf(data: unknown) {
  const root = record(data);
  const props = record(root?.props);
  const state = record(props?.initialState);
  const nested = record(state?.flightTracker);
  if (nested) return nested;
  if (root && (record(root.flight) || Array.isArray(root.otherDays))) return root;
  return null;
}

function usableFlight(flight: Raw | null) {
  if (!flight) return false;
  const departure = record(flight.departureAirport);
  const schedule = record(flight.schedule);
  const header = record(flight.resultHeader);
  return Boolean(text(departure?.fs) || text(schedule?.scheduledDeparture) || text(header?.flightNumber));
}

type DayRow = {
  flightId: string;
  date: string;
  url: string;
  originCode: string;
  originCity: string;
  destinationCode: string;
  destinationCity: string;
  departure: number | null;
};

function padDate(year: string, month: string, day: string) {
  return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

function absoluteFlightStats(url: string) {
  if (url.startsWith("http")) return url;
  const path = url.startsWith("/v2/") ? url : url.startsWith("/") ? `/v2${url}` : `/v2/${url}`;
  return `https://www.flightstats.com${path}`;
}

function rowFromUrl(value: unknown): DayRow | null {
  const raw = record(value);
  const url = text(raw?.url);
  if (!raw || !url) return null;
  let parsed: URL;
  try {
    parsed = new URL(absoluteFlightStats(url));
  } catch {
    return null;
  }
  const year = parsed.searchParams.get("year");
  const month = parsed.searchParams.get("month");
  const day = parsed.searchParams.get("date");
  const flightId = parsed.searchParams.get("flightId");
  if (!year || !month || !day || !flightId) return null;
  const origin = record(raw.departureAirport);
  const destination = record(raw.arrivalAirport);
  const originCode = text(origin?.iata) || text(origin?.fs) || "—";
  const destinationCode = text(destination?.iata) || text(destination?.fs) || "—";
  const originCity = [text(origin?.city), text(origin?.state)].filter(Boolean).join(", ");
  const destinationCity = [text(destination?.city), text(destination?.state)].filter(Boolean).join(", ");
  return {
    flightId,
    date: padDate(year, month, day),
    url: parsed.toString(),
    originCode,
    originCity,
    destinationCode,
    destinationCity,
    departure: unixIso(raw.sortTime),
  };
}

function rowsOf(tracker: Raw) {
  const days = Array.isArray(tracker.otherDays) ? tracker.otherDays : [];
  const rows: DayRow[] = [];
  for (const day of days) {
    const raw = record(day);
    const flights = Array.isArray(raw?.flights) ? raw.flights : [];
    for (const flight of flights) {
      const row = rowFromUrl(flight);
      if (row) rows.push(row);
    }
  }
  return rows;
}

function dayDiff(a: string, b: string) {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round((Date.UTC(ay, am - 1, ad) - Date.UTC(by, bm - 1, bd)) / 86_400_000);
}

function fsStatus(flight: Raw): FlightStatus {
  const status = record(flight.status);
  const note = record(flight.flightNote);
  const code = (text(status?.statusCode) || text(note?.messageCode) || "").toUpperCase();
  const label = `${text(status?.status) || ""} ${text(note?.phase) || ""}`.toLowerCase();
  if (note?.canceled === true || code === "C" || label.includes("cancel")) return "cancelled";
  if (status?.diverted === true || label.includes("divert")) return "diverted";
  if (code === "L" || flight.isLanded === true || label.includes("arriv") || label.includes("land")) return "arrived";
  if (label.includes("taxi")) return "taxiing";
  if (
    code === "A" ||
    label.includes("depart") ||
    label.includes("en route") ||
    label.includes("enroute") ||
    label.includes("climb") ||
    label.includes("air")
  ) {
    return "enroute";
  }
  if (code === "S" || flight.isScheduled === true || label.includes("schedul")) return "scheduled";
  return "unknown";
}

function axis(value: unknown, min: number, max: number) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < min || value > max) return null;
  return value;
}

function payloadLatLon(raw: Raw | null) {
  if (!raw) return null;
  const lat = axis(raw.lat, -90, 90) ?? axis(raw.latitude, -90, 90);
  const lon = axis(raw.lon, -180, 180) ?? axis(raw.longitude, -180, 180);
  if (lat == null || lon == null) return null;
  return { lat, lon };
}

function place(value: unknown): { stop: AirportStop; city: string } {
  const raw = record(value);
  const city = text(raw?.city) || "";
  const state = text(raw?.state);
  const location = [city, state].filter(Boolean).join(", ");
  const iata = text(raw?.iata);
  const point = payloadLatLon(raw) ?? airportCoordinates(iata ?? "");
  const stop: AirportStop = {
    code: iata || text(raw?.fs) || "—",
    name: text(raw?.name) || "Unknown airport",
    location,
    lat: point?.lat ?? null,
    lon: point?.lon ?? null,
    terminal: text(raw?.terminal),
    terminalName: null,
    gate: text(raw?.gate),
    timeZone: text(raw?.timeZoneRegionName),
  };
  return { stop, city: location || city };
}

function pointTimes(scheduledUtc: unknown, title: unknown, pointUtc: unknown): TimeSet {
  const scheduled = unixIso(scheduledUtc);
  const point = unixIso(pointUtc);
  const actual = text(title) === "Actual" ? point : null;
  const estimated = point;
  return { scheduled, estimated, actual };
}

function localDate(value: unknown) {
  const raw = text(value);
  if (!raw) return null;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(raw);
  return match ? match[1] : null;
}

function trackOf(flight: Raw): { track: LatLon[]; last: Raw | null } {
  const positional = record(flight.positional);
  const flex = record(positional?.flexTrack);
  const positions = Array.isArray(flex?.positions) ? flex.positions : [];
  const ordered = positions
    .map((entry) => record(entry))
    .filter((entry): entry is Raw => entry != null)
    .sort((a, b) => (unixIso(a.date) ?? 0) - (unixIso(b.date) ?? 0));
  const points: LatLon[] = [];
  let last: Raw | null = null;
  for (const entry of ordered) {
    const lat = entry.lat;
    const lon = entry.lon;
    if (typeof lat !== "number" || typeof lon !== "number") continue;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    points.push({ lat, lon });
    last = entry;
  }
  return { track: downsample(points, 280), last };
}

export function snapshotFromFlightStats(
  flight: Raw,
  pageUrl: string,
  fetchedAt: string,
  airline: string,
  number: string,
  date: string,
): FlightSnapshot {
  const header = record(flight.resultHeader);
  const schedule = record(flight.schedule);
  const info = record(flight.additionalFlightInfo);
  const equipment = record(info?.equipment);
  const carrier = record(header?.carrier) || record(record(flight.ticketHeader)?.carrier);
  const departurePlace = place(flight.departureAirport);
  const arrivalPlace = place(flight.arrivalAirport);
  const departureRunway = schedule?.estimatedActualDepartureRunway === true;
  const arrivalRunway = schedule?.estimatedActualArrivalRunway === true;
  const departurePoint = pointTimes(
    schedule?.scheduledDepartureUTC,
    schedule?.estimatedActualDepartureTitle,
    schedule?.estimatedActualDepartureUTC,
  );
  const arrivalPoint = pointTimes(
    schedule?.scheduledArrivalUTC,
    schedule?.estimatedActualArrivalTitle,
    schedule?.estimatedActualArrivalUTC,
  );
  const departure = departureRunway ? { scheduled: departurePoint.scheduled, estimated: null, actual: null } : departurePoint;
  const takeoff = departureRunway ? departurePoint : { scheduled: null, estimated: null, actual: null };
  const arrival = arrivalRunway ? { scheduled: arrivalPoint.scheduled, estimated: null, actual: null } : arrivalPoint;
  const landing = arrivalRunway ? arrivalPoint : { scheduled: null, estimated: null, actual: null };
  const status = fsStatus(flight);
  const scheduled = arrival.scheduled ?? landing.scheduled;
  const compared = arrival.actual ?? arrival.estimated ?? landing.actual ?? landing.estimated;
  const delayMinutes =
    scheduled != null && compared != null ? Math.round((compared - scheduled) / 60) : null;
  const statusText = `${text(record(flight.status)?.statusDescription) || ""} ${text(record(flight.status)?.status) || ""}`.toLowerCase();
  const delayed =
    status !== "cancelled" && (statusText.includes("delay") || (delayMinutes != null && delayMinutes >= 5));
  const early = status !== "cancelled" && delayMinutes != null && delayMinutes <= -5;
  const { track, last } = trackOf(flight);
  const moving = status === "enroute" || status === "taxiing";
  const flex = record(record(flight.positional)?.flexTrack);
  const altitudeFt = typeof last?.altitudeFt === "number" ? last.altitudeFt : null;
  const speedMph = typeof last?.speedMph === "number" ? last.speedMph : null;
  const heading = typeof flex?.heading === "number" ? flex.heading : null;
  const flightId = String(flight.flightId ?? "");
  const ident = `${text(carrier?.fs) || airline}${text(header?.flightNumber) || number}`;
  const airlineName = text(carrier?.name);
  departurePlace.stop.terminalName = resolveTerminalName(departurePlace.stop);
  arrivalPlace.stop.terminalName = resolveTerminalName(arrivalPlace.stop);

  return {
    ident,
    legId: flightStatsLegId(flightId, date, airline, number),
    callsign: text(flex?.callsign) || ident,
    friendlyName: airlineName ? `${airlineName} ${text(header?.flightNumber) || number}` : ident,
    airline: airlineName,
    aircraft: text(equipment?.name),
    status,
    statusLabel: STATUS_LABEL[status],
    delayed,
    early,
    delayMinutes,
    origin: departurePlace.stop,
    destination: arrivalPlace.stop,
    departure: {
      scheduled: departure.scheduled ?? takeoff.scheduled,
      estimated: departure.estimated ?? takeoff.estimated,
      actual: departure.actual ?? takeoff.actual,
    },
    arrival: {
      scheduled: arrival.scheduled ?? landing.scheduled,
      estimated: arrival.estimated ?? landing.estimated,
      actual: arrival.actual ?? landing.actual,
    },
    arrivalIsGate: !arrivalRunway && (arrival.scheduled != null || arrival.estimated != null || arrival.actual != null),
    landing,
    position:
      moving && last && typeof last.lat === "number" && typeof last.lon === "number"
        ? {
            lat: last.lat,
            lon: last.lon,
            altitudeFt,
            groundspeedKt: speedMph == null ? null : Math.round(speedMph * 0.868976),
            heading,
          }
        : null,
    track,
    route: [],
    flightAwareUrl: pageUrl,
    source: "flightstats",
    fetchedAt,
  };
}

export function toFlightChoice(flight: FlightSnapshot): FlightChoice {
  return {
    id: flight.legId,
    ident: flight.ident,
    originCode: flight.origin.code,
    originCity: flight.origin.location || flight.origin.name,
    destinationCode: flight.destination.code,
    destinationCity: flight.destination.location || flight.destination.name,
    departure: flight.departure.actual ?? flight.departure.estimated ?? flight.departure.scheduled,
    departureZone: flight.origin.timeZone,
    status: flight.status,
    statusLabel: flight.statusLabel,
  };
}

function choiceFromRow(
  row: DayRow,
  embedded: FlightSnapshot | null,
  ident: string,
  airline: string,
  number: string,
): FlightChoice {
  if (embedded && embedded.legId === flightStatsLegId(row.flightId, row.date, airline, number)) {
    return toFlightChoice(embedded);
  }
  const zone =
    embedded && embedded.origin.code === row.originCode
      ? embedded.origin.timeZone
      : embedded && embedded.destination.code === row.originCode
        ? embedded.destination.timeZone
        : null;
  return {
    id: flightStatsLegId(row.flightId, row.date, airline, number),
    ident,
    originCode: row.originCode,
    originCity: row.originCity,
    destinationCode: row.destinationCode,
    destinationCity: row.destinationCity,
    departure: row.departure,
    departureZone: zone,
    status: "scheduled",
    statusLabel: STATUS_LABEL.scheduled,
  };
}

export type FlightStatsRead = FlightLookupResult | { type: "follow"; url: string };

function embeddedSnapshot(
  flight: Raw | null,
  pageUrl: string,
  fetchedAt: string,
  airline: string,
  number: string,
  date: string,
) {
  if (!flight || !usableFlight(flight)) return null;
  return snapshotFromFlightStats(flight, pageUrl, fetchedAt, airline, number, date);
}

export function interpretFlightStats(
  data: unknown,
  options: {
    airline: string;
    number: string;
    requestedDate: string;
    pageUrl: string;
    legId?: string | null;
    now?: Date;
    fetchedAt?: string;
  },
): FlightStatsRead {
  const tracker = trackerOf(data);
  if (!tracker) throw new FlightNotFoundError("That flight isn't listed right now.");
  const now = options.now ?? new Date();
  const fetchedAt = options.fetchedAt ?? now.toISOString();
  const flight = record(tracker.flight);
  const embedded = embeddedSnapshot(
    flight,
    options.pageUrl,
    fetchedAt,
    options.airline,
    options.number,
    options.requestedDate,
  );
  const rows = rowsOf(tracker);
  const wanted = options.legId ? parseFlightStatsLeg(options.legId) : null;
  if (wanted) {
    if (embedded && String(flight?.flightId ?? "") === wanted.flightId) {
      return { type: "flight", flight: { ...embedded, legId: options.legId || embedded.legId } };
    }
    throw new FlightLegMissingError();
  }

  const today = rows.filter((row) => row.date === options.requestedDate);
  const ident = embedded?.ident || `${options.airline}${options.number}`;
  if (today.length > 1) {
    const choices = today
      .map((row) => choiceFromRow(row, embedded, ident, options.airline, options.number))
      .sort((a, b) => (a.departure ?? Number.MAX_SAFE_INTEGER) - (b.departure ?? Number.MAX_SAFE_INTEGER));
    return { type: "choices", ident, choices };
  }
  if (today.length === 1) {
    if (embedded && String(flight?.flightId ?? "") === today[0].flightId) return { type: "flight", flight: embedded };
    return { type: "follow", url: today[0].url };
  }

  const nearby = rows.filter((row) => Math.abs(dayDiff(row.date, options.requestedDate)) === 1);
  if (nearby.length > 1) {
    const choices = nearby
      .map((row) => choiceFromRow(row, embedded, ident, options.airline, options.number))
      .sort((a, b) => (a.departure ?? Number.MAX_SAFE_INTEGER) - (b.departure ?? Number.MAX_SAFE_INTEGER));
    return { type: "choices", ident, choices };
  }
  if (nearby.length === 1) {
    if (embedded && String(flight?.flightId ?? "") === nearby[0].flightId) return { type: "flight", flight: embedded };
    return { type: "follow", url: nearby[0].url };
  }

  const flightDate =
    localDate(record(flight?.schedule)?.scheduledDeparture) || localDate(record(flight?.departureAirport)?.date);
  const active = embedded != null && (embedded.status === "enroute" || embedded.status === "taxiing");
  if (active && embedded && flightDate && Math.abs(dayDiff(flightDate, options.requestedDate)) <= 1) {
    return { type: "flight", flight: embedded };
  }
  throw new FlightNotFoundError("That flight isn't listed right now.");
}
