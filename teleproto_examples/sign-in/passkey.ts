import { WebAuthnEmulator, AuthenticatorEmulator, PasskeysCredentialsFileRepository } from "nid-webauthn-emulator";
import type { PasskeyAuthenticator } from "teleproto";
import { MemorySession } from "teleproto/sessions";
import { ask, newClient, startUser } from "../client.ts";

const credentialsRepository = new PasskeysCredentialsFileRepository("sessions/passkeys");
const device = new WebAuthnEmulator(new AuthenticatorEmulator({ credentialsRepository }));

const passkeyAuthenticator: PasskeyAuthenticator = {
    createCredential: async (options: any) => device.createJSON("https://telegram.org", options),
    getAssertion: async (options: any) => device.getJSON("https://telegram.org", options),
};

if (!credentialsRepository.loadCredentials().length) {
    const client = await startUser(passkeyAuthenticator);
    const passkey = await client.addPasskey();
    console.log(`Added ${passkey.name}`);
    await client.disconnect();
}

const client = newClient(new MemorySession(), passkeyAuthenticator);
await client.connect();

const me = await client.signInWithPasskey({ password: (hint) => ask(`Cloud password (${hint}): `) });
console.log(`Hello, ${me.firstName}. No code was needed`);

await client.logOut();
