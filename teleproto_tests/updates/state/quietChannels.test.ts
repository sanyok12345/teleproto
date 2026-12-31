import { test } from "vitest";
import assert from "node:assert/strict";
import bigInt from "big-integer";
import { MessageBox } from "../../../teleproto/client/updates/state/MessageBox";
import { Api } from "../../../teleproto/tl";
import { channel, channelMessage, newMessage, short } from "../objects";
import { announced, channelDifference, Clock, container, difference, gapOf, ids, STATE, started, state, tooLong } from "./box";

const LAST_DATE = 1000;
const dated = (id: number, date: number) => new Api.Message({ id, peerId: channel(9), date, message: `m${id}` });
const deleted = (id: number, pts: number) => new Api.UpdateDeleteChannelMessages({ channelId: bigInt(9), messages: [id], pts, ptsCount: 1 });
const edited = (id: number, editDate: number) =>
    new Api.UpdateEditChannelMessage({ message: Object.assign(dated(id, 1), { editDate }), pts: 499, ptsCount: 1 });
const live = (id: number, pts: number) => short(new Api.UpdateNewChannelMessage({ message: dated(id, LAST_DATE + 9), pts, ptsCount: 1 }));

function behind() {
    const box = new MessageBox({ now: new Clock().now });
    box.setState({ ...STATE, date: LAST_DATE });
    box.fallBehind();
    box.requestDifference();
    box.takeDue();
    return box;
}

function metInDifference(pts = 500) {
    const box = behind();
    const answer = difference([], 100, [announced(9, pts)]);
    answer.state = Object.assign(state(100), { date: LAST_DATE + 50 });
    box.applyDifference(answer);
    box.endDifference();
    assert.deepEqual(box.takeDue().channels, ["9"]);
    return { box, askedPts: box.beginChannelDifference("9")! };
}

test("a channel met in a difference is asked for its last updates and gives only what is newer than the last known date", () => {
    const { box, askedPts } = metInDifference();
    assert.equal(askedPts, 410);
    const answer = channelDifference([dated(12, LAST_DATE + 5), dated(10, LAST_DATE - 5), dated(11, LAST_DATE)], 500);
    answer.otherUpdates = [edited(8, LAST_DATE + 1), edited(9, LAST_DATE - 1), deleted(1, 500)];
    const updates = box.applyChannelDifference("9", askedPts, answer);
    assert.deepEqual(ids(updates), [11, 12, 8]);
    assert.ok(updates.every(({ missed }) => missed));
    box.endChannelDifference("9");
    assert.deepEqual([box.channelPts("9"), box.takeDue().channels, box.snapshot()?.date], [500, [], LAST_DATE + 50]);
});

test("a channel with more new updates than it was asked for announces one gap", () => {
    const { box, askedPts } = metInDifference();
    const first = Object.assign(channelDifference([dated(11, LAST_DATE + 1), dated(12, LAST_DATE + 2)], 500), { final: undefined });
    const updates = box.applyChannelDifference("9", askedPts, first);
    const { previousPts, pts, topMessageId, recovered, complete } = gapOf(updates);
    assert.deepEqual([ids(updates), { previousPts, pts, topMessageId, recovered, complete }], [
        [11, 12],
        { previousPts: 410, pts: 500, topMessageId: 12, recovered: 2, complete: false },
    ]);
    const second = box.applyChannelDifference("9", 500, channelDifference([dated(13, LAST_DATE + 3)], 501));
    assert.deepEqual([second.length, ids(second)], [1, [13]]);
});

test("a new channel that was asked for all its updates has no gap", () => {
    const { box, askedPts } = metInDifference(3);
    assert.equal(askedPts, 1);
    const updates = box.applyChannelDifference("9", askedPts, channelDifference([dated(1, LAST_DATE + 1)], 3));
    assert.deepEqual([updates.length, ids(updates)], [1, [1]]);
});

test("posts from before the account joined a channel are not missed ones", () => {
    const { box, askedPts } = metInDifference();
    const answer = channelDifference([dated(11, LAST_DATE + 1), dated(12, LAST_DATE + 9)], 500);
    answer.chats = [new Api.Channel({ id: bigInt(9), title: "c", photo: new Api.ChatPhotoEmpty(), date: LAST_DATE + 9 })];
    assert.deepEqual(ids(box.applyChannelDifference("9", askedPts, answer)), [12]);
});

test("a too long difference of a channel met just now gives the messages newer than the last known date", () => {
    const { box, askedPts } = metInDifference();
    const answer = tooLong(9, 700, 13, [dated(13, LAST_DATE + 2), dated(12, LAST_DATE + 1), dated(11, LAST_DATE - 1)]);
    assert.deepEqual(ids(box.applyChannelDifference("9", askedPts, answer)), [12, 13]);
});

test("the first live post of a channel waits for the missed ones while the account is behind", () => {
    const box = behind();
    assert.deepEqual(box.process(live(12, 60)), []);
    assert.deepEqual(box.takeDue().channels, ["9"]);
    assert.equal(box.beginChannelDifference("9"), 1);
    assert.deepEqual(ids(box.applyChannelDifference("9", 1, channelDifference([dated(10, 1), dated(11, LAST_DATE + 1)], 59))), [11]);
    assert.deepEqual(ids(box.endChannelDifference("9")), [12]);
    assert.deepEqual(ids(box.process(live(13, 61))), [13]);
});

test("a post sent to a channel not heard from while the account is behind does not come back as a new one", () => {
    const box = behind();
    assert.deepEqual(box.process(live(12, 60), { noDispatch: true }), []);
    assert.deepEqual(box.takeDue().channels, ["9"]);
    const askedPts = box.beginChannelDifference("9")!;
    const updates = box.applyChannelDifference("9", askedPts, channelDifference([dated(11, LAST_DATE + 1), dated(12, LAST_DATE + 9)], 60));
    assert.deepEqual([...ids(updates), ...ids(box.endChannelDifference("9"))], [11]);
});

const answered = (answer: Api.updates.TypeChannelDifference) => (box: MessageBox, askedPts: number) => box.applyChannelDifference("9", askedPts, answer);

test.each([
    ["a longer difference", [11], answered(channelDifference([dated(11, LAST_DATE + 1), dated(13, LAST_DATE + 9), dated(14, LAST_DATE + 9)], 502))],
    ["a difference without the live posts", [11], answered(channelDifference([dated(11, LAST_DATE + 1)], 520))],
    ["only the latest posts", [11], answered(tooLong(9, 700, 99, [dated(99, LAST_DATE + 9), dated(11, LAST_DATE + 1)]))],
    ["something unreadable", [], (box: MessageBox) => box.skipChannel("9", 700)],
    ["an invalid position", [], (box: MessageBox) => (box.resetChannel("9", 700), [])],
    ["nothing", [], (box: MessageBox) => box.forgetChannel("9")],
])("posts that came live are delivered as such when the server answers with %s", (_name, missedIds, answer) => {
    const box = behind();
    for (const update of [live(12, 500), live(13, 501)]) assert.deepEqual(box.process(update), []);
    box.takeDue();
    const askedPts = box.beginChannelDifference("9")!;
    const updates = [...answer(box, askedPts), ...box.endChannelDifference("9")];
    assert.deepEqual([askedPts, ids(updates), box.channelPts("9")], [409, [...missedIds, 12, 13], 501]);
    assert.equal(updates.filter(({ missed }) => missed).length, missedIds.length);
    assert.deepEqual([ids(box.process(live(14, 502))), box.takeDue().channels], [[14], []]);
});

test("a server that is behind its own posts is asked again and brings no old ones", () => {
    const box = behind();
    box.process(live(12, 500));
    box.takeDue();
    assert.deepEqual(answered(channelDifference([], 409))(box, box.beginChannelDifference("9")!), []);
    assert.deepEqual([box.endChannelDifference("9"), box.takeDue().channels, box.beginChannelDifference("9")], [[], ["9"], 409]);
    const updates = answered(channelDifference([dated(3, LAST_DATE - 9), dated(11, LAST_DATE + 1)], 499))(box, 409);
    assert.deepEqual([...ids(updates), ...ids(box.endChannelDifference("9"))], [11, 12]);
});

test("a channel announced without its position is still asked for the missed posts when a live one comes first", () => {
    const box = behind();
    box.applyDifference(difference([], 100, [announced(9)]));
    box.endDifference();
    assert.deepEqual(box.process(live(12, 500)), []);
    assert.deepEqual([box.takeDue().channels, box.beginChannelDifference("9")], [["9"], 409]);
    assert.deepEqual(ids(box.applyChannelDifference("9", 409, channelDifference([dated(11, LAST_DATE + 1)], 500))), [11]);
    assert.deepEqual(ids(box.endChannelDifference("9")), [12]);
});

test("the latest message of a channel is not taken for a delivered one while its missed posts are fetched", () => {
    const box = behind();
    box.applyDifference(difference([], 100, [announced(9)]));
    box.seedChannel("9", 500, 12);
    box.takeDue();
    const askedPts = box.beginChannelDifference("9")!;
    const answer = channelDifference([dated(11, LAST_DATE + 1), dated(12, LAST_DATE + 2)], 500);
    assert.deepEqual(ids(box.applyChannelDifference("9", askedPts, answer)), [11, 12]);
});

test("a live post of a new channel does not wait while a small gap of the account is filled", () => {
    const { box, clock } = started();
    assert.deepEqual(box.process(short(newMessage(1, 102))), []);
    clock.advance(1000);
    assert.ok(box.takeDue().difference);
    assert.deepEqual(ids(box.process(live(12, 500))), [12]);
    assert.deepEqual(box.takeDue().channels, []);
});

test("a deletion that came live while its channel was asked for the missed updates is delivered", () => {
    const box = behind();
    assert.deepEqual(box.process(short(deleted(5, 60))), []);
    assert.deepEqual(box.takeDue().channels, ["9"]);
    const askedPts = box.beginChannelDifference("9")!;
    const answer = Object.assign(channelDifference([], 60), { otherUpdates: [deleted(4, 59), deleted(5, 60)] });
    const updates = [...box.applyChannelDifference("9", askedPts, answer), ...box.endChannelDifference("9")];
    assert.deepEqual(updates.map(({ update }) => (update as Api.UpdateDeleteChannelMessages).messages), [[5]]);
});

test("the date stands still from the loss of the line to the end of the difference", () => {
    const { box } = started();
    box.fallBehind();
    box.process(container(6));
    assert.deepEqual([box.state?.seq, box.state?.date], [6, STATE.date]);
    box.requestDifference();
    assert.equal(box.takeDue().difference?.date, STATE.date);
    box.endDifference();
    box.process(container(7));
    assert.equal(box.state?.date, 2);
});

test("a restart does not forget since when a channel was missed", () => {
    const { box } = metInDifference();
    const saved = box.snapshot()!;
    assert.deepEqual([saved.date, saved.channels, saved.pendingChannels], [LAST_DATE, {}, ["9"]]);
    const restarted = new MessageBox();
    restarted.restore(saved);
    restarted.setState(saved);
    assert.deepEqual(restarted.takeDue().channels, ["9"]);
    restarted.seedChannel("9", 500);
    assert.equal(restarted.beginChannelDifference("9"), 410);
    assert.deepEqual(ids(restarted.applyChannelDifference("9", 410, channelDifference([dated(10, 1), dated(11, LAST_DATE + 1)], 500))), [11]);
    restarted.endChannelDifference("9");
    assert.deepEqual(restarted.snapshot()?.channels, { 9: 500 });
});

test("a post delivered before a restart does not come again with the missed ones", () => {
    const box = behind();
    assert.deepEqual(ids(box.process(live(1, 2))), [1]);
    const restarted = new MessageBox();
    const saved = box.snapshot()!;
    restarted.restore(saved);
    restarted.setState(saved);
    restarted.seedChannel("9", 4);
    restarted.takeDue();
    const askedPts = restarted.beginChannelDifference("9")!;
    const missed = channelDifference([dated(1, LAST_DATE + 9), dated(2, LAST_DATE + 9)], 4);
    assert.deepEqual([askedPts, ids(restarted.applyChannelDifference("9", askedPts, missed))], [1, [2]]);
});

test("a channel heard from while nothing is missed starts from its first update", () => {
    const { box } = started();
    assert.deepEqual(ids(box.process(short(channelMessage(9, 1, 50)))), [1]);
    assert.deepEqual([box.channelPts("9"), box.takeDue().channels], [50, []]);
});
