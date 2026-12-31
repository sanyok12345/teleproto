import bigInt = require("big-integer");
import { Buffer, crypto } from "../../../platform";
import { Api } from "../../../tl";
import type { TelegramClient } from "../../TelegramClient";
import type { PartSink } from "./FileDownloader";
import { OrderedSink } from "./sinks";

const HASHED_BLOCK_SIZE = 128 * 1024;

export class CheckedSink implements PartSink {
    private readonly ordered = new OrderedSink(0, (offset, data) => this.accept(offset, data));
    private readonly hashes = new Map<number, Buffer>();
    private hasHashes = true;
    private unchecked: Buffer = Buffer.alloc(0);
    private checkedBytes = 0;

    constructor(
        private readonly target: PartSink,
        private readonly client: TelegramClient,
        private readonly location: Api.TypeInputFileLocation,
        private readonly dcId: number
    ) {}

    get written() {
        return this.ordered.written;
    }

    write(offset: number, data: Buffer): Promise<void> {
        return this.ordered.write(offset, data);
    }

    finish(): Promise<void> {
        return this.check(this.unchecked.length);
    }

    private async accept(offset: number, data: Buffer) {
        this.unchecked = this.unchecked.length ? Buffer.concat([this.unchecked, data]) : data;
        await this.check(this.unchecked.length - (this.unchecked.length % HASHED_BLOCK_SIZE));
        await this.target.write(offset, data);
    }

    private async check(length: number) {
        await this.compare(this.unchecked.subarray(0, length));
        this.unchecked = this.unchecked.subarray(length);
        this.checkedBytes += length;
    }

    private async compare(data: Buffer) {
        for (let start = 0; start < data.length && this.hasHashes; start += HASHED_BLOCK_SIZE) {
            const offset = this.checkedBytes + start;
            const hash = await this.hashAt(offset);
            if (!hash) return;
            const block = data.subarray(start, start + HASHED_BLOCK_SIZE);
            if (!crypto.hash("sha256", block).equals(hash)) throw new Error(`File hash mismatch at offset ${offset} — corrupted part`);
        }
    }

    private async hashAt(offset: number): Promise<Buffer | undefined> {
        if (!this.hashes.has(offset)) await this.fetchHashes(offset);
        return this.hashes.get(offset);
    }

    private async fetchHashes(offset: number) {
        try {
            const request = new Api.upload.GetFileHashes({ location: this.location, offset: bigInt(offset) });
            for (const { offset: start, hash } of await this.client.invoke(request, this.dcId)) {
                this.hashes.set(start.toJSNumber(), Buffer.from(hash));
            }
        } catch (error) {
            this.hasHashes = false;
            this.client._log.debug(`getFileHashes unsupported: ${error}`);
        }
    }
}
