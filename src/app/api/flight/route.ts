import { NextResponse } from "next/server";
import { cleanIdent, cleanLeg, lookupFlight } from "@/lib/flightaware";
import { FlightLegMissingError, FlightNotFoundError } from "@/lib/parse-flight";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const ident = cleanIdent(searchParams.get("ident") ?? "");
  if (ident.length < 2) {
    return NextResponse.json(
      { error: "Enter a flight number, like WN4546." },
      { status: 400 },
    );
  }

  try {
    const result = await lookupFlight(ident, searchParams.get("fresh") === "1", cleanLeg(searchParams.get("leg")));
    if (result.type === "choices") {
      return NextResponse.json(
        { ident: result.ident, choices: result.choices },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(
      { flight: result.flight },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof FlightNotFoundError || error instanceof FlightLegMissingError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    const message = error instanceof Error ? error.message : "Couldn't look up that flight.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
