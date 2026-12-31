import type bigInt from "big-integer";
import { Api } from "../../../tl";

type ShortMessage = Api.UpdateShortMessage | Api.UpdateShortChatMessage;

function senderOf(update: ShortMessage): bigInt.BigInteger {
    return update instanceof Api.UpdateShortMessage ? update.userId : update.fromId;
}

export function messageOfShort(update: ShortMessage, selfId?: bigInt.BigInteger): Api.Message {
    const isPrivate = update instanceof Api.UpdateShortMessage;
    return new Api.Message({
        out: update.out,
        mentioned: update.mentioned,
        mediaUnread: update.mediaUnread,
        silent: update.silent,
        id: update.id,
        peerId: isPrivate ? new Api.PeerUser({ userId: update.userId }) : new Api.PeerChat({ chatId: update.chatId }),
        fromId: new Api.PeerUser({ userId: update.out ? selfId! : senderOf(update) }),
        message: update.message,
        date: update.date,
        fwdFrom: update.fwdFrom,
        viaBotId: update.viaBotId,
        replyTo: update.replyTo,
        entities: update.entities,
        ttlPeriod: update.ttlPeriod,
    });
}

export function expandShortMessage(update: unknown, selfId?: bigInt.BigInteger): Api.UpdateNewMessage | undefined {
    if (!(update instanceof Api.UpdateShortMessage || update instanceof Api.UpdateShortChatMessage)) return undefined;
    const { pts, ptsCount } = update;
    return new Api.UpdateNewMessage({ message: messageOfShort(update, selfId ?? senderOf(update)), pts, ptsCount });
}
