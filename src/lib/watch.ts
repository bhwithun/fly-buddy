import { cleanIdent, cleanLeg } from "./flightaware";
import { EARLY_BUFFERS, MEET_BUFFERS, type EarlyBuffer, type MeetBuffer } from "./leave";

export const PHONE_COOKIE = "fly-buddy-phone";
export const PHONE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43,80}$/;

export type WatchMode = "pickup" | "dropoff";

export type WatchBody = {
  ident: string;
  legId: string;
  mode: WatchMode;
  address: string;
  bufferMinutes: MeetBuffer;
  earlyMinutes: EarlyBuffer;
  cleared: boolean;
};

export type StoredWatch = WatchBody & {
  updatedAt: string;
};

export type WatchStore = {
  read(token: string): Promise<StoredWatch | null>;
  write(token: string, document: StoredWatch): Promise<void>;
};

export function isPhoneToken(value: string) {
  return TOKEN_PATTERN.test(value);
}

export function requestIsSameOrigin(origin: string | null, requestOrigin: string) {
  if (origin == null || origin.length === 0) return true;
  return origin === requestOrigin;
}

function oneOf<T extends number>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "number" && Number.isInteger(value) && allowed.includes(value as T);
}

export function parseWatchBody(input: unknown): WatchBody | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  if (typeof raw.cleared !== "boolean") return null;
  if (typeof raw.ident !== "string") return null;
  if (typeof raw.legId !== "string") return null;
  if (raw.mode !== "pickup" && raw.mode !== "dropoff") return null;
  if (typeof raw.address !== "string") return null;
  if (!oneOf(raw.bufferMinutes, MEET_BUFFERS)) return null;
  if (!oneOf(raw.earlyMinutes, EARLY_BUFFERS)) return null;

  const address = raw.address.trim();
  if (address.length > 200) return null;

  const ident = cleanIdent(raw.ident);
  if (!raw.cleared && ident.length < 2) return null;

  const leg = raw.legId.trim();
  let legId = "";
  if (leg.length > 0) {
    const cleaned = cleanLeg(leg);
    if (!cleaned) return null;
    legId = cleaned;
  }

  return {
    ident,
    legId,
    mode: raw.mode,
    address,
    bufferMinutes: raw.bufferMinutes,
    earlyMinutes: raw.earlyMinutes,
    cleared: raw.cleared,
  };
}

export function clearedWatch(updatedAt: string): StoredWatch {
  return {
    ident: "",
    legId: "",
    mode: "pickup",
    address: "",
    bufferMinutes: 20,
    earlyMinutes: 120,
    cleared: true,
    updatedAt,
  };
}

export function clearedWatchIfMissing(current: StoredWatch | null, updatedAt: string): StoredWatch | null {
  if (current != null) return null;
  return clearedWatch(updatedAt);
}

export async function ensureClearedWatch(input: {
  token: string;
  configured: boolean;
  store: WatchStore;
  now?: () => string;
}): Promise<void> {
  if (!input.configured || !isPhoneToken(input.token)) return;
  const updatedAt = input.now ? input.now() : new Date().toISOString();
  const next = clearedWatchIfMissing(await input.store.read(input.token), updatedAt);
  if (!next) return;
  await input.store.write(input.token, next);
}

export function parseStoredWatch(input: unknown): StoredWatch | null {
  const body = parseWatchBody(input);
  if (!body || !input || typeof input !== "object" || Array.isArray(input)) return null;
  const updatedAt = (input as { updatedAt?: unknown }).updatedAt;
  if (typeof updatedAt !== "string" || Number.isNaN(Date.parse(updatedAt))) return null;
  return { ...body, updatedAt };
}

function bearerToken(authorization: string | null) {
  if (!authorization) return null;
  const match = /^Bearer ([A-Za-z0-9_-]{43,80})$/i.exec(authorization);
  if (!match || !isPhoneToken(match[1])) return null;
  return match[1];
}

export async function applyWatchPost(input: {
  cookie: string | undefined;
  sameOrigin: boolean;
  configured: boolean;
  body: unknown;
  bodyParsed: boolean;
  store: WatchStore;
  now?: () => string;
}): Promise<{ status: 204 } | { status: 400 | 403; error: string }> {
  const token = input.cookie && isPhoneToken(input.cookie) ? input.cookie : null;
  if (!token || !input.configured) return { status: 204 };
  if (!input.sameOrigin) return { status: 403, error: "Watch updates stay on this site." };
  if (!input.bodyParsed) return { status: 400, error: "That watch isn't valid." };
  const parsed = parseWatchBody(input.body);
  if (!parsed) return { status: 400, error: "That watch isn't valid." };
  const updatedAt = input.now ? input.now() : new Date().toISOString();
  await input.store.write(token, { ...parsed, updatedAt });
  return { status: 204 };
}

export async function applyWatchGet(input: {
  authorization: string | null;
  configured: boolean;
  store: WatchStore;
}): Promise<
  | { status: 200; body: { watch: StoredWatch | null } }
  | { status: 401; body: { error: string } }
  | { status: 503; body: { error: "Watch storage is not configured" } }
> {
  const token = bearerToken(input.authorization);
  if (!token) return { status: 401, body: { error: "Unauthorized" } };
  if (!input.configured) return { status: 503, body: { error: "Watch storage is not configured" } };
  const watch = await input.store.read(token);
  return { status: 200, body: { watch } };
}
