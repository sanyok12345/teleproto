import { Api } from "../../tl";
import type { ApiCredentials, UserAuthParams } from "../methods/auth";
import type { TelegramClient } from "../TelegramClient";
import { CANCELLED, errorMessageOf, reportFailure } from "./failures";
import { preferSms, requestCode } from "./loginCode";
import { emailCodeOptions, sendVerifyEmailCode, toEmailVerification, verifyEmail, type SentEmailCodeResult } from "./loginEmail";
import { PhoneCode } from "./PhoneCode";

const RESTART_ERRORS = ["PHONE_CODE_EXPIRED", "PHONE_NUMBER_INVALID", "PHONE_NUMBER_BANNED"];
const SIGN_UP_RESTART_ERRORS = [...RESTART_ERRORS, "PHONE_CODE_EMPTY", "PHONE_CODE_INVALID", "PHONE_NUMBER_OCCUPIED"];

export class RestartSignIn extends Error {}

export class QrCodeWanted extends Error {}

export class PhoneSignIn {
    private phoneNumber = "";

    constructor(
        private readonly client: TelegramClient,
        private readonly apiCredentials: ApiCredentials,
        private readonly authParams: UserAuthParams
    ) {}

    async attempt(): Promise<Api.TypeUser> {
        return this.completeSignIn(await this.requestLoginCode());
    }

    private async requestLoginCode(): Promise<Api.auth.TypeSentCode> {
        const { client, apiCredentials, authParams } = this;
        try {
            this.phoneNumber = await this.askPhoneNumber();
            const sentCode = await requestCode(client, apiCredentials, this.phoneNumber, authParams.reCaptchaCallback);
            return authParams.forceSMS ? await preferSms(client, this.phoneNumber, sentCode) : sentCode;
        } catch (error) {
            if (error instanceof QrCodeWanted) throw error;
            if (errorMessageOf(error) === "AUTH_RESTART") throw new RestartSignIn();
            return this.restartAfter(error);
        }
    }

    private async askPhoneNumber(): Promise<string> {
        const { authParams } = this;
        if (typeof authParams.phoneNumber !== "function") return authParams.phoneNumber;
        try {
            return await authParams.phoneNumber();
        } catch (error) {
            throw errorMessageOf(error) === "RESTART_AUTH_WITH_QR" ? new QrCodeWanted() : error;
        }
    }

    private async completeSignIn(sentCode: Api.auth.TypeSentCode): Promise<Api.TypeUser> {
        if (sentCode instanceof Api.auth.SentCodeSuccess) return this.finishAuthorization(sentCode.authorization, "");
        if (sentCode instanceof Api.auth.SentCodePaymentRequired) {
            throw new Error("Telegram requires a payment to send the login code to this number, which only official apps support");
        }
        const { type, phoneCodeHash } = sentCode;
        if (type instanceof Api.auth.SentCodeTypeSetUpEmailRequired) {
            return this.completeSignIn(await this.setUpEmail(type, phoneCodeHash));
        }
        if (type instanceof Api.auth.SentCodeTypeEmailCode) {
            return this.finishAuthorization(await this.enterEmailCode(type, phoneCodeHash), phoneCodeHash);
        }
        const code = new PhoneCode(this.client, this.phoneNumber, sentCode);
        return this.finishAuthorization(await this.enterPhoneCode(code), code.hash);
    }

    private async setUpEmail(type: Api.auth.SentCodeTypeSetUpEmailRequired, phoneCodeHash: string): Promise<Api.auth.TypeSentCode> {
        const { client, authParams, phoneNumber } = this;
        if (!authParams.emailAddress || !authParams.emailVerification) {
            throw new Error("Telegram requires a login email for this account: pass emailAddress and emailVerification to sign in");
        }
        let sent: SentEmailCodeResult | undefined;
        return this.repeat(async () => {
            sent ??= await sendVerifyEmailCode(client, phoneNumber, phoneCodeHash, await authParams.emailAddress!());
            try {
                const verification = await authParams.emailVerification!({
                    googleSigninAllowed: type.googleSigninAllowed,
                    appleSigninAllowed: type.appleSigninAllowed,
                    emailPattern: sent.emailPattern,
                    codeLength: sent.length,
                });
                return (await verifyEmail(client, phoneNumber, phoneCodeHash, verification)).sentCode;
            } catch (error) {
                if ((error as { errorMessage?: string } | undefined)?.errorMessage === "EMAIL_VERIFY_EXPIRED") sent = undefined;
                throw error;
            }
        });
    }

    private async enterEmailCode(type: Api.auth.SentCodeTypeEmailCode, phoneCodeHash: string): Promise<Api.auth.TypeAuthorization> {
        const { client, authParams, phoneNumber } = this;
        if (!authParams.emailVerification) {
            throw new Error("Telegram sent the login code to the account email: pass emailVerification to sign in");
        }
        return this.repeat(async () => {
            const emailVerification = toEmailVerification(await authParams.emailVerification!(emailCodeOptions(type)));
            return client.invoke(new Api.auth.SignIn({ phoneNumber, phoneCodeHash, emailVerification }));
        });
    }

    private enterPhoneCode(code: PhoneCode): Promise<Api.auth.TypeAuthorization> {
        return this.repeat(async () => {
            try {
                return await this.signInWithCode(code);
            } catch (error) {
                if (code.authorization) return code.authorization;
                throw error;
            }
        });
    }

    private async signInWithCode(code: PhoneCode): Promise<Api.auth.TypeAuthorization> {
        const { client, phoneNumber } = this;
        const phoneCode = await this.askPhoneCode(code);
        if (code.authorization) return code.authorization;
        if (!phoneCode) throw new Error("Code is empty");
        return client.invoke(new Api.auth.SignIn({ phoneNumber, phoneCodeHash: code.hash, phoneCode }));
    }

    private async askPhoneCode(code: PhoneCode): Promise<string> {
        const { authParams } = this;
        const info = code.describe();
        try {
            return await authParams.phoneCode(info.type === "app", info);
        } catch (error) {
            throw errorMessageOf(error) === "RESTART_AUTH" ? new RestartSignIn() : error;
        }
    }

    private async finishAuthorization(authorization: Api.auth.TypeAuthorization, phoneCodeHash: string): Promise<Api.TypeUser> {
        if (authorization instanceof Api.auth.Authorization) return authorization.user;
        const { authParams } = this;
        if (!authParams.firstAndLastNames) {
            throw new Error("No account is registered with this phone number: pass firstAndLastNames to sign up");
        }
        const { termsOfService } = authorization;
        if (termsOfService && authParams.acceptTermsOfService && !(await authParams.acceptTermsOfService(termsOfService))) {
            throw new Error(CANCELLED);
        }
        return this.repeat(() => this.signUp(phoneCodeHash, termsOfService), SIGN_UP_RESTART_ERRORS);
    }

    private async signUp(phoneCodeHash: string, termsOfService?: Api.help.TermsOfService): Promise<Api.TypeUser> {
        const { client, authParams, phoneNumber } = this;
        const [firstName, lastName] = await authParams.firstAndLastNames!();
        if (!firstName) throw new Error("First name is required");
        const request = new Api.auth.SignUp({ phoneNumber, phoneCodeHash, firstName, lastName: lastName ?? "" });
        const { user } = (await client.invoke(request)) as Api.auth.Authorization;
        if (termsOfService) await this.confirmTerms(termsOfService);
        return user;
    }

    private async confirmTerms({ id }: Api.help.TermsOfService): Promise<void> {
        const { client, authParams } = this;
        if (!authParams.acceptTermsOfService) {
            client._log.warn("Accepting the Telegram terms of service on behalf of the user: pass acceptTermsOfService to show them");
        }
        await client
            .invoke(new Api.help.AcceptTermsOfService({ id }))
            .catch((error) => client._log.warn(`help.acceptTermsOfService failed: ${error}`));
    }

    private async repeat<T>(step: () => Promise<T>, restartErrors = RESTART_ERRORS): Promise<T> {
        for (;;) {
            try {
                return await step();
            } catch (error) {
                if (error instanceof RestartSignIn) throw error;
                const needsRestart = restartErrors.includes(errorMessageOf(error) ?? "");
                await (needsRestart ? this.restartAfter(error) : this.reportOrThrow(error));
            }
        }
    }

    private async restartAfter(error: unknown): Promise<never> {
        if (typeof this.authParams.phoneNumber !== "function") throw error;
        await this.reportOrThrow(error);
        throw new RestartSignIn();
    }

    private async reportOrThrow(error: unknown): Promise<void> {
        if (errorMessageOf(error) === "SESSION_PASSWORD_NEEDED") throw error;
        await reportFailure(this.client, this.authParams, error);
    }
}
