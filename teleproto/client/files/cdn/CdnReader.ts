import bigInt = require("big-integer");
import { Api } from "../../../tl";
import type { Buffer } from "../../../platform";
import { CdnSource } from "./CdnSource";
import type { FileTransfers } from "../FileTransfers";
import { SilenceTimer } from "./SilenceTimer";

const HASHED_BLOCK_SIZE = 128 * 1024;
const MAX_SILENCE_MS = 15_000;

type HashRequest = Api.upload.GetCdnFileHashes | Api.upload.ReuploadCdnFile;

interface CdnReaderOptions {
    partSize: number;
    fileSize?: number;
    askTelegram: (request: HashRequest, signal: AbortSignal) => Promise<Api.TypeFileHash[]>;
    onLeft?: (dcId: number, reason: string) => void;
}

interface Chunk {
    bytes: Promise<Buffer | undefined>;
    untaken: number;
}

export class CdnReader {
    private source?: CdnSource;
    private isLeft = false;
    private isClosed = false;
    private readonly chunkSize: number;
    private readonly chunks = new Map<number, Chunk>();
    private readonly requests = new AbortController();
    private readonly silence = new SilenceTimer(MAX_SILENCE_MS, () => this.onSilence());

    constructor(
        private readonly transfers: FileTransfers,
        private readonly opts: CdnReaderOptions
    ) {
        this.chunkSize = Math.max(opts.partSize, HASHED_BLOCK_SIZE);
    }

    get isUnused(): boolean {
        return !this.source && !this.isLeft;
    }

    async follow(redirect: Api.upload.FileCdnRedirect) {
        const { dcId, fileToken } = redirect;
        if (!(await this.transfers.cdnReachable(dcId))) return this.leave(dcId, "it is not announced in the config");
        this.source ??= new CdnSource(redirect, (offset) => this.ask(new Api.upload.GetCdnFileHashes({ fileToken, offset: bigInt(offset) })));
    }

    async read(offset: number): Promise<Buffer | undefined> {
        const { source, chunkSize, opts } = this;
        const position = offset % chunkSize;
        const start = offset - position;
        if (!source || this.isLeft || start + chunkSize > (opts.fileSize ?? Infinity)) return undefined;
        try {
            const chunk = await this.silence.watch(this.takeFrom(source, start));
            return chunk?.subarray(position, position + opts.partSize);
        } catch (error) {
            if (this.isClosed) throw error;
            this.leave(source.dcId, (error as Error).message);
            return undefined;
        }
    }

    close() {
        this.isClosed = true;
        this.requests.abort();
    }

    private takeFrom(source: CdnSource, start: number): Promise<Buffer | undefined> {
        const chunk = this.chunks.get(start) ?? { bytes: this.fetch(source, start), untaken: this.chunkSize };
        chunk.untaken -= this.opts.partSize;
        if (chunk.untaken > 0) this.chunks.set(start, chunk);
        else this.chunks.delete(start);
        return chunk.bytes;
    }

    private async fetch(source: CdnSource, start: number): Promise<Buffer | undefined> {
        const { dcId, fileToken } = source;
        const request = () => new Api.upload.GetCdnFile({ fileToken, offset: bigInt(start), limit: this.chunkSize });
        for (;;) {
            const answer = await this.transfers.run("cdn", dcId, request, this.requests.signal);
            if (answer instanceof Api.upload.CdnFile) {
                if (answer.bytes.length !== this.chunkSize) return undefined;
                const bytes = source.decrypt(start, answer.bytes);
                await source.verify(start, bytes);
                return bytes;
            }
            source.addHashes(await this.ask(new Api.upload.ReuploadCdnFile({ fileToken, requestToken: answer.requestToken })));
        }
    }

    private ask(request: HashRequest): Promise<Api.TypeFileHash[]> {
        return this.opts.askTelegram(request, this.requests.signal);
    }

    private leave(dcId: number, reason: string) {
        if (this.isLeft) return;
        this.isLeft = true;
        this.requests.abort();
        this.chunks.clear();
        this.opts.onLeft?.(dcId, reason);
    }

    private onSilence() {
        const { dcId } = this.source!;
        this.leave(dcId, "it does not answer");
        this.transfers.pauseCdn(dcId);
    }
}
