import type bigInt from "big-integer";
import { addServerKey, findServerKey, type ServerKey, type ServerKeys } from "../../../crypto/RSA";
import { timers } from "../../../platform";
import { Api } from "../../../tl";
import type { DcState } from "../pool/DcState";
import type { PoolClient } from "../pool/PoolClient";

const PAUSE_MS = 1000;

export class CdnKeys {
    private readonly keys = new Map<number, ServerKeys>();
    private answer?: Promise<void>;
    private askedAt = -Infinity;
    private search?: AbortController;

    constructor(private readonly client: Pick<PoolClient, "invoke" | "_sender" | "_log">) {}

    prepare(dc: DcState) {
        dc.findServerKey = (offered) => this.find(dc.dcId, offered);
        this.keysOf(dc.dcId);
        void this.askForMissing();
    }

    load(signal?: AbortSignal): Promise<void> {
        return (this.answer ??= this.ask(signal).finally(() => (this.answer = undefined)));
    }

    stop() {
        this.search?.abort();
        this.search = undefined;
    }

    private async find(dcId: number, offered: bigInt.BigInteger[]): Promise<ServerKey | undefined> {
        const keys = this.keysOf(dcId);
        if (!keys.size) await this.answer?.catch(() => {});
        const key = await findServerKey(offered, keys);
        if (key) return key;
        keys.clear();
        void this.askForMissing();
        return undefined;
    }

    private keysOf(dcId: number): ServerKeys {
        const keys = this.keys.get(dcId) ?? new Map();
        this.keys.set(dcId, keys);
        return keys;
    }

    private get isMissing(): boolean {
        return !this.client._sender?.userDisconnected && [...this.keys.values()].some((keys) => !keys.size);
    }

    private async askForMissing() {
        if (this.search) return;
        const { signal } = (this.search = new AbortController());
        while (!signal.aborted && this.isMissing) await this.load(signal).catch((error) => this.waitAfter(error, signal));
        if (!signal.aborted) this.search = undefined;
    }

    private async waitAfter(error: Error & { seconds?: number }, signal: AbortSignal) {
        if (signal.aborted) return;
        this.client._log.debug(`help.getCdnConfig failed: ${error}`);
        if (error.seconds) await timers.sleep(error.seconds * 1000, { signal, ref: false }).catch(() => {});
    }

    private async ask(signal?: AbortSignal) {
        const pauseMs = this.askedAt + PAUSE_MS - performance.now();
        if (pauseMs > 0) await timers.sleep(pauseMs, { signal, ref: false });
        this.askedAt = performance.now();
        const { publicKeys } = await this.client.invoke(new Api.help.GetCdnConfig());
        for (const { dcId, publicKey } of publicKeys) await addServerKey(publicKey, this.keysOf(dcId));
    }
}
