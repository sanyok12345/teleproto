import type bigInt from "big-integer";

/** Fields of an {@link UpdateGap}. */
export interface UpdateGapInit {
    channelId?: bigInt.BigInteger;
    previousPts: number;
    pts: number;
    lastMessageId?: number;
    topMessageId?: number;
    recovered: number;
    complete: boolean;
}

/**
 * Updates that Telegram no longer had: the local state skipped from
 * `previousPts` to `pts`. Raised after `channelDifferenceTooLong` with
 * `channelId`, and after `differenceTooLong` of the account without it,
 * once the recovered messages were delivered. Also raised for a channel first
 * heard from after an outage, when more than its last 90 updates may be missed.
 * Edits and deletions inside a gap are never recovered.
 */
export class UpdateGap {
    readonly className = "UpdateGap" as const;
    /** Channel with the gap; absent for the account-wide state. */
    readonly channelId?: bigInt.BigInteger;
    /** Local pts before the gap. */
    readonly previousPts: number;
    /** pts the state skipped to. */
    readonly pts: number;
    /** Last message delivered before the gap, when known. */
    readonly lastMessageId?: number;
    /** Latest message of the channel after the gap. */
    readonly topMessageId?: number;
    /** Messages of the gap delivered as `missed` updates, including backfilled ones. */
    readonly recovered: number;
    /** Every message between `lastMessageId` and `topMessageId` was delivered. */
    readonly complete: boolean;

    constructor(init: UpdateGapInit) {
        this.channelId = init.channelId;
        this.previousPts = init.previousPts;
        this.pts = init.pts;
        this.lastMessageId = init.lastMessageId;
        this.topMessageId = init.topMessageId;
        this.recovered = init.recovered;
        this.complete = init.complete;
    }
}
