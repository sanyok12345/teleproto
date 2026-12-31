import { expect, test, vi } from "vitest";
import { Api } from "../../../../teleproto";
import { invoke } from "../../../../teleproto/client/rpc/invoke";
import { answering, refusal } from "../connected";

test.each([["signup__6LcAAAAA-x_Y", "6LcAAAAA-x_Y"], ["signup__6LeAAAAA__z", "6LeAAAAA__z"]])("the CAPTCHA callback gets the key and the action of %s", async (challenge, key) => {
    const { client, send } = answering(refusal(403, `RECAPTCHA_CHECK_${challenge}`), "ok");
    const callback = vi.fn(async (_siteKey: string, _action?: string) => "token");
    client._reCaptchaCallback = callback;
    expect(await invoke(client, new Api.help.GetConfig())).toBe("ok");
    expect(callback.mock.calls).toEqual([[key, "signup"]]);
    const { request, data } = send.mock.calls[1][0];
    expect(request).toBeInstanceOf(Api.InvokeWithReCaptcha);
    expect(data).toEqual(request.getBytes());
});

test("without a callback, or with a challenge nobody can read, the program gets the error", async () => {
    const callback = vi.fn(async () => "token");
    for (const [name, reCaptchaCallback] of [["RECAPTCHA_CHECK_signup__6LcAAAAA-x_Y", undefined], ["RECAPTCHA_CHECK_signup", callback]] as const) {
        const refused = refusal(403, name);
        const { client, send } = answering(refused);
        client._reCaptchaCallback = reCaptchaCallback;
        await expect(invoke(client, new Api.help.GetConfig())).rejects.toBe(refused);
        expect(send).toHaveBeenCalledTimes(1);
    }
    expect(callback).not.toHaveBeenCalled();
});
