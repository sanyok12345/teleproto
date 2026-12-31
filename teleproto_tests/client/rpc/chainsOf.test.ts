import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../teleproto";
import { chainsOf } from "../../../teleproto/client/rpc/chainsOf";
import { connected } from "./connected";

const peer = new Api.InputPeerUser({ userId: bigInt(7), accessHash: bigInt(1) });
const channel = new Api.InputPeerChannel({ channelId: bigInt(7), accessHash: bigInt(1) });
const text = (to: Api.TypeInputPeer, rest: object = {}) => new Api.messages.SendMessage({ peer: to, message: "x", ...rest });
const media = (sent: Api.TypeInputMedia) => new Api.messages.SendMedia({ peer, media: sent, message: "" });
const photo = new Api.InputMediaPhotoExternal({ url: "" });

test("messages are ordered within a chat, texts and files apart", () => {
    const { client } = connected();
    const chains = (request: Api.AnyRequest) => chainsOf(client, request);
    expect([chains(text(peer)), chains(text(channel))]).toEqual([["7 texts"], ["-1000000000007 texts"]]);
    expect([chains(media(photo)), chains(media(new Api.InputMediaDice({ emoticon: "" })))]).toEqual([["7 files"], ["7 texts"]]);
    expect(chains(new Api.messages.SendMultiMedia({ peer, multiMedia: [] }))).toEqual(["7 files"]);
    expect(chains(new Api.messages.ForwardMessages({ fromPeer: channel, toPeer: peer, id: [1] }))).toEqual(["7 texts", "7 files"]);
});

test("a request for a business connection has one chain for a chat, quick replies have one for all", () => {
    const { client } = connected();
    expect(chainsOf(client, new Api.InvokeWithBusinessConnection({ connectionId: "c", query: media(photo) }))).toEqual(["7"]);
    expect(chainsOf(client, text(peer, { quickReplyShortcut: new Api.InputQuickReplyShortcut({ shortcut: "a" }) }))).toEqual(["quick replies"]);
});

test("other requests, and those the program puts in order itself, have no chain", () => {
    const { client } = connected();
    expect(chainsOf(client, new Api.help.GetConfig())).toEqual([]);
    expect(chainsOf(client, new Api.InvokeAfterMsg({ msgId: bigInt(1), query: text(peer) }))).toEqual([]);
});

test("the chat with oneself is one chat, whatever it is called", () => {
    const { client } = connected();
    expect(chainsOf(client, text(new Api.InputPeerSelf()))).toEqual(["me texts"]);
    client._selfInputPeer = peer;
    expect(chainsOf(client, text(new Api.InputPeerSelf()))).toEqual(["7 texts"]);
});
