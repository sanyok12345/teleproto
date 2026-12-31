import { MediaAbortError } from "../../errors";
import { downloadDcId, downloadSmallDcId, uploadDcId } from "../../network/dc/dcId";
import type { SessionSlot } from "../../network/dc/pool/SessionSlot";
import type { Api } from "../../tl";
import { pause } from "../pause";
import { askedSeconds } from "../rpc/Repeats";
import type { TelegramClient } from "../TelegramClient";
import { DownloadPlaces, type DownloadPlace } from "./download/DownloadPlaces";
import { isSpeedLimit, isWrongAddress, PartRepeats, type PartError } from "./balance/PartRepeats";
import { PartRequest } from "./balance/PartRequest";
import { ResourceManager } from "./balance/ResourceManager";
import { SpeedLimits } from "./balance/SpeedLimits";
import { TransferLimits, type FileTransferOptions, type TransferKind } from "./balance/TransferLimits";

export type { FileTransferOptions, TransferBalance, TransferKind } from "./balance/TransferLimits";

const SMALL_FILE_SIZE = 20 * 1024;
const LARGE_FILE_SIZE = 20 * 1024 * 1024;
const CDN_PAUSE_MS = 600_000;

export function transferKindFor(size = 0): TransferKind {
    return size < SMALL_FILE_SIZE ? "downloadSmall" : "download";
}

export class FileTransfers {
    private readonly limits: TransferLimits;
    private readonly managers = new Map<string, ResourceManager>();
    private readonly places = new DownloadPlaces();
    private readonly speedLimits: SpeedLimits;
    private speedLimitLogged = false;
    private cdnPausedUntil = 0;

    constructor(
        private readonly client: TelegramClient,
        private readonly opts: FileTransferOptions = {}
    ) {
        this.limits = new TransferLimits(client, opts);
        this.speedLimits = new SpeedLimits(client);
    }

    get cdnEnabled(): boolean {
        return Date.now() >= this.cdnPausedUntil && (this.opts.cdnSupported ?? !this.client._transport.webSocket);
    }

    get maxPartSize(): number {
        return this.limits.partSize;
    }

    maxUploadParts(): Promise<number> {
        return this.limits.uploadParts();
    }

    sessionCount(kind: TransferKind, dcId: number): number {
        return this.limits.sessionsFor(kind, dcId, this.manager(kind, dcId).growth);
    }

    async cdnReachable(dcId: number): Promise<boolean> {
        const { _addresses, _settings } = this.client;
        if (!_addresses.isCdn(dcId)) await _settings.refresh();
        return _addresses.isCdn(dcId);
    }

    pauseCdn(dcId: number) {
        this.cdnPausedUntil = Date.now() + CDN_PAUSE_MS;
        this.client._network.removeSession(downloadDcId(dcId, 0));
    }

    learnAccount(size?: number, signal?: AbortSignal): Promise<void> {
        return this.speedLimits.learnAccount(size, signal);
    }

    async acquireDownload(dcId: number, size: number | undefined, signal?: AbortSignal): Promise<() => void> {
        const place = await this.takeDownloadPlace(dcId, size, signal);
        return () => place.give();
    }

    takeDownloadPlace(dcId: number, size = 0, signal?: AbortSignal): Promise<DownloadPlace> {
        const isLarge = size > LARGE_FILE_SIZE;
        return this.places.take(`${dcId}:${isLarge ? "large" : "small"}`, this.limits.downloadsAtOnce(isLarge), signal);
    }

    manager(kind: TransferKind, dcId: number): ResourceManager {
        const key = kind === "upload" ? "upload" : `${kind}:${dcId}`;
        const window = this.limits.window(kind, dcId);
        let manager = this.managers.get(key);
        if (!manager) this.managers.set(key, (manager = new ResourceManager(window, kind === "upload" ? "greedy" : "baseline")));
        manager.maxLimit = window;
        manager.mostExtra = this.limits.windowGrowth(kind, dcId);
        return manager;
    }

    slot(kind: TransferKind, dcId: number): SessionSlot {
        const shift = kind === "upload" ? uploadDcId : kind === "downloadSmall" ? downloadSmallDcId : downloadDcId;
        const slots = Array.from({ length: this.sessionCount(kind, dcId) }, (_, index) => this.client._network.getSession(shift(dcId, index)));
        const load = Math.min(...slots.map((slot) => slot.load));
        const best = slots.filter((slot) => slot.load === load);
        return best[Math.floor(Math.random() * best.length)];
    }

    async run<R extends Api.AnyRequest>(
        kind: TransferKind,
        dcId: number,
        build: () => R,
        signal?: AbortSignal,
        bytes = 0
    ): Promise<R["__response"]> {
        const { _bot, _repeatPolicy } = this.client;
        const repeats = new PartRepeats(_repeatPolicy.ofFilePart(_bot));
        for (;;) {
            if (signal?.aborted) throw new MediaAbortError();
            const part = new PartRequest(this.slot(kind, dcId), signal);
            try {
                const answer = await part.ask(build, (send) => this.speedLimits.inTurn({ kind, dcId, bytes, signal }, send));
                if (bytes) this.manager(kind, dcId).partCame(part.tookMs, bytes);
                return answer as R["__response"];
            } catch (reason) {
                if (signal?.aborted) throw new MediaAbortError();
                const error = reason as PartError;
                const seconds = repeats.pauseAfter(error, part.isCutOff);
                if (seconds === undefined) throw error;
                if (askedSeconds(error)) this.manager(kind, dcId).partRefused(bytes);
                if (isWrongAddress(error)) await this.leaveAddress(dcId);
                if (seconds) await this.pauseBeforeRepeat(kind, dcId, seconds, error, signal);
            }
        }
    }

    reset() {
        this.managers.clear();
        this.places.clear();
        this.speedLimits.reset();
    }

    private async pauseBeforeRepeat(kind: TransferKind, dcId: number, seconds: number, error: PartError, signal?: AbortSignal) {
        if (isSpeedLimit(error)) this.reportSpeedLimit(kind, seconds);
        else this.client._log.debug(`${kind} part on dc ${dcId} retries in ${seconds}s: ${error.message}`);
        await pause(this.client, seconds * 1000, signal);
    }

    private reportSpeedLimit(kind: TransferKind, seconds: number) {
        if (this.speedLimitLogged) return;
        this.speedLimitLogged = true;
        this.client._log.info(`Telegram limits ${kind} speed for accounts without Premium, waiting ${seconds}s between parts`);
    }

    private async leaveAddress(dcId: number) {
        this.client._log.info(`The address of dc ${dcId} serves no files any more, asking for the current one`);
        await this.client._renewSessions();
    }
}
