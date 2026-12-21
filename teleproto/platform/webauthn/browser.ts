import type {
    PasskeyAssertionJSON,
    PasskeyCreationOptionsJSON,
    PasskeyCredentialDescriptorJSON,
    PasskeyRegistrationJSON,
    PasskeyRequestOptionsJSON,
} from "./types";

function container(): CredentialsContainer | undefined {
    return (globalThis as { navigator?: { credentials?: CredentialsContainer } }).navigator?.credentials;
}

function credentials(): CredentialsContainer {
    const credentials = container();
    if (!credentials) throw new Error("WebAuthn is not available in this environment: pass the passkeyAuthenticator client option");
    return credentials;
}

function decode(value: string): ArrayBuffer {
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)).buffer;
}

function encode(value: ArrayBuffer): string {
    return btoa(String.fromCharCode(...new Uint8Array(value)))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
}

function descriptors(list: readonly PasskeyCredentialDescriptorJSON[] | undefined): PublicKeyCredentialDescriptor[] | undefined {
    return list?.map((item) => ({ ...item, id: decode(item.id), type: "public-key" }) as PublicKeyCredentialDescriptor);
}

function publicKeyCredential(credential: Credential | null): PublicKeyCredential {
    if (!credential) throw new Error("The authenticator returned no passkey");
    return credential as PublicKeyCredential;
}

export function available(): boolean {
    return "PublicKeyCredential" in globalThis && !!container();
}

export async function getAssertion(options: PasskeyRequestOptionsJSON): Promise<PasskeyAssertionJSON> {
    const publicKey = {
        ...options,
        challenge: decode(options.challenge),
        allowCredentials: descriptors(options.allowCredentials),
    } as PublicKeyCredentialRequestOptions;
    const credential = publicKeyCredential(await credentials().get({ publicKey }));
    const response = credential.response as AuthenticatorAssertionResponse;
    return {
        id: credential.id,
        rawId: encode(credential.rawId),
        type: credential.type,
        response: {
            clientDataJSON: encode(response.clientDataJSON),
            authenticatorData: encode(response.authenticatorData),
            signature: encode(response.signature),
            userHandle: response.userHandle ? encode(response.userHandle) : null,
        },
        authenticatorAttachment: credential.authenticatorAttachment,
    };
}

export async function createCredential(options: PasskeyCreationOptionsJSON): Promise<PasskeyRegistrationJSON> {
    const publicKey = {
        ...options,
        user: { ...options.user, id: decode(options.user.id) },
        challenge: decode(options.challenge),
        excludeCredentials: descriptors(options.excludeCredentials),
    } as PublicKeyCredentialCreationOptions;
    const credential = publicKeyCredential(await credentials().create({ publicKey }));
    const response = credential.response as AuthenticatorAttestationResponse;
    return {
        id: credential.id,
        rawId: encode(credential.rawId),
        type: credential.type,
        response: {
            clientDataJSON: encode(response.clientDataJSON),
            attestationObject: encode(response.attestationObject),
            transports: response.getTransports?.() ?? [],
        },
        authenticatorAttachment: credential.authenticatorAttachment,
    };
}
