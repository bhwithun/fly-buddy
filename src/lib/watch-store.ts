import { parseStoredWatch, type StoredWatch, type WatchStore } from "./watch";

// Tests use createMemoryWatchStore. Blob is touched only when a token is configured.
export function watchStorageConfigured() {
  return typeof process.env.BLOB_READ_WRITE_TOKEN === "string" && process.env.BLOB_READ_WRITE_TOKEN.length > 0;
}

export function createMemoryWatchStore(): WatchStore {
  const documents = new Map<string, StoredWatch>();
  return {
    async read(token) {
      return documents.get(token) ?? null;
    },
    async write(token, document) {
      documents.set(token, structuredClone(document));
    },
  };
}

function watchPathname(token: string) {
  return `watches/${token}.json`;
}

export async function readWatch(token: string): Promise<StoredWatch | null> {
  if (!watchStorageConfigured()) return null;
  const { get, BlobNotFoundError } = await import("@vercel/blob");
  try {
    const result = await get(watchPathname(token), { access: "private", useCache: false });
    if (!result || result.statusCode !== 200) return null;
    const text = await new Response(result.stream).text();
    return parseStoredWatch(JSON.parse(text) as unknown);
  } catch (error) {
    if (error instanceof BlobNotFoundError) return null;
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export async function writeWatch(token: string, document: StoredWatch): Promise<void> {
  if (!watchStorageConfigured()) return;
  const { put } = await import("@vercel/blob");
  await put(watchPathname(token), JSON.stringify(document), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
    cacheControlMaxAge: 60,
  });
}

export const blobWatchStore: WatchStore = {
  read: readWatch,
  write: writeWatch,
};
