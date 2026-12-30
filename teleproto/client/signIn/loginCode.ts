import { Api } from "../../tl";
import type { ApiCredentials } from "../methods/auth";
import { reCaptchaChallenge } from "../rpc/reCaptchaChallenge";
import type { TelegramClient } from "../TelegramClient";
import { errorMessageOf } from "./failures";

export async function requestCode(
    client: TelegramClient,
    apiCredentials: ApiCredentials,
    phoneNumber: string,
    reCaptchaCallback?: (siteKey: string, action?: string) => Promise<string>
): Promise<Api.auth.TypeSentCode> {
    const { apiId, apiHash } = apiCredentials;
    for (;;) {
        const query = new Api.auth.SendCode({ phoneNumber, apiId, apiHash, settings: new Api.CodeSettings({}) });
        try {
            return await client.invoke(query);
        } catch (error) {
            const challenge = reCaptchaChallenge(error as { errorMessage?: string });
            if (challenge && reCaptchaCallback) {
                const token = await reCaptchaCallback(...challenge);
                return client.invoke(new Api.InvokeWithReCaptcha({ token, query })) as Promise<Api.auth.TypeSentCode>;
            }
            if (errorMessageOf(error) !== "AUTH_RESTART") throw error;
        }
    }
}

export async function resendCode(
    client: TelegramClient,
    phoneNumber: string,
    { nextType, phoneCodeHash }: Api.auth.SentCode
): Promise<Api.auth.TypeSentCode> {
    if (!nextType) throw new Error("The login code cannot be resent");
    return client.invoke(new Api.auth.ResendCode({ phoneNumber, phoneCodeHash }));
}

export async function preferSms(
    client: TelegramClient,
    phoneNumber: string,
    sentCode: Api.auth.TypeSentCode
): Promise<Api.auth.TypeSentCode> {
    if (!(sentCode instanceof Api.auth.SentCode) || sentCode.type instanceof Api.auth.SentCodeTypeSms) return sentCode;
    if (sentCode.nextType instanceof Api.auth.CodeTypeSms) return resendCode(client, phoneNumber, sentCode);
    client._log.warn("forceSMS ignored: Telegram does not offer SMS as the next delivery method for this code");
    return sentCode;
}
