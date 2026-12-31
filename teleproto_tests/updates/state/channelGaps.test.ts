import { test } from "vitest";
import assert from "node:assert/strict";
import { MessageBox } from "../../../teleproto/client/updates/state/MessageBox";
import { channel, channelMessage, message, short } from "../objects";
import { gapOf, ids, started, STATE, tooLong } from "./box";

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
