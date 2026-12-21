import type bigInt from "big-integer";
import { Api } from "../../tl";
import * as utils from "../../Utils";
import { Buffer, webauthn } from "../../platform";
import type {
    PasskeyAssertionJSON,
    PasskeyAuthenticator,
    PasskeyCreationOptionsJSON,
    PasskeyRegistrationJSON,
    PasskeyRequestOptionsJSON,
} from "../../platform/webauthn";
import type { UserPasswordAuthParams } from "./auth";
import type { TelegramClient } from "../TelegramClient";

export type PasskeyAuthParams = Partial<UserPasswordAuthParams>;

interface PasskeyLogin {
    dcId: number;
    authKeyId?: bigInt.BigInteger;
}

const logins = new WeakMap<TelegramClient, PasskeyLogin>();

function authenticator(client: TelegramClient): PasskeyAuthenticator {
    const authenticator = client.passkeyAuthenticator ?? (webauthn.available() ? webauthn : undefined);
    if (!authenticator) {
        throw new Error("WebAuthn is not available in this environment: pass the passkeyAuthenticator client option");
    }
    return authenticator;
}

function bytes(base64url: string): Buffer {
    return Buffer.from(base64url.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

function clientData(clientDataJSON: string): Api.DataJSON {
    return new Api.DataJSON({ data: bytes(clientDataJSON).toString("utf8") });
}

function parseOptions(options: Api.TypeDataJSON) {
    const parsed = JSON.parse(options.data);
    return parsed?.publicKey ?? parsed;
}

function userDcId(userHandle: Buffer): number | undefined {
    const match = /^(\d+):-?\d+$/.exec(userHandle.toString("utf8"));
    return match ? Number(match[1]) : undefined;
}

function signedIn(client: TelegramClient, user: Api.TypeUser): Api.User {
    const self = user as Api.User;
    logins.delete(client);
    client._bot = self.bot;
    client._premium = !!self.premium;
    client._selfInputPeer = utils.getInputPeer(self, false) as Api.InputPeerUser;
    client._log.info("Signed in successfully as " + utils.getDisplayName(self));
    return self;
}

/** @hidden */
export async function initPasskeyLogin(client: TelegramClient): Promise<PasskeyRequestOptionsJSON> {
    const { options } = await client.invoke(
        new Api.auth.InitPasskeyLogin({ apiId: client.apiId, apiHash: client.apiHash })
    );
    logins.set(client, { dcId: client.session.dcId, authKeyId: client.session.authKey?.keyId });
    return parseOptions(options);
}

/** @hidden */
export async function finishPasskeyLogin(
    client: TelegramClient,
    assertion: PasskeyAssertionJSON,
    authParams: PasskeyAuthParams = {}
): Promise<Api.User> {
    const init = logins.get(client) ?? { dcId: client.session.dcId, authKeyId: client.session.authKey?.keyId };
    const { response } = assertion;
    const userHandle = bytes(response.userHandle ?? "");
    const dcId = userDcId(userHandle) ?? client.session.dcId;
    if (dcId !== client.session.dcId) await client._switchDC(dcId);
    const fromInitDc = dcId !== init.dcId;
    let authorization: Api.auth.TypeAuthorization;
    try {
        authorization = await client.invoke(
            new Api.auth.FinishPasskeyLogin({
                credential: new Api.InputPasskeyCredentialPublicKey({
                    id: assertion.id,
                    rawId: assertion.rawId,
                    response: new Api.InputPasskeyResponseLogin({
                        clientData: clientData(response.clientDataJSON),
                        authenticatorData: bytes(response.authenticatorData),
                        signature: bytes(response.signature),
                        userHandle: userHandle as unknown as string,
                    }),
                }),
                fromDcId: fromInitDc ? init.dcId : undefined,
                fromAuthKeyId: fromInitDc ? init.authKeyId : undefined,
            })
        );
    } catch (err: any) {
        if (err?.errorMessage !== "SESSION_PASSWORD_NEEDED") throw err;
        const user = await client.signInWithPassword(
            { apiId: client.apiId, apiHash: client.apiHash },
            {
                password: authParams.password,
                onError:
                    authParams.onError ??
                    ((error) => {
                        throw error;
                    }),
            }
        );
        return signedIn(client, user);
    }
    if (authorization instanceof Api.auth.AuthorizationSignUpRequired) {
        throw new Error("The account bound to this passkey does not exist");
    }
    return signedIn(client, authorization.user);
}

/** @hidden */
export async function signInWithPasskey(
    client: TelegramClient,
    authParams?: PasskeyAuthParams
): Promise<Api.User> {
    const passkeys = authenticator(client);
    const options = await initPasskeyLogin(client);
    return finishPasskeyLogin(client, await passkeys.getAssertion(options), authParams);
}

/** @hidden */
export async function initPasskeyRegistration(client: TelegramClient): Promise<PasskeyCreationOptionsJSON> {
    const { options } = await client.invoke(new Api.account.InitPasskeyRegistration());
    return parseOptions(options);
}

/** @hidden */
export async function registerPasskey(
    client: TelegramClient,
    registration: PasskeyRegistrationJSON
): Promise<Api.Passkey> {
    return client.invoke(
        new Api.account.RegisterPasskey({
            credential: new Api.InputPasskeyCredentialPublicKey({
                id: registration.id,
                rawId: registration.rawId,
                response: new Api.InputPasskeyResponseRegister({
                    clientData: clientData(registration.response.clientDataJSON),
                    attestationData: bytes(registration.response.attestationObject),
                }),
            }),
        })
    );
}

/** @hidden */
export async function addPasskey(client: TelegramClient): Promise<Api.Passkey> {
    const passkeys = authenticator(client);
    const options = await initPasskeyRegistration(client);
    return registerPasskey(client, await passkeys.createCredential(options));
}

/** @hidden */
export async function getPasskeys(client: TelegramClient): Promise<Api.Passkey[]> {
    const { passkeys } = await client.invoke(new Api.account.GetPasskeys());
    return passkeys;
}

/** @hidden */
export async function deletePasskey(client: TelegramClient, id: string): Promise<boolean> {
    return client.invoke(new Api.account.DeletePasskey({ id }));
}
