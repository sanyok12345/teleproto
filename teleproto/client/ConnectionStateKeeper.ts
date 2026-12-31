import type { ConnectionMemory } from "../network/dc/DcState";
import type { TelegramBaseClient } from "./TelegramBaseClient";

const SAVE_DELAY_MS = 50;

export class ConnectionStateKeeper implements ConnectionMemory {
    private timer?: NodeJS.Timeout;

    constructor(private readonly client: TelegramBaseClient) {}

    read(): unknown {
        try {
            return this.client.session.getConnectionState?.();
        } catch (error) {
            this.client._log.warn(`Failed to read the connection state: ${error}`);
            return undefined;
        }
    }

    changed(): void {
        this.timer ??= setTimeout(() => void this.flush(), SAVE_DELAY_MS);
        this.timer.unref?.();
    }

    async flush(): Promise<void> {
        if (!this.timer) return;
        clearTimeout(this.timer);
        this.timer = undefined;
        const { session, _dcenters, _log } = this.client;
        try {
            const state = _dcenters.snapshot((dcId) => !!session.getAuthKey(dcId)?.getKey());
            if (state) await session.setConnectionState?.(state);
        } catch (error) {
            _log.warn(`Failed to save the connection state: ${error}`);
        }
    }
}
