import type { TelegramBaseClient } from "../../TelegramBaseClient";
import { MAX_PART_SIZE } from "./PartsManager";

export type TransferKind = "download" | "downloadSmall" | "upload" | "cdn";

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

const MAX_SESSIONS = 16;
const DEFAULT_SMALL_QUEUE = 5;
const DEFAULT_LARGE_QUEUE = 2;
const DEFAULT_MAX_FILE_PARTS = 4000;
const DEFAULT_MAX_FILE_PARTS_PREMIUM = 8000;
const DOWNLOAD_WINDOW = 2 * 1024 * 1024;
const DOWNLOAD_WINDOW_PREMIUM = 16 * 1024 * 1024;
const UPLOAD_WINDOW = 4 * 1024 * 1024;
const DCS_WITH_FEW_UPLOADS = new Set([2, 4]);

export class TransferLimits {
    constructor(
        private readonly client: TelegramBaseClient,
        private readonly options: FileTransferOptions
    ) {}

    get partSize(): number {
        return Math.min(this.options.partSize ?? MAX_PART_SIZE, MAX_PART_SIZE);
    }

    sessions(kind: TransferKind, dcId: number): number {
        if (kind === "cdn") return 1;
        const given = this.balance(kind)?.sessions ?? this.options.sessions;
        if (given && given > 0) return Math.min(given, MAX_SESSIONS);
        if (kind === "upload") return this.isHigh(dcId) || !DCS_WITH_FEW_UPLOADS.has(dcId) ? 8 : 4;
        return this.isHigh(dcId) ? 8 : 2;
    }

    window(kind: TransferKind, dcId: number): number {
        const balance = this.balance(kind);
        const inFlight = balance?.inFlight ?? this.options.inflightPerDc;
        if (inFlight && inFlight > 0) return inFlight * this.sessions(kind, dcId) * (balance?.partSize ?? this.partSize);
        if (kind === "upload") return UPLOAD_WINDOW;
        return this.isHigh(this.client.session.dcId) ? DOWNLOAD_WINDOW_PREMIUM : DOWNLOAD_WINDOW;
    }

    downloadsAtOnce(isLarge: boolean): number {
        return isLarge
            ? this.appNumber("large_queue_max_active_operations_count", DEFAULT_LARGE_QUEUE)
            : this.appNumber("small_queue_max_active_operations_count", DEFAULT_SMALL_QUEUE);
    }

    async uploadParts(): Promise<number> {
        await this.client._getAppConfig();
        return this.client._premium
            ? this.appNumber("upload_max_fileparts_premium", DEFAULT_MAX_FILE_PARTS_PREMIUM)
            : this.appNumber("upload_max_fileparts_default", DEFAULT_MAX_FILE_PARTS);
    }

    private balance(kind: TransferKind): TransferBalance | undefined {
        return kind === "upload" ? this.options.upload : this.options.download;
    }

    private isHigh(dcId: number): boolean {
        return !!this.client._network.dcenter(dcId).hasHighLimits;
    }

    private appNumber(key: string, fallback: number): number {
        const value = this.client._appConfig?.[key];
        return typeof value === "number" && value > 0 ? value : fallback;
    }
}
