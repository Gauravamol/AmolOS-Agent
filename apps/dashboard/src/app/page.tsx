import { redirect } from "next/navigation";

/**
 * Root redirect: the preview entry URL is `/` — send visitors to the
 * dashboard (middleware bounces unauthenticated users to /login first,
 * so this page is only reached with a valid session).
 */
export default function RootPage() {
  redirect("/dashboard");
}
