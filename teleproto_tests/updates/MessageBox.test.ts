import { test } from "vitest";
import assert from "node:assert/strict";
import bigInt from "big-integer";
import { Api } from "../../teleproto/tl";
import { MessageBox, type UpdateState } from "../../teleproto/client/updates/MessageBox";
import type { UpdateEnvelope } from "../../teleproto/client/updates/updateKinds";
import { PtsSequence } from "../../teleproto/client/updates/PtsSequence";
import { UpdateGap } from "../../teleproto/client/updates/UpdateGap";

class Clock {
    value = 1_000_000;
    readonly now = () => this.value;
    advance(ms: number) {
        this.value += ms;
    }
}

const STATE: UpdateState = { pts: 100, qts: 10, date: 1, seq: 5 };

const user = (id: number) => new Api.PeerUser({ userId: bigInt(id) });
const channel = (id: number) => new Api.PeerChannel({ channelId: bigInt(id) });
const message = (id: number, peer: Api.TypePeer = user(1)) => new Api.Message({ id, peerId: peer, date: 1, message: `m${id}` });
const newMessage = (id: number, pts: number, ptsCount = 1) =>
    new Api.UpdateNewMessage({ message: message(id), pts, ptsCount });
const channelMessage = (channelId: number, id: number, pts: number, ptsCount = 1) =>
    new Api.UpdateNewChannelMessage({ message: message(id, channel(channelId)), pts, ptsCount });
const short = (update: Api.TypeUpdate) => new Api.UpdateShort({ update, date: 1 });
const plain = () => new Api.UpdateDcOptions({ dcOptions: [] });
const container = (seq: number, updates: Api.TypeUpdate[] = [plain()]) =>
    new Api.Updates({ updates, users: [], chats: [], date: 2, seq });
const state = (pts: number, seq = 5) => new Api.updates.State({ pts, qts: 10, date: 1, seq, unreadCount: 0 });
const difference = (messages: Api.TypeMessage[], pts: number, otherUpdates: Api.TypeUpdate[] = []) =>
    new Api.updates.Difference({ newMessages: messages, newEncryptedMessages: [], otherUpdates, chats: [], users: [], state: state(pts) });
const channelDifference = (messages: Api.TypeMessage[], pts: number) =>
    new Api.updates.ChannelDifference({ final: true, pts, newMessages: messages, otherUpdates: [], chats: [], users: [] });
const tooLong = (channelId: number, pts: number, topMessage: number, messages: Api.TypeMessage[]) =>
    new Api.updates.ChannelDifferenceTooLong({
        final: true,
        dialog: new Api.Dialog({
            peer: channel(channelId),
            topMessage,
            readInboxMaxId: 0,
            readOutboxMaxId: 0,
            unreadCount: 0,
            unreadMentionsCount: 0,
            unreadReactionsCount: 0,
            unreadPollVotesCount: 0,
            notifySettings: new Api.PeerNotifySettings({}),
            pts,
        }),
        messages,
        chats: [],
        users: [],
    });

const ids = (envelopes: UpdateEnvelope[]) =>
    envelopes.filter((envelope) => !(envelope.update instanceof UpdateGap)).map((envelope) => (envelope.update as { message?: { id: number } }).message?.id);
const gapOf = (envelopes: UpdateEnvelope[]) => {
    const last = envelopes[envelopes.length - 1]?.update;
    assert.ok(last instanceof UpdateGap);
    return last;
};

function started() {
    const clock = new Clock();
    const box = new MessageBox({ now: clock.now });
    box.setState(STATE);
    return { box, clock };
}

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

test("an update without its own pts asks for the difference once", () => {
    const { box, clock } = started();
    const empty = new Api.MessageEmpty({ id: 714, peerId: channel(7) });
    box.process(short(channelMessage(7, 10, 1126)));
    box.process(short(new Api.UpdateNewChannelMessage({ message: empty, pts: 1127, ptsCount: 0 })));
    assert.deepEqual(box.takeDue().channels, ["7"]);
    box.beginChannelDifference("7");
    box.applyChannelDifference("7", 1126, new Api.updates.ChannelDifferenceEmpty({ final: true, pts: 1126 }));
    box.endChannelDifference("7");
    clock.advance(60_000);
    assert.deepEqual(box.takeDue(), { channels: [] });
    assert.deepEqual(ids(box.process(short(channelMessage(7, 715, 1127)))), [715]);
});

test("an empty message does not hide the real one with its ID", () => {
    const { box } = started();
    const empty = new Api.MessageEmpty({ id: 1, peerId: user(1) });
    assert.equal(box.process(short(new Api.UpdateNewMessage({ message: empty, pts: 101, ptsCount: 1 }))).length, 1);
    assert.deepEqual(ids(box.process(short(newMessage(1, 102)))), [1]);
    assert.deepEqual(box.process(short(newMessage(1, 103))), []);
});

test("delivers what was held while the state was unknown, though the state already counts it", () => {
    const box = new MessageBox({ now: new Clock().now });
    const direct = new Api.UpdateShortMessage({ id: 1, userId: bigInt(1), message: "m1", pts: 101, ptsCount: 1, date: 1 });
    box.process(direct);
    box.process(container(6, [newMessage(2, 102)]));
    assert.deepEqual(box.setState({ ...STATE, pts: 102, seq: 6 }).map(({ update }) => (update as { id?: number; message?: { id: number } }).id ?? (update as any).message.id), [1, 2]);
    assert.deepEqual([box.state?.pts, box.takeDue().difference], [102, undefined]);
});

test("what is missing between the held updates and the state is asked for at once", () => {
    const box = new MessageBox({ now: new Clock().now });
    box.process(short(newMessage(1, 101)));
    assert.deepEqual(ids(box.setState({ ...STATE, pts: 103 })), [1]);
    assert.equal(box.takeDue().difference?.pts, 101);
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

test("orders containers by seq and fetches the difference for a seq gap", () => {
    const { box, clock } = started();
    assert.deepEqual(box.process(container(7)), []);
    assert.equal(box.process(container(6)).length, 2);
    assert.equal(box.state?.seq, 7);
    assert.deepEqual(box.process(container(9)), []);
    clock.advance(700);
    assert.ok(box.takeDue().difference);
});

test("buffers stateful updates until the state is known", () => {
    const clock = new Clock();
    const box = new MessageBox({ now: clock.now });
    assert.deepEqual(box.process(short(newMessage(1, 101))), []);
    assert.equal(box.stateRequired, true);
    assert.equal(box.process(plain()).length, 1);
    assert.deepEqual(ids(box.setState(STATE)), [1]);
    assert.equal(box.stateRequired, false);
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

test("starts a channel from its first update and recovers a gap", () => {
    const { box } = started();
    assert.deepEqual(ids(box.process(short(channelMessage(7, 1, 50)))), [1]);
    assert.equal(box.channelPts("7"), 50);
    assert.deepEqual(box.process(short(channelMessage(7, 3, 52))), []);
    assert.deepEqual(box.takeDue().channels, ["7"]);
    assert.deepEqual(box.takeDue().channels, []);
    assert.equal(box.beginChannelDifference("7"), 50);
    assert.deepEqual(box.process(short(channelMessage(7, 4, 53))), []);
    const recovered = box.applyChannelDifference("7", 50, channelDifference([message(3, channel(7)), message(2, channel(7))], 52));
    assert.deepEqual(ids(recovered), [2, 3]);
    assert.ok(recovered.every((envelope) => envelope.missed));
    assert.deepEqual(ids(box.endChannelDifference("7")), [4]);
    assert.equal(box.channelPts("7"), 53);
    assert.equal(box.lastMessageId("7"), 4);
});

test("delivers newer messages of a too long channel difference and skips to its pts", () => {
    const { box } = started();
    box.process(short(channelMessage(7, 10, 50)));
    box.requestChannel("7", true);
    assert.deepEqual(box.takeDue().channels, ["7"]);
    box.beginChannelDifference("7");
    const updates = box.applyChannelDifference("7", 50, tooLong(7, 400, 30, [message(30, channel(7)), message(29, channel(7))]));
    assert.deepEqual(ids(updates), [29, 30]);
    const gap = gapOf(updates);
    assert.equal(gap.channelId?.toString(), "7");
    assert.deepEqual(
        { previousPts: gap.previousPts, pts: gap.pts, lastMessageId: gap.lastMessageId, topMessageId: gap.topMessageId, recovered: gap.recovered, complete: gap.complete },
        { previousPts: 50, pts: 400, lastMessageId: 10, topMessageId: 30, recovered: 2, complete: false },
    );
    box.endChannelDifference("7");
    assert.equal(box.channelPts("7"), 400);
    assert.equal(box.lastMessageId("7"), 30);
});

test("delivers only the top message of a too long channel difference when none was seen", () => {
    const { box } = started();
    box.seedChannel("8", 50);
    box.requestChannel("8", true);
    box.takeDue();
    box.beginChannelDifference("8");
    const updates = box.applyChannelDifference("8", 50, tooLong(8, 400, 30, [message(30, channel(8)), message(29, channel(8))]));
    assert.deepEqual(ids(updates), [30]);
    assert.equal(gapOf(updates).complete, false);
});

test("merges a backfill into a too long channel difference", () => {
    const { box } = started();
    box.process(short(channelMessage(7, 26, 50)));
    box.requestChannel("7", true);
    box.takeDue();
    box.beginChannelDifference("7");
    const backfill = { messages: [message(29, channel(7)), message(28, channel(7)), message(27, channel(7))], users: [], chats: [], complete: true };
    const updates = box.applyChannelDifference("7", 50, tooLong(7, 400, 30, [message(30, channel(7))]), backfill);
    assert.deepEqual(ids(updates), [27, 28, 29, 30]);
    assert.ok(updates.slice(0, 4).every((envelope) => envelope.missed));
    const gap = gapOf(updates);
    assert.equal(gap.recovered, 4);
    assert.equal(gap.complete, true);
});

test("logs a recovered channel gap as info and a lossy one as a warning", () => {
    const lines: string[] = [];
    const record = (level: string) => (text: string) => void lines.push(`${level}: ${text}`);
    const box = new MessageBox({ log: { debug: record("debug"), info: record("info"), warn: record("warn") } });
    box.setState(STATE);
    box.process(short(channelMessage(7, 28, 50)));
    box.process(short(channelMessage(8, 10, 50)));
    box.seedChannel("9", 50);
    const backfill = { messages: [message(29, channel(7))], users: [], chats: [], complete: true };
    for (const id of ["7", "8", "9"]) {
        box.requestChannel(id, true);
        box.takeDue();
        box.beginChannelDifference(id);
        box.applyChannelDifference(id, 50, tooLong(Number(id), 400, 30, [message(30, channel(Number(id)))]), id === "7" ? backfill : undefined);
        box.endChannelDifference(id);
    }
    assert.deepEqual(lines, [
        "info: Channel 7 difference is too long, delivering 2 recent messages and skipping to pts 400",
        "warn: Channel 8 difference is too long, delivering 1 recent messages and skipping to pts 400, some messages from 11 to 30 may be lost",
        "warn: Channel 9 difference is too long, delivering 1 recent messages and skipping to pts 400",
    ]);
});

test("retries and polls channels on their own deadlines", () => {
    const { box, clock } = started();
    box.seedChannel("7", 50);
    box.requestChannel("7", false);
    box.takeDue();
    box.endChannelDifference("7", { retryInMs: 2000 });
    assert.deepEqual(box.takeDue().channels, []);
    clock.advance(2000);
    assert.deepEqual(box.takeDue().channels, ["7"]);
    box.endChannelDifference("7", { pollInMs: 5000 });
    assert.equal(box.nextChannelAt("7"), clock.value + 5000);
    clock.advance(4999);
    assert.deepEqual(box.takeDue().channels, []);
    clock.advance(1);
    assert.deepEqual(box.takeDue().channels, ["7"]);
    box.endChannelDifference("7");
    assert.equal(box.nextDeadline(), undefined);
});

test("routes channelTooLong of an unknown channel through the common difference", () => {
    const { box } = started();
    box.process(short(new Api.UpdateChannelTooLong({ channelId: bigInt(9) })));
    const work = box.takeDue();
    assert.ok(work.difference);
    assert.deepEqual(work.channels, []);
    box.applyDifference(difference([], 100, [new Api.UpdateChannelTooLong({ channelId: bigInt(9) })]));
    box.endDifference();
    assert.deepEqual(box.takeDue().channels, ["9"]);
    assert.equal(box.channelPts("9"), undefined);
});

test("restores what it snapshots", () => {
    const { box } = started();
    box.process(short(channelMessage(7, 10, 50)));
    const snapshot = box.snapshot()!;
    assert.deepEqual(snapshot, { ...STATE, channels: { 7: 50 }, channelMessageIds: { 7: 10 } });
    const restored = new MessageBox();
    restored.restore(snapshot);
    restored.setState(snapshot);
    assert.deepEqual(restored.snapshot(), snapshot);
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

test("the same update is held once", () => {
    const sequence = new PtsSequence<string>(700);
    sequence.set(100);
    for (const [pts, count] of [[105, 1], [103, 1], [105, 1], [103, 1], [103, 0], [103, 0]]) sequence.offer(pts, count, "update", 0);
    assert.equal(sequence.pendingCount, 4);
});

test("a backlog takes limited memory and the difference brings what it lacks", () => {
    const BACKLOG = 150_000;
    const sequence = new PtsSequence<number>(700);
    sequence.set(100);
    for (let pts = 102; pts < 102 + BACKLOG; pts++) sequence.offer(pts, 1, pts, 0);
    assert.ok(sequence.pendingCount <= 20_000);
    sequence.begin();
    sequence.set(BACKLOG - 9_000);
    const applied = sequence.end(0);
    assert.deepEqual([applied[0], applied.at(-1)], [BACKLOG - 8_999, 101 + BACKLOG]);
});

test("the newest updates that came before the state are kept", () => {
    const COUNT = 150_000;
    const box = new MessageBox();
    const read = (pts: number) => new Api.UpdateReadHistoryOutbox({ peer: user(1), maxId: 1, pts, ptsCount: 1 });
    for (let pts = 1; pts <= COUNT; pts++) box.process(short(read(pts)));
    const delivered = box.setState({ ...STATE, pts: COUNT });
    assert.ok(delivered.length >= 10_000 && delivered.length <= 20_000);
    assert.deepEqual([(delivered.at(-1)!.update as Api.UpdateReadHistoryOutbox).pts, box.state?.pts], [COUNT, COUNT]);
});

test("a missing update is asked for once while the answer is on its way", () => {
    const sequence = new PtsSequence<number>(700, 50);
    sequence.set(100);
    sequence.offer(102, 1, 102, 0);
    assert.deepEqual([sequence.repairDeadline(), sequence.takeRepair()], [50, 100]);
    sequence.offer(103, 1, 103, 60);
    assert.equal(sequence.repairDeadline(), undefined);
    sequence.offer(101, 1, 101, 70);
    sequence.offer(105, 1, 105, 80);
    assert.equal(sequence.repairDeadline(), 130);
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

const announced = (channelId: number, pts?: number) => new Api.UpdateChannelTooLong({ channelId: bigInt(channelId), pts });

function recovering() {
    const start = started();
    start.box.process(short(channelMessage(7, 1, 50)));
    start.box.process(short(announced(7, 51)));
    assert.deepEqual(start.box.takeDue().channels, ["7"]);
    return start;
}

test("asks a channel again when more was announced while its answer was on the way", () => {
    const { box, clock } = recovering();
    box.beginChannelDifference("7");
    box.process(short(announced(7, 52)));
    box.applyChannelDifference("7", 50, channelDifference([message(2, channel(7))], 51));
    box.endChannelDifference("7");
    assert.deepEqual(box.takeDue().channels, ["7"]);
    box.beginChannelDifference("7");
    box.applyChannelDifference("7", 51, channelDifference([message(3, channel(7))], 52));
    box.endChannelDifference("7");
    clock.advance(5000);
    assert.deepEqual(box.takeDue().channels, []);
});

test("asks only once more for what was announced and does not come", () => {
    const { box, clock } = recovering();
    box.beginChannelDifference("7");
    box.process(short(announced(7, 60)));
    for (const asked of [["7"], []]) {
        box.endChannelDifference("7");
        assert.deepEqual(box.takeDue().channels, asked);
        box.beginChannelDifference("7");
    }
    clock.advance(60_000);
    assert.deepEqual(box.takeDue().channels, []);
});

test("an announcement the answer already covers needs no second question", () => {
    for (const [pts, asked] of [[51, []], [52, ["7"]], [undefined, ["7"]]] as const) {
        const { box } = recovering();
        box.beginChannelDifference("7");
        box.process(short(announced(7, pts)));
        box.applyChannelDifference("7", 50, channelDifference([message(2, channel(7))], 51));
        box.endChannelDifference("7");
        assert.deepEqual(box.takeDue().channels, asked);
    }
});

test("an announcement does not shorten the pause of a failing channel", () => {
    const { box, clock } = recovering();
    box.beginChannelDifference("7");
    box.endChannelDifference("7", { retryInMs: 4000 });
    box.process(short(announced(7, 60)));
    clock.advance(3999);
    assert.deepEqual(box.takeDue().channels, []);
    clock.advance(1);
    assert.deepEqual(box.takeDue().channels, ["7"]);
});

test("an answer without a new position moves a channel on only when more is to come", () => {
    for (const [final, pts] of [[true, 50], [false, 51]] as const) {
        const { box } = recovering();
        box.beginChannelDifference("7");
        box.applyChannelDifference("7", 50, Object.assign(channelDifference([], 50), { final: final || undefined }));
        assert.equal(box.channelPts("7"), pts);
    }
});

test("channels that were being recovered are asked for after a stop and after a restart", () => {
    const { box } = recovering();
    box.process(short(channelMessage(8, 1, 20)));
    box.process(short(announced(8, 21)));
    box.process(short(channelMessage(9, 1, 30)));
    box.requestChannel("9", false);
    const saved = box.snapshot()!;
    assert.deepEqual(saved.pendingChannels, ["7", "8"]);
    box.suspend();
    assert.deepEqual(box.takeDue().channels, ["7", "8"]);
    const restarted = new MessageBox();
    restarted.restore(saved);
    restarted.setState(saved);
    assert.deepEqual(restarted.takeDue().channels, ["7", "8"]);
    restarted.reset();
    assert.deepEqual([restarted.takeDue().channels, restarted.nextDeadline()], [[], undefined]);
});

test("a slice that leads nowhere ends the difference", () => {
    const { box } = started();
    box.requestDifference();
    box.takeDue();
    const slice = (pts: number) => new Api.updates.DifferenceSlice({ newMessages: [], newEncryptedMessages: [], otherUpdates: [], chats: [], users: [], intermediateState: state(pts) });
    assert.equal(box.applyDifference(slice(101)).next?.pts, 101);
    assert.equal(box.applyDifference(slice(101)).next, undefined);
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

test("thousands of updates without a position wait for a difference", () => {
    const { box } = started();
    box.requestDifference();
    box.takeDue();
    for (let i = 0; i < 5000; i++) box.process(container(0));
    assert.equal(box.endDifference().length, 5000);
});
