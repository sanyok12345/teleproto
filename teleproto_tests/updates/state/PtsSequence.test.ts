import { test } from "vitest";
import assert from "node:assert/strict";
import { PtsSequence } from "../../../teleproto/client/updates/state/PtsSequence";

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
