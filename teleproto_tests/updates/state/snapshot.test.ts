import { test } from "vitest";
import assert from "node:assert/strict";
import { MessageBox } from "../../../teleproto/client/updates/state/MessageBox";
import { channelMessage, short } from "../objects";
import { announced, recovering, started, STATE } from "./box";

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
