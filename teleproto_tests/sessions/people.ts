import bigInt from "big-integer";
import { Api } from "../../teleproto/tl";

export const user = (id: number, hash = 10) => new Api.User({
    id: bigInt(id), accessHash: bigInt(hash), username: "Example" + id, firstName: "Name" + id, phone: "99900" + id,
});
export const chat = (id: number) => new Api.ChatEmpty({ id: bigInt(id) });
export const channel = (id: number) => new Api.InputPeerChannel({ channelId: bigInt(id), accessHash: bigInt(15) });
export const channelMark = (id: number) => String(-1000000000000 - id);
