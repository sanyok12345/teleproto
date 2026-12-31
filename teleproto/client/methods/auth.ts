import { Api } from "../../tl";
import * as utils from "../../Utils";
import type { RPCError } from "../../errors";
import { computeCheck } from "../../Password";
import { KeyDestruction } from "../../network/dc/authorization/KeyDestruction";
import type { TelegramClient } from "../TelegramClient";
import { savedAddress } from "../connection/savedSession";
import { beforeRetry } from "../beforeRetry";
import { pause } from "../pause";
import { rememberSelf } from "../rememberSelf";
import { errorMessageOf, reportFailure } from "../signIn/failures";
import { preferSms, requestCode } from "../signIn/loginCode";
import { emailCodeOptions } from "../signIn/loginEmail";
import { PhoneSignIn, QrCodeWanted, RestartSignIn } from "../signIn/PhoneSignIn";
import { QrCodeSignIn } from "../signIn/QrCodeSignIn";
import { Buffer } from "../../platform";

export {
    sendVerifyEmailCode,
    verifyEmail,
    resetLoginEmail,
    type SentEmailCodeResult,
    type EmailVerifiedLoginResult,
} from "../signIn/loginEmail";

/**
 * Email verification options passed to the email callback.
 */
export interface EmailVerificationOptions {
    /** Whether Google Sign-In is allowed for email verification. */
    googleSigninAllowed?: boolean;
    /** Whether Apple Sign-In is allowed for email verification. */
    appleSigninAllowed?: boolean;
    /** The masked email address the code was sent to. */
    emailPattern?: string;
    /** The code length when email code is expected. */
    codeLength?: number;
    /** Period in seconds after which the email can be reset. */
    resetAvailablePeriod?: number;
    /** Date when the pending reset will complete. */
    resetPendingDate?: number;
}

/**
 * Result from the email callback: the code as a string, like `phoneCode` returns it,
 * or a Google / Apple token. `{ type: "code", code }` is still accepted.
 */
export type EmailVerificationResult =
    | string
    | { type: "code"; code: string }
    | { type: "google"; token: string }
    | { type: "apple"; token: string };

/**
 * How the login code was delivered.
 */
export type CodeDeliveryType =
    | "app"
    | "sms"
    | "call"
    | "flashCall"
    | "missedCall"
    | "fragment"
    | "smsWord"
    | "smsPhrase";

/**
 * How the login code will be delivered after {@link SentCodeInfo.resend}.
 */
export type NextCodeDeliveryType =
    | "sms"
    | "call"
    | "flashCall"
    | "missedCall"
    | "fragment";

/**
 * Login code delivery details passed to the `phoneCode` callback.
 */
export interface SentCodeInfo {
    /** How the code was delivered. */
    type: CodeDeliveryType;
    /** The code length. */
    length?: number;
    /** The flash call number pattern. */
    pattern?: string;
    /** The missed call number prefix. */
    prefix?: string;
    /** The Fragment link to open to get the code. */
    url?: string;
    /** The first letters of the SMS word or phrase. */
    beginning?: string;
    /** How the code will be delivered after a resend, absent when it cannot be resent. */
    nextType?: NextCodeDeliveryType;
    /** Seconds to wait before resending the code. */
    timeout?: number;
    /** Resends the code using `nextType` and returns the new delivery details. */
    resend: () => Promise<SentCodeInfo>;
    /** The raw result. */
    raw: Api.auth.SentCode;
}

/** A login token to show as a QR code. */
export interface LoginQrCode {
    token: Buffer;
    /** When the token expires, as a Unix time in seconds. */
    expires: number;
    /** The text to put into the QR code. */
    url: string;
}

/**
 * Parameters to sign in as a {@link Api.User}, with every step this may need.
 * To stop at any point, throw an error with the message `AUTH_USER_CANCEL`.
 */
export interface UserAuthParams {
    /** The phone number to sign in with, or a callback that returns it. */
    phoneNumber: string | (() => Promise<string>);
    /**
     * Returns the login code Telegram sent. `isCodeViaApp` tells whether it was sent to the Telegram app,
     * `info` describes how it was delivered and can request it again with `info.resend()`.
     */
    phoneCode: (isCodeViaApp?: boolean, info?: SentCodeInfo) => Promise<string>;
    /** Returns the 2FA password, if the account has one. Gets the password hint. */
    password?: (hint?: string) => Promise<string>;
    /** Returns `[firstName, lastName]` for a new account. Signing up fails without it. */
    firstAndLastNames?: () => Promise<[string, string?]>;
    /**
     * Called with the terms of service a new account has to accept before signing up.
     * Returning `false` cancels the sign up. When omitted, the terms are accepted automatically.
     */
    acceptTermsOfService?: (
        termsOfService: Api.help.TermsOfService
    ) => Promise<boolean>;
    /** Shows a login token as a QR code, to be scanned with another app where you are signed in. */
    qrCode?: (qrCode: LoginQrCode) => Promise<void>;
    /** Called with the error when a step fails. Return `true` to stop, otherwise the step is repeated. */
    onError: (err: Error) => Promise<boolean> | void;
    /** Whether to ask for the code by SMS, if Telegram offers it. */
    forceSMS?: boolean;
    /** Returns the reCAPTCHA token, if Telegram asks for one before sending the code. */
    reCaptchaCallback?: (siteKey: string, action?: string) => Promise<string>;
    /**
     * Returns the code Telegram sent to an email address as a string, or a Google / Apple token.
     * Called when the login code goes to the email of the account (`auth.SentCodeTypeEmailCode`),
     * and after `emailAddress` when a login email has to be set up (`auth.SentCodeTypeSetUpEmailRequired`).
     */
    emailVerification?: (
        options: EmailVerificationOptions
    ) => Promise<EmailVerificationResult>;
    /** Returns the login email to set up, if Telegram requires one (`auth.SentCodeTypeSetUpEmailRequired`). */
    emailAddress?: () => Promise<string>;
}

export interface UserPasswordAuthParams {
    /** Returns the 2FA password. Gets the password hint. */
    password?: (hint?: string) => Promise<string>;
    /** Called with the error when a step fails. Return `true` to stop, otherwise the step is repeated. */
    onError: (err: Error) => Promise<boolean> | void;
}

export interface QrCodeAuthParams extends UserPasswordAuthParams {
    /**
     * Shows a login token as a QR code, to be scanned with another app where you are signed in.
     * Called again with a fresh token until the code is scanned.
     */
    qrCode?: (qrCode: LoginQrCode) => Promise<void>;
    /** Called with the error when the password step fails. Return `true` to stop, otherwise the step is repeated. */
    onError: (err: Error) => Promise<boolean> | void;
    /** Cancels the QR login, e.g. when the user closed the page: it rejects with an `AbortError`. */
    abortSignal?: AbortSignal;
}

interface ReturnString {
    (): string;
}

/** Parameters to sign in as a bot created with https://t.me/BotFather. */
export interface BotAuthParams {
    /** The bot token, or a function that returns it. */
    botAuthToken: string | ReturnString;
}

/** Credentials of your app from https://my.telegram.org/auth, required to sign in as a user and as a bot. */
export interface ApiCredentials {
    /** The app api id. */
    apiId: number;
    /** The app api hash. */
    apiHash: string;
}

const START_PATIENCE_MS = 31_000;

function hasPhoneNumber(authParams?: UserAuthParams | BotAuthParams): authParams is UserAuthParams {
    return !!authParams && "phoneNumber" in authParams;
}

async function whyNotSignedIn(client: TelegramClient, authParams?: UserAuthParams | BotAuthParams): Promise<Error | undefined> {
    const givesUpAt = performance.now() + START_PATIENCE_MS;
    for (let pauseMs = 1_000; ; pauseMs *= 2) {
        try {
            await client.api.updates.getState();
            return undefined;
        } catch (error) {
            const { isTemporary, code = 0 } = error as RPCError;
            const isPassing = isTemporary || code > 500;
            const canWait = isPassing && hasPhoneNumber(authParams) && performance.now() + pauseMs <= givesUpAt;
            if (!canWait) return error as Error;
        }
        await pause(client, pauseMs);
    }
}

/** @hidden */
export async function start(
    client: TelegramClient,
    authParams?: UserAuthParams | BotAuthParams
) {
    if (!client.connected || !client._mainConnection.isStarted) await client.connect();
    const reason = await whyNotSignedIn(client, authParams);
    if (!reason) return;
    const isStopped = client._destroyed || client._sender?.userDisconnected;
    const canSignIn = hasPhoneNumber(authParams) || (!!authParams && "botAuthToken" in authParams);
    if (isStopped || !canSignIn) throw reason;
    await _authFlow(client, { apiId: client.apiId, apiHash: client.apiHash }, authParams);
}

/** @hidden */
export async function checkAuthorization(client: TelegramClient) {
    try {
        await client.api.updates.getState();
        return true;
    } catch (e) {
        return false;
    }
}

/** @hidden */
export async function logOut(client: TelegramClient): Promise<boolean> {
    let success = true;
    try {
        await client.api.auth.logOut();
    } catch (e) {
        client._log.warn("auth.LogOut failed: " + (e as Error).message);
        success = false;
    }
    const keys = new KeyDestruction(client, savedAddress(client));
    await client.disconnect();
    await client.session.delete();
    await forgetAccount(client);
    if (client._destroyed) return success;
    const stopWatching = client.onDestroy(() => keys.stop());
    await keys.run().finally(stopWatching);
    return success;
}

async function forgetAccount(client: TelegramClient) {
    const sender = client._sender;
    client._sender = undefined;
    client.updateManager.reset();
    client._entityCache.clear();
    client._dcenters.clear();
    client._selfInputPeer = undefined;
    client._bot = client._premium = client._appConfig = undefined;
    client._onlineStatus.set(false);
    client.updates._resumeAuthorization();
    await sender?.disconnect();
}

/** @hidden */
export async function signInUser(
    client: TelegramClient,
    apiCredentials: ApiCredentials,
    authParams: UserAuthParams
): Promise<Api.TypeUser> {
    const signIn = new PhoneSignIn(client, apiCredentials, authParams);
    for (;;) {
        try {
            return await signIn.attempt();
        } catch (error) {
            if (error instanceof RestartSignIn) continue;
            if (error instanceof QrCodeWanted) return client.signInUserWithQrCode(apiCredentials, authParams);
            if (errorMessageOf(error) === "SESSION_PASSWORD_NEEDED") return client.signInWithPassword(apiCredentials, authParams);
            throw error;
        }
    }
}

/** @hidden */
export async function signInUserWithQrCode(
    client: TelegramClient,
    apiCredentials: ApiCredentials,
    authParams: QrCodeAuthParams
): Promise<Api.TypeUser> {
    if (authParams.qrCode == undefined) throw new Error("qrCode callback not defined");
    return new QrCodeSignIn(client, apiCredentials, authParams).run();
}

/**
 * Result from sendCode containing info about how to proceed with verification.
 */
export interface SendCodeResult {
    /** The phone code hash needed for sign in. */
    phoneCodeHash: string;
    /** Whether the code was sent via Telegram app (true) or SMS (false). */
    isCodeViaApp: boolean;
    /** If true, email setup is required before phone code. */
    emailRequired?: boolean;
    /** If true, code was sent to existing email. */
    emailCodeSent?: boolean;
    /** Email verification options when email is involved. */
    emailOptions?: EmailVerificationOptions;
}

function toSendCodeResult(sentCode: Api.auth.TypeSentCode): SendCodeResult {
    if (sentCode instanceof Api.auth.SentCodeSuccess) throw new Error("logged in right after sending the code");
    const { phoneCodeHash } = sentCode;
    const type = sentCode instanceof Api.auth.SentCode ? sentCode.type : undefined;
    if (type instanceof Api.auth.SentCodeTypeSetUpEmailRequired) {
        const { googleSigninAllowed, appleSigninAllowed } = type;
        return { phoneCodeHash, isCodeViaApp: false, emailRequired: true, emailOptions: { googleSigninAllowed, appleSigninAllowed } };
    }
    if (type instanceof Api.auth.SentCodeTypeEmailCode) {
        return { phoneCodeHash, isCodeViaApp: false, emailCodeSent: true, emailOptions: emailCodeOptions(type) };
    }
    return { phoneCodeHash, isCodeViaApp: type instanceof Api.auth.SentCodeTypeApp };
}

/** @hidden */
export async function sendCode(
    client: TelegramClient,
    apiCredentials: ApiCredentials,
    phoneNumber: string,
    forceSMS = false,
    reCaptchaCallback?: (siteKey: string, action?: string) => Promise<string>
): Promise<SendCodeResult> {
    for (;;) {
        const sentCode = await requestCode(client, apiCredentials, phoneNumber, reCaptchaCallback);
        if (!forceSMS) return toSendCodeResult(sentCode);
        try {
            return toSendCodeResult(await preferSms(client, phoneNumber, sentCode));
        } catch (error) {
            if (errorMessageOf(error) !== "AUTH_RESTART") throw error;
        }
    }
}

/** @hidden */
export async function signInWithPassword(
    client: TelegramClient,
    apiCredentials: ApiCredentials,
    authParams: UserPasswordAuthParams
): Promise<Api.TypeUser> {
    for (;;) {
        try {
            const { hint } = await client.invoke(new Api.account.GetPassword());
            if (!authParams.password) break;
            const password = await authParams.password(hint);
            if (!password) throw new Error("Password is empty");
            const check = await computeCheck(await client.invoke(new Api.account.GetPassword()), password);
            const { user } = (await client.invoke(new Api.auth.CheckPassword({ password: check }))) as Api.auth.Authorization;
            return user;
        } catch (error) {
            await reportFailure(client, authParams, error);
        }
    }
    throw new Error("Account has 2FA enabled.");
}

async function askBotToken(client: TelegramClient, authParams: BotAuthParams): Promise<string> {
    const { botAuthToken } = authParams;
    if (!botAuthToken) throw new Error("a valid BotToken is required");
    if (typeof botAuthToken !== "function") return botAuthToken;
    for (;;) {
        const token = await botAuthToken();
        if (token) return token;
        await beforeRetry(client, new Error("a valid BotToken is required"));
    }
}

/** @hidden */
export async function signInBot(
    client: TelegramClient,
    apiCredentials: ApiCredentials,
    authParams: BotAuthParams
) {
    const { apiId, apiHash } = apiCredentials;
    const botAuthToken = await askBotToken(client, authParams);
    const request = new Api.auth.ImportBotAuthorization({ apiId, apiHash, botAuthToken });
    const { user } = (await client.invoke(request)) as Api.auth.Authorization;
    return user;
}

/**
 * Signs in with a web authorization token
 * (`auth.importWebTokenAuthorization`).
 *
 * Users only — bots cannot invoke this. It may be used over an
 * unauthenticated connection, so a plain {@link TelegramClient.connect} is
 * enough beforehand. The token is short-lived: once expired — or already
 * redeemed elsewhere, e.g. by the browser that opened the login URL — the
 * server answers `WEBAUTH_TOKEN_EXPIRED`.
 * @hidden
 */
export async function signInWithWebToken(
    client: TelegramClient,
    apiCredentials: ApiCredentials,
    webAuthToken: string
): Promise<Api.User> {
    const { apiId, apiHash } = apiCredentials;
    const result = await client.invoke(
        new Api.auth.ImportWebTokenAuthorization({
            apiId,
            apiHash,
            webAuthToken,
        })
    );
    if (result instanceof Api.auth.AuthorizationSignUpRequired) {
        throw new Error(
            "The account bound to this web token does not exist yet; sign up is required"
        );
    }
    const user = result.user as Api.User;
    rememberSelf(client, user);
    client._log.info(
        "Signed in successfully as " + utils.getDisplayName(user)
    );
    return user;
}

/** @hidden */
export async function _authFlow(
    client: TelegramClient,
    apiCredentials: ApiCredentials,
    authParams: UserAuthParams | BotAuthParams
) {
    const me =
        "phoneNumber" in authParams
            ? await client.signInUser(apiCredentials, authParams)
            : await client.signInBot(apiCredentials, authParams);

    client._log.info("Signed in successfully as " + utils.getDisplayName(me));
}
