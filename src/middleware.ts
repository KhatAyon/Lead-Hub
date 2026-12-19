import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { isAdminOnlyRoute, resolveStaffRole } from "@/lib/supabase/roles";

export async function middleware(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const requestId = request.headers.get("x-request-id")?.trim() || crypto.randomUUID();
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-request-id", requestId);

  const isPublic =
    path.startsWith("/login") ||
    path === "/privacy" ||
    path === "/wholesale" ||
    path === "/gifting" ||
    path === "/manufacturers" ||
    path === "/beekeeping" ||
    path === "/purity-guide" ||
    path === "/refill" ||
    path.startsWith("/lp/") ||
    path.startsWith("/book/") ||
    path.startsWith("/proposal/") ||
    path === "/landing.js" ||
    path.startsWith("/qr/") ||
    path.startsWith("/unsubscribe/") ||
    path === "/api/health" ||
    path === "/api/cron/sequences" ||
    path === "/api/cron/firestore-sync" ||
    path === "/api/cron/worker" ||
    path === "/api/approvals/action" ||
    path === "/api/webhooks/arkesel" ||
    path === "/api/webhooks/resend" ||
    path === "/api/webhooks/whatsapp" ||
    path === "/api/webhooks/telegram" ||
    path === "/api/webhooks/automation" ||
    path === "/api/webhooks/paystack" ||
    path.startsWith("/api/v1/") ||
    path.startsWith("/api/public") ||
    path.startsWith("/_next") ||
    path === "/honeybot.js" ||
    path === "/favicon.ico";
  if (isPublic) {
    const res = NextResponse.next({ request: { headers: requestHeaders } });
    res.headers.set("x-request-id", requestId);
    return res;
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey) {
    // Local development preview mode (never active in production)
    if (process.env.NODE_ENV === "development" && request.cookies.get("hp_dev_session")?.value === "1") {
      const res = NextResponse.next({ request: { headers: requestHeaders } });
      res.headers.set("x-request-id", requestId);
      return res;
    }
    if (path.startsWith("/api/")) {
      const res = NextResponse.json({ error: "unauthorized" }, { status: 401 });
      res.headers.set("x-request-id", requestId);
      return res;
    }
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    const res = NextResponse.redirect(url);
    res.headers.set("x-request-id", requestId);
    return res;
  }

  let response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("x-request-id", requestId);

  const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list: { name: string; value: string; options: CookieOptions }[]) => {
        list.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request: { headers: requestHeaders } });
        response.headers.set("x-request-id", requestId);
        list.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  const { data } = await supabase.auth.getUser();
  if (!data.user) {
    if (path.startsWith("/api/")) {
      const res = NextResponse.json({ error: "unauthorized" }, { status: 401 });
      res.headers.set("x-request-id", requestId);
      return res;
    }
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    const res = NextResponse.redirect(url);
    res.headers.set("x-request-id", requestId);
    return res;
  }

  const role = await resolveStaffRole(supabase, data.user);
  if (!role) {
    if (path.startsWith("/api/")) {
      const res = NextResponse.json({ error: "forbidden" }, { status: 403 });
      res.headers.set("x-request-id", requestId);
      return res;
    }
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("error", "unauthorized");
    const res = NextResponse.redirect(url);
    res.headers.set("x-request-id", requestId);
    return res;
  }

  // Enforce admin-only pages: agents cannot view /audit, /sequences, /import, /embed, or /analytics
  if (role === "agent" && isAdminOnlyRoute(path)) {
    const url = request.nextUrl.clone();
    url.pathname = "/my-leads";
    const res = NextResponse.redirect(url);
    res.headers.set("x-request-id", requestId);
    return res;
  }

  return response;
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
