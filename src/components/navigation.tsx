"use client";
import { Link } from "react-router";
import { useLocation } from "react-router";
import { useState } from "react";
export function Navigation() {
  const path = useLocation().pathname.replace(/\/+$/, "") || "/";
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function logout() {
    setBusy(true);
    try {
      const response = await fetch("/api/auth/sign-out", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!response.ok) throw new Error();
      window.location.replace("/login");
    } catch {
      setError("Could not sign out. Please try again.");
      setBusy(false);
    }
  }
  return (
    <>
      <header className="site-header">
        <Link className="wordmark" to="/" aria-label="Webcards home">
          <span className="brand-icon" aria-hidden="true">
            w.
          </span>
          webcards
        </Link>
        <nav aria-label="Main navigation">
          {[
            ["/", "Translate"],
            ["/list", "My list"],
            ["/today", "Today"],
          ].map(([href, label]) => (
            <Link
              key={href}
              to={href}
              aria-current={
                path === href || (href === "/list" && path.startsWith("/list/"))
                  ? "page"
                  : undefined
              }
            >
              {label}
            </Link>
          ))}
        </nav>
        <button
          className="text-button sign-out"
          disabled={busy}
          onClick={logout}
        >
          {busy ? "Signing out..." : "Sign out"}
        </button>
      </header>
      {error && (
        <p role="alert" className="error-banner">
          {error}
        </p>
      )}
    </>
  );
}
