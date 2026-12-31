import { Api } from "../../../tl";
import * as utils from "../../../Utils";
import type { Rule } from "../Call";
import { reCaptchaChallenge } from "../reCaptchaChallenge";

export const reCaptcha: Rule = async (error, { client, request, state, control }) => {
    const challenge = client._reCaptchaCallback && reCaptchaChallenge(error);
    if (!challenge) return false;
    const token = await control.wait(client._reCaptchaCallback!(...challenge));
    control.check();
    const verified = new Api.InvokeWithReCaptcha({ token, query: request });
    await control.wait(verified.resolve(client, utils));
    control.check();
    state.request = verified;
    state.data = verified.getBytes();
    return true;
};
