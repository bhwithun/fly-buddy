import assert from "node:assert/strict";
import test from "node:test";
import { faLegSource, flightAwareIsSkipped, flightAwareSkipUntil } from "./flightaware";

test("a FlightAware 402 skips ident lookups for 10 minutes", () => {
  const refusedAt = Date.parse("2026-12-07T15:00:00.000Z");
  const skipUntil = flightAwareSkipUntil(refusedAt, 402);
  const window = 10 * 60 * 1000;
  assert.equal(skipUntil, refusedAt + window);
  assert.equal(flightAwareIsSkipped(skipUntil, refusedAt + window - 1), true);
  assert.equal(flightAwareIsSkipped(skipUntil, refusedAt + window), false);
  assert.equal(flightAwareSkipUntil(refusedAt, 500), null);
});

test("an fa leg uses FlightStats when FlightAware is skipped or refused", () => {
  assert.equal(faLegSource({ skipped: true, error: null }), "flightstats");
  assert.equal(faLegSource({ skipped: false, error: "upstream" }), "flightstats");
  assert.equal(faLegSource({ skipped: false, error: "not-found" }), "error");
  assert.equal(faLegSource({ skipped: false, error: null }), "flightaware");
});
