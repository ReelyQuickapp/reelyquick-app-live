# Google Play reviewer access

Google Play reviewers can unlock Pro without paying. They open **Already Pro? Restore with recovery code** and enter a reviewer access code. The live code and its hash stay out of this repository.

Reviewer sessions last 14 days, use the Starter feature set, and allow 5 AI transitions per calendar month. Billing portal access is not available for these sessions.

## Generate a code

Use the same shape as a purchase recovery code: `RQ-` plus 10 characters from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`. The restore form rejects any other shape.

Run this locally. It prints the plaintext code for Play Console review notes, and the SHA-256 hash for Netlify. Do not commit either value.

```bash
node --input-type=module -e '
import { createHash, randomBytes } from "node:crypto";
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const body = [...randomBytes(10)].map((b) => alphabet[b % alphabet.length]).join("");
const code = `RQ-${body}`;
const hash = createHash("sha256").update(code).digest("hex");
console.log("Play Console review code (keep private):");
console.log(code);
console.log("REVIEW_ACCESS_CODE_HASH:");
console.log(hash);
'
```

The app uppercases and trims the entered code before hashing, so store the hash of the uppercase `RQ-…` form.

## Enable it in Netlify

1. Open the ReelyQuick site in the Netlify UI.
2. Add environment variable `REVIEW_ACCESS_CODE_HASH` with the hex hash from the command above.
3. Make the variable available to Functions. Include Deploy Previews if you want to test a preview build.
4. Redeploy so the functions pick up the new value.

Optional: `REVIEW_ACCESS_NOT_BEFORE` is a millisecond Unix timestamp. Reviewer tokens issued at or before that time are rejected. New restores after that time still work while the hash remains set.

If `REVIEW_ACCESS_CODE_HASH` is unset, restore behaves exactly as it does for paid recovery codes.

## Revoke reviewer access

- **Cut off every reviewer session immediately:** delete `REVIEW_ACCESS_CODE_HASH` in Netlify and redeploy if the platform requires it for functions to see the change. Existing review tokens stop working as soon as the variable is gone.
- **Invalidate old sessions but keep review open:** set `REVIEW_ACCESS_NOT_BEFORE` to the current time in milliseconds, then give reviewers a fresh restore if needed.
- **Rotate the code:** generate a new code and hash, replace `REVIEW_ACCESS_CODE_HASH`, and update Play Console review notes.

Never paste the plaintext code or hash into git, pull requests, or this documentation.
