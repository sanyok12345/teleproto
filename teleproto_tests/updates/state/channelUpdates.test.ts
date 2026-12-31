import { test } from "vitest";
import assert from "node:assert/strict";
import bigInt from "big-integer";
import { Api } from "../../../teleproto/tl";
import { channel, channelMessage, message, short } from "../objects";
import { announced, channelDifference, difference, ids, recovering, started } from "./box";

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
