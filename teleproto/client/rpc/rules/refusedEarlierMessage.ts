import { MsgWaitError, MsgWaitTimeoutError } from "../../../errors";
import { EarlierRequestGoneError } from "../../../network/session/requests/RequestBook";
import type { Rule } from "../Call";

export const refusedEarlierMessage: Rule = (error, { state, turn }) => {
    const isRefused = error instanceof MsgWaitError || error instanceof MsgWaitTimeoutError;
    if (!(isRefused && state.follows.length) && !(error instanceof EarlierRequestGoneError)) return false;
    turn.giveBack();
    return true;
};
