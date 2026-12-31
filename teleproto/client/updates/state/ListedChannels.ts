import type { Api } from "../../../tl";
import type { ChannelBoxes } from "./ChannelBoxes";
import { channelDialogsOf } from "./channelIds";

export class ListedChannels {
    private readonly dialogs = new Map<string, Api.Dialog>();

    add(dialogs: Api.TypeDialog[]): void {
        for (const [channelId, dialog] of channelDialogsOf(dialogs)) this.dialogs.set(channelId, dialog);
    }

    start(channels: ChannelBoxes): boolean {
        const unknown = [...this.dialogs].filter(([channelId, { pts }]) => pts && channels.channelPts(channelId) === undefined);
        for (const [channelId, dialog] of unknown) channels.startChannelAt(channelId, dialog);
        this.clear();
        return unknown.length > 0;
    }

    clear(): void {
        this.dialogs.clear();
    }
}
