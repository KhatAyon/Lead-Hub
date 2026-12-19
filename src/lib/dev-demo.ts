import type { SupabaseClient } from "@supabase/supabase-js";

export const DEV_SESSION_COOKIE = "hp_dev_session";

/**
 * Local-only demo mode: activates strictly in `NODE_ENV === "development"` (never production, never Vitest)
 * when Supabase env vars are not yet configured in `.env.local`.
 */
export function isDevDemoMode(): boolean {
  if (process.env.NODE_ENV !== "development") return false;
  if (process.env.VITEST) return false;
  const hasUrl = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL?.trim());
  const hasAnon = Boolean(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim());
  const hasService = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY?.trim());
  return !(hasUrl && hasAnon && hasService);
}

export function getDevLoginCredentials(): { email: string; password: string } {
  const email =
    process.env.DEV_LOGIN_EMAIL?.trim() ||
    process.env.ADMIN_EMAILS?.split(",")[0]?.trim() ||
    "hello@thehoneypalaceafrica.com";
  const password = process.env.DEV_LOGIN_PASSWORD?.trim() || "HoneyPalaceDev2026!";
  return { email, password };
}

type Row = Record<string, unknown>;

interface DemoStore {
  tables: Record<string, Row[]>;
  counter: number;
}

function isoOffsetHours(hoursAgo: number): string {
  return new Date(Date.now() - hoursAgo * 3600_000).toISOString();
}

function isoOffsetDays(daysFromNow: number): string {
  return new Date(Date.now() + daysFromNow * 86400_000).toISOString();
}

function createInitialStore(): DemoStore {
  const adminEmail = getDevLoginCredentials().email.toLowerCase();

  const leads: Row[] = [
    {
      id: "10000000-0000-4000-8000-000000000001",
      created_at: isoOffsetHours(0.5),
      updated_at: isoOffsetHours(0.5),
      name: "Chef Yaw Mensah",
      company: "Labadi Boutique Hotel",
      contact_role: "Executive Chef",
      phone: "233200001001",
      whatsapp_number: "233200001001",
      email: "kitchen@labadiboutique.example.gh",
      location: "Labadi, Accra",
      industry: "Hospitality & Boutique Hotels",
      website: "https://labadiboutique.example.gh",
      social_media: "@labadiboutiquehotel",
      decision_maker_status: "decision_maker",
      track: "horeca",
      research_profile: {
        public_observations: "4-star oceanfront hotel serving 120+ daily breakfast covers in Labadi, Accra.",
        problem_hypothesis: "Breakfast buffet honey jars vary in viscosity and lack verifiable FDA/GSA traceability.",
        solution_hypothesis: "Monthly 2 x 25L raw Ghanaian honey jerrycan supply (GHS 1,500 / promo GHS 1,380) with FDA, GSA & Halal certs.",
        current_process: "Purchases unbranded market honey ad-hoc from wholesale markets.",
        pain_points: "Inconsistent purity, no certificate of analysis for food safety audits.",
        source_details: "Bulk quote request submitted from /wholesale HoReCa landing page.",
        urgency: "High — next kitchen procurement cycle starts Monday.",
        primary_objection: "Wants sample verification and official pro-forma before finance sign-off.",
      },
      qualification: {
        checklist: {
          legit_business: true,
          decision_maker_route: true,
          specific_need: true,
          solution_fit: true,
          sufficient_interest: true,
          next_action_confirmed: true,
        },
        evidence: "Executive Chef confirmed 50L/month consumption for breakfast buffet & pastry kitchen.",
        next_action: "Pro-Forma Quote",
        due_date: isoOffsetDays(1).slice(0, 10),
        due_time: "10:00",
        rubric: {
          decision_maker_access: 2,
          problem_clarity: 2,
          solution_fit: 2,
          interest_engagement: 2,
          urgency_next_step: 1,
        },
      },
      stage: "quoted",
      temperature: "hot",
      score: 92,
      est_value_ghs: 2760,
      source: "bulk_quote",
      utm_source: "instagram",
      utm_medium: "paid",
      utm_campaign: "landing-wholesale",
      first_touch_utm_source: "instagram",
      first_touch_utm_medium: "paid",
      first_touch_utm_campaign: "landing-wholesale",
      first_touch_landing_page: "/wholesale",
      last_touch_utm_source: "instagram",
      last_touch_utm_campaign: "landing-wholesale",
      promo_codes: ["WELCOME10"],
      interest: "2 x 25L raw honey jerrycans monthly for breakfast buffet",
      message: "Need Ghana FDA & GSA certificates with our first pro-forma quote.",
      ai_summary: "High-intent Accra hotel kitchen requesting recurring 25L bulk raw honey supply.",
      ai_next_action: "Create pro-forma invoice for 2 x 25L jerrycans and confirm same-day Accra delivery.",
      ai_reasons: ["Named 4-star hotel kitchen", "Clear recurring 25L volume", "Ready for pro-forma"],
      ai_scored_at: isoOffsetHours(0.4),
      assigned_to: adminEmail,
      sla_due_at: isoOffsetHours(-0.5),
      first_contacted_at: isoOffsetHours(0.3),
      last_contacted_at: isoOffsetHours(0.3),
      next_followup_at: isoOffsetDays(1),
      unread_inbound_count: 1,
      last_inbound_at: isoOffsetHours(0.2),
      ai_suggested_reply: "Hi Chef Yaw! Our 25L raw honey jerrycan is GHS 1,500 (promo GHS 1,380) and comes with Ghana FDA, GSA & Halal certification. Shall I send your pro-forma now?",
      ai_suggested_reply_at: isoOffsetHours(0.2),
      opted_out: false,
      marketing_consent: true,
      consent_status: "granted",
      consent_source: "landing_wholesale",
      consent_text: "Yes, contact me on WhatsApp/email regarding wholesale orders and offers.",
      consent_at: isoOffsetHours(0.5),
      tags: ["horeca", "bulk-25l", "accra"],
    },
    {
      id: "10000000-0000-4000-8000-000000000002",
      created_at: isoOffsetHours(2.5),
      updated_at: isoOffsetHours(2.5),
      name: "Dr. Kofi Boateng",
      company: "Tema Natural Foods Ltd",
      contact_role: "Head of QA & Sourcing",
      phone: "233200001002",
      whatsapp_number: "233200001002",
      email: "qa@temanaturalfoods.example.gh",
      location: "Tema Industrial Area",
      industry: "Food & Beverage Manufacturing",
      website: "https://temanaturalfoods.example.gh",
      decision_maker_status: "procurement",
      track: "manufacturer",
      research_profile: {
        public_observations: "Commercial granola bar & snack processor operating out of Tema Free Zones.",
        problem_hypothesis: "Needs consistent moisture spec raw honey backed by Ghana FDA, GSA & Halal documentation.",
        solution_hypothesis: "5 x 25L bulk jerrycan contract + downloadable Compliance & Spec Pack.",
        current_process: "Manual broker calls across multiple regions with variable batch quality.",
        pain_points: "Export audits require batch certificates and stable quarterly pricing.",
        source_details: "Submitted bulk quote inquiry from /manufacturers with EXPO15 promo.",
        urgency: "High — Q1 production run scheduling.",
        primary_objection: "Needs QA sign-off on moisture & HMF lab metrics.",
      },
      stage: "new",
      temperature: "hot",
      score: 88,
      est_value_ghs: 6900,
      source: "bulk_quote",
      utm_source: "google",
      utm_medium: "organic",
      utm_campaign: "landing-manufacturers",
      first_touch_landing_page: "/manufacturers",
      promo_codes: ["EXPO15"],
      interest: "5 x 25L raw honey + FDA/GSA/Halal compliance pack",
      message: "Looking for a reliable local honey supplier for our granola bars.",
      ai_summary: "Industrial food processor seeking certified bulk honey and compliance pack.",
      ai_next_action: "Call within 1 hour and send FDA/GSA/Halal compliance pack.",
      ai_reasons: ["Manufacturing volume (125L)", "Explicit certification requirement"],
      ai_scored_at: isoOffsetHours(2.4),
      assigned_to: null,
      sla_due_at: isoOffsetHours(1.5),
      first_contacted_at: null,
      last_contacted_at: null,
      next_followup_at: isoOffsetHours(0.5),
      unread_inbound_count: 1,
      last_inbound_at: isoOffsetHours(1),
      ai_suggested_reply: "Hello Dr. Boateng, thank you for reaching out! We supply 100% pure raw Ghanaian honey (FDA, GSA & Halal certified) in 25L jerrycans (GHS 1,500 / promo GHS 1,380). Can I email our compliance pack to qa@temanaturalfoods.example.gh?",
      ai_suggested_reply_at: isoOffsetHours(1),
      opted_out: false,
      marketing_consent: true,
      consent_status: "granted",
      consent_source: "landing_manufacturers",
      tags: ["manufacturer", "compliance"],
    },
    {
      id: "10000000-0000-4000-8000-000000000003",
      created_at: isoOffsetHours(6),
      updated_at: isoOffsetHours(5),
      name: "Efua Agyeman",
      company: "Volta Youth Livelihoods NGO",
      contact_role: "Programmes Director",
      phone: "233200001003",
      whatsapp_number: "233200001003",
      email: "efua@voltayouth.example.gh",
      location: "Ho, Volta Region",
      industry: "NGO & Youth Agribusiness",
      website: "https://voltayouth.example.gh",
      decision_maker_status: "decision_maker",
      track: "csr_beekeeping",
      research_profile: {
        public_observations: "Runs vocational agribusiness cohorts across 4 districts in the Volta Region.",
        problem_hypothesis: "Needs turnkey Langstroth hive kits, protective gear, and certified trainer workshops.",
        solution_hypothesis: "CSR Apiary Sponsorship Programme (25 youth beekeeping kits + master trainer cohort).",
        current_process: "Seeking verified agricultural training partner before fund disbursement.",
        pain_points: "Prior vendors lacked structured post-training honey off-take support.",
        source_details: "CSR inquiry from /beekeeping landing page.",
        urgency: "Medium — Q3 donor disbursement window.",
        primary_objection: "Needs itemized CSR impact proposal & milestone timeline.",
      },
      qualification: {
        checklist: {
          legit_business: true,
          decision_maker_route: true,
          specific_need: true,
          solution_fit: true,
          sufficient_interest: true,
          next_action_confirmed: true,
        },
        evidence: "Programmes Director confirmed 25-trainee cohort and budget allocation.",
        next_action: "CSR Proposal",
        due_date: isoOffsetDays(2).slice(0, 10),
        due_time: "14:00",
        rubric: {
          decision_maker_access: 2,
          problem_clarity: 2,
          solution_fit: 2,
          interest_engagement: 1,
          urgency_next_step: 1,
        },
      },
      stage: "qualified",
      temperature: "hot",
      score: 82,
      est_value_ghs: 15000,
      source: "website_form",
      utm_campaign: "landing-beekeeping",
      first_touch_landing_page: "/beekeeping",
      promo_codes: [],
      interest: "CSR sponsorship for 25 youth beekeeping starter kits & training",
      message: "We have Q3 funding for rural beekeeping training in Volta.",
      ai_summary: "Funded NGO seeking rural beekeeping training & CSR apiary partnership.",
      ai_next_action: "Share CSR impact brochure and propose a 20-min scoping call.",
      ai_reasons: ["Confirmed Q3 funding", "25-participant training cohort"],
      ai_scored_at: isoOffsetHours(5.8),
      assigned_to: adminEmail,
      sla_due_at: isoOffsetHours(5),
      first_contacted_at: isoOffsetHours(5.5),
      last_contacted_at: isoOffsetHours(5.5),
      next_followup_at: isoOffsetDays(2),
      unread_inbound_count: 0,
      opted_out: false,
      marketing_consent: true,
      consent_status: "granted",
      consent_source: "landing_beekeeping",
      tags: ["csr", "beekeeping-training"],
    },
    {
      id: "10000000-0000-4000-8000-000000000004",
      created_at: isoOffsetHours(12),
      updated_at: isoOffsetHours(10),
      name: "Abena Osei",
      company: null,
      contact_role: "Household Buyer",
      phone: "233200001004",
      whatsapp_number: "233200001004",
      email: "abena.osei@example.gh",
      location: "East Legon, Accra",
      industry: "B2C Retail",
      decision_maker_status: "decision_maker",
      track: "b2c",
      research_profile: {
        public_observations: "Requested '5 Home Tests to Spot Fake Honey' guide from TikTok campaign.",
        problem_hypothesis: "Concerned about sugar-adulterated honey sold in open markets.",
        solution_hypothesis: "Family Value Pack (500ml + 1L jars) with WELCOME10 10% intro discount & FDA/GSA assurance.",
        current_process: "Buys sporadically from supermarkets and wants verified farm-direct raw honey.",
        pain_points: "Fear of heated or adulterated honey.",
        source_details: "Downloaded Purity Guide magnet from /purity-guide (TikTok).",
        urgency: "Medium — testing our brand before subscribing to refills.",
        primary_objection: "Delivery timing & bottle seal guarantee.",
      },
      qualification: {
        checklist: {
          legit_business: true,
          decision_maker_route: true,
          specific_need: true,
          solution_fit: true,
          sufficient_interest: false,
          next_action_confirmed: false,
        },
        evidence: "Confirmed interest in unheated raw honey for family use; awaiting reply on delivery slot.",
        next_action: "WhatsApp Rate Card",
        due_date: isoOffsetDays(1).slice(0, 10),
        due_time: "",
        rubric: {
          decision_maker_access: 2,
          problem_clarity: 1,
          solution_fit: 2,
          interest_engagement: 1,
          urgency_next_step: 0,
        },
      },
      stage: "contacted",
      temperature: "warm",
      score: 68,
      est_value_ghs: 265,
      source: "lead_magnet",
      utm_source: "tiktok",
      utm_campaign: "landing-purity-guide",
      first_touch_landing_page: "/purity-guide",
      promo_codes: ["WELCOME10"],
      interest: "Family Value Pack + 5 Home Purity Tests guide",
      message: "Want pure raw honey for my family, worried about fake honey in the market.",
      ai_summary: "Health-conscious Accra household buyer downloaded the Purity Guide.",
      ai_next_action: "Follow up on WhatsApp with Family Value Pack (GHS 265.50) and WELCOME10.",
      ai_reasons: ["Downloaded Purity Guide", "Clear household demand"],
      ai_scored_at: isoOffsetHours(11.8),
      assigned_to: "ama.sales@thehoneypalaceafrica.com",
      sla_due_at: isoOffsetHours(-12),
      first_contacted_at: isoOffsetHours(10),
      last_contacted_at: isoOffsetHours(10),
      next_followup_at: isoOffsetDays(1),
      unread_inbound_count: 0,
      opted_out: false,
      marketing_consent: true,
      consent_status: "granted",
      consent_source: "landing_purity_guide",
      tags: ["b2c", "purity-guide"],
    },
    {
      id: "10000000-0000-4000-8000-000000000005",
      created_at: isoOffsetHours(36),
      updated_at: isoOffsetHours(18),
      name: "Nana Kwame Adjei",
      company: "Osu Artisan Bakery",
      phone: "233200001005",
      email: "orders@osubakery.example.gh",
      location: "Osu, Accra",
      track: "horeca",
      stage: "won",
      temperature: "hot",
      score: 90,
      est_value_ghs: 1500,
      source: "website_form",
      utm_source: "google",
      utm_campaign: "landing-wholesale",
      promo_codes: ["PURE10"],
      interest: "1 x 25L raw honey jerrycan for pastry glazing",
      ai_summary: "Closed HoReCa bakery account — set monthly restock check.",
      ai_next_action: "Check stock levels in 25 days for repeat 25L order.",
      ai_reasons: ["Paid invoice", "Recurring bakery use"],
      ai_scored_at: isoOffsetHours(35),
      assigned_to: adminEmail,
      first_contacted_at: isoOffsetHours(35.5),
      last_contacted_at: isoOffsetHours(18),
      next_followup_at: isoOffsetDays(25),
      unread_inbound_count: 0,
      opted_out: false,
      marketing_consent: true,
      consent_status: "granted",
      consent_source: "website_form",
      tags: ["horeca", "repeat-buyer"],
    },
    {
      id: "10000000-0000-4000-8000-000000000006",
      created_at: isoOffsetHours(48),
      updated_at: isoOffsetHours(24),
      name: "Akosua Darko",
      company: "Accra Executive Gifting",
      phone: "233200001006",
      email: "akosua@accragifting.example.gh",
      location: "Airport Residential, Accra",
      track: "b2c",
      stage: "quoted",
      temperature: "hot",
      score: 79,
      est_value_ghs: 1314,
      source: "website_form",
      utm_campaign: "landing-gifting",
      first_touch_landing_page: "/gifting",
      promo_codes: ["WELCOME10"],
      interest: "2 x Ultimate Honey Reserve hampers for client gifts",
      ai_summary: "Corporate/executive gifting buyer ready for pro-forma quote.",
      ai_next_action: "Confirm ribbon branding and send pro-forma invoice.",
      ai_reasons: ["High-value gift hampers", "Fast turnaround"],
      ai_scored_at: isoOffsetHours(47),
      assigned_to: "ama.sales@thehoneypalaceafrica.com",
      first_contacted_at: isoOffsetHours(47.2),
      last_contacted_at: isoOffsetHours(24),
      next_followup_at: isoOffsetDays(1),
      unread_inbound_count: 0,
      opted_out: false,
      marketing_consent: true,
      consent_status: "granted",
      consent_source: "landing_gifting",
      tags: ["gifting", "b2c"],
    },
    {
      id: "10000000-0000-4000-8000-000000000007",
      created_at: isoOffsetHours(72),
      updated_at: isoOffsetHours(40),
      name: "Kojo Appiah",
      company: null,
      phone: "233200001007",
      email: null,
      location: "Spintex, Accra",
      track: "b2c",
      stage: "won",
      temperature: "warm",
      score: 64,
      est_value_ghs: 160,
      source: "qr_refill",
      utm_source: "bottle_qr",
      utm_campaign: "qr-refill-honey-1l",
      first_touch_landing_page: "/refill",
      promo_codes: ["PURE10"],
      interest: "2 x 1L raw honey refill bottles",
      ai_summary: "Repeat bottle refill buyer from QR label scan.",
      ai_next_action: "Send 30-day refill reminder with PURE10.",
      ai_reasons: ["Scanned bottle QR", "Repeat customer"],
      ai_scored_at: isoOffsetHours(71),
      assigned_to: "ama.sales@thehoneypalaceafrica.com",
      first_contacted_at: isoOffsetHours(71),
      last_contacted_at: isoOffsetHours(40),
      next_followup_at: isoOffsetDays(28),
      unread_inbound_count: 0,
      opted_out: false,
      marketing_consent: true,
      consent_status: "granted",
      consent_source: "qr_refill",
      tags: ["qr-refill", "b2c"],
    },
    {
      id: "10000000-0000-4000-8000-000000000008",
      created_at: isoOffsetHours(96),
      updated_at: isoOffsetHours(60),
      name: "Samuel Tetteh",
      company: "Kumasi Spice & Beverage Co.",
      phone: "233200001008",
      email: "procurement@kumasispice.example.gh",
      location: "Kumasi, Ashanti Region",
      track: "manufacturer",
      stage: "qualified",
      temperature: "warm",
      score: 71,
      est_value_ghs: 4140,
      source: "expo",
      utm_campaign: "accra-food-expo",
      promo_codes: ["EXPO15"],
      interest: "3 x 25L raw honey for ginger-honey drink line",
      ai_summary: "Kumasi beverage manufacturer met at Accra Expo.",
      ai_next_action: "Send nationwide delivery estimate and sample bottle.",
      ai_reasons: ["Met at trade expo", "3 x 25L initial order"],
      ai_scored_at: isoOffsetHours(95),
      assigned_to: "kofi.b2b@thehoneypalaceafrica.com",
      first_contacted_at: isoOffsetHours(90),
      last_contacted_at: isoOffsetHours(60),
      next_followup_at: isoOffsetDays(3),
      unread_inbound_count: 0,
      opted_out: false,
      marketing_consent: null,
      consent_status: "unknown",
      consent_source: "legacy_import",
      tags: ["expo", "consent-unconfirmed"],
    },
    {
      id: "10000000-0000-4000-8000-000000000009",
      created_at: isoOffsetHours(120),
      updated_at: isoOffsetHours(80),
      name: "Esi Quansah",
      company: "Cape Coast Eco Resort",
      phone: "233200001009",
      email: "gm@capecoasteco.example.gh",
      location: "Cape Coast, Central Region",
      track: "horeca",
      stage: "contacted",
      temperature: "warm",
      score: 62,
      est_value_ghs: 1200,
      source: "bot",
      promo_codes: [],
      interest: "50ml mini jars for hotel welcome packs + 5L kitchen honey",
      ai_summary: "Coastal resort inquired via HoneyBot for mini jars & bulk kitchen honey.",
      ai_next_action: "Follow up on sample kit delivery to Cape Coast.",
      ai_reasons: ["Boutique hospitality lead"],
      ai_scored_at: isoOffsetHours(119),
      assigned_to: "kofi.b2b@thehoneypalaceafrica.com",
      first_contacted_at: isoOffsetHours(115),
      last_contacted_at: isoOffsetHours(80),
      next_followup_at: isoOffsetDays(2),
      unread_inbound_count: 0,
      opted_out: false,
      marketing_consent: true,
      consent_status: "granted",
      consent_source: "honeybot",
      tags: ["horeca", "honeybot"],
    },
    {
      id: "10000000-0000-4000-8000-000000000010",
      created_at: isoOffsetHours(140),
      updated_at: isoOffsetHours(100),
      name: "Grace Mensah-Bonsu",
      company: "GreenGhana CSR Initiative",
      phone: "233200001010",
      email: "grace@greenghana.example.gh",
      location: "Cantonments, Accra",
      track: "csr_beekeeping",
      stage: "won",
      temperature: "hot",
      score: 85,
      est_value_ghs: 22000,
      source: "website_form",
      utm_campaign: "landing-beekeeping",
      promo_codes: [],
      interest: "Corporate CSR women's beekeeping cooperative sponsorship",
      ai_summary: "Signed CSR partnership for Eastern Region apiary training.",
      ai_next_action: "Send quarterly impact photos and honey harvest report.",
      ai_reasons: ["Signed CSR MoU"],
      ai_scored_at: isoOffsetHours(139),
      assigned_to: adminEmail,
      first_contacted_at: isoOffsetHours(139.2),
      last_contacted_at: isoOffsetHours(100),
      next_followup_at: isoOffsetDays(14),
      unread_inbound_count: 0,
      opted_out: false,
      marketing_consent: true,
      consent_status: "granted",
      consent_source: "landing_beekeeping",
      tags: ["csr", "won"],
    },
    {
      id: "10000000-0000-4000-8000-000000000011",
      created_at: isoOffsetHours(168),
      updated_at: isoOffsetHours(150),
      name: "Daniel Owusu",
      company: null,
      phone: "233200001011",
      email: "daniel.owusu@example.gh",
      location: "Takoradi",
      track: "b2c",
      stage: "new",
      temperature: "cold",
      score: 38,
      est_value_ghs: 80,
      source: "newsletter",
      promo_codes: [],
      interest: "1L raw honey",
      ai_summary: "Newsletter subscriber — early stage.",
      ai_next_action: "Let B2C nurture sequence educate on honey purity.",
      ai_reasons: ["Newsletter signup only"],
      ai_scored_at: isoOffsetHours(167),
      assigned_to: null,
      sla_due_at: isoOffsetHours(144),
      first_contacted_at: null,
      last_contacted_at: null,
      next_followup_at: isoOffsetDays(4),
      unread_inbound_count: 0,
      opted_out: false,
      marketing_consent: true,
      consent_status: "granted",
      consent_source: "newsletter",
      tags: ["newsletter"],
    },
    {
      id: "10000000-0000-4000-8000-000000000012",
      created_at: isoOffsetHours(200),
      updated_at: isoOffsetHours(180),
      name: "Michael Baidoo",
      company: "QuickMart Accra",
      phone: "233200001012",
      email: "m.baidoo@quickmart.example.gh",
      location: "Madina, Accra",
      track: "horeca",
      stage: "lost",
      temperature: "cold",
      score: 25,
      est_value_ghs: 0,
      source: "import",
      promo_codes: [],
      interest: "Retail shelf stocking",
      ai_summary: "Contact opted out via STOP keyword.",
      ai_next_action: "Do not contact — global suppression active.",
      ai_reasons: ["Opted out"],
      ai_scored_at: isoOffsetHours(199),
      assigned_to: null,
      first_contacted_at: isoOffsetHours(195),
      last_contacted_at: isoOffsetHours(195),
      next_followup_at: null,
      unread_inbound_count: 0,
      opted_out: true,
      opted_out_at: isoOffsetHours(180),
      opted_out_reason: "Inbound STOP keyword",
      marketing_consent: false,
      consent_status: "declined",
      consent_source: "inbound_stop",
      tags: ["opted-out"],
    },
  ].map((l) => ({
    ...l,
    search_text: `${l.name || ""} ${l.company || ""} ${l.phone || ""} ${l.email || ""}`,
  }));

  const admin_users: Row[] = [
    {
      email: adminEmail,
      display_name: "Operations Admin",
      role: "admin",
      active: true,
      tracks: ["b2c", "horeca", "manufacturer", "csr_beekeeping", "unknown"],
    },
    {
      email: "ama.sales@thehoneypalaceafrica.com",
      display_name: "Ama Mensah (B2C)",
      role: "agent",
      active: true,
      tracks: ["b2c", "csr_beekeeping"],
    },
    {
      email: "kofi.b2b@thehoneypalaceafrica.com",
      display_name: "Kofi Asante (B2B)",
      role: "agent",
      active: true,
      tracks: ["horeca", "manufacturer"],
    },
  ];

  const sequences: Row[] = [
    { id: "20000000-0000-4000-8000-000000000001", slug: "b2c_nurture", name: "B2C Purity & Refill Nurture", track: "b2c", active: true, description: "Day 0 purity guide + WELCOME10, Day 3 purity tests, Day 7 offer, Day 30 refill prompt" },
    { id: "20000000-0000-4000-8000-000000000002", slug: "horeca_nurture", name: "HoReCa Rate Card & Sample Kit", track: "horeca", active: true, description: "Day 0 rate card, Day 3 sample kit follow-up, Day 30 monthly restock check" },
    { id: "20000000-0000-4000-8000-000000000003", slug: "manufacturer_nurture", name: "Manufacturer Spec & Compliance Pack", track: "manufacturer", active: true, description: "Day 0 spec pack, Day 2 FDA/GSA/Halal compliance pack, Day 6 volume quote chaser" },
    { id: "20000000-0000-4000-8000-000000000004", slug: "csr_beekeeping_nurture", name: "CSR & Beekeeping Training", track: "csr_beekeeping", active: true, description: "Day 0 impact brochure, Day 4 case study, Day 10 call proposal" },
  ];

  const sequence_steps: Row[] = [
    { id: "30000000-0000-4000-8000-000000000001", sequence_id: sequences[0].id, step_order: 0, day_offset: 0, channel: "sms", purpose: "transactional", template_body: "Hi {{name}}! Here is our Purity Guide + 10% code WELCOME10." },
    { id: "30000000-0000-4000-8000-000000000002", sequence_id: sequences[0].id, step_order: 1, day_offset: 3, channel: "sms", purpose: "transactional", template_body: "Hi {{name}}, try our 5 home tests to spot fake honey." },
    { id: "30000000-0000-4000-8000-000000000003", sequence_id: sequences[0].id, step_order: 2, day_offset: 7, channel: "sms", purpose: "marketing", template_body: "Use WELCOME10 for 10% off our 1L raw honey (GHS 80)." },
    { id: "30000000-0000-4000-8000-000000000004", sequence_id: sequences[0].id, step_order: 3, day_offset: 30, channel: "sms", purpose: "marketing", template_body: "Ready for a refill? Use PURE10 for 10% off." },
    { id: "30000000-0000-4000-8000-000000000005", sequence_id: sequences[1].id, step_order: 0, day_offset: 0, channel: "email", purpose: "transactional", subject: "HoReCa Bulk Rate Card", template_body: "25L jerrycan GHS 1,500 (promo GHS 1,380)." },
    { id: "30000000-0000-4000-8000-000000000006", sequence_id: sequences[1].id, step_order: 1, day_offset: 3, channel: "sms", purpose: "transactional", template_body: "Checking in on your HoReCa sample kit." },
    { id: "30000000-0000-4000-8000-000000000007", sequence_id: sequences[2].id, step_order: 0, day_offset: 0, channel: "email", purpose: "transactional", subject: "Spec & Compliance Pack", template_body: "Ghana FDA, GSA & Halal compliance pack attached." },
    { id: "30000000-0000-4000-8000-000000000008", sequence_id: sequences[3].id, step_order: 0, day_offset: 0, channel: "email", purpose: "transactional", subject: "CSR Beekeeping Impact Brochure", template_body: "Explore our Ghana community beekeeping training programme." },
  ];

  const sequence_enrollments: Row[] = [
    { id: "40000000-0000-4000-8000-000000000001", lead_id: leads[3].id, sequence_id: sequences[0].id, current_step: 1, status: "active", next_run_at: isoOffsetDays(2), created_at: isoOffsetHours(12), updated_at: isoOffsetHours(12) },
    { id: "40000000-0000-4000-8000-000000000002", lead_id: leads[1].id, sequence_id: sequences[2].id, current_step: 0, status: "active", next_run_at: isoOffsetDays(1), created_at: isoOffsetHours(2.5), updated_at: isoOffsetHours(2.5) },
  ];

  const messages: Row[] = [
    {
      id: "50000000-0000-4000-8000-000000000001",
      lead_id: leads[0].id,
      channel: "whatsapp",
      direction: "inbound",
      purpose: "transactional",
      body: "Hi! Can you deliver 2 x 25L jerrycans to Labadi Boutique Hotel by Friday? Also please send your FDA certificate.",
      status: "received",
      reply_classification: "interested",
      reply_confidence: 0.92,
      sent_at: isoOffsetHours(0.2),
      created_at: isoOffsetHours(0.2),
    },
    {
      id: "50000000-0000-4000-8000-000000000002",
      lead_id: leads[1].id,
      channel: "whatsapp",
      direction: "inbound",
      purpose: "transactional",
      body: "Good morning, we need 5 x 25L raw honey for our Tema factory trial. Do you have Halal certification?",
      status: "received",
      reply_classification: "interested",
      reply_confidence: 0.89,
      sent_at: isoOffsetHours(1),
      created_at: isoOffsetHours(1),
    },
  ];

  const lead_activities: Row[] = [
    { id: "60000000-0000-4000-8000-000000000001", lead_id: leads[0].id, created_at: isoOffsetHours(0.5), kind: "inbound", body: "New lead via bulk_quote: Need Ghana FDA & GSA certificates with our first pro-forma quote.", author: null, meta: {} },
    { id: "60000000-0000-4000-8000-000000000002", lead_id: leads[0].id, created_at: isoOffsetHours(0.4), kind: "ai_score", body: "AI scored 92 (hot) → horeca. Create pro-forma invoice for 2 x 25L jerrycans.", author: null, meta: {} },
    { id: "60000000-0000-4000-8000-000000000003", lead_id: leads[1].id, created_at: isoOffsetHours(2.4), kind: "ai_score", body: "AI scored 88 (hot) → manufacturer. Call within 1 hour and send compliance pack.", author: null, meta: {} },
  ];

  const notifications: Row[] = [
    {
      id: "70000000-0000-4000-8000-000000000001",
      created_at: isoOffsetHours(0.4),
      recipient_email: adminEmail,
      kind: "hot_lead",
      title: "New Hot HoReCa Lead (Score 92): Chef Yaw Mensah",
      body: "Labadi Boutique Hotel requested 2 x 25L raw honey jerrycans. 1h SLA active.",
      lead_id: leads[0].id,
      read_at: null,
    },
    {
      id: "70000000-0000-4000-8000-000000000002",
      created_at: isoOffsetHours(2.4),
      recipient_email: adminEmail,
      kind: "sla_overdue",
      title: "SLA Overdue (Hot Lead): Dr. Kofi Boateng",
      body: "Tema Natural Foods Ltd (score 88) has not been contacted within the 1-hour SLA.",
      lead_id: leads[1].id,
      read_at: null,
    },
  ];

  const lead_tasks: Row[] = [
    {
      id: "80000000-0000-4000-8000-000000000001",
      lead_id: leads[0].id,
      title: "Send Labadi Boutique Hotel pro-forma + FDA/GSA certs",
      assigned_to: adminEmail,
      due_at: isoOffsetDays(0.25),
      completed_at: null,
      created_at: isoOffsetHours(0.3),
    },
    {
      id: "80000000-0000-4000-8000-000000000002",
      lead_id: leads[2].id,
      title: "Prepare Volta Youth CSR beekeeping training budget",
      assigned_to: adminEmail,
      due_at: isoOffsetDays(2),
      completed_at: null,
      created_at: isoOffsetHours(5),
    },
  ];

  const saved_views: Row[] = [
    {
      id: "90000000-0000-4000-8000-000000000001",
      owner_email: adminEmail,
      name: "Hot HoReCa Accra",
      shared: true,
      filters: { track: "horeca", temp: "hot" },
      created_at: isoOffsetHours(24),
    },
  ];

  const audit_log: Row[] = [
    {
      id: "a0000000-0000-4000-8000-000000000001",
      created_at: isoOffsetHours(0.5),
      actor_email: adminEmail,
      actor_role: "admin",
      action: "stage_change",
      entity_type: "lead",
      entity_id: leads[0].id,
      summary: "Moved Labadi Boutique Hotel to quoted",
      meta: { from: "qualified", to: "quoted" },
    },
  ];

  const lead_prompts: Row[] = [
    {
      id: "b0000000-0000-4000-8000-000000000001",
      created_at: isoOffsetHours(12),
      updated_at: isoOffsetHours(12),
      owner_email: adminEmail,
      title: "Accra Boutique Hotels & Breakfast Buffets",
      track: "horeca",
      location: "East Legon & Osu, Accra",
      niche: "Hotels & Lodges",
      prompt: "Find 10 publicly listed 3-star to 5-star hotels, boutique lodges, and artisan bakeries in Osu, East Legon, and Airport Residential, Accra that serve breakfast buffets and need 25L raw honey jerrycans (GHS 1,500 / promo GHS 1,380). Extract business name, contact role, Ghanaian phone/WhatsApp (+233), email, website, and neighbourhood.",
      search_queries: ["boutique hotels Osu East Legon Accra contact phone", "artisan bakery brunch Accra +233"],
      outreach_angle: "Offer HoReCa bulk rate card (25L GHS 1,500 / promo GHS 1,380) + Ghana FDA, GSA & Halal certs.",
      shared: true,
    },
    {
      id: "b0000000-0000-4000-8000-000000000002",
      created_at: isoOffsetHours(24),
      updated_at: isoOffsetHours(24),
      owner_email: adminEmail,
      title: "Tema & Kumasi Granola / Beverage Processors",
      track: "manufacturer",
      location: "Tema Industrial Area & Kumasi",
      niche: "Food & Beverage Manufacturers",
      prompt: "Find 10 Ghanaian food and natural beverage manufacturers in Tema and Kumasi producing granola, cereals, ginger drinks, or herbal teas that require Ghana FDA, GSA, and Halal-certified bulk 25L raw honey. Extract company name, QA/procurement email, Ghanaian phone (+233), and website.",
      search_queries: ["food manufacturers Tema Industrial Area Ghana contact", "natural juice granola producers Ghana +233"],
      outreach_angle: "Send Spec & Compliance Pack (Ghana FDA, GSA & Halal certificates) + 25L volume quote.",
      shared: true,
    },
  ];

  const prompt_chat_sessions: Row[] = [
    {
      id: "c0000000-0000-4000-8000-000000000001",
      created_at: isoOffsetHours(10),
      updated_at: isoOffsetHours(9.5),
      owner_email: adminEmail,
      title: "Boutique Hotels & Bakeries (East Legon & Osu)",
      track: "horeca",
      location: "East Legon & Osu, Accra",
      messages: [
        {
          id: "u-seed-1",
          role: "user",
          text: "Create a lead scraping prompt for boutique hotels and artisan bakeries in East Legon and Osu that could buy 25L raw honey jerrycans.",
          created_at: isoOffsetHours(10),
        },
        {
          id: "a-seed-1",
          role: "assistant",
          text: "Here are 2 tailored HoReCa lead-scraping prompts for East Legon & Osu, Accra. You can click **Run in Scraper →** on either card, save it to your team library, or ask me here to shift the location (for example to Kumasi or Takoradi).",
          mode: "template_fallback",
          prompts: [
            {
              title: "Boutique Hotels & Breakfast Buffets (East Legon & Osu, Accra)",
              track: "horeca",
              location: "East Legon & Osu, Accra",
              niche: "Hotels & Lodges",
              prompt: "Find 10 publicly listed 3-star to 5-star hotels, boutique lodges, and guesthouses in East Legon and Osu, Accra that serve breakfast buffets and need bulk 25L raw honey jerrycans (GHS 1,500 / promo GHS 1,380) or 50ml mini hospitality jars. Extract business name, F&B or procurement role, Ghanaian phone/WhatsApp (+233), email, website, and neighbourhood.",
              search_queries: [
                "boutique hotels East Legon Osu Accra contact phone email",
                "4 star hotels Accra breakfast buffet reservations +233",
              ],
              qualifying_signals: [
                "Serves daily buffet breakfast or afternoon tea",
                "Listed F&B manager, chef, or procurement contact",
              ],
              outreach_angle: "Offer our HoReCa bulk rate card (25L GHS 1,500 / promo GHS 1,380) + Ghana FDA, GSA & Halal certificates and a free tasting sample.",
            },
          ],
          suggested_followups: [
            "Now adapt this same prompt for Kumasi hotels",
            "Create a prompt for Tema granola & juice manufacturers",
            "Recall my previous saved prompts",
          ],
          created_at: isoOffsetHours(9.5),
        },
      ],
    },
  ];

  return {
    counter: 100,
    tables: {
      leads,
      admin_users,
      sequences,
      sequence_steps,
      sequence_enrollments,
      messages,
      lead_activities,
      notifications,
      lead_tasks,
      saved_views,
      audit_log,
      lead_prompts,
      prompt_chat_sessions,
      discovery_runs: [],
      quotes: [],
      bot_conversations: [],
      message_templates: [],
      round_robin_state: [],
      lead_promo_usages: [],
      ai_calls: [],
      companies: [],
      contacts: [],
      pipeline_stages: [
        { id: "d1000000-0000-4000-8000-000000000001", slug: "new", name: "New", sort_order: 10, is_terminal: false },
        { id: "d1000000-0000-4000-8000-000000000002", slug: "contacted", name: "Contacted", sort_order: 20, is_terminal: false },
        { id: "d1000000-0000-4000-8000-000000000003", slug: "replied", name: "Replied", sort_order: 30, is_terminal: false },
        { id: "d1000000-0000-4000-8000-000000000004", slug: "meeting", name: "Meeting", sort_order: 40, is_terminal: false },
        { id: "d1000000-0000-4000-8000-000000000005", slug: "proposal", name: "Proposal", sort_order: 50, is_terminal: false },
        { id: "d1000000-0000-4000-8000-000000000006", slug: "won", name: "Won", sort_order: 90, is_terminal: true },
        { id: "d1000000-0000-4000-8000-000000000007", slug: "lost", name: "Lost", sort_order: 100, is_terminal: true },
      ],
      lead_scores: [],
      deals: [],
      suppression_list: [
        { id: "e1000000-0000-4000-8000-000000000001", channel: "all", address: "233200001012", reason: "unsubscribed", source: "inbound_stop", added_at: isoOffsetHours(180) },
      ],
      consent_records: [],
      knowledge_base: [
        { id: "f1000000-0000-4000-8000-000000000001", entry_key: "brand_voice", type: "voice", title: "Brand Voice & Tone", body: "Warm, trustworthy, proudly Ghanaian, and concise. Speak clearly to households, hospitality chefs, food manufacturers, and CSR partners.", version: 1, approved: true, updated_by: "system", created_at: isoOffsetHours(48) },
        { id: "f1000000-0000-4000-8000-000000000002", entry_key: "core_offer", type: "offer", title: "Verified Products & Pricing (GHS)", body: "100% pure raw Ghanaian honey (Ghana FDA, GSA, Halal certified). Retail: 250ml GHS 25, 500ml GHS 45, 1L GHS 80 (bestseller), 2L GHS 155, 5L GHS 380. Bulk: 25L jerrycan GHS 1,500 (promo GHS 1,380). Promos: WELCOME10, PURE10, EXPO15.", version: 1, approved: true, updated_by: "system", created_at: isoOffsetHours(48) },
        { id: "f1000000-0000-4000-8000-000000000003", entry_key: "never_say_rules", type: "never_say", title: "Mandatory Never-Say Rules", body: "NEVER promise guaranteed returns or profits.\nNEVER make medical or disease-cure claims (no curing diabetes, cancer, HIV, ulcers).\nNEVER invent prices or discounts outside WELCOME10, PURE10, EXPO15.\nNEVER use fake urgency.", version: 1, approved: true, updated_by: "system", created_at: isoOffsetHours(48) },
      ],
      prompt_templates: [],
      ai_settings: [{ id: "default", global_monthly_spend_cap_usd: 50, updated_by: "system", updated_at: isoOffsetHours(48) }],
      bots: [
        { id: "b1000000-0000-4000-8000-000000000001", slug: "lead_researcher", name: "Lead Researcher", role: "Find, enrich, verify, and score leads; queue pending intro drafts", model_tier: "sonnet", model: "claude-sonnet-5-5", system_prompt_ref: "lead_researcher", schedule: "0 8 * * 1-5", spend_cap_usd: 20, status: "active", allowed_tools: ["read_knowledge", "public_web_scrape", "upsert_lead", "create_draft"] },
        { id: "b1000000-0000-4000-8000-000000000002", slug: "outreach_drafter", name: "Outreach Drafter", role: "Personal 1:1 outreach drafts for approved leads (never sends)", model_tier: "sonnet", model: "claude-sonnet-5-5", system_prompt_ref: "outreach_drafter", schedule: "0 9 * * 1-5", spend_cap_usd: 15, status: "paused", allowed_tools: ["read_knowledge", "read_lead", "create_draft"] },
        { id: "b1000000-0000-4000-8000-000000000003", slug: "content_writer", name: "Content Writer", role: "Turn updates into LinkedIn, X, and newsletter drafts", model_tier: "sonnet", model: "claude-sonnet-5-5", system_prompt_ref: "content_writer", schedule: "0 10 * * 1,3,5", spend_cap_usd: 10, status: "paused", allowed_tools: ["read_knowledge", "create_draft"] },
        { id: "b1000000-0000-4000-8000-000000000004", slug: "analyst", name: "Analyst", role: "Weekly funnel, reply, and AI-spend ROI reports", model_tier: "sonnet", model: "claude-sonnet-5-5", system_prompt_ref: "weekly_analyst", schedule: "0 7 * * 1", spend_cap_usd: 10, status: "paused", allowed_tools: ["read_analytics", "create_report"] },
      ],
      bot_runs: [],
      drafts: [
        {
          id: "d2000000-0000-4000-8000-000000000001",
          created_at: isoOffsetHours(1),
          updated_at: isoOffsetHours(1),
          entity_type: "outreach",
          lead_id: leads[0].id,
          channel: "email",
          recipient_address: "kitchen@labadiboutique.example.gh",
          subject: "25L Raw Honey Rate Card + Ghana FDA/GSA/Halal Certs",
          original_body: "Hello Chef Yaw, thank you for your enquiry at Labadi Boutique Hotel. Our 25L raw Ghanaian honey jerrycan is GHS 1,500 (promo GHS 1,380) and includes Ghana FDA, GSA, and Halal documentation with same-day Accra delivery. Would you like me to send over the formal pro-forma today?",
          edited_body: null,
          edit_diff: null,
          status: "pending",
          created_by: "outreach_drafter",
          never_say_flags: [],
          spam_score: 0,
          spam_warnings: [],
          reviewer_id: null,
          reviewed_at: null,
        },
        {
          id: "d2000000-0000-4000-8000-000000000002",
          created_at: isoOffsetHours(0.5),
          updated_at: isoOffsetHours(0.5),
          entity_type: "outreach",
          lead_id: leads[3].id,
          channel: "whatsapp",
          recipient_address: "233200001004",
          subject: null,
          original_body: "Hi Abena, our raw honey cures diabetes and only 2 jars left! Grab 50% off right now before it expires in 10 minutes!",
          edited_body: null,
          edit_diff: null,
          status: "pending",
          created_by: "lead_researcher",
          never_say_flags: ["Unverified medical / disease-cure claim", "Fake urgency / scarcity pressure", "Unauthorised discount (>15% or unverified % offer)"],
          spam_score: 27,
          spam_warnings: ["Excessive exclamation marks", "Promotional trigger phrasing"],
          reviewer_id: null,
          reviewed_at: null,
        },
      ],
      outreach_mailboxes: [
        {
          id: "e2000000-0000-4000-8000-000000000001",
          created_at: isoOffsetHours(72),
          updated_at: isoOffsetHours(2),
          email: "sales@outreach.thehoneypalaceafrica.com",
          display_name: "The Honey Palace Africa Outreach",
          domain: "outreach.thehoneypalaceafrica.com",
          provider: "resend",
          status: "warming",
          warmup_enabled: true,
          warmup_started_at: isoOffsetDays(3),
          warmup_day: 3,
          warmup_daily_start: 10,
          warmup_daily_increment: 5,
          daily_cap: 50,
          sent_today: 4,
          sent_today_date: new Date().toISOString().slice(0, 10),
          total_sent: 18,
          total_bounced: 0,
          total_complained: 0,
          bounce_rate_pct: 0,
          complaint_rate_pct: 0,
          last_used_at: isoOffsetHours(2),
        },
      ],
      background_jobs: [],
      domain_events: [],
      integrations: [],
      content_items: [
        {
          id: "c3000000-0000-4000-8000-000000000001",
          created_at: isoOffsetHours(4),
          type: "social_post",
          platform: "linkedin",
          title: "Fresh Ghanaian Harvest Batch Ready (FDA, GSA & Halal Certified)",
          body: "Fresh 25L food-grade raw honey jerrycans ready for Accra hotels and bakeries — GHS 1,500 (promo GHS 1,380).",
          hashtags: ["#PureRawHoney", "#HoReCaGhana"],
          seo_keywords: ["25l bulk raw honey ghana"],
          draft_id: "d2000000-0000-4000-8000-000000000001",
          status: "draft",
          scheduled_at: null,
          published_at: null,
          created_by: "content_writer",
        },
      ],
      social_inbox_items: [],
      segments: [
        {
          id: "f3000000-0000-4000-8000-000000000001",
          slug: "horeca_buyers",
          name: "HoReCa & Bulk Hospitality Buyers",
          description: "Consented hotels, restaurants, and bakeries.",
          rules: { tracks: ["horeca"], requireMarketingConsent: true },
          dynamic: true,
        },
      ],
      campaigns: [],
      landing_pages: [
        {
          id: "a3000000-0000-4000-8000-000000000001",
          slug: "free-purity-guide",
          title: "Free Ghanaian Honey Purity Guide",
          headline: "5 Proven Home Tests to Spot Fake vs 100% Pure Raw Honey",
          subheadline: "Download our illustrated guide + WELCOME10 (10% off).",
          track: "b2c",
          theme: "monochrome",
          lead_magnet_title: "5 Home Tests to Spot Pure vs Fake Ghanaian Honey",
          lead_magnet_url: "/purity-guide",
          exit_intent_offer: "Use WELCOME10 for 10% off your first raw honey order",
          seo_keywords: ["pure raw honey ghana", "test real honey at home"],
          status: "published",
          visits_count: 142,
          submissions_count: 38,
        },
      ],
      visitor_events: [],
      workflows: [
        {
          id: "w3000000-0000-4000-8000-000000000001",
          name: "Hot HoReCa Lead Triage",
          description: "Queues an intro draft in Approvals for hot hospitality leads.",
          status: "active",
          current_version: 1,
          trigger_type: "new_lead",
          definition: {
            conditions: [{ field: "track", op: "eq", value: "horeca" }],
            actions: [{ type: "add_tag", config: { tag: "priority-horeca" } }],
          },
        },
      ],
      workflow_versions: [],
      workflow_runs: [],
      workspaces: [
        {
          id: "01000000-0000-4000-8000-000000000001",
          slug: "honey-palace",
          name: "The Honey Palace Africa Ltd",
          brand_name: "The Honey Palace Africa",
          primary_color: "#09090b",
          custom_domain: "leads.thehoneypalaceafrica.com",
          default_locale: "en",
          supported_locales: ["en", "tw", "pcm", "fr"],
          is_default: true,
          status: "active",
        },
      ],
      booking_links: [
        {
          id: "02000000-0000-4000-8000-000000000001",
          slug: "wholesale-call",
          title: "30-Min Raw Honey Wholesale & Tasting Call",
          duration_minutes: 30,
          host_email: "sales@thehoneypalaceafrica.com",
          calendar_provider: "google",
          active: true,
        },
      ],
      meetings: [],
      reports: [],
      api_keys: [],
    },
  };
}

function getStore(): DemoStore {
  const g = globalThis as unknown as { __HP_DEV_DEMO_STORE__?: DemoStore };
  if (!g.__HP_DEV_DEMO_STORE__) {
    g.__HP_DEV_DEMO_STORE__ = createInitialStore();
  }
  return g.__HP_DEV_DEMO_STORE__;
}

function computeAnalyticsView(viewName: string, leads: Row[]): Row[] {
  const byKey = (fn: (l: Row) => string) => {
    const map = new Map<string, Row[]>();
    for (const l of leads) {
      const k = fn(l);
      const arr = map.get(k) || [];
      arr.push(l);
      map.set(k, arr);
    }
    return map;
  };

  const pct = (num: number, den: number) => (den > 0 ? Math.round((num / den) * 1000) / 10 : 0);

  if (viewName === "analytics_funnel_by_track") {
    return Array.from(byKey((l) => String(l.track || "unknown")).entries()).map(([track, list]) => {
      const won = list.filter((l) => l.stage === "won");
      const lost = list.filter((l) => l.stage === "lost");
      const closed = won.length + lost.length;
      return {
        track,
        total_leads: list.length,
        contacted_or_further: list.filter((l) => l.stage !== "new").length,
        qualified_or_further: list.filter((l) => ["qualified", "quoted", "won"].includes(String(l.stage))).length,
        quoted_or_won: list.filter((l) => ["quoted", "won"].includes(String(l.stage))).length,
        won_leads: won.length,
        lost_leads: lost.length,
        win_rate_pct: pct(won.length, closed || list.length),
        won_revenue_ghs: won.reduce((s, l) => s + Number(l.est_value_ghs || 0), 0),
        open_pipeline_ghs: list.filter((l) => !["won", "lost"].includes(String(l.stage))).reduce((s, l) => s + Number(l.est_value_ghs || 0), 0),
      };
    });
  }

  if (viewName === "analytics_funnel_by_source") {
    return Array.from(byKey((l) => String(l.source || "manual")).entries()).map(([source, list]) => {
      const won = list.filter((l) => l.stage === "won");
      return {
        source,
        total_leads: list.length,
        qualified_or_further: list.filter((l) => ["qualified", "quoted", "won"].includes(String(l.stage))).length,
        quoted_or_won: list.filter((l) => ["quoted", "won"].includes(String(l.stage))).length,
        won_leads: won.length,
        win_rate_pct: pct(won.length, list.length),
        won_revenue_ghs: won.reduce((s, l) => s + Number(l.est_value_ghs || 0), 0),
        avg_score: Math.round(list.reduce((s, l) => s + Number(l.score || 0), 0) / Math.max(1, list.length)),
      };
    });
  }

  if (viewName === "analytics_response_time") {
    return Array.from(byKey((l) => String(l.track || "unknown")).entries()).map(([track, list]) => {
      const contacted = list.filter((l) => l.first_contacted_at && l.created_at);
      const mins = contacted.map((l) =>
        Math.max(0, (new Date(String(l.first_contacted_at)).getTime() - new Date(String(l.created_at)).getTime()) / 60_000)
      );
      mins.sort((a, b) => a - b);
      const median = mins.length ? mins[Math.floor(mins.length / 2)] : null;
      const avg = mins.length ? mins.reduce((a, b) => a + b, 0) / mins.length : null;
      return {
        track,
        contacted_leads: contacted.length,
        uncontacted_leads: list.length - contacted.length,
        median_minutes: median !== null ? Math.round(median * 10) / 10 : null,
        avg_minutes: avg !== null ? Math.round(avg * 10) / 10 : null,
        p90_minutes: mins.length ? Math.round(mins[Math.floor(mins.length * 0.9)] * 10) / 10 : null,
      };
    });
  }

  if (viewName === "analytics_score_vs_win") {
    const buckets = [
      { label: "80-100", min: 80, max: 100 },
      { label: "60-79", min: 60, max: 79 },
      { label: "40-59", min: 40, max: 59 },
      { label: "0-39", min: 0, max: 39 },
    ];
    return buckets.map((b) => {
      const list = leads.filter((l) => Number(l.score || 0) >= b.min && Number(l.score || 0) <= b.max);
      const won = list.filter((l) => l.stage === "won");
      const lost = list.filter((l) => l.stage === "lost");
      return {
        score_bucket: b.label,
        total_leads: list.length,
        won_leads: won.length,
        lost_leads: lost.length,
        closed_leads: won.length + lost.length,
        win_rate_pct: pct(won.length, won.length + lost.length || list.length),
        avg_won_value_ghs: won.length ? Math.round(won.reduce((s, l) => s + Number(l.est_value_ghs || 0), 0) / won.length) : 0,
      };
    });
  }

  if (viewName === "analytics_weekly_cohorts") {
    return [
      {
        cohort_week: new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10),
        leads_created: leads.length,
        contacted_leads: leads.filter((l) => l.stage !== "new").length,
        quoted_leads: leads.filter((l) => ["quoted", "won"].includes(String(l.stage))).length,
        won_leads: leads.filter((l) => l.stage === "won").length,
        win_rate_pct: pct(leads.filter((l) => l.stage === "won").length, leads.length),
        won_revenue_ghs: leads.filter((l) => l.stage === "won").reduce((s, l) => s + Number(l.est_value_ghs || 0), 0),
      },
    ];
  }

  if (viewName === "analytics_promo_attribution") {
    return ["WELCOME10", "PURE10", "EXPO15"].map((code) => {
      const list = leads.filter((l) => Array.isArray(l.promo_codes) && l.promo_codes.includes(code));
      const won = list.filter((l) => l.stage === "won");
      return {
        promo_code: code,
        leads_count: list.length,
        won_leads: won.length,
        win_rate_pct: pct(won.length, list.length),
        attributed_revenue_ghs: won.reduce((s, l) => s + Number(l.est_value_ghs || 0), 0),
      };
    });
  }

  if (viewName === "analytics_first_touch_campaigns" || viewName === "analytics_last_touch_campaigns") {
    return Array.from(byKey((l) => String(l.utm_campaign || "(direct)")).entries()).map(([campaign, list]) => {
      const won = list.filter((l) => l.stage === "won");
      return {
        utm_campaign: campaign,
        leads_count: list.length,
        won_leads: won.length,
        win_rate_pct: pct(won.length, list.length),
        won_revenue_ghs: won.reduce((s, l) => s + Number(l.est_value_ghs || 0), 0),
      };
    });
  }

  return [];
}

function matchLike(actual: unknown, pattern: string): boolean {
  const hay = String(actual ?? "").toLowerCase();
  const needle = pattern.replace(/^%|%$/g, "").toLowerCase();
  if (pattern.startsWith("%") && pattern.endsWith("%")) return hay.includes(needle);
  if (pattern.startsWith("%")) return hay.endsWith(needle);
  if (pattern.endsWith("%")) return hay.startsWith(needle);
  return hay === needle;
}

function parseOrExpr(expr: string): (row: Row) => boolean {
  // Split top-level commas (outside parentheses)
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of expr) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      parts.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());

  const evalSingle = (clause: string, row: Row): boolean => {
    if (clause.startsWith("and(") && clause.endsWith(")")) {
      const inner = clause.slice(4, -1);
      return inner.split(",").every((c) => evalSingle(c.trim(), row));
    }
    const m = clause.match(/^([^.]+)\.(eq|neq|gt|gte|lt|lte|ilike|is)\.(.+)$/);
    if (!m) return true;
    const [, col, op, rawVal] = m;
    const v = row[col];
    if (op === "is") return rawVal === "null" ? v == null : String(v) === rawVal;
    if (op === "ilike") return matchLike(v, rawVal);
    if (op === "eq") return String(v ?? "") === rawVal;
    if (op === "neq") return String(v ?? "") !== rawVal;
    const numVal = Number(rawVal);
    const numActual = typeof v === "number" ? v : Number(v);
    if (!Number.isNaN(numVal) && !Number.isNaN(numActual) && typeof v === "number") {
      if (op === "gt") return numActual > numVal;
      if (op === "gte") return numActual >= numVal;
      if (op === "lt") return numActual < numVal;
      if (op === "lte") return numActual <= numVal;
    }
    const cmp = String(v ?? "").localeCompare(rawVal);
    if (op === "gt") return cmp > 0;
    if (op === "gte") return cmp >= 0;
    if (op === "lt") return cmp < 0;
    if (op === "lte") return cmp <= 0;
    return true;
  };

  return (row: Row) => parts.some((p) => evalSingle(p, row));
}

export function getDevDemoSupabaseClient(): SupabaseClient {
  const store = getStore();

  function makeBuilder(table: string) {
    let op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
    let payload: Row | Row[] | null = null;
    let selectOpts: { count?: string; head?: boolean } = {};
    const predicates: Array<(r: Row) => boolean> = [];
    const orders: Array<{ col: string; ascending: boolean; nullsFirst?: boolean }> = [];
    let limitN: number | null = null;
    let rangeBounds: [number, number] | null = null;

    const getRows = (): Row[] => {
      if (table.startsWith("analytics_")) {
        return computeAnalyticsView(table, store.tables.leads || []);
      }
      if (!store.tables[table]) store.tables[table] = [];
      return store.tables[table];
    };

    const execute = async () => {
      const rows = getRows();
      const matches = (r: Row) => predicates.every((fn) => fn(r));

      if (op === "insert" || op === "upsert") {
        const items = Array.isArray(payload) ? payload : [payload || {}];
        const inserted: Row[] = [];
        for (const item of items) {
          const rec: Row = {
            id: `00000000-0000-4000-8000-${String(++store.counter).padStart(12, "0")}`,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            ...item,
          };
          if (table === "leads") {
            rec.stage = rec.stage || "new";
            rec.temperature = rec.temperature || "cold";
            rec.score = rec.score ?? 0;
            rec.search_text = `${rec.name || ""} ${rec.company || ""} ${rec.phone || ""} ${rec.email || ""}`;
          }
          rows.push(rec);
          inserted.push({ ...rec });
        }
        return { data: Array.isArray(payload) ? inserted : inserted[0], error: null, count: inserted.length };
      }

      if (op === "update") {
        const matched = rows.filter(matches);
        for (const r of matched) {
          Object.assign(r, payload, { updated_at: new Date().toISOString() });
          if (table === "leads") {
            r.search_text = `${r.name || ""} ${r.company || ""} ${r.phone || ""} ${r.email || ""}`;
          }
        }
        return { data: matched.length ? { ...matched[0] } : null, error: null, count: matched.length };
      }

      if (op === "delete") {
        const kept: Row[] = [];
        let deleted = 0;
        for (const r of rows) {
          if (matches(r)) deleted++;
          else kept.push(r);
        }
        store.tables[table] = kept;
        return { data: null, error: null, count: deleted };
      }

      let matched = rows.filter(matches).map((r) => ({ ...r }));
      const totalCount = matched.length;
      if (orders.length > 0) {
        matched.sort((a, b) => {
          for (const ord of orders) {
            const av = a[ord.col];
            const bv = b[ord.col];
            if (av == null && bv == null) continue;
            if (av == null) return ord.nullsFirst ? -1 : 1;
            if (bv == null) return ord.nullsFirst ? 1 : -1;
            let cmp = 0;
            if (typeof av === "number" && typeof bv === "number") cmp = av - bv;
            else cmp = String(av).localeCompare(String(bv));
            if (cmp !== 0) return ord.ascending ? cmp : -cmp;
          }
          return 0;
        });
      }
      if (rangeBounds) matched = matched.slice(rangeBounds[0], rangeBounds[1] + 1);
      if (limitN !== null) matched = matched.slice(0, limitN);

      return {
        data: selectOpts.head ? null : matched,
        error: null,
        count: selectOpts.count ? totalCount : null,
      };
    };

    const builder = {
      select(_cols?: string, opts?: { count?: string; head?: boolean }) {
        if (opts) selectOpts = opts;
        return builder;
      },
      insert(data: Row | Row[]) { op = "insert"; payload = data; return builder; },
      upsert(data: Row | Row[]) { op = "upsert"; payload = data; return builder; },
      update(data: Row) { op = "update"; payload = data; return builder; },
      delete() { op = "delete"; return builder; },
      eq(col: string, val: unknown) { predicates.push((r) => r[col] === val); return builder; },
      neq(col: string, val: unknown) { predicates.push((r) => r[col] !== val); return builder; },
      gt(col: string, val: unknown) {
        predicates.push((r) =>
          typeof val === "number" ? Number(r[col] ?? -Infinity) > val : String(r[col] ?? "") > String(val)
        );
        return builder;
      },
      gte(col: string, val: unknown) {
        predicates.push((r) =>
          typeof val === "number" ? Number(r[col] ?? -Infinity) >= val : String(r[col] ?? "") >= String(val)
        );
        return builder;
      },
      lt(col: string, val: unknown) {
        predicates.push((r) =>
          typeof val === "number" ? Number(r[col] ?? Infinity) < val : String(r[col] ?? "") < String(val)
        );
        return builder;
      },
      lte(col: string, val: unknown) {
        predicates.push((r) =>
          typeof val === "number" ? Number(r[col] ?? Infinity) <= val : String(r[col] ?? "") <= String(val)
        );
        return builder;
      },
      ilike(col: string, pattern: string) {
        predicates.push((r) => matchLike(r[col], pattern));
        return builder;
      },
      is(col: string, val: unknown) {
        predicates.push((r) => (val === null ? r[col] == null : r[col] === val));
        return builder;
      },
      in(col: string, vals: unknown[]) {
        predicates.push((r) => vals.includes(r[col]));
        return builder;
      },
      not(col: string, operator: string, val: unknown) {
        if (operator === "in" && typeof val === "string") {
          const list = val.replace(/^\(|\)$/g, "").split(",").map((s) => s.trim().replace(/^"|"$/g, ""));
          predicates.push((r) => !list.includes(String(r[col] ?? "")));
        } else if (operator === "is" && val === null) {
          predicates.push((r) => r[col] != null);
        }
        return builder;
      },
      or(expr: string) {
        predicates.push(parseOrExpr(expr));
        return builder;
      },
      order(col: string, opts?: { ascending?: boolean; nullsFirst?: boolean }) {
        orders.push({ col, ascending: opts?.ascending !== false, nullsFirst: opts?.nullsFirst });
        return builder;
      },
      limit(n: number) { limitN = n; return builder; },
      range(from: number, to: number) { rangeBounds = [from, to]; return builder; },
      async maybeSingle() {
        const res = await execute();
        if (Array.isArray(res.data)) return { data: res.data[0] || null, error: res.error };
        return res;
      },
      async single() {
        const res = await execute();
        if (Array.isArray(res.data)) return { data: res.data[0] || null, error: res.error };
        return res;
      },
      then(resolve: (v: unknown) => void, reject: (e: unknown) => void) {
        return execute().then(resolve, reject);
      },
    };
    return builder;
  }

  return {
    from(table: string) {
      return makeBuilder(table);
    },
  } as unknown as SupabaseClient;
}
