import { test } from "vitest";
import assert from "node:assert/strict";
import { MessageBox } from "../../../teleproto/client/updates/state/MessageBox";
import { channelMessage, dialog, short } from "../objects";
import { announced, difference, ids, STATE, started } from "./box";

test("a channel of the dialog list starts at its position there", () => {
    const { box } = started();
    assert.equal(box.startChannels([dialog(7, 50, 9), dialog(8, 0, 1)]), true);
    assert.deepEqual([box.channelPts("7"), box.lastMessageId("7"), box.channelPts("8")], [50, 9, undefined]);
    assert.deepEqual(ids(box.process(short(channelMessage(7, 10, 51)))), [10]);
    assert.deepEqual(box.process(short(channelMessage(7, 12, 53))), []);
    assert.deepEqual([box.takeDue().channels, box.beginChannelDifference("7")], [["7"], 51]);
});

test("posts that were on their way while the dialog list was read are delivered", () => {
    const { box } = started();
    box.startChannels([dialog(7, 50, 9)]);
    for (const [id, pts] of [[8, 49], [9, 50], [10, 51]]) assert.deepEqual(ids(box.process(short(channelMessage(7, id, pts)))), [id]);
    assert.deepEqual([ids(box.process(short(channelMessage(7, 7, 48)))), box.channelPts("7"), box.takeDue().channels], [[], 51, []]);
});

test("the dialog list does not hide the missed posts of a channel announced without its position", () => {
    const { box } = started();
    box.fallBehind();
    box.requestDifference();
    box.takeDue();
    box.startChannels([dialog(7, 500, 9)]);
    box.applyDifference(difference([], 100, [announced(7)]));
    box.endDifference();
    assert.deepEqual([box.channelPts("7"), box.lastMessageId("7"), box.takeDue().channels], [410, undefined, ["7"]]);
});

test("the dialog list does not move a channel heard from already", () => {
    const { box } = started();
    box.process(short(channelMessage(7, 10, 50)));
    assert.equal(box.startChannels([dialog(7, 90, 40)]), false);
    assert.deepEqual([box.channelPts("7"), box.lastMessageId("7")], [50, 10]);
});

test("the positions of the dialog list wait until nothing is missed", () => {
    const { box } = started();
    box.requestDifference();
    box.takeDue();
    assert.equal(box.startChannels([dialog(7, 500, 9), dialog(8, 60, 3)]), false);
    box.applyDifference(difference([], 100, [announced(7, 500)]));
    assert.deepEqual([box.channelPts("7"), box.channelPts("8")], [410, undefined]);
    box.endDifference(1000);
    assert.equal(box.channelPts("8"), undefined);
    box.requestDifference();
    box.takeDue();
    box.endDifference();
    assert.deepEqual([box.channelPts("7"), box.channelPts("8")], [410, 60]);
});

test("updates that came before the state go before the dialog list", () => {
    const box = new MessageBox();
    box.process(short(channelMessage(7, 10, 50)));
    box.startChannels([dialog(7, 51, 11), dialog(8, 60, 3)]);
    assert.deepEqual(ids(box.setState(STATE)), [10]);
    assert.deepEqual([box.channelPts("7"), box.channelPts("8")], [50, 60]);
});
