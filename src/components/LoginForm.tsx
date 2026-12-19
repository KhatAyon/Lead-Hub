"use client";

import { useRef, useState } from "react";

type LoginFormProps = {
  action: (formData: FormData) => void | Promise<void>;
  devCredentials?: { email: string; password: string } | null;
};

export default function LoginForm({ action, devCredentials = null }: LoginFormProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const submitRef = useRef<HTMLButtonElement | null>(null);

  const handleAutoFill = () => {
    if (!devCredentials) return;
    setEmail(devCredentials.email);
    setPassword(devCredentials.password);
    submitRef.current?.focus();
  };

  return (
    <form action={action}>
      <label htmlFor="login-email">Email Address</label>
      <input
        id="login-email"
        name="email"
        type="email"
        required
        autoComplete="email"
        suppressHydrationWarning
        placeholder="staff@thehoneypalaceafrica.com"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
      />
      <label htmlFor="login-password">Password</label>
      <input
        id="login-password"
        name="password"
        type="password"
        required
        autoComplete="current-password"
        suppressHydrationWarning
        placeholder="Enter your password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <div style={{ marginTop: 18, display: "grid", gap: 8 }}>
        <button ref={submitRef} className="btn" type="submit" style={{ width: "100%", padding: "11px 16px" }}>
          Sign In
        </button>
        {devCredentials && (
          <button
            type="button"
            className="btn ghost"
            onClick={handleAutoFill}
            style={{ width: "100%", padding: "10px 16px" }}
          >
            Auto-fill login details
          </button>
        )}
      </div>
    </form>
  );
}
