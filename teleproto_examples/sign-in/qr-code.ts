import { StoreSession } from "teleproto/sessions";
import { renderUnicodeCompact } from "uqr";
import { ask, newClient } from "../client.ts";

const client = newClient(new StoreSession("sessions/user"));
await client.connect();

if (!(await client.checkAuthorization())) {
    const { apiId, apiHash } = client;
    await client.signInUserWithQrCode({ apiId, apiHash }, {
        qrCode: async ({ url }) => {
            console.log(renderUnicodeCompact(url));
            console.log("Scan it on your phone: Settings, Devices, Link Desktop Device");
        },
        password: (hint) => ask(`Cloud password (${hint}): `),
        onError: console.error,
    });
}

const me = await client.getMe();
console.log(`Hello, ${me.firstName}`);

await client.disconnect();
