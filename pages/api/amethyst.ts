import type { NextApiRequest, NextApiResponse } from "next";
import { answerAccounts, MAX_ACCOUNTS_BODY } from "../../lib/accountsCore";
import { managed } from "../../lib/amethystAccounts";
import { SSO_APP, ssoConfig } from "../../lib/sso";

// The signature covers the exact bytes, so the body is read here rather than parsed first.
export const config = { api: { bodyParser: false } };

/** Amethyst managing ComicOrbit's accounts, signed with the shared secret instead of a login. See lib/accountsCore.ts. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).end();
  const parts: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_ACCOUNTS_BODY) return res.status(413).json({ message: "That's too large" });
    parts.push(c as Buffer);
  }
  const { status, json } = answerAccounts(ssoConfig()?.secret, SSO_APP, req.headers["x-amethyst"], Buffer.concat(parts).toString("utf8"), managed);
  res.setHeader("Cache-Control", "no-store");
  res.status(status).json(json);
}
