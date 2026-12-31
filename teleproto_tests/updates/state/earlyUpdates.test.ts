import { test } from "vitest";
import assert from "node:assert/strict";
import bigInt from "big-integer";
import { MessageBox } from "../../../teleproto/client/updates/state/MessageBox";
import { Api } from "../../../teleproto/tl";
import { newMessage, short, user } from "../objects";
import { Clock, container, ids, plain, STATE } from "./box";

test("buffers stateful updates until the state is known", () => {
    const clock = new Clock();
    const box = new MessageBox({ now: clock.now });
    assert.deepEqual(box.process(short(newMessage(1, 101))), []);
    assert.equal(box.stateRequired, true);
    assert.equal(box.process(plain()).length, 1);
    assert.deepEqual(ids(box.setState(STATE)), [1]);
    assert.equal(box.stateRequired, false);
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

test("the newest updates that came before the state are kept", () => {
    const COUNT = 150_000;
    const box = new MessageBox();
    const read = (pts: number) => new Api.UpdateReadHistoryOutbox({ peer: user(1), maxId: 1, pts, ptsCount: 1 });
    for (let pts = 1; pts <= COUNT; pts++) box.process(short(read(pts)));
    const delivered = box.setState({ ...STATE, pts: COUNT });
    assert.ok(delivered.length >= 10_000 && delivered.length <= 20_000);
    assert.deepEqual([(delivered.at(-1)!.update as Api.UpdateReadHistoryOutbox).pts, box.state?.pts], [COUNT, COUNT]);
});
