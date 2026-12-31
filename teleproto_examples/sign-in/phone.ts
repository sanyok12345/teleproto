import { StoreSession } from "teleproto/sessions";
import { ask, newClient } from "../client.ts";

const client = newClient(new StoreSession("sessions/user"));

await client.start({
    phoneNumber: () => ask("Phone: "),
    phoneCode: (_, info) => ask(`Code (${info?.type}): `),
    password: (hint) => ask(`Cloud password (${hint}): `),
    emailAddress: () => ask("Login email: "),
    emailVerification: () => ask("Code from the email: "),
    onError: console.error,
});

const me = await client.getMe();
console.log(`Hello, ${me.firstName}`);

await client.disconnect();
