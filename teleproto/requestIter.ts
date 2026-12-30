import type { TelegramClient } from "./client/TelegramClient";
import { sleep, TotalList } from "./Helpers";

interface BaseRequestIterInterface {
    reverse?: boolean;
    waitTime?: number;
}

export class RequestIter implements AsyncIterable<any> {
    public client: TelegramClient;
    public reverse: boolean | undefined;
    public waitTime: number | undefined;
    protected readonly limit: number;
    protected left: number;
    protected buffer: Array<any> | undefined;
    private index: number;
    protected total: number | undefined;
    private lastLoad: number;
    kwargs: {};

    constructor(
        client: TelegramClient,
        limit?: number,
        params: BaseRequestIterInterface = {},
        args = {}
    ) {
        this.client = client;
        this.reverse = params.reverse;
        this.waitTime = params.waitTime;
        this.limit = Math.max(limit ?? Number.MAX_SAFE_INTEGER, 0);
        this.left = this.limit;
        this.buffer = undefined;
        this.kwargs = args;
        this.index = 0;
        this.total = undefined;
        this.lastLoad = 0;
    }

    async _init(kwargs: any): Promise<boolean | void> {}

    [Symbol.asyncIterator](): AsyncIterator<any, any, undefined> {
        this.buffer = undefined;
        this.index = 0;
        this.lastLoad = 0;
        this.left = this.limit;
        return { next: () => this.nextItem() };
    }

    private async nextItem(): Promise<IteratorResult<any, undefined>> {
        if (this.buffer == undefined) {
            this.buffer = [];
            if (await this._init(this.kwargs)) this.left = Math.min(this.left, this.buffer.length);
        }
        if (this.left <= 0) return { value: undefined, done: true };
        if (this.index === this.buffer.length) {
            const pause = this.pauseBeforeChunk();
            if (pause > 0) await sleep(pause);
            this.lastLoad = Date.now();
            this.index = 0;
            this.buffer = [];
            const answer = await this._loadNextChunk();
            if (answer === false) return { value: undefined, done: true };
            if (answer) this.left = Math.min(this.left, this.buffer.length);
        }
        if (!this.buffer?.length) return { value: undefined, done: true };
        this.left -= 1;
        return { value: this.buffer[this.index++], done: false };
    }

    private pauseBeforeChunk(): number {
        if (!this.waitTime || !this.lastLoad) return 0;
        return this.waitTime * 1000 - (Date.now() - this.lastLoad);
    }

    async collect() {
        const result = new TotalList();
        for await (const message of this) {
            result.push(message);
        }
        result.total = this.total;
        return result;
    }

    async _loadNextChunk(): Promise<boolean | undefined> {
        throw new Error("Not Implemented");
    }
}
