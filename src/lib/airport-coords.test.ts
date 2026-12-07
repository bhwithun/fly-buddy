import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { airportCoordinates } from "./airport-coords";
import { snapshotFromFlightStats } from "./flightstats";
import { parseTrackpoll } from "./parse-flight";

const pageUrl = "https://www.flightstats.com/v2/flight-tracker/DL/2884?year=2026&month=12&date=01&flightId=1422722299";
const fetchedAt = "2026-12-01T14:00:00.000Z";

const dl2884 = JSON.parse(
  readFileSync(new URL("./fixtures/fs-dl2884.json", import.meta.url), "utf8"),
) as Record<string, unknown>;

function near(actual: number, expected: number, span: number) {
  assert.ok(
    Math.abs(actual - expected) < span,
    `expected ${actual} within ${span} of ${expected}`,
  );
}

test("looks up DTW and MDW and rejects codes that are not IATA", () => {
  const dtw = airportCoordinates("DTW");
  const mdw = airportCoordinates("MDW");
  assert.ok(dtw);
  assert.ok(mdw);
  near(dtw.lat, 42.21, 0.05);
  near(dtw.lon, -83.35, 0.05);
  near(mdw.lat, 41.79, 0.05);
  near(mdw.lon, -87.75, 0.05);
  assert.deepEqual(airportCoordinates("dtw"), dtw);
  assert.equal(airportCoordinates(""), null);
  assert.equal(airportCoordinates("   "), null);
  assert.equal(airportCoordinates("NOPE"), null);
  assert.equal(airportCoordinates("KDTW"), null);
});

test("snapshotFromFlightStats fills missing airport coordinates from the table", () => {
  const flight = snapshotFromFlightStats(dl2884, pageUrl, fetchedAt, "DL", "2884", "2026-12-01");
  assert.deepEqual(
    { lat: flight.origin.lat, lon: flight.origin.lon },
    airportCoordinates("TPA"),
  );
  assert.deepEqual(
    { lat: flight.destination.lat, lon: flight.destination.lon },
    airportCoordinates("DTW"),
  );
});

test("a FlightStats payload lat/lon wins over the table", () => {
  const payload = structuredClone(dl2884);
  const departure = payload.departureAirport as Record<string, unknown>;
  const arrival = payload.arrivalAirport as Record<string, unknown>;
  departure.lat = 10.5;
  departure.lon = 20.25;
  arrival.latitude = 33.3;
  arrival.longitude = -44.4;
  const flight = snapshotFromFlightStats(payload, pageUrl, fetchedAt, "DL", "2884", "2026-12-01");
  assert.equal(flight.origin.lat, 10.5);
  assert.equal(flight.origin.lon, 20.25);
  assert.equal(flight.destination.lat, 33.3);
  assert.equal(flight.destination.lon, -44.4);

  departure.lat = 999;
  departure.lon = 20.25;
  const fallback = snapshotFromFlightStats(payload, pageUrl, fetchedAt, "DL", "2884", "2026-12-01");
  assert.deepEqual(
    { lat: fallback.origin.lat, lon: fallback.origin.lon },
    airportCoordinates("TPA"),
  );
});

test("parseTrackpoll fills a missing coord from the table and keeps a posted coord", () => {
  const flight = parseTrackpoll(
    {
      flights: {
        "SWA4546-1": {
          ident: "SWA4546",
          iataIdent: "WN4546",
          friendlyIdent: "Southwest 4546",
          flightStatus: "",
          origin: {
            iata: "MDW",
            friendlyName: "Chicago Midway Intl",
            friendlyLocation: "Chicago, IL",
            TZ: ":America/Chicago",
          },
          destination: {
            iata: "DTW",
            friendlyName: "Detroit Metro Wayne Co",
            friendlyLocation: "Detroit, MI",
            coord: [-83.3534, 42.2124],
            TZ: ":America/New_York",
          },
          gateDepartureTimes: { scheduled: 1790990700, estimated: 1790990700, actual: null },
          gateArrivalTimes: { scheduled: 1790996400, estimated: 1790996400, actual: null },
        },
      },
    },
    "2026-10-01T22:00:00.000Z",
  );
  const mdw = airportCoordinates("MDW");
  assert.ok(mdw);
  assert.equal(flight.origin.lat, mdw.lat);
  assert.equal(flight.origin.lon, mdw.lon);
  assert.equal(flight.destination.lat, 42.2124);
  assert.equal(flight.destination.lon, -83.3534);
});
