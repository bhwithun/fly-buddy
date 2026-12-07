import coordinates from "./airport-coords.json";

/** IATA to [lat, lon]. Repeated codes already prefer scheduled service, then large, medium, and small airports. */
const byIata = coordinates as unknown as Record<string, readonly [number, number]>;

export function airportCoordinates(code: string): { lat: number; lon: number } | null {
  const key = code.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(key)) return null;
  const pair = byIata[key];
  if (!pair) return null;
  const lat = pair[0];
  const lon = pair[1];
  if (typeof lat !== "number" || typeof lon !== "number") return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return { lat, lon };
}
