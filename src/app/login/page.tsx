import { signIn } from "../actions";
import LoginForm from "@/components/LoginForm";
import { getDevLoginCredentials, isDevDemoMode } from "@/lib/dev-demo";

function getDevCredentials(): { email: string; password: string } | null {
  if (process.env.NODE_ENV === "production") return null;
  return getDevLoginCredentials();
}

export default async function Login({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const sp = await searchParams;
  const devCredentials = getDevCredentials();
  const devDemo = isDevDemoMode();
  return (
    <div className="login-page">
      <div className="login">
        <div className="login-header">
          <div className="login-emblem" aria-hidden="true">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinejoin="round">
              <polygon points="12 2 21 7 21 17 12 22 3 17 3 7 12 2" />
              <polygon points="12 7.5 16.5 10 16.5 14 12 16.5 7.5 14 7.5 10 12 7.5" fill="currentColor" stroke="none" />
            </svg>
          </div>
          <h1>Honey Palace Leads</h1>
          <p className="login-subtitle">Staff Workspace Portal</p>
        </div>
        {sp.error === "unauthorized" ? (
          <div className="alert">Your account does not have staff access. Contact an administrator.</div>
        ) : sp.error === "config" ? (
          <div className="alert">Supabase environment variables are not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.</div>
        ) : sp.error ? (
          <div className="alert">Invalid email or password.</div>
        ) : null}
        {devDemo && (
          <p className="small muted" style={{ marginTop: 0, marginBottom: 12, textAlign: "center" }}>
            Local preview mode (12 seeded Ghanaian leads). Click <strong>Auto-fill login details</strong> then <strong>Sign In</strong>.
          </p>
        )}
        <LoginForm action={signIn} devCredentials={devCredentials} />
      </div>
    </div>
  );
}
