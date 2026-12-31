import bigInt from "big-integer";
import { TypeNotFoundError } from "../../teleproto/errors";
import { Api } from "../../teleproto/tl";

export const user = (id: number) => new Api.PeerUser({ userId: bigInt(id) });
export const channel = (id: number) => new Api.PeerChannel({ channelId: bigInt(id) });
export const message = (id: number, peer: Api.TypePeer = user(1)) => new Api.Message({ id, peerId: peer, date: 1, message: `m${id}` });
export const newMessage = (id: number, pts: number, ptsCount = 1) => new Api.UpdateNewMessage({ message: message(id), pts, ptsCount });
export const channelMessage = (channelId: number, id: number, pts: number, ptsCount = 1) =>
    new Api.UpdateNewChannelMessage({ message: message(id, channel(channelId)), pts, ptsCount });
export const short = (update: Api.TypeUpdate) => new Api.UpdateShort({ update, date: 1 });
export const serverState = (pts = 100, seq = 5) => new Api.updates.State({ pts, qts: 10, date: 1, seq, unreadCount: 0 });
export const unreadable = () => new TypeNotFoundError(0xdeadbeef, Buffer.alloc(4));

export const dialog = (channelId: number, pts: number, topMessage: number) =>
    new Api.Dialog({
        peer: channel(channelId),
        topMessage,
        readInboxMaxId: 0,
        readOutboxMaxId: 0,
        unreadCount: 0,
        unreadMentionsCount: 0,
        unreadReactionsCount: 0,
        unreadPollVotesCount: 0,
        notifySettings: new Api.PeerNotifySettings({}),
        pts,
    });
