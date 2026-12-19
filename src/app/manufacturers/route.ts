import { createLandingResponse } from "@/lib/landing-pages";

export const dynamic = "force-static";

export function GET() {
  return createLandingResponse("manufacturers");
}
