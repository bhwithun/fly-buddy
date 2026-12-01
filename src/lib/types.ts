export type TimeSet = {
  scheduled: number | null;
  estimated: number | null;
  actual: number | null;
};

export type AirportStop = {
  code: string;
  name: string;
  location: string;
  lat: number | null;
  lon: number | null;
  terminal: string | null;
  /** Common building name, such as Evans Terminal, when it differs from the code. */
  terminalName: string | null;
  gate: string | null;
  timeZone: string | null;
};

export type LatLon = {
  lat: number;
  lon: number;
};

export type FlightStatus =
  | "scheduled"
  | "taxiing"
  | "enroute"
  | "arrived"
  | "cancelled"
  | "diverted"
  | "unknown";

export type FlightSource = "flightaware" | "flightstats";

export type FlightSnapshot = {
  ident: string;
  /** Stable id for this departure, passed back on refresh. */
  legId: string;
  callsign: string;
  friendlyName: string;
  airline: string | null;
  aircraft: string | null;
  status: FlightStatus;
  statusLabel: string;
  delayed: boolean;
  early: boolean;
  delayMinutes: number | null;
  origin: AirportStop;
  destination: AirportStop;
  departure: TimeSet;
  /** Gate arrival when the source has it, otherwise wheels-on time. */
  arrival: TimeSet;
  arrivalIsGate: boolean;
  landing: TimeSet;
  position: {
    lat: number;
    lon: number;
    altitudeFt: number | null;
    groundspeedKt: number | null;
    heading: number | null;
  } | null;
  track: LatLon[];
  route: LatLon[];
  /** Page the snapshot was read from. FlightAware or FlightStats. */
  flightAwareUrl: string;
  source: FlightSource;
  fetchedAt: string;
};

export type FlightChoice = {
  id: string;
  ident: string;
  originCode: string;
  originCity: string;
  destinationCode: string;
  destinationCity: string;
  departure: number | null;
  departureZone: string | null;
  status: FlightStatus;
  statusLabel: string;
};

export type FlightLookupResult =
  | { type: "flight"; flight: FlightSnapshot }
  | { type: "choices"; ident: string; choices: FlightChoice[] };

export type DriveEstimate = {
  label: string;
  durationSeconds: number;
  distanceMeters: number;
};
