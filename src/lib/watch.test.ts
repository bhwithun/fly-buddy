import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryWatchStore } from "./watch-store";
import {
  applyWatchGet,
  applyWatchPost,
  clearedWatch,
  clearedWatchIfMissing,
  isPhoneToken,
  parseStoredWatch,
  parseWatchBody,
  type StoredWatch,
  type WatchStore,
} from "./watch";

const TOKEN = `${"A".repeat(20)}${"b".repeat(20)}0_-${"Z".repeat(20)}`;

function validBody() {
  return {
    ident: "wn 4546",
    legId: " fs:1422722299:2026-12-01:DL:2884 ",
    mode: "pickup" as const,
    address: "  123 Woodward Ave  ",
    bufferMinutes: 20,
    earlyMinutes: 120,
    cleared: false,
  };
}

function countingStore() {
  const store = createMemoryWatchStore();
  let writes = 0;
  const wrapped: WatchStore = {
    read: (token) => store.read(token),
    write: async (token, document) => {
      writes += 1;
      await store.write(token, document);
    },
  };
  return {
    store: wrapped,
    writes: () => writes,
    saved: (token: string) => store.read(token),
  };
}

test("accepts pairing tokens of 43 to 80 url-safe characters", () => {
  assert.equal(isPhoneToken("a".repeat(43)), true);
  assert.equal(isPhoneToken("a".repeat(80)), true);
  assert.equal(isPhoneToken(TOKEN), true);
  assert.equal(isPhoneToken(`Z9_-${"a".repeat(39)}`), true);
});

test("rejects short, long, or punctuated pairing tokens", () => {
  assert.equal(isPhoneToken("a".repeat(42)), false);
  assert.equal(isPhoneToken("a".repeat(81)), false);
  assert.equal(isPhoneToken(""), false);
  assert.equal(isPhoneToken(`${"a".repeat(42)}.`), false);
  assert.equal(isPhoneToken(`${"a".repeat(42)} `), false);
  assert.equal(isPhoneToken(`${"a".repeat(42)}/`), false);
});

test("cleans a resolved watch and keeps an empty leg", () => {
  assert.deepEqual(parseWatchBody(validBody()), {
    ident: "WN4546",
    legId: "fs:1422722299:2026-12-01:DL:2884",
    mode: "pickup",
    address: "123 Woodward Ave",
    bufferMinutes: 20,
    earlyMinutes: 120,
    cleared: false,
  });
  assert.deepEqual(
    parseWatchBody({
      ident: "dl2884",
      legId: "fa:abc-123",
      mode: "dropoff",
      address: "",
      bufferMinutes: 10,
      earlyMinutes: 60,
      cleared: false,
    }),
    {
      ident: "DL2884",
      legId: "fa:abc-123",
      mode: "dropoff",
      address: "",
      bufferMinutes: 10,
      earlyMinutes: 60,
      cleared: false,
    },
  );
});

test("allows an empty ident only when the watch is cleared", () => {
  assert.equal(
    parseWatchBody({
      ident: "",
      legId: "",
      mode: "pickup",
      address: "",
      bufferMinutes: 30,
      earlyMinutes: 90,
      cleared: false,
    }),
    null,
  );
  assert.deepEqual(
    parseWatchBody({
      ident: "",
      legId: "",
      mode: "dropoff",
      address: "Home",
      bufferMinutes: 45,
      earlyMinutes: 180,
      cleared: true,
    }),
    {
      ident: "",
      legId: "",
      mode: "dropoff",
      address: "Home",
      bufferMinutes: 45,
      earlyMinutes: 180,
      cleared: true,
    },
  );
});

test("rejects watch fields outside the saved trip", () => {
  const body = validBody();
  assert.equal(parseWatchBody({ ...body, mode: "arrive" }), null);
  assert.equal(parseWatchBody({ ...body, bufferMinutes: 15 }), null);
  assert.equal(parseWatchBody({ ...body, bufferMinutes: "20" }), null);
  assert.equal(parseWatchBody({ ...body, earlyMinutes: 100 }), null);
  assert.equal(parseWatchBody({ ...body, earlyMinutes: 120.5 }), null);
  assert.equal(parseWatchBody({ ...body, address: "a".repeat(201) }), null);
  assert.equal(parseWatchBody({ ...body, legId: "not-a-leg" }), null);
  assert.equal(parseWatchBody({ ...body, cleared: "false" }), null);
  assert.equal(parseWatchBody({ ...body, ident: "!" }), null);
  assert.equal(parseWatchBody({ ...body, bufferMinutes: undefined }), null);
  assert.equal(parseWatchBody([body]), null);
  assert.equal(parseWatchBody(null), null);
  assert.deepEqual(parseWatchBody({ ...body, address: "a".repeat(200) })?.address, "a".repeat(200));
});

test("a missing cookie does not write", async () => {
  const { store, writes, saved } = countingStore();
  const result = await applyWatchPost({
    cookie: undefined,
    sameOrigin: true,
    configured: true,
    body: validBody(),
    bodyParsed: true,
    store,
  });
  assert.equal(result.status, 204);
  assert.equal(writes(), 0);
  assert.equal(await saved(TOKEN), null);
});

test("an invalid cookie or unconfigured storage does not write", async () => {
  const missingStore = countingStore();
  const invalid = await applyWatchPost({
    cookie: "a".repeat(42),
    sameOrigin: true,
    configured: true,
    body: validBody(),
    bodyParsed: true,
    store: missingStore.store,
  });
  assert.equal(invalid.status, 204);
  assert.equal(missingStore.writes(), 0);

  const offline = countingStore();
  const unconfigured = await applyWatchPost({
    cookie: TOKEN,
    sameOrigin: true,
    configured: false,
    body: validBody(),
    bodyParsed: true,
    store: offline.store,
  });
  assert.equal(unconfigured.status, 204);
  assert.equal(offline.writes(), 0);
});

test("a valid post replaces the stored watch", async () => {
  const { store, saved } = countingStore();
  const created = await applyWatchPost({
    cookie: TOKEN,
    sameOrigin: true,
    configured: true,
    body: validBody(),
    bodyParsed: true,
    store,
    now: () => "2026-12-06T15:00:00.000Z",
  });
  assert.equal(created.status, 204);
  assert.deepEqual(await saved(TOKEN), {
    ident: "WN4546",
    legId: "fs:1422722299:2026-12-01:DL:2884",
    mode: "pickup",
    address: "123 Woodward Ave",
    bufferMinutes: 20,
    earlyMinutes: 120,
    cleared: false,
    updatedAt: "2026-12-06T15:00:00.000Z",
  });

  const cleared = await applyWatchPost({
    cookie: TOKEN,
    sameOrigin: true,
    configured: true,
    body: {
      ident: "",
      legId: "",
      mode: "pickup",
      address: "123 Woodward Ave",
      bufferMinutes: 20,
      earlyMinutes: 120,
      cleared: true,
    },
    bodyParsed: true,
    store,
    now: () => "2026-12-06T16:00:00.000Z",
  });
  assert.equal(cleared.status, 204);
  const document = await saved(TOKEN);
  assert.equal(document?.cleared, true);
  assert.equal(document?.ident, "");
  assert.equal(document?.updatedAt, "2026-12-06T16:00:00.000Z");
});

test("a cross-origin post and an invalid body do not write", async () => {
  const { store, writes } = countingStore();
  const foreign = await applyWatchPost({
    cookie: TOKEN,
    sameOrigin: false,
    configured: true,
    body: validBody(),
    bodyParsed: true,
    store,
  });
  assert.equal(foreign.status, 403);
  const invalid = await applyWatchPost({
    cookie: TOKEN,
    sameOrigin: true,
    configured: true,
    body: { ...validBody(), bufferMinutes: 15 },
    bodyParsed: true,
    store,
  });
  assert.equal(invalid.status, 400);
  assert.equal(writes(), 0);
});

test("a cleared pairing watch parses and a second ensure does not overwrite", () => {
  const updatedAt = "2026-12-06T15:00:00.000Z";
  const document = clearedWatch(updatedAt);
  assert.deepEqual(parseStoredWatch(document), document);
  assert.deepEqual(clearedWatchIfMissing(null, updatedAt), document);
  assert.equal(clearedWatchIfMissing(document, "2026-12-06T16:00:00.000Z"), null);
  assert.equal(
    clearedWatchIfMissing(
      { ...document, ident: "WN4546", cleared: false, updatedAt: "2026-12-06T15:30:00.000Z" },
      "2026-12-06T16:00:00.000Z",
    ),
    null,
  );
});

test("watch reads use only a bearer token", async () => {
  const memory = createMemoryWatchStore();
  const document: StoredWatch = {
    ident: "WN4546",
    legId: "",
    mode: "pickup",
    address: "",
    bufferMinutes: 20,
    earlyMinutes: 120,
    cleared: false,
    updatedAt: "2026-12-06T15:00:00.000Z",
  };
  await memory.write(TOKEN, document);
  let reads = 0;
  const store: WatchStore = {
    async read(token) {
      reads += 1;
      return memory.read(token);
    },
    write: memory.write,
  };

  const missing = await applyWatchGet({ authorization: null, configured: true, store });
  assert.equal(missing.status, 401);
  const rawToken = await applyWatchGet({ authorization: TOKEN, configured: true, store });
  assert.equal(rawToken.status, 401);
  const offline = await applyWatchGet({ authorization: `Bearer ${TOKEN}`, configured: false, store });
  assert.equal(offline.status, 503);
  assert.deepEqual(offline.body, { error: "Watch storage is not configured" });
  assert.equal(reads, 0);

  const found = await applyWatchGet({ authorization: `Bearer ${TOKEN}`, configured: true, store });
  assert.equal(found.status, 200);
  if (found.status === 200) assert.deepEqual(found.body.watch, document);

  const other = "c".repeat(43);
  const empty = await applyWatchGet({ authorization: `Bearer ${other}`, configured: true, store });
  assert.equal(empty.status, 200);
  if (empty.status === 200) assert.deepEqual(empty.body.watch, null);
});
