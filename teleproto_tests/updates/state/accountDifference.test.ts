import { test } from "vitest";
import assert from "node:assert/strict";
import bigInt from "big-integer";
import { Api } from "../../../teleproto/tl";
import { message, newMessage, short, user } from "../objects";
import { container, difference, gapOf, ids, started, state, STATE } from "./box";

test("postpones live updates during a difference and applies them after it", () => {
    const { box } = started();
    box.requestDifference();
    assert.deepEqual(box.takeDue().difference, { pts: 100, qts: 10, date: 1 });
    assert.deepEqual(box.process(short(newMessage(5, 105))), []);
    const result = box.applyDifference(difference([message(1), message(2), message(3), message(4)], 104));
    assert.deepEqual(ids(result.updates), [1, 2, 3, 4]);
    assert.ok(result.updates.every((envelope) => envelope.missed));
    assert.equal(result.next, undefined);
    assert.deepEqual(ids(box.endDifference()), [5]);
    assert.equal(box.state?.pts, 105);
});

test("follows difference slices and too long differences", () => {
    const { box } = started();
    box.requestDifference();
    box.takeDue();
    const slice = box.applyDifference(
        new Api.updates.DifferenceSlice({
            newMessages: [message(1)],
            newEncryptedMessages: [],
            otherUpdates: [],
            chats: [],
            users: [],
            intermediateState: state(150),
        }),
    );
    assert.deepEqual(slice.next, { pts: 150, qts: 10, date: 1 });
    const skipped = box.applyDifference(new Api.updates.DifferenceTooLong({ pts: 500 }));
    assert.deepEqual(skipped.next, { pts: 500, qts: 10, date: 1 });
    const gap = gapOf(skipped.updates);
    assert.equal(gap.channelId, undefined);
    assert.equal(gap.previousPts, 150);
    assert.equal(gap.pts, 500);
    assert.equal(box.applyDifference(new Api.updates.DifferenceEmpty({ date: 9, seq: 7 })).next, undefined);
    box.endDifference();
    assert.deepEqual(box.state, { pts: 500, qts: 10, date: 9, seq: 7 });
});

test("retries a failed difference after the given delay", () => {
    const { box, clock } = started();
    box.requestDifference();
    box.takeDue();
    box.endDifference(2000);
    assert.equal(box.takeDue().difference, undefined);
    assert.equal(box.nextDeadline(), clock.value + 2000);
    clock.advance(2000);
    assert.ok(box.takeDue().difference);
});

test("a slice that leads nowhere ends the difference", () => {
    const { box } = started();
    box.requestDifference();
    box.takeDue();
    const slice = (pts: number) => new Api.updates.DifferenceSlice({ newMessages: [], newEncryptedMessages: [], otherUpdates: [], chats: [], users: [], intermediateState: state(pts) });
    assert.equal(box.applyDifference(slice(101)).next?.pts, 101);
    assert.equal(box.applyDifference(slice(101)).next, undefined);
});

test("orders containers by seq and fetches the difference for a seq gap", () => {
    const { box, clock } = started();
    assert.deepEqual(box.process(container(7)), []);
    assert.equal(box.process(container(6)).length, 2);
    assert.equal(box.state?.seq, 7);
    assert.deepEqual(box.process(container(9)), []);
    clock.advance(700);
    assert.ok(box.takeDue().difference);
});

test("containers with nothing to hold do not push out the others", () => {
    const { box } = started();
    box.requestDifference();
    box.takeDue();
    const presses = new Api.UpdateBotCallbackQuery({ queryId: bigInt(1), userId: bigInt(1), peer: user(1), msgId: 1, chatInstance: bigInt(1) });
    const container = (...updates: Api.TypeUpdate[]) => new Api.Updates({ updates, users: [], chats: [], date: 1, seq: 0 });
    box.process(container(presses));
    for (let i = 0; i < 1100; i++) box.process(container());
    box.applyDifference(new Api.updates.DifferenceEmpty({ date: 1, seq: STATE.seq }));
    assert.deepEqual(box.endDifference().map(({ update }) => update), [presses]);
});

test("thousands of updates without a position wait for a difference", () => {
    const { box } = started();
    box.requestDifference();
    box.takeDue();
    for (let i = 0; i < 5000; i++) box.process(container(0));
    assert.equal(box.endDifference().length, 5000);
});
