import { getIronSession } from "iron-session";
import { cookies, headers } from "next/headers";
import { currentUser, verify, type SessionData } from "./auth";
import { sessionOptionsFor } from "./session";

const opts = async () => sessionOptionsFor((await headers()).get("x-forwarded-proto"));

/** For app/ route handlers. */
export async function getVerifiedSession() {
  return verify(await getIronSession<SessionData>(await cookies(), await opts()));
}

/** For server components, which can't change cookies: same check, but leaves a stale cookie alone. */
export async function getPageSession(): Promise<SessionData> {
  const session = await getIronSession<SessionData>(await cookies(), await opts());
  const user = session.user ? currentUser(session.user) : null;
  return user ? { user } : {};
}
