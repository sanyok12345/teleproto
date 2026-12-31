import bigInt = require("big-integer");
import { Api } from "../../../tl";
import type { ChannelBackfill } from "../state/channelDifference";

const PAGE_LIMIT = 100;

export class GapHistory implements ChannelBackfill {
    readonly messages: Api.TypeMessage[] = [];
    readonly users: Api.TypeUser[] = [];
    readonly chats: Api.TypeChat[] = [];
    complete = false;
    private readonly peer: Api.InputPeerChannel;
    private offsetId: number;

    constructor(
        { channelId, accessHash }: Api.InputChannel,
        private readonly lastMessageId: number,
        topMessageId: number,
        private readonly limit: number
    ) {
        this.peer = new Api.InputPeerChannel({ channelId, accessHash });
        this.offsetId = topMessageId + 1;
    }

    get isFull(): boolean {
        return this.complete || this.messages.length >= this.limit;
    }

    nextPage(): Api.messages.GetHistory {
        const { peer, offsetId, lastMessageId, pageLimit } = this;
        return new Api.messages.GetHistory({ peer, offsetId, offsetDate: 0, addOffset: 0, limit: pageLimit, maxId: 0, minId: lastMessageId, hash: bigInt.zero });
    }

    add(page: Exclude<Api.messages.TypeMessages, Api.messages.MessagesNotModified>): void {
        const missed = page.messages.filter(({ id }) => id > this.lastMessageId && id < this.offsetId);
        const isLast = page.messages.length < this.pageLimit || !missed.length;
        this.messages.push(...missed);
        this.users.push(...page.users);
        this.chats.push(...page.chats);
        this.offsetId = Math.min(this.offsetId, ...missed.map(({ id }) => id));
        this.complete = isLast || this.offsetId <= this.lastMessageId + 1;
    }

    private get pageLimit(): number {
        return Math.min(PAGE_LIMIT, this.limit - this.messages.length);
    }
}
