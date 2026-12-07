import assert from "node:assert/strict";
import test from "node:test";
import { cookiePair, parseDetailTab, readCookieValue } from "./prefs";

test("round-trips an address that contains commas and spaces", () => {
  const pair = cookiePair("fly-buddy-address", "123 Woodward Ave, Detroit, MI", false);
  assert.equal(readCookieValue(pair.split(";")[0], "fly-buddy-address"), "123 Woodward Ave, Detroit, MI");
  assert.match(pair, /Path=\/; Max-Age=\d+; SameSite=Lax$/);
});

test("adds Secure only for https", () => {
  assert.match(cookiePair("fly-buddy-flight", "WN4546", true), /; Secure$/);
  assert.equal(cookiePair("fly-buddy-flight", "WN4546", false).includes("Secure"), false);
});

test("clears a cookie with Max-Age=0", () => {
  assert.equal(cookiePair("fly-buddy-flight", "", true), "fly-buddy-flight=; Path=/; Max-Age=0; SameSite=Lax; Secure");
});

test("accepts only a detail tab id", () => {
  assert.equal(parseDetailTab("flight"), "flight");
  assert.equal(parseDetailTab("departure"), "departure");
  assert.equal(parseDetailTab("arrival"), "arrival");
  assert.equal(parseDetailTab("leave"), "leave");
  assert.equal(parseDetailTab("route"), "route");
  assert.equal(parseDetailTab("Leave by"), "flight");
  assert.equal(parseDetailTab("departed"), "flight");
  assert.equal(parseDetailTab(""), "flight");
  assert.equal(parseDetailTab(null), "flight");
  assert.equal(parseDetailTab(undefined), "flight");
});
