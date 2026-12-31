import { test } from "vitest";
import assert from "node:assert/strict";
import bigInt from "big-integer";
import { Api } from "../../../teleproto/tl";
import { message, newMessage, short, user } from "../objects";
import { difference, ids, started } from "./box";

test("delivers contiguous common updates in order", () => {
    const { box } = started();
    assert.deepEqual(ids(box.process(short(newMessage(1, 101)))), [1]);
    assert.deepEqual(ids(box.process(short(newMessage(2, 102)))), [2]);
    assert.equal(box.state?.pts, 102);
});

test("holds updates after a gap until it is filled", () => {
    const { box } = started();
    assert.deepEqual(box.process(short(newMessage(3, 103))), []);
    assert.deepEqual(box.process(short(newMessage(2, 102))), []);
    assert.deepEqual(ids(box.process(short(newMessage(1, 101)))), [1, 2, 3]);
    assert.equal(box.state?.pts, 103);
});

test("fetches the difference when a gap stays open for 700 ms", () => {
    const { box, clock } = started();
    box.process(short(newMessage(3, 103)));
    assert.equal(box.nextDeadline(), clock.value + 700);
    clock.advance(699);
    assert.equal(box.takeDue().difference, undefined);
    clock.advance(1);
    assert.deepEqual(box.takeDue().difference, { pts: 100, qts: 10, date: 1 });
    assert.equal(box.takeDue().difference, undefined);
});

test("repairs a single missing update after 50 ms", () => {
    const { box, clock } = started();
    box.process(short(newMessage(2, 102)));
    clock.advance(50);
    const work = box.takeDue();
    assert.equal(work.repair, 100);
    assert.equal(work.difference, undefined);
    assert.deepEqual(ids(box.applyRepair(100, difference([message(1)], 101))), [1, 2]);
    assert.equal(box.state?.pts, 102);
});

test("fetches the difference at once for an update overlapping the local pts", () => {
    const { box } = started();
    box.process(short(newMessage(9, 102, 3)));
    assert.ok(box.takeDue().difference);
});

test("drops stale and duplicate messages", () => {
    const { box } = started();
    assert.deepEqual(ids(box.process(short(newMessage(1, 101)))), [1]);
    assert.deepEqual(box.process(short(newMessage(1, 101))), []);
    assert.deepEqual(box.process(short(newMessage(1, 102))), []);
    assert.equal(box.state?.pts, 102);
});

test("an empty message does not hide the real one with its ID", () => {
    const { box } = started();
    const empty = new Api.MessageEmpty({ id: 1, peerId: user(1) });
    assert.equal(box.process(short(new Api.UpdateNewMessage({ message: empty, pts: 101, ptsCount: 1 }))).length, 1);
    assert.deepEqual(ids(box.process(short(newMessage(1, 102)))), [1]);
    assert.deepEqual(box.process(short(newMessage(1, 103))), []);
});

test("an update without its own pts waits while another one is missing", () => {
    const { box, clock } = started();
    const preview = new Api.UpdateWebPage({ webpage: new Api.WebPageEmpty({ id: bigInt(1) }), pts: 104, ptsCount: 0 });
    box.process(short(newMessage(4, 104)));
    box.process(short(preview));
    clock.advance(700);
    assert.ok(box.takeDue().difference);
    box.endDifference();
    assert.equal(box.hasGap, true);
    box.requestDifference();
    box.takeDue();
    box.applyDifference(difference([message(1), message(2), message(3)], 103));
    assert.deepEqual(box.endDifference().map(({ update }) => (update as { pts: number }).pts), [104, 104]);
    assert.equal(box.hasGap, false);
});

const participant = (qts: number) => new Api.UpdateChannelParticipant({ channelId: bigInt(7), date: 1, actorId: bigInt(1), userId: bigInt(2), qts });

test("orders qts updates and passes a zero qts through", () => {
    const { box } = started();
    assert.equal(box.process(short(participant(0))).length, 1);
    assert.equal(box.process(short(participant(11))).length, 1);
    assert.equal(box.process(short(participant(13))).length, 0);
    assert.equal(box.process(short(participant(12))).length, 2);
    assert.equal(box.state?.qts, 13);
});

test("a widget counts in the common sequence, a folder without a position does not", () => {
    const { box } = started();
    const widget = new Api.UpdateMessageWidgetData({ peer: user(1), msgId: 1, pts: 101, ptsCount: 1 } as never);
    assert.equal(box.process(short(widget)).length, 1);
    assert.equal(box.state?.pts, 101);
    assert.equal(box.process(short(new Api.UpdateFolderPeers({ folderPeers: [], pts: 0, ptsCount: 0 }))).length, 1);
    assert.equal(box.process(short(new Api.UpdateFolderPeers({ folderPeers: [], pts: 101, ptsCount: 1 }))).length, 0);
    assert.equal(box.state?.pts, 101);
});

test("keeps updates in order wherever they are held", () => {
    const { box } = started();
    const names = new Map<unknown, string>();
    const held = (name: string, pts: number, ptsCount: number) => {
        const update = new Api.UpdateReadHistoryOutbox({ peer: user(1), maxId: 1, pts, ptsCount });
        names.set(update, name);
        return box.process(short(update));
    };
    for (const [name, pts, count] of [["f", 106, 1], ["c", 103, 1], ["d1", 103, 0], ["e", 105, 2], ["d2", 103, 0], ["b", 102, 1]] as const) {
        assert.deepEqual(held(name, pts, count), []);
    }
    assert.deepEqual(held("again", 105, 2), []);
    assert.deepEqual(held("a", 101, 1).map(({ update }) => names.get(update)), ["a", "b", "c", "d1", "d2", "e", "f"]);
});
