"use client";

import { useTransition } from "react";
import { markAllNotificationsReadAction, markNotificationReadAction } from "@/app/actions";

export function MarkNotificationReadButton({ id }: { id: string }) {
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      className="btn ghost"
      style={{ padding: "4px 10px", fontSize: 12 }}
      disabled={pending}
      onClick={() => start(() => { void markNotificationReadAction(id); })}
    >
      {pending ? "…" : "Mark read"}
    </button>
  );
}

export function MarkAllReadButton({ disabled }: { disabled?: boolean }) {
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      className="btn ghost"
      disabled={pending || disabled}
      onClick={() => start(() => { void markAllNotificationsReadAction(); })}
    >
      {pending ? "Clearing…" : "Mark all read"}
    </button>
  );
}
