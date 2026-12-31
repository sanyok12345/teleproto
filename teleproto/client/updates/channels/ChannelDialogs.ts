import { Api } from "../../../tl";
import type { TelegramClient } from "../../TelegramClient";
import { channelDialogsOf } from "../state/channelIds";
import type { ChannelRequests } from "./ChannelRequests";

const BATCH_SIZE = 100;
const QUEUE_KEY = "peerDialogs";

type Waiter = (dialog: Api.Dialog | undefined) => void;

interface AwaitedDialog {
    input: Api.InputChannel;
    waiters: Waiter[];
}

export class ChannelDialogs {
    private readonly awaited = new Map<string, AwaitedDialog>();
    private loading?: Promise<void>;

    constructor(
        private readonly client: TelegramClient,
        private readonly requests: ChannelRequests
    ) {}

    find(channelId: string, input: Api.InputChannel): Promise<Api.Dialog | undefined> {
        return new Promise((resolve) => {
            const awaited = this.awaited.get(channelId);
            if (awaited) awaited.waiters.push(resolve);
            else this.awaited.set(channelId, { input, waiters: [resolve] });
            this.loading ??= this.load().finally(() => {
                this.loading = undefined;
            });
        });
    }

    private async load(): Promise<void> {
        while (this.awaited.size) {
            let batch: [channelId: string, AwaitedDialog][] = [];
            let dialogs = new Map<string, Api.Dialog>();
            const create = () => {
                if (!batch.length) batch = this.take(BATCH_SIZE);
                const peers = batch.map(([, { input: { channelId, accessHash } }]) => new Api.InputPeerChannel({ channelId, accessHash }));
                return new Api.messages.GetPeerDialogs({ peers });
            };
            try {
                const answer = await this.requests.send(QUEUE_KEY, create);
                dialogs = channelDialogsOf(answer.dialogs);
            } catch (error) {
                if (!batch.length) batch = this.take(Infinity);
                this.client._log.debug(`messages.getPeerDialogs failed, probing ${batch.length} channels: ${error}`);
            }
            for (const [channelId, { waiters }] of batch) for (const waiter of waiters) waiter(dialogs.get(channelId));
        }
    }

    private take(count: number): [channelId: string, AwaitedDialog][] {
        const taken = [...this.awaited].slice(0, count);
        for (const [channelId] of taken) this.awaited.delete(channelId);
        return taken;
    }
}
