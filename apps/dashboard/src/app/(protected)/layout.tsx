import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE, verifySessionToken } from "@amolos/security";
import LogoutButton from "./logout-button";

const NAV = [
  ["/dashboard", "Dashboard"],
  ["/autopilot", "Autopilot ▶"],
  ["/campaigns", "Campaigns"],
  ["/content", "Content"],
  ["/submissions", "Submissions"],
  ["/rewards", "Rewards"],
  ["/analytics", "Analytics"],
  ["/credentials", "Credentials"],
  ["/accounts", "Accounts"],
  ["/integrations", "Integrations"],
  ["/agent", "Agent"],
  ["/tasks", "Tasks"],
  ["/human-checkpoints", "Checkpoints"],
  ["/notifications", "Notifications"],
  ["/logs", "Logs"],
  ["/settings", "Settings"],
] as const;

export default async function ProtectedLayout({ children }: { children: React.ReactNode }) {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const secret = process.env.AUTH_SECRET;
  const payload = token && secret ? await verifySessionToken(secret, token) : null;
  if (!payload) redirect("/login");

  return (
    <div className="layout">
      <aside className="sidebar">
        <h2>AmolOS Agent</h2>
        <nav>
          {NAV.map(([href, label]) => (
            <Link key={href} href={href}>{label}</Link>
          ))}
        </nav>
        <div style={{ marginTop: 24, color: "var(--muted)", fontSize: 12, padding: "0 10px" }}>
          Signed in as <strong>{payload.username}</strong>
        </div>
        <LogoutButton />
      </aside>
      <main className="main">{children}</main>
    </div>
  );
}
