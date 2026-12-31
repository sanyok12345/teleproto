import { TimedOutError } from "../../../errors";
import { pause } from "../../pause";
import { innerRequest } from "../../updates/state/channelIds";
import type { Rule } from "../Call";
import { askedSeconds } from "../Repeats";

const BOT_QUESTIONS = new Set([
    "messages.GetBotCallbackAnswer",
    "messages.GetInlineBotResults",
    "messages.GetBotWidgetQueryAnswer",
    "bots.GetProfileWidgetQueryAnswer",
    "ephemeral.GetCallbackAnswer",
]);

export const passingTrouble: Rule = async (error, { client, request, options, control, repeats, state, turn, ownTarget }) => {
    const { _log: log, updateManager, floodSleepThreshold } = client;
    const asked = askedSeconds(error);
    if (asked !== undefined) {
        const isOfPoller = updateManager.handleChannelFloodWait(request, asked);
        if (isOfPoller || asked > (options.floodSleepThreshold ?? floodSleepThreshold)) return false;
    }
    const isBotSilent = error instanceof TimedOutError && BOT_QUESTIONS.has(innerRequest(request).className);
    const isOwnLoginLost = !!ownTarget && error.code === 401;
    const seconds = isBotSilent || isOwnLoginLost ? undefined : repeats.pauseAfter(error);
    if (seconds === undefined) return false;
    if (asked !== undefined) log.info(`Sleeping for ${seconds}s on flood wait (Caused by ${request.className})`);
    else if (error.code === 401) log.info(`The login is made anew (${error.errorMessage}), sending ${request.className} again in ${seconds}s`);
    else log.warn(`Telegram is having internal issues (${error.errorMessage}), sending ${request.className} again in ${seconds}s`);
    await pause(client, seconds * 1000, control.signal);
    if (state.follows.length) turn.giveBack();
    return true;
};
