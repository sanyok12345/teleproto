import type { Api } from "../../tl";
import type { TelegramClientParams } from "../options/TelegramClientParams";
import { Repeats } from "./Repeats";

const DEFAULT_SENDS = 5;
const DEFAULT_FLOOD_SLEEP_S = 60;
const LONGEST_PAUSES_S = 60;
const LONGEST_PAUSES_FOR_BOTS_S = 8;

export class RepeatPolicy {
    private givenSends?: number;
    private givenFloodSleepS?: number;

    constructor({ requestRetries, floodSleepThreshold }: Pick<TelegramClientParams, "requestRetries" | "floodSleepThreshold">) {
        this.givenSends = requestRetries;
        this.givenFloodSleepS = floodSleepThreshold;
    }

    get sends(): number {
        return this.givenSends ?? DEFAULT_SENDS;
    }

    set sends(sends: number) {
        this.givenSends = sends;
    }

    get floodSleepS(): number {
        return this.givenFloodSleepS ?? DEFAULT_FLOOD_SLEEP_S;
    }

    set floodSleepS(seconds: number) {
        this.givenFloodSleepS = seconds;
    }

    ofRequest({ maxRetryCount }: Api.ApiCallOptions, isBot = false): Repeats {
        const sends = maxRetryCount === undefined ? this.givenSends : maxRetryCount + 1;
        return sends === undefined ? new Repeats(DEFAULT_SENDS, this.longestPausesS(isBot)) : new Repeats(sends, 0);
    }

    ofFilePart(isBot = false): Repeats {
        return new Repeats(1, Math.max(this.longestPausesS(isBot), this.givenFloodSleepS ?? 0));
    }

    private longestPausesS(isBot: boolean): number {
        return isBot ? LONGEST_PAUSES_FOR_BOTS_S : LONGEST_PAUSES_S;
    }
}
