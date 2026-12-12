/**
 * Operator fallback: print a one-time password-reset link for an account.
 *
 *   npm run reset-link -- someone@example.com
 *
 * For whoever runs the server, when the person has no recovery code and email
 * isn't set up. Run it on the server, check it's really them asking, and give
 * them the link privately. The link works once, for 15 minutes, and using it
 * signs the account out everywhere else. Nothing is logged.
 */
import { loadConfig } from "../src/config.ts";
import { openDatabase } from "../src/db.ts";
import { issueResetToken } from "../src/auth/recovery.ts";

const LINK_MINUTES = 15;

const email = process.argv[2]?.trim().toLowerCase();
if (!email) {
  console.error("Usage: npm run reset-link -- someone@example.com");
  process.exit(1);
}
const config = loadConfig();
const db = openDatabase(config.dataDir);
const user = db.prepare<[string], { id: string }>("SELECT id FROM users WHERE email = ?").get(email);
if (!user) {
  console.error(`No account with the email ${email}.`);
  db.close();
  process.exit(1);
}
const token = issueResetToken(db, user.id, LINK_MINUTES);
db.close();
console.log(`One-time reset link for ${email} (works once, for ${LINK_MINUTES} minutes):\n\n${config.publicUrl}/reset-password#token=${token}\n`);
