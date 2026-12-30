import { Api } from "../../tl";
import type { EmailVerificationOptions, EmailVerificationResult } from "../methods/auth";
import type { TelegramClient } from "../TelegramClient";

/** Result of `sendVerifyEmailCode`. */
export interface SentEmailCodeResult {
    /** The masked email address the code was sent to. */
    emailPattern: string;
    /** The length of the code. */
    length: number;
}

/** Result of `verifyEmail`. */
export interface EmailVerifiedLoginResult {
    /** The verified email address. */
    email: string;
    /** The login code Telegram sent next, to continue with the phone number. */
    sentCode: Api.auth.TypeSentCode;
}

export function emailCodeOptions(type: Api.auth.SentCodeTypeEmailCode): EmailVerificationOptions {
    return {
        googleSigninAllowed: type.googleSigninAllowed,
        appleSigninAllowed: type.appleSigninAllowed,
        emailPattern: type.emailPattern,
        codeLength: type.length,
        resetAvailablePeriod: type.resetAvailablePeriod,
        resetPendingDate: type.resetPendingDate,
    };
}

export function toEmailVerification(verification: EmailVerificationResult): Api.TypeEmailVerification {
    if (typeof verification === "string") return new Api.EmailVerificationCode({ code: verification.trim() });
    switch (verification?.type) {
        case "code":
            return new Api.EmailVerificationCode({ code: verification.code });
        case "google":
            return new Api.EmailVerificationGoogle({ token: verification.token });
        case "apple":
            return new Api.EmailVerificationApple({ token: verification.token });
    }
    throw new Error('emailVerification must return the code as a string, or { type: "google" | "apple", token }');
}

/** @hidden */
export async function sendVerifyEmailCode(
    client: TelegramClient,
    phoneNumber: string,
    phoneCodeHash: string,
    email: string
): Promise<SentEmailCodeResult> {
    const purpose = new Api.EmailVerifyPurposeLoginSetup({ phoneNumber, phoneCodeHash });
    const { emailPattern, length } = await client.invoke(new Api.account.SendVerifyEmailCode({ purpose, email }));
    return { emailPattern, length };
}

/** @hidden */
export async function verifyEmail(
    client: TelegramClient,
    phoneNumber: string,
    phoneCodeHash: string,
    verification: EmailVerificationResult
): Promise<EmailVerifiedLoginResult> {
    const purpose = new Api.EmailVerifyPurposeLoginSetup({ phoneNumber, phoneCodeHash });
    const request = new Api.account.VerifyEmail({ purpose, verification: toEmailVerification(verification) });
    const result = await client.invoke(request);
    if (!(result instanceof Api.account.EmailVerifiedLogin)) {
        throw new Error("Expected EmailVerifiedLogin but got " + result.className);
    }
    return { email: result.email, sentCode: result.sentCode };
}

/** @hidden */
export async function resetLoginEmail(
    client: TelegramClient,
    phoneNumber: string,
    phoneCodeHash: string
): Promise<Api.auth.TypeSentCode> {
    return client.invoke(new Api.auth.ResetLoginEmail({ phoneNumber, phoneCodeHash }));
}
