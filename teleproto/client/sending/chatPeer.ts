import type { EntityLike } from "../../define";
import { Api } from "../../tl";
import * as utils from "../../Utils";
import type { TelegramClient } from "../TelegramClient";

export function peerOf(client: TelegramClient, chat: EntityLike): Api.TypePeer | undefined {
    try {
        return utils.getPeer(chat instanceof Api.InputPeerSelf ? client._selfInputPeer : chat);
    } catch {
        return undefined;
    }
}

export function isOfChat(client: TelegramClient, message: Api.TypeMessage, chat: EntityLike): boolean {
    const peer = peerOf(client, chat);
    return !peer || !message.peerId || utils.getPeerId(message.peerId) === utils.getPeerId(peer);
}
