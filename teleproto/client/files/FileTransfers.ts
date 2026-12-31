import { Api } from "../../tl";
import { MediaAbortError } from "../../errors";
import type { TelegramBaseClient } from "../TelegramBaseClient";
import { pause } from "../pause";
import { untilAborted } from "../../extensions/untilAborted";
import { RequestState } from "../../network/mtproto/RequestState";
import { SlotRemovedError, type SessionSlot } from "../../network/dc/SessionSlot";
import { downloadDcId, downloadSmallDcId, uploadDcId } from "../../network/dc/dcId";
import { ResourceManager } from "./ResourceManager";
import { MAX_PART_SIZE } from "./PartsManager";
import { isSpeedLimit, isWrongAddress, TransferRetries, type TransferError } from "./TransferRetries";

export type TransferKind = "download" | "downloadSmall" | "upload" | "cdn";

const SMALL_FILE_SIZE = 20 * 1024;
const SMALL_QUEUE_FILE_SIZE = 20 * 1024 * 1024;
const DEFAULT_SMALL_QUEUE = 5;
const DEFAULT_LARGE_QUEUE = 2;
const DEFAULT_MAX_FILE_PARTS = 4000;
const DEFAULT_MAX_FILE_PARTS_PREMIUM = 8000;
const DOWNLOAD_RESOURCE_LIMIT = 2 * 1024 * 1024;
const DOWNLOAD_RESOURCE_LIMIT_PREMIUM = 16 * 1024 * 1024;
const UPLOAD_RESOURCE_LIMIT = 4 * 1024 * 1024;
const RETRY_BUDGET_S = 60;
const RETRY_BUDGET_BOT_S = 8;
const UNOPENED_LOAD = 0.5;
const CDN_PAUSE_MS = 600_000;

export interface TransferBalance {
    sessions?: number;
    inFlight?: number;
    partSize?: number;
}

export interface FileTransferOptions {
    cdnSupported?: boolean;
    partSize?: number;
    sessions?: number;
    inflightPerDc?: number;
    download?: TransferBalance;
    upload?: TransferBalance;
}

export function transferKindFor(size: number | undefined): TransferKind {
    return size !== undefined && size > 0 && size < SMALL_FILE_SIZE ? "downloadSmall" : "download";
}

interface OperationQueue {
    active: number;
    waiters: (() => void)[];
}

export class DownloadPlace {
    private held = false;

    constructor(private readonly queue: OperationQueue) {
        this.take();
    }

    take() {
        if (this.held) return;
        this.held = true;
        this.queue.active++;
    }

    give() {
        if (!this.held) return;
        this.held = false;
        this.queue.active--;
        this.queue.waiters.shift()?.();
    }
}

export class FileTransfers {
    private readonly managers = new Map<string, ResourceManager>();
    private readonly operations = new Map<string, OperationQueue>();
    private readonly answeredAt = new Map<string, number>();
    private speedLimitLogged = false;
    private configRefresh?: Promise<void>;
    private cdnPausedUntil = 0;

    constructor(
        private readonly client: TelegramBaseClient,
        private readonly opts: FileTransferOptions = {}
    ) {}

    get cdnEnabled(): boolean {
        return Date.now() >= this.cdnPausedUntil && (this.opts.cdnSupported ?? !this.client._transport.webSocket);
    }

    pauseCdn(dcId: number) {
        this.cdnPausedUntil = Date.now() + CDN_PAUSE_MS;
        this.client._network.removeSession(downloadDcId(dcId, 0));
    }

    get maxPartSize(): number {
        return Math.min(this.opts.partSize ?? MAX_PART_SIZE, MAX_PART_SIZE);
    }

    private get premium(): boolean {
        return !!this.client._premium;
    }

    private async appNumber(key: string, fallback: number): Promise<number> {
        await this.client._getAppConfig();
        return this.knownAppNumber(key, fallback);
    }

    private knownAppNumber(key: string, fallback: number): number {
        const value = this.client._appConfig?.[key];
        return typeof value === "number" && value > 0 ? value : fallback;
    }

    private refreshConfig(): Promise<void> {
        this.configRefresh ??= this.client._reloadConfig().finally(() => (this.configRefresh = undefined));
        return this.configRefresh;
    }

    async cdnReachable(dcId: number): Promise<boolean> {
        if (this.client._addresses.isCdn(dcId)) return true;
        await this.refreshConfig();
        return this.client._addresses.isCdn(dcId);
    }

    maxUploadParts(): Promise<number> {
        return this.premium
            ? this.appNumber("upload_max_fileparts_premium", DEFAULT_MAX_FILE_PARTS_PREMIUM)
            : this.appNumber("upload_max_fileparts_default", DEFAULT_MAX_FILE_PARTS);
    }

    async acquireDownload(dcId: number, size: number | undefined, signal?: AbortSignal): Promise<() => void> {
        const place = await this.takeDownloadPlace(dcId, size, signal);
        return () => place.give();
    }

    async takeDownloadPlace(dcId: number, size: number | undefined, signal?: AbortSignal): Promise<DownloadPlace> {
        void this.client._getAppConfig();
        const large = size !== undefined && size > SMALL_QUEUE_FILE_SIZE;
        const limit = large
            ? this.knownAppNumber("large_queue_max_active_operations_count", DEFAULT_LARGE_QUEUE)
            : this.knownAppNumber("small_queue_max_active_operations_count", DEFAULT_SMALL_QUEUE);
        const key = `${dcId}:${large ? "large" : "small"}`;
        let queue = this.operations.get(key);
        if (!queue) this.operations.set(key, (queue = { active: 0, waiters: [] }));
        const owned = queue;
        while (owned.active >= limit) {
            if (signal?.aborted) throw new MediaAbortError();
            await new Promise<void>((resolve, reject) => {
                const onAbort = () => {
                    owned.waiters.splice(owned.waiters.indexOf(wake), 1);
                    reject(new MediaAbortError());
                };
                const wake = () => {
                    signal?.removeEventListener("abort", onAbort);
                    resolve();
                };
                owned.waiters.push(wake);
                signal?.addEventListener("abort", onAbort, { once: true });
            });
        }
        return new DownloadPlace(owned);
    }

    sessionCount(kind: TransferKind, dcId: number): number {
        if (kind === "cdn") return 1;
        const override = kind === "upload" ? this.opts.upload?.sessions : this.opts.download?.sessions;
        const configured = override ?? this.opts.sessions;
        if (configured && configured > 0) return Math.min(configured, 16);
        if (kind === "upload") return this.premium || (dcId !== 2 && dcId !== 4) ? 8 : 4;
        return this.premium ? 8 : 2;
    }

    manager(kind: TransferKind, dcId: number): ResourceManager {
        const key = kind === "upload" ? "upload" : `${kind}:${dcId}`;
        let manager = this.managers.get(key);
        if (!manager) {
            manager = new ResourceManager(this.resourceLimit(kind, dcId), kind === "upload" ? "greedy" : "baseline");
            this.managers.set(key, manager);
        }
        manager.maxLimit = this.resourceLimit(kind, dcId);
        return manager;
    }

    private resourceLimit(kind: TransferKind, dcId: number): number {
        const balance = kind === "upload" ? this.opts.upload : this.opts.download;
        const inFlight = balance?.inFlight ?? this.opts.inflightPerDc;
        if (inFlight && inFlight > 0) return inFlight * this.sessionCount(kind, dcId) * (balance?.partSize ?? this.maxPartSize);
        if (kind === "upload") return UPLOAD_RESOURCE_LIMIT;
        return this.premium ? DOWNLOAD_RESOURCE_LIMIT_PREMIUM : DOWNLOAD_RESOURCE_LIMIT;
    }

    private slot(kind: TransferKind, dcId: number): SessionSlot {
        const count = this.sessionCount(kind, dcId);
        const shift = kind === "upload" ? uploadDcId : kind === "downloadSmall" ? downloadSmallDcId : downloadDcId;
        let best: SessionSlot[] = [];
        let bestLoad = Infinity;
        for (let index = 0; index < count; index++) {
            const slot = this.client._network.getSession(shift(dcId, index));
            const load = slot.load + (slot.state === "ready" ? 0 : UNOPENED_LOAD);
            if (load < bestLoad) {
                best = [slot];
                bestLoad = load;
            } else if (load === bestLoad) {
                best.push(slot);
            }
        }
        return best[Math.floor(Math.random() * best.length)];
    }

    async run<R extends Api.AnyRequest>(
        kind: TransferKind,
        dcId: number,
        build: () => R,
        signal?: AbortSignal
    ): Promise<R["__response"]> {
        const { _bot, _log, floodSleepThreshold } = this.client;
        const retries = new TransferRetries(Math.max(_bot ? RETRY_BUDGET_BOT_S : RETRY_BUDGET_S, floodSleepThreshold));
        const queue = `${kind}:${dcId}`;
        for (;;) {
            if (signal?.aborted) throw new MediaAbortError();
            const slot = this.slot(kind, dcId);
            slot.enter();
            try {
                const session = await untilAborted(slot.ensureConnected(), signal);
                const answer = await this.send(session, slot, build(), signal);
                this.answeredAt.set(queue, Date.now());
                return answer as R["__response"];
            } catch (reason) {
                if (signal?.aborted || reason instanceof MediaAbortError) throw new MediaAbortError();
                const error = reason as Error & TransferError;
                const seconds = retries.pauseAfter(error, this.answeredAt.get(queue));
                if (seconds === undefined) throw error;
                if (isWrongAddress(error)) await this.leaveAddress(slot);
                if (!seconds) continue;
                if (isSpeedLimit(error)) this.reportSpeedLimit(kind, seconds);
                else _log.debug(`${kind} part on dc ${dcId} retries in ${seconds}s: ${error.message}`);
                await pause(this.client, seconds * 1000, signal);
            } finally {
                slot.leave();
            }
        }
    }

    private reportSpeedLimit(kind: TransferKind, seconds: number) {
        if (this.speedLimitLogged) return;
        this.speedLimitLogged = true;
        this.client._log.info(`Telegram limits ${kind} speed for accounts without Premium, waiting ${seconds}s between parts`);
    }

    private async leaveAddress(slot: SessionSlot) {
        this.client._log.info(`The address of dc ${slot.dcId} serves no files any more, asking for the current one`);
        await this.refreshConfig();
        await slot.markDead("disconnected");
    }

    private send(
        session: { addStateToQueue(state: RequestState): void; cancelRequest(state: RequestState, reason: unknown): void },
        slot: SessionSlot,
        request: Api.AnyRequest,
        signal?: AbortSignal
    ): Promise<unknown> {
        const state = new RequestState(request);
        session.addStateToQueue(state);
        return new Promise((resolve, reject) => {
            let offDeath = () => {};
            const cleanup = () => {
                offDeath();
                signal?.removeEventListener("abort", onAbort);
            };
            const onAbort = () => {
                cleanup();
                session.cancelRequest(state, new MediaAbortError());
                reject(new MediaAbortError());
            };
            signal?.addEventListener("abort", onAbort, { once: true });
            offDeath = slot.onDeath((reason) => {
                cleanup();
                reject(new SlotRemovedError(reason));
            });
            state.promise.then(
                (value) => {
                    cleanup();
                    resolve(value);
                },
                (error) => {
                    cleanup();
                    reject(error);
                }
            );
        });
    }

    reset() {
        this.managers.clear();
        this.operations.clear();
    }
}
