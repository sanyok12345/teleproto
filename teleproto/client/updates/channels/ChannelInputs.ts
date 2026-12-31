import { returnBigInt } from "../../../Helpers";
import { Api } from "../../../tl";
import type { TelegramClient } from "../../TelegramClient";

export class ChannelInputs {
    private readonly known = new Map<string, Api.TypeInputChannel>();

    constructor(private readonly client: TelegramClient) {}

    set(channelId: string, input: Api.TypeInputChannel): void {
        this.known.set(channelId, input);
    }

    async find(channelId: string): Promise<Api.TypeInputChannel | undefined> {
        const known = this.known.get(channelId);
        if (known) return known;
        try {
            const peer = await this.client.getInputEntity(new Api.PeerChannel({ channelId: returnBigInt(channelId) }));
            if (!(peer instanceof Api.InputPeerChannel)) return undefined;
            const input = new Api.InputChannel({ channelId: peer.channelId, accessHash: peer.accessHash });
            this.known.set(channelId, input);
            return input;
        } catch {
            return undefined;
        }
    }

    delete(channelId: string): void {
        this.known.delete(channelId);
    }

    clear(): void {
        this.known.clear();
    }
}
