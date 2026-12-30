import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { MemorySession } from "../../teleproto/sessions";

export const inputUser = (id: number) => new Api.InputPeerUser({ userId: bigInt(id), accessHash: bigInt(1) });
export const inputChat = (id: number) => new Api.InputPeerChat({ chatId: bigInt(id) });
export const inputChannel = (id: number) => new Api.InputPeerChannel({ channelId: bigInt(id), accessHash: bigInt(1) });
export const user = (id: number, fields: object = {}) => new Api.User({ id: bigInt(id), accessHash: bigInt(1), firstName: `user ${id}`, ...fields });

const peerId = new Api.PeerUser({ userId: bigInt(9) });
export const message = (id: number, fields: object = {}) => new Api.Message({ id, peerId, date: 1000 + id, message: `m${id}`, ...fields });
export const messages = (...list: Api.TypeMessage[]) => new Api.messages.Messages({ messages: list, topics: [], users: [], chats: [] });
export const updates = (list: Api.TypeUpdate[] = [], chats: Api.TypeChat[] = []) => new Api.Updates({ updates: list, users: [], chats, date: 1, seq: 0 });

const copyOf = (request: object) => Object.assign(Object.create(Object.getPrototypeOf(request)), request);

export function answering(answer: (request: any) => unknown = () => updates()) {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const requests: any[] = [];
    client._selfInputPeer = inputUser(1);
    client.invoke = (async (request: any) => {
        requests.push(copyOf(request));
        return answer(request);
    }) as unknown as TelegramClient["invoke"];
    return { client, requests, names: () => requests.map(({ className }) => className) };
}
