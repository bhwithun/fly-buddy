import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { interpretFlightStats, snapshotFromFlightStats, splitFlightIdent } from "./flightstats";

const pageUrl = "https://www.flightstats.com/v2/flight-tracker/DL/2884?year=2026&month=12&date=01&flightId=1422722299";
const fetchedAt = "2026-12-01T14:00:00.000Z";

const dl2884 = JSON.parse(
  readFileSync(new URL("./fixtures/fs-dl2884.json", import.meta.url), "utf8"),
) as Record<string, unknown>;

test("splits an ICAO ident into the FlightStats airline and number", () => {
  assert.deepEqual(splitFlightIdent("DAL2884"), { airline: "DL", number: "2884" });
  assert.deepEqual(splitFlightIdent("DL2884"), { airline: "DL", number: "2884" });
  assert.deepEqual(splitFlightIdent("SWA4546"), { airline: "WN", number: "4546" });
  assert.equal(splitFlightIdent("ZZZ100"), null);
});

test("maps the FlightStats DL2884 page onto a snapshot", () => {
  const flight = snapshotFromFlightStats(dl2884, pageUrl, fetchedAt, "DL", "2884", "2026-12-01");
  assert.equal(flight.ident, "DL2884");
  assert.equal(flight.airline, "Delta Air Lines");
  assert.equal(flight.origin.code, "TPA");
  assert.equal(flight.origin.location, "Tampa, FL");
  assert.equal(flight.origin.gate, "E69");
  assert.equal(flight.origin.terminal, null);
  assert.equal(flight.destination.code, "DTW");
  assert.equal(flight.destination.location, "Detroit, MI");
  assert.equal(flight.destination.gate, "A34");
  assert.equal(flight.destination.terminal, "M");
  assert.equal(flight.status, "arrived");
  assert.equal(flight.aircraft, "Airbus A321 (sharklets)");
  assert.equal(flight.departure.scheduled, Date.parse("2026-12-01T11:00:00.000Z") / 1000);
  assert.equal(flight.departure.actual, Date.parse("2026-12-01T10:52:00.000Z") / 1000);
  assert.equal(flight.arrival.scheduled, Date.parse("2026-12-01T13:45:00.000Z") / 1000);
  assert.equal(flight.arrival.actual, Date.parse("2026-12-01T13:10:00.000Z") / 1000);
  assert.equal(flight.arrivalIsGate, true);
  assert.equal(flight.early, true);
  assert.equal(flight.delayMinutes, -35);
  assert.equal(flight.source, "flightstats");
  assert.equal(flight.flightAwareUrl, pageUrl);
  assert.equal(flight.position, null);
  assert.equal(flight.legId, "fs:1422722299:2026-12-01:DL:2884");
});

test("a single FlightStats operation returns a snapshot directly", () => {
  const result = interpretFlightStats(
    {
      flight: dl2884,
      otherDays: [
        {
          flights: [
            {
              url: "/flight-tracker/DL/2884?year=2026&month=12&date=01&flightId=1422722299",
              sortTime: "2026-12-01T11:00:00.000Z",
              departureAirport: { city: "Tampa", state: "FL", iata: "TPA", fs: "TPA" },
              arrivalAirport: { city: "Detroit", state: "MI", iata: "DTW", fs: "DTW" },
            },
          ],
        },
      ],
    },
    {
      airline: "DL",
      number: "2884",
      requestedDate: "2026-12-01",
      pageUrl,
      fetchedAt,
    },
  );
  assert.equal(result.type, "flight");
  if (result.type !== "flight") return;
  assert.equal(result.flight.origin.code, "TPA");
  assert.equal(result.flight.destination.code, "DTW");
});

test("two FlightStats legs on the same day are choices", () => {
  const result = interpretFlightStats(
    {
      flight: {
        ...dl2884,
        flightId: 1422722228,
        resultHeader: { carrier: { name: "Delta Air Lines", fs: "DL" }, flightNumber: "2852", status: "Departed" },
        status: { statusCode: "A", status: "Departed", statusDescription: "On time", diverted: false },
        isLanded: false,
        flightNote: { canceled: false, landed: false, phase: "Climbing" },
        schedule: {
          scheduledDepartureUTC: "2026-12-01T12:00:00.000Z",
          estimatedActualDepartureTitle: "Actual",
          estimatedActualDepartureUTC: "2026-12-01T12:00:00.000Z",
          estimatedActualDepartureRunway: false,
          scheduledArrivalUTC: "2026-12-01T14:50:00.000Z",
          estimatedActualArrivalTitle: "Estimated",
          estimatedActualArrivalUTC: "2026-12-01T14:49:00.000Z",
          estimatedActualArrivalRunway: false,
        },
        departureAirport: {
          fs: "DTW",
          iata: "DTW",
          name: "Detroit Metropolitan Wayne County Airport",
          city: "Detroit",
          state: "MI",
          timeZoneRegionName: "America/New_York",
          gate: "A18",
          terminal: "M",
        },
        arrivalAirport: {
          fs: "TPA",
          iata: "TPA",
          name: "Tampa International Airport",
          city: "Tampa",
          state: "FL",
          timeZoneRegionName: "America/New_York",
          gate: "E66",
          terminal: null,
        },
      },
      otherDays: [
        {
          flights: [
            {
              url: "/flight-tracker/DL/2852?year=2026&month=12&date=01&flightId=1422722228",
              sortTime: "2026-12-01T12:00:00.000Z",
              departureAirport: { city: "Detroit", state: "MI", iata: "DTW", fs: "DTW" },
              arrivalAirport: { city: "Tampa", state: "FL", iata: "TPA", fs: "TPA" },
            },
            {
              url: "/flight-tracker/DL/2852?year=2026&month=12&date=01&flightId=1422722248",
              sortTime: "2026-12-01T15:55:00.000Z",
              departureAirport: { city: "Tampa", state: "FL", iata: "TPA", fs: "TPA" },
              arrivalAirport: { city: "Detroit", state: "MI", iata: "DTW", fs: "DTW" },
            },
          ],
        },
      ],
    },
    {
      airline: "DL",
      number: "2852",
      requestedDate: "2026-12-01",
      pageUrl: "https://www.flightstats.com/v2/flight-tracker/DL/2852?year=2026&month=12&date=01",
      fetchedAt,
    },
  );
  assert.equal(result.type, "choices");
  if (result.type !== "choices") return;
  assert.equal(result.choices.length, 2);
  assert.equal(result.choices[0]?.originCode, "DTW");
  assert.equal(result.choices[0]?.destinationCode, "TPA");
  assert.equal(result.choices[0]?.status, "enroute");
  assert.equal(result.choices[1]?.originCode, "TPA");
  assert.equal(result.choices[1]?.destinationCode, "DTW");
  assert.equal(result.choices[1]?.status, "scheduled");
  assert.equal(result.choices[1]?.id, "fs:1422722248:2026-12-01:DL:2852");
});

test("an empty requested day follows the flight on the previous date", () => {
  const result = interpretFlightStats(
    {
      flight: {},
      otherDays: [
        {
          flights: [
            {
              url: "/flight-tracker/WN/2932?year=2026&month=12&date=06&flightId=1423648518",
              sortTime: "2026-12-06T18:00:00.000Z",
              departureAirport: { city: "Chicago", state: "IL", iata: "MDW", fs: "MDW" },
              arrivalAirport: { city: "Detroit", state: "MI", iata: "DTW", fs: "DTW" },
            },
          ],
        },
      ],
    },
    {
      airline: "WN",
      number: "2932",
      requestedDate: "2026-12-07",
      pageUrl: "https://www.flightstats.com/v2/flight-tracker/WN/2932?year=2026&month=12&date=07",
      fetchedAt: "2026-12-07T14:00:00.000Z",
    },
  );
  assert.equal(result.type, "follow");
  if (result.type !== "follow") return;
  assert.equal(
    result.url,
    "https://www.flightstats.com/v2/flight-tracker/WN/2932?year=2026&month=12&date=06&flightId=1423648518",
  );
});
