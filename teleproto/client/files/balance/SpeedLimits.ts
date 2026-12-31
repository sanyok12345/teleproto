import { untilAborted } from "../../../extensions/untilAborted";
import { withTimeout } from "../../../extensions/withTimeout";
import { Api } from "../../../tl";
import { pause } from "../../pause";
import type { TelegramClient } from "../../TelegramClient";
import { SpeedLimit, type Quota } from "./SpeedLimit";
import type { TransferKind } from "./TransferLimits";

const MIB = 1024 * 1024;
export const ORDINARY: readonly Quota[] = [
    { ms: 1_000, bytes: 32 * MIB },
    { ms: 5_000, bytes: 100 * MIB },
];
export const PREMIUM_UPLOAD: readonly Quota[] = [{ ms: 1_000, bytes: 40 * MIB }];
const DOWNLOAD_MARGIN_MS = 50;
const UPLOAD_MARGIN_MS = 10;
const LARGE_FILE_SIZE = 10 * MIB;
const SMALL_PART_SIZE = 20 * 1024;
const ANSWER_WITHIN_MS = 2_000;

export interface PartInTurn {
    readonly kind: TransferKind;
    readonly dcId: number;
    readonly bytes: number;
    readonly signal?: AbortSignal;
}

export class SpeedLimits {
    private readonly limits = new Map<string, SpeedLimit>();
    private question?: Promise<void>;

    constructor(private readonly client: TelegramClient) {}

    async learnAccount(size = 0, signal?: AbortSignal): Promise<void> {
        if (size <= LARGE_FILE_SIZE || this.client._premium !== undefined) return;
        this.question ??= withTimeout(this.askForAccount(), ANSWER_WITHIN_MS, "Nobody knows yet whose account it is").catch(() => {});
        await untilAborted(this.question, signal).catch(() => {});
    }

    async inTurn<T>({ kind, dcId, bytes, signal }: PartInTurn, send: () => Promise<T>): Promise<T> {
        const isUpload = kind === "upload";
        const limit = kind === "cdn" ? undefined : this.limitOf(isUpload, dcId);
        if (!limit) return send();
        const part = limit.book(bytes);
        const waitMs = part.at - performance.now();
        if (waitMs > 0 && bytes >= SMALL_PART_SIZE) {
            void this.learnAccount(Infinity);
            await pause(this.client, waitMs, signal);
        }
        limit.correct(part, signal?.aborted ? 0 : bytes, performance.now());
        try {
            const answer = await send();
            if (answer instanceof Api.upload.File) limit.correct(part, answer.bytes.length);
            return answer;
        } finally {
            if (isUpload) limit.correct(part, part.bytes, performance.now());
        }
    }

    reset() {
        this.limits.clear();
        this.question = undefined;
    }

    private async askForAccount() {
        await this.client.getMe();
    }

    private limitOf(isUpload: boolean, dcId: number): SpeedLimit | undefined {
        const isPremium = !!this.client._premium;
        if (isPremium && !isUpload) return undefined;
        const key = [isUpload, dcId, isPremium].join();
        let limit = this.limits.get(key);
        if (!limit) this.limits.set(key, (limit = new SpeedLimit(isPremium ? PREMIUM_UPLOAD : ORDINARY, isUpload ? UPLOAD_MARGIN_MS : DOWNLOAD_MARGIN_MS)));
        return limit;
    }
}
