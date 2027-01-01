import { test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isChannelPtsUpdate, isCommonPtsUpdate } from "../../../teleproto/client/updates/state/updateKinds";
import { Api } from "../../../teleproto/tl";
import { channel, channelMessage, newMessage, short, user } from "../objects";
import { started } from "./box";

const deletedUpTo = (peer: Api.TypePeer, maxId: number, pts: number) => new Api.UpdateDeleteMessagesUpTo({ peer, maxId, pts, ptsCount: 1 });

test("every update of the schema with a position of its own is put in order", () => {
    const schema = readFileSync("teleproto_generator/static/tl/api.tl", "utf8");
    const names = [...schema.matchAll(/^update(\w+)#.* pts:int pts_count:int.* = Update;$/gm)].map(([, name]) => `Update${name}`);
    const unordered = names.filter((name) => {
        const update = new (Api as any)[name]({ peer: user(5), pts: 1, ptsCount: 1 });
        return isCommonPtsUpdate(update) === isChannelPtsUpdate(update);
    });
    assert.ok(names.length > 10);
    assert.deepEqual(unordered, []);
});

test("messages deleted up to an ID count in the sequence of their chat", () => {
    const { box } = started();
    box.process(short(channelMessage(7, 1, 50)));
    assert.equal(box.process(short(deletedUpTo(user(5), 40, 101))).length, 1);
    assert.equal(box.process(short(deletedUpTo(channel(7), 1, 51))).length, 1);
    assert.equal(box.process(short(newMessage(41, 102))).length, 1);
    assert.equal(box.process(short(channelMessage(7, 2, 52))).length, 1);
    assert.equal(box.state?.pts, 102);
    assert.equal(box.channelPts("7"), 52);
    assert.deepEqual(box.takeDue(), { channels: [] });
});

test("messages deleted up to an ID wait for what is missing before them and come once", () => {
    const { box } = started();
    box.process(short(channelMessage(7, 1, 50)));
    assert.deepEqual(box.process(short(deletedUpTo(channel(7), 2, 52))), []);
    assert.deepEqual(box.process(short(channelMessage(7, 2, 51))).map(({ update }) => update.className), ["UpdateNewChannelMessage", "UpdateDeleteMessagesUpTo"]);
    assert.deepEqual(box.process(short(deletedUpTo(channel(7), 2, 52))), []);
    assert.deepEqual(box.process(short(deletedUpTo(user(5), 40, 102))), []);
    assert.deepEqual(box.process(short(newMessage(40, 101))).map(({ update }) => update.className), ["UpdateNewMessage", "UpdateDeleteMessagesUpTo"]);
});
