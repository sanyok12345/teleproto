import { test } from "vitest";
import assert from "node:assert/strict";
import { Api } from "../../../teleproto/tl";
import { channel, channelMessage, message, newMessage, short } from "../objects";
import { channelDifference, difference, ids, recovering, started, state, tooLong } from "./box";

test("applies affected pts without delivering anything", () => {
    const { box } = started();
    assert.deepEqual(box.applyAffected(101, 1), []);
    assert.equal(box.state?.pts, 101);
    assert.deepEqual(box.applyAffected(5, 1, "7"), []);
    assert.equal(box.channelPts("7"), 5);
});

test("uses the request of a short sent message or fetches the difference", () => {
    const { box } = started();
    const sent = (pts: number) => new Api.UpdateShortSentMessage({ id: 1, pts, ptsCount: 1, date: 1 });
    box.process(sent(101), { noDispatch: true, request: {} });
    assert.equal(box.state?.pts, 101);
    box.process(sent(102));
    assert.ok(box.takeDue().difference);
});

test("does not dispatch own updates but remembers their messages", () => {
    const { box } = started();
    assert.deepEqual(box.process(short(newMessage(1, 101)), { noDispatch: true }), []);
    assert.equal(box.state?.pts, 101);
    assert.deepEqual(box.filter([{ update: newMessage(1, 0, 0), peers: new Map(), missed: false }]), []);
});

test("messages sent while a difference is on its way do not come back as new ones", () => {
    const { box } = started();
    box.requestDifference();
    box.takeDue();
    const sent = new Api.UpdateShortSentMessage({ id: 2, pts: 102, ptsCount: 1, date: 1 });
    assert.deepEqual(box.process(sent, { noDispatch: true, request: {} }), []);
    assert.deepEqual(box.process(short(newMessage(3, 103)), { noDispatch: true }), []);
    assert.deepEqual(box.process(short(newMessage(5, 105))), []);
    const slice = new Api.updates.DifferenceSlice({ newMessages: [message(1), message(2)], newEncryptedMessages: [], otherUpdates: [], chats: [], users: [], intermediateState: state(102) });
    assert.deepEqual(ids(box.applyDifference(slice).updates), [1]);
    assert.deepEqual(ids(box.applyDifference(difference([message(3), message(4)], 104)).updates), [4]);
    assert.deepEqual(ids(box.endDifference()), [5]);
});

test("posts sent while the difference of their channel is on its way do not come back as new ones", () => {
    for (const answer of [
        channelDifference([message(2, channel(7)), message(3, channel(7))], 52),
        tooLong(7, 52, 3, [message(2, channel(7)), message(3, channel(7))]),
    ]) {
        const { box } = recovering();
        box.beginChannelDifference("7");
        box.process(short(channelMessage(7, 3, 52)), { noDispatch: true });
        assert.deepEqual(ids(box.applyChannelDifference("7", 50, answer)), [2]);
    }
});
