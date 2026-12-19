import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chatGenerateLeadPrompts,
  extractContactsFromHtml,
  generateLeadPrompts,
  isSafePublicUrl,
  runLeadDiscovery,
  scrapePublicUrl,
} from "@/lib/lead-engine";

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.GEMINI_API_KEY;
});

describe("AI Lead Engine — SSRF guard & HTML contact scraper", () => {
  it("blocks private, loopback, metadata, credentialed, and non-http URLs", () => {
    expect(isSafePublicUrl("http://localhost:3000/admin")).toBeNull();
    expect(isSafePublicUrl("http://127.0.0.1/secret")).toBeNull();
    expect(isSafePublicUrl("http://169.254.169.254/latest/meta-data")).toBeNull();
    expect(isSafePublicUrl("http://192.168.1.50/router")).toBeNull();
    expect(isSafePublicUrl("http://10.0.0.1/internal")).toBeNull();
    expect(isSafePublicUrl("https://user:pass@example.gh")).toBeNull();
    expect(isSafePublicUrl("file:///etc/passwd")).toBeNull();

    expect(isSafePublicUrl("https://labadiboutique.example.gh/contact")).toBe(
      "https://labadiboutique.example.gh/contact"
    );
  });

  it("extracts normalised Ghanaian phones, WhatsApp links, and public emails while ignoring image assets", () => {
    const html = `
      <html>
        <head>
          <title>Osu Artisan Bakery | Accra</title>
          <meta name="description" content="Fresh pastries and breakfast catering in Osu, Accra." />
        </head>
        <body>
          <img src="logo@2x.png" />
          <p>Call us on 0244 556 677 or +233 50 260 6270.</p>
          <a href="https://wa.me/233209876543">Chat on WhatsApp</a>
          <a href="mailto:orders@osubakery.gh">Email Orders</a>
        </body>
      </html>
    `;

    const extracted = extractContactsFromHtml(html);
    expect(extracted.botBlocked).toBe(false);
    expect(extracted.title).toBe("Osu Artisan Bakery | Accra");
    expect(extracted.phones).toEqual(
      expect.arrayContaining(["233244556677", "233502606270", "233209876543"])
    );
    expect(extracted.emails).toEqual(["orders@osubakery.gh"]);
    expect(extracted.whatsappLinks).toContain("https://wa.me/233209876543");
  });

  it("detects and skips CAPTCHA / anti-bot gated pages without bypassing them", async () => {
    const fakeFetch: typeof fetch = vi.fn(async () =>
      new Response(
        "<html><head><title>Just a moment...</title></head><body><div class='cf-turnstile'>Verify you are human</div></body></html>",
        { status: 200, headers: { "content-type": "text/html" } }
      )
    );

    const res = await scrapePublicUrl("https://protected-site.example.gh", fakeFetch);
    expect(res.ok).toBe(false);
    expect(res.skippedReason).toMatch(/CAPTCHA|anti-bot/i);
  });
});

describe("AI Lead Engine — Prompt Generator & Discovery Runner", () => {
  it("generates track-specific Ghana lead prompts grounded in verified brand facts", async () => {
    const horeca = await generateLeadPrompts({
      track: "horeca",
      location: "East Legon, Accra",
      count: 10,
    });
    expect(horeca.prompts.length).toBeGreaterThanOrEqual(2);
    expect(horeca.prompts[0].track).toBe("horeca");
    expect(horeca.prompts[0].prompt).toContain("East Legon, Accra");
    expect(horeca.prompts[0].outreach_angle).toContain("1,500");

    const mfg = await generateLeadPrompts({
      track: "manufacturer",
      location: "Tema Industrial Area",
      count: 8,
    });
    expect(mfg.prompts[0].track).toBe("manufacturer");
    expect(mfg.prompts[0].prompt).toContain("FDA");
  });

  it("scrapes user-provided public URLs directly into verified leads and deduplicates contacts", async () => {
    const fakeFetch: typeof fetch = vi.fn(async (url) => {
      if (String(url).includes("palms")) {
        return new Response(
          `<html><head><title>Accra Palms Hotel - Contact</title></head><body>Call +233 24 411 2233 or email fb@accrapalms.gh</body></html>`,
          { status: 200, headers: { "content-type": "text/html" } }
        );
      }
      return new Response("Forbidden", { status: 403 });
    });

    const out = await runLeadDiscovery({
      prompt: "Find hotels in Accra that serve breakfast buffets",
      track: "horeca",
      location: "Accra, Ghana",
      targetUrls: [
        "https://accrapalms.gh/contact",
        "https://blocked-directory.gh/list",
      ],
      fetchImpl: fakeFetch,
    });

    expect(out.mode).toBe("url_scrape");
    expect(out.urlsScraped).toBe(1);
    expect(out.blockedUrls.length).toBe(1);
    expect(out.leads.length).toBe(1);
    expect(out.leads[0].company).toBe("Accra Palms Hotel");
    expect(out.leads[0].phone).toBe("233244112233");
    expect(out.leads[0].email).toBe("fb@accrapalms.gh");
    expect(out.leads[0].confidence).toBe("verified_scrape");
  });

  it("returns clearly labelled Ghana demo prospects when GEMINI_API_KEY is unset and no URLs are given", async () => {
    const out = await runLeadDiscovery({
      prompt: "Find food manufacturers in Tema looking for bulk 25L raw honey",
      maxResults: 4,
    });

    expect(out.mode).toBe("demo_simulated");
    expect(out.track).toBe("manufacturer");
    expect(out.location).toContain("Tema");
    expect(out.leads.length).toBe(4);
    expect(out.leads.every((l) => l.confidence === "demo_sample")).toBe(true);
    expect(out.leads.every((l) => l.phone?.startsWith("233"))).toBe(true);
  });

  it("remembers previous chat turns and saved prompts in conversational Prompt Studio", async () => {
    const turn1 = await chatGenerateLeadPrompts({
      message: "Create a prompt for boutique hotels in East Legon, Accra",
    });
    expect(turn1.inferredTrack).toBe("horeca");
    expect(turn1.prompts.length).toBeGreaterThanOrEqual(1);

    // Follow-up only changes city -> must remember HoReCa track from turn 1
    const turn2 = await chatGenerateLeadPrompts({
      message: "Now adapt that same prompt for Kumasi with 15 leads",
      history: [
        { id: "u1", role: "user", text: "Create a prompt for boutique hotels in East Legon, Accra", created_at: new Date().toISOString() },
        { id: "a1", role: "assistant", text: turn1.reply, prompts: turn1.prompts, created_at: new Date().toISOString() },
      ],
    });
    expect(turn2.inferredTrack).toBe("horeca");
    expect(turn2.inferredLocation).toContain("Kumasi");
    expect(turn2.reply).toContain("Building on your earlier");

    // Asking to recall old saved prompts returns remembered prompts
    const recall = await chatGenerateLeadPrompts({
      message: "Can you show my old saved prompts?",
      rememberedPrompts: [
        {
          title: "Tema Granola Manufacturers",
          track: "manufacturer",
          location: "Tema Industrial Area",
          prompt: "Find 10 granola manufacturers in Tema needing FDA/GSA honey.",
        },
      ],
    });
    expect(recall.reply).toMatch(/remember 1 saved prompt/i);
    expect(recall.prompts[0].title).toBe("Tema Granola Manufacturers");
  });
});
