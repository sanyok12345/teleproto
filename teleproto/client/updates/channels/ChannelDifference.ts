import { TypeNotFoundError } from "../../../errors";
import { Api } from "../../../tl";
import type { ChannelOutcome } from "../state/ChannelBox";
import type { UpdatesHost } from "../UpdatesHost";
import type { ChannelInputs } from "./ChannelInputs";
import type { ChannelRequests } from "./ChannelRequests";
import { ChannelPollCancelledError } from "./ChannelScheduler";
import { GapHistory } from "./GapHistory";
import type { WatchedChannels } from "./WatchedChannels";

export class ChannelDifference {
    private readonly generation: number;

    constructor(
        private readonly host: UpdatesHost,
        private readonly requests: ChannelRequests,
        private readonly inputs: ChannelInputs,
        private readonly watched: WatchedChannels,
        private readonly channelId: string
    ) {
        this.generation = host.generation();
    }

    async fetch(): Promise<ChannelOutcome | "drop"> {
        const { host, requests, channelId } = this;
        const { box, client } = host;
        if (client.updates.authorizationError) return {};
        const input = this.checked(await this.inputs.find(channelId));
        if (!input) {
            client._log.warn(`Cannot resolve channel ${channelId}, skipping its difference`);
            return "drop";
        }
        if (!box.channelPts(channelId)) box.seedChannel(channelId, this.checked(await requests.readPts(channelId, input)));
        let page: Api.updates.TypeChannelDifference | undefined;
        try {
            do {
                page = await this.fetchPage(input);
            } while (!page.final);
        } catch (error) {
            if (!(error instanceof TypeNotFoundError) || !host.isCurrent(this.generation)) throw error;
            client._log.warn(`Skipping the updates of channel ${channelId} that cannot be read: ${error}`);
            host.deliver(box.skipChannel(channelId, this.checked(await requests.readPts(channelId, input))));
        }
        return this.nextPoll(page?.timeout);
    }

    private async fetchPage(input: Api.TypeInputChannel): Promise<Api.updates.TypeChannelDifference> {
        const { host, requests, channelId } = this;
        const { box } = host;
        let requestPts = 0;
        const create = () => {
            requestPts = box.beginChannelDifference(channelId) ?? 0;
            return requests.difference(input, requestPts);
        };
        const diff = this.checked(await requests.send(channelId, create, { isPoll: true }));
        const isTooLong = diff instanceof Api.updates.ChannelDifferenceTooLong;
        const history = isTooLong ? this.checked(await this.readHistory(input, diff)) : undefined;
        host.deliver(box.applyChannelDifference(channelId, requestPts, diff, history));
        host.saveState();
        return diff;
    }

    private async readHistory(input: Api.TypeInputChannel, { dialog }: Api.updates.ChannelDifferenceTooLong): Promise<GapHistory | undefined> {
        const { channelId, requests } = this;
        const { box, client } = this.host;
        const limit = Math.max(client._channelGapBackfill, this.watched.backfillOf(channelId));
        const lastMessageId = box.lastMessageId(channelId);
        const topMessageId = dialog instanceof Api.Dialog ? dialog.topMessage : 0;
        if (!limit || lastMessageId === undefined || topMessageId <= lastMessageId + 1 || !(input instanceof Api.InputChannel)) return undefined;
        const history = new GapHistory(input, lastMessageId, topMessageId, limit);
        try {
            while (!history.isFull) {
                const page = this.checked(await requests.send(channelId, () => history.nextPage(), { isPaced: true }));
                if (page instanceof Api.messages.MessagesNotModified) break;
                history.add(page);
            }
        } catch (error) {
            if (!this.host.isCurrent(this.generation)) throw error;
            client._log.warn(`Cannot backfill the gap of channel ${channelId}: ${error}`);
            if (!history.messages.length) return undefined;
        }
        return history;
    }

    private nextPoll(timeoutS = 0): ChannelOutcome {
        if (!this.watched.has(this.channelId)) return {};
        return { pollInMs: timeoutS > 0 ? timeoutS * 1000 : this.host.client._channelPollInterval };
    }

    private checked<T>(answer: T): T {
        if (!this.host.isCurrent(this.generation)) throw new ChannelPollCancelledError();
        return answer;
    }
}
