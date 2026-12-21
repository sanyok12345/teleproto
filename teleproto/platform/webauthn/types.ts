export interface PasskeyCredentialDescriptorJSON {
    readonly id: string;
    readonly type: string;
    readonly transports?: readonly string[];
}

export interface PasskeyRequestOptionsJSON {
    readonly challenge: string;
    readonly timeout?: number;
    readonly rpId?: string;
    readonly allowCredentials?: readonly PasskeyCredentialDescriptorJSON[];
    readonly userVerification?: string;
    readonly hints?: readonly string[];
    readonly extensions?: Readonly<Record<string, unknown>>;
}

export interface PasskeyCreationOptionsJSON {
    readonly rp: { readonly id?: string; readonly name: string };
    readonly user: { readonly id: string; readonly name: string; readonly displayName: string };
    readonly challenge: string;
    readonly pubKeyCredParams: readonly { readonly type: string; readonly alg: number }[];
    readonly timeout?: number;
    readonly excludeCredentials?: readonly PasskeyCredentialDescriptorJSON[];
    readonly authenticatorSelection?: Readonly<Record<string, unknown>>;
    readonly hints?: readonly string[];
    readonly attestation?: string;
    readonly extensions?: Readonly<Record<string, unknown>>;
}

export interface PasskeyAssertionJSON {
    readonly id: string;
    readonly rawId: string;
    readonly type: string;
    readonly response: {
        readonly clientDataJSON: string;
        readonly authenticatorData: string;
        readonly signature: string;
        readonly userHandle?: string | null;
    };
    readonly authenticatorAttachment?: string | null;
    readonly clientExtensionResults?: Readonly<Record<string, unknown>>;
}

export interface PasskeyRegistrationJSON {
    readonly id: string;
    readonly rawId: string;
    readonly type: string;
    readonly response: {
        readonly clientDataJSON: string;
        readonly attestationObject: string;
        readonly transports?: readonly string[];
    };
    readonly authenticatorAttachment?: string | null;
    readonly clientExtensionResults?: Readonly<Record<string, unknown>>;
}

export interface PasskeyAuthenticator {
    getAssertion(options: PasskeyRequestOptionsJSON): Promise<PasskeyAssertionJSON>;
    createCredential(options: PasskeyCreationOptionsJSON): Promise<PasskeyRegistrationJSON>;
}

export interface WebAuthn extends PasskeyAuthenticator {
    available(): boolean;
}
