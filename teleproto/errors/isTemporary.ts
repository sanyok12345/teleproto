import type { Api } from "../tl";

const HIGHEST_CODE = 10_000;
const ALREADY_DONE = "RANDOM_ID_DUPLICATE";
const FINAL_FLOODS = /^(?:SLOWMODE_WAIT_|STORY_SEND_FLOOD_|PREMIUM_SUB_ACTIVE_UNTIL_|FROZEN_METHOD_INVALID$)|_(?:WAIT|DELAY)_\d+_/;

export function isTemporary({ errorCode, errorMessage }: Api.RpcError): boolean {
    if (errorMessage === ALREADY_DONE) return false;
    if (errorCode === 420) return !FINAL_FLOODS.test(errorMessage);
    return errorCode === 500 || errorCode <= 0 || errorCode >= HIGHEST_CODE;
}
