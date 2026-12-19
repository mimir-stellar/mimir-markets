import { NextResponse } from "next/server";
import { buildResearchManifestResponse } from "@/lib/research/manifest";

export const runtime = "nodejs";

export async function GET(request?: Request): Promise<NextResponse> {
  return buildResearchManifestResponse(request);
}

export async function HEAD(request?: Request): Promise<NextResponse> {
  const response = buildResearchManifestResponse(request);
  return new NextResponse(null, {
    status: response.status,
    headers: response.headers,
  });
}
