import { generateRandomBytes } from "../../Helpers";
import { computeCheck, computeDigest } from "../../Password";
import type { TelegramClient } from "../TelegramClient";
import { beforeRetry } from "../beforeRetry";
import { Api } from "../../tl";
import { EmailUnconfirmedError } from "../../errors";
import { Buffer } from "../../platform";

const NEW_SALT_LENGTH = 32;

export interface TwoFaParams {
    /** Only verify `currentPassword`, change nothing. */
    isCheckPassword?: boolean;
    /** Current password. Required while 2FA is on; passed alone, removes 2FA. */
    currentPassword?: string;
    /** New password. Empty removes 2FA. */
    newPassword?: string;
    /** Hint shown when Telegram asks for the password. */
    hint?: string;
    /** Recovery email. Requires `emailCodeCallback` and `onEmailCodeError`. */
    email?: string;
    /** Gets the code length, returns the code sent to `email`. Called again until the code is accepted. */
    emailCodeCallback?: (length: number) => Promise<string>;
    /** Called when a code from `emailCodeCallback` is rejected. */
    onEmailCodeError?: (err: Error) => void;
}

async function passwordSettings(
    newAlgo: Api.TypePasswordKdfAlgo,
    { newPassword, hint, email }: TwoFaParams
): Promise<Api.account.PasswordInputSettings> {
    if (newAlgo instanceof Api.PasswordKdfAlgoUnknown) {
        throw new Error("Unknown password encryption method");
    }
    newAlgo.salt1 = Buffer.concat([newAlgo.salt1, generateRandomBytes(NEW_SALT_LENGTH)]);
    const newPasswordHash = newPassword ? await computeDigest(newAlgo, newPassword) : Buffer.alloc(0);
    return new Api.account.PasswordInputSettings({ newAlgo, newPasswordHash, hint, email });
}

async function confirmEmail(
    client: TelegramClient,
    codeLength: number,
    { emailCodeCallback, onEmailCodeError }: TwoFaParams
): Promise<void> {
    for (;;) {
        try {
            const code = await emailCodeCallback!(codeLength);
            if (!code) throw new Error("Code is empty");
            await client.api.account.confirmPasswordEmail({ code });
            return;
        } catch (error) {
            onEmailCodeError!(error as Error);
            await beforeRetry(client, error);
        }
    }
}

/**
 * Changes the 2FA settings of the logged in user. May be slow: SRP math over large primes.
 * Throws if both `currentPassword` and `newPassword` are missing.
 * @param client - The telegram client instance
 * @param params - see {@link TwoFaParams}
 * @throws `PASSWORD_HASH_INVALID` on a wrong password, `EMAIL_INVALID` on a bad email, `EMAIL_HASH_EXPIRED` if the email was not confirmed in time.
 */
export async function updateTwoFaSettings(
    client: TelegramClient,
    {
        isCheckPassword,
        currentPassword,
        newPassword,
        hint = "",
        email,
        emailCodeCallback,
        onEmailCodeError,
    }: TwoFaParams
) {
    if (!newPassword && !currentPassword) {
        throw new Error(
            "Neither `currentPassword` nor `newPassword` is present"
        );
    }

    if (email && !(emailCodeCallback && onEmailCodeError)) {
        throw new Error(
            "`email` present without `emailCodeCallback` and `onEmailCodeError`"
        );
    }

    const info = await client.api.account.getPassword();
    const password =
        info.hasPassword && currentPassword
            ? await computeCheck(info, currentPassword)
            : new Api.InputCheckPasswordEmpty();
    if (isCheckPassword) {
        await client.invoke(new Api.auth.CheckPassword({ password }));
        return;
    }
    const newSettings = await passwordSettings(info.newAlgo, { newPassword, hint, email });
    try {
        await client.invoke(new Api.account.UpdatePasswordSettings({ password, newSettings }));
    } catch (error) {
        if (!(error instanceof EmailUnconfirmedError)) throw error;
        await confirmEmail(client, error.codeLength, { emailCodeCallback, onEmailCodeError });
    }
}
