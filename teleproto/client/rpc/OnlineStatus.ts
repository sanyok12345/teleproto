import type { TelegramBaseClient } from "../TelegramBaseClient";

const LASTS_MS = 300_000;

export class OnlineStatus {
    private until = -Infinity;

    constructor(private readonly client: TelegramBaseClient) {}

    get isOnline(): boolean {
        const { _bot, updateManager } = this.client;
        return _bot ? updateManager.isActive : performance.now() < this.until;
    }

    set(isOnline: boolean) {
        const { _config, _sender, _network } = this.client;
        const lastsMs = _config?.onlineCloudTimeoutMs ?? LASTS_MS;
        this.until = isOnline ? performance.now() + lastsMs : -Infinity;
        _sender?.wake();
        _network.wake();
    }
}
