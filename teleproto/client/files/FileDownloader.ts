import bigInt = require("big-integer");
import { Api } from "../../tl";
import { CdnRedirectError, FileMigrateError, MediaAbortError } from "../../errors";
import { CdnReader } from "./CdnReader";
import Deferred from "../../extensions/Deferred";
import type { FileTransfers, TransferKind } from "./FileTransfers";
import { PartsManager, type Part } from "./PartsManager";
import { ResourceState } from "./ResourceState";
import type { ResourceConsumer, ResourceManager } from "./ResourceManager";
import { Buffer } from "../../platform";

const STAGGER_START_MS = 50;
const STAGGER_MIN_MS = 3;
const STAGGER_FACTOR = 0.8;
const REFRESH_PAUSE_MS = 60_000;
const MAX_WAITING_BYTES = 64 * 1024 * 1024;

export interface PartSink {
    readonly written?: number;
    write(offset: number, data: Buffer): Promise<void> | void;
}

export interface DownloadOptions {
    location: Api.TypeInputFileLocation;
    dcId: number;
    kind: TransferKind;
    size?: number;
    expectedSize?: number;
    partSize: number;
    offset?: number;
    limit?: number;
    aheadLimit?: number;
    precise?: boolean;
    cdn?: boolean;
    stagger?: boolean;
    priority?: number;
    signal?: AbortSignal;
    sink: PartSink;
    onActive?: (active: boolean) => void;
    onBytes?: (bytes: number) => Promise<void> | void;
    onMigrate?: (dcId: number) => void;
    onCdnUnavailable?: (dcId: number, reason: string) => void;
    refreshLocation?: () => Promise<Api.TypeInputFileLocation | undefined>;
}

export class FileDownloader implements ResourceConsumer {
    readonly resource: ResourceState;
    readonly parts: PartsManager;
    private readonly manager: ResourceManager;
    private readonly done = new Deferred<void>();
    private location: Api.TypeInputFileLocation;
    private dcId: number;
    private inflight = 0;
    private active = false;
    private finished = false;
    private refresh?: Promise<void>;
    private refreshedAt = 0;
    private readonly cdn: CdnReader;
    private nextStartAt = 0;
    private staggerMs = STAGGER_START_MS;

    constructor(
        private readonly transfers: FileTransfers,
        private readonly opts: DownloadOptions
    ) {
        this.location = opts.location;
        this.dcId = opts.dcId;
        this.parts = new PartsManager(opts);
        if (opts.aheadLimit !== undefined) this.parts.setAheadLimit(opts.aheadLimit);
        this.resource = new ResourceState(opts.partSize);
        this.manager = transfers.manager(opts.kind, opts.dcId);
        this.done.promise.catch(() => {});
        this.cdn = new CdnReader(transfers, {
            partSize: opts.partSize,
            fileSize: opts.size,
            askTelegram: (request, signal) => transfers.run(opts.kind, this.dcId, () => request, signal),
            onLeft: opts.onCdnUnavailable,
        });
    }

    run(): Promise<void> {
        if (this.opts.signal?.aborted) return Promise.reject(new MediaAbortError());
        this.opts.signal?.addEventListener("abort", this.onAbort, { once: true });
        this.loop();
        return this.done.promise;
    }

    onResources() {
        this.loop();
    }

    setAheadLimit(offset: number) {
        this.parts.setAheadLimit(offset);
        this.loop();
    }

    private readonly onAbort = () => this.fail(new MediaAbortError());

    private loop() {
        if (this.finished) return;
        if (this.parts.isReady() && this.inflight === 0) return this.finish();
        const { written } = this.opts.sink;
        if (written !== undefined) this.parts.setAheadLimit(written + MAX_WAITING_BYTES);
        while (this.resource.unused >= this.parts.partSize) {
            const part = this.parts.startPart();
            if (!part) break;
            this.resource.startUse(this.parts.partSize);
            this.inflight++;
            void this.fetch(part);
        }
        const remaining = this.parts.remainingBytes();
        this.setActive(remaining > 0);
        if (this.resource.updateEstimatedLimit(remaining)) this.manager.update();
    }

    private setActive(active: boolean) {
        if (active === this.active) return;
        this.active = active;
        if (active) this.manager.register(this, this.opts.priority ?? 1);
        else this.manager.unregister(this);
        this.opts.onActive?.(active);
    }

    private async waitStagger() {
        if (!this.opts.stagger) return;
        const now = Date.now();
        const at = Math.max(now, this.nextStartAt);
        this.nextStartAt = at + this.staggerMs;
        this.staggerMs = Math.max(STAGGER_MIN_MS, this.staggerMs * STAGGER_FACTOR);
        if (at > now) await new Promise((resolve) => setTimeout(resolve, at - now));
    }

    private async fetch(part: Part) {
        let ok = false;
        const location = this.location;
        try {
            await this.waitStagger();
            if (this.finished) return;
            const bytes = await this.download(part, location);
            if (this.finished) return;
            this.parts.onPartOk(part, bytes.length);
            if (bytes.length) {
                await this.opts.sink.write(part.offset, bytes);
                await this.opts.onBytes?.(bytes.length);
            }
            ok = true;
        } catch (error) {
            if (this.finished) return;
            this.parts.onPartFailed(part);
            if (!(await this.recover(error, location))) this.fail(error);
        } finally {
            this.inflight--;
            this.resource.stopUse(this.parts.partSize);
            this.manager.update();
            if (ok || !this.finished) this.loop();
        }
    }

    private async download(part: Part, location: Api.TypeInputFileLocation): Promise<Buffer> {
        const verified = await this.cdn.read(part.offset);
        if (verified) return verified;
        const cdnSupported = (this.opts.cdn && this.cdn.isUnused) || undefined;
        const result = await this.transfers.run(
            this.opts.kind,
            this.dcId,
            () =>
                new Api.upload.GetFile({
                    location,
                    offset: bigInt(part.offset),
                    limit: this.parts.partSize,
                    precise: this.opts.precise,
                    cdnSupported,
                }),
            this.opts.signal
        );
        if (!(result instanceof Api.upload.FileCdnRedirect)) return result.bytes;
        if (!cdnSupported) throw new CdnRedirectError(result);
        await this.cdn.follow(result);
        return this.download(part, location);
    }

    private async recover(error: unknown, used: Api.TypeInputFileLocation): Promise<boolean> {
        if (error instanceof FileMigrateError) {
            this.dcId = error.newDc;
            this.opts.onMigrate?.(error.newDc);
            return true;
        }
        const message = (error as { errorMessage?: string })?.errorMessage ?? "";
        if (!message.startsWith("FILE_REFERENCE_")) return false;
        if (used !== this.location) return true;
        const refreshLocation = this.opts.refreshLocation;
        if (!refreshLocation || Date.now() - this.refreshedAt < REFRESH_PAUSE_MS) return false;
        this.refresh ??= refreshLocation()
            .then((location) => {
                if (location) this.location = location;
                this.refreshedAt = Date.now();
            })
            .catch(() => {})
            .finally(() => (this.refresh = undefined));
        await this.refresh;
        return used !== this.location;
    }

    private finish() {
        if (this.finished) return;
        this.finished = true;
        this.release();
        this.done.resolve();
    }

    private fail(error: unknown) {
        if (this.finished) return;
        this.finished = true;
        this.release();
        this.done.reject(error);
    }

    private release() {
        this.opts.signal?.removeEventListener("abort", this.onAbort);
        this.cdn.close();
        this.setActive(false);
    }
}
