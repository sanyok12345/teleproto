import type {
    PasskeyAssertionJSON,
    PasskeyCreationOptionsJSON,
    PasskeyRegistrationJSON,
    PasskeyRequestOptionsJSON,
} from "./types";

function unavailable(): Error {
    return new Error("WebAuthn is not available in this environment: pass the passkeyAuthenticator client option");
}

export function available(): boolean {
    return false;
}

export function getAssertion(_options: PasskeyRequestOptionsJSON): Promise<PasskeyAssertionJSON> {
    return Promise.reject(unavailable());
}

export function createCredential(_options: PasskeyCreationOptionsJSON): Promise<PasskeyRegistrationJSON> {
    return Promise.reject(unavailable());
}
