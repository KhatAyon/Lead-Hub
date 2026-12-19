import { NextResponse } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http";
import { clientIp, rateLimit } from "@/lib/ratelimit";
import { signProposalByToken } from "@/modules/conversion/service";

const SignSchema = z.object({
  signer_name: z.string().min(2).max(140),
  signer_email: z.string().email().max(200).optional(),
});

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  if (!rateLimit(`sign:${clientIp(req)}`, 10)) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }
  const body = await readJsonBody(req, 4096);
  if (!body.ok) return NextResponse.json({ error: body.error }, { status: body.status });
  const parsed = SignSchema.safeParse(body.data);
  if (!parsed.success) return NextResponse.json({ error: "Invalid signer details" }, { status: 400 });

  const { token } = await params;
  const res = await signProposalByToken({
    token,
    signerName: parsed.data.signer_name,
    signerEmail: parsed.data.signer_email || null,
    signerIp: clientIp(req),
  });
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: 400 });
  return NextResponse.json(res);
}
