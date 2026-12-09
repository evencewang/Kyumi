# Kyumi sign-in

Configure your SMTP relay and public HTTPS origin in the [self-hosting guide](../../../self-host/README.md#install). Kyumi's identity process sends the mail and stores account and session data in PostgreSQL.

- **Create account** sends a single-use confirmation link and a six-digit code. The user sets a name and password after verification.
- **Sign in** accepts a password or a link sent to an existing account.
- **Forgot password** sends a recovery link. Saving a replacement password revokes other sessions.
- **Invite** returns a newly signed-in or newly registered user to the organization invitation. The account's confirmed email must match the invite.

Links and codes expire after 15 minutes. Request a new one if a link has expired or already been used. Check the deployment's public URL and SMTP sender if the message fails to arrive or links go to the wrong origin.

The browser sends auth requests to its own origin. The API checks signed access tokens and confirms that the session is still active. [Browser auth client](../../lib/auth-client.ts) · [Identity service](../../../backend/app/identity.py)
