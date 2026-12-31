import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../teleproto";
import { NewMessage } from "../../../teleproto/events";

const privateMessage = (out: boolean) => new Api.UpdateShortMessage({ out, id: 1, userId: bigInt(5), message: "hi", pts: 1, ptsCount: 1, date: 1 });
const groupMessage = (out: boolean) => new Api.UpdateShortChatMessage({ out, id: 1, fromId: bigInt(5), chatId: bigInt(7), message: "hi", pts: 1, ptsCount: 1, date: 1 });

test("an outgoing short message names the own account as its sender, or nobody while that is unknown", () => {
    const senderOf = (update: Api.TypeUpdates, selfId?: number) => {
        const { fromId } = new NewMessage({}).build(update, undefined, selfId ? bigInt(selfId) : undefined!)!.message;
        return (fromId as Api.PeerUser).userId?.toString();
    };
    for (const short of [privateMessage, groupMessage]) {
        expect([senderOf(short(false), 1), senderOf(short(true), 1), senderOf(short(true))]).toEqual(["5", "1", undefined]);
    }
});
