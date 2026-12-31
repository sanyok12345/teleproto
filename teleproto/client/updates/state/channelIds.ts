import type bigInt from "big-integer";
import { Api } from "../../../tl";

export function channelIdOf(update: Api.TypeUpdate): string | undefined {
    const { channelId, message } = update as { channelId?: bigInt.BigInteger; message?: { peerId?: unknown } };
    if (channelId) return channelId.toString();
    const peer = message?.peerId;
    return peer instanceof Api.PeerChannel ? peer.channelId.toString() : undefined;
}

export function channelDialogsOf(dialogs: Api.TypeDialog[]): Map<string, Api.Dialog> {
    const found = new Map<string, Api.Dialog>();
    for (const dialog of dialogs) {
        if (dialog instanceof Api.Dialog && dialog.peer instanceof Api.PeerChannel) found.set(dialog.peer.channelId.toString(), dialog);
    }
    return found;
}

export function innerRequest(request: any): any {
    let current = request;
    while (current.query?.classType === "request") current = current.query;
    return current;
}

export function requestChannelId(request: unknown): string | undefined {
    const { peer, channel, parentPeer, className } = innerRequest(request);
    const owner = className === "messages.DeleteSavedHistory" ? parentPeer : peer ?? channel;
    const isChannel =
        owner instanceof Api.InputPeerChannel ||
        owner instanceof Api.InputChannel ||
        owner instanceof Api.InputPeerChannelFromMessage ||
        owner instanceof Api.InputChannelFromMessage;
    return isChannel ? owner.channelId.toString() : undefined;
}
