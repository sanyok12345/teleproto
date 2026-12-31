import assert from "node:assert/strict";
import bigInt from "big-integer";
import { MessageBox, type UpdateState } from "../../../teleproto/client/updates/state/MessageBox";
import type { UpdateEnvelope } from "../../../teleproto/client/updates/state/UpdateEnvelope";
import { UpdateGap } from "../../../teleproto/client/updates/state/UpdateGap";
import { Api } from "../../../teleproto/tl";
import { channelMessage, dialog, serverState, short } from "../objects";

export class Clock {
    value = 1_000_000;
    readonly now = () => this.value;
    advance(ms: number) {
        this.value += ms;
    }
}

export const STATE: UpdateState = { pts: 100, qts: 10, date: 1, seq: 5 };

export const plain = () => new Api.UpdateDcOptions({ dcOptions: [] });
export const container = (seq: number, updates: Api.TypeUpdate[] = [plain()]) =>
    new Api.Updates({ updates, users: [], chats: [], date: 2, seq });
export const state = serverState;
export const difference = (messages: Api.TypeMessage[], pts: number, otherUpdates: Api.TypeUpdate[] = []) =>
    new Api.updates.Difference({ newMessages: messages, newEncryptedMessages: [], otherUpdates, chats: [], users: [], state: state(pts) });
export const channelDifference = (messages: Api.TypeMessage[], pts: number) =>
    new Api.updates.ChannelDifference({ final: true, pts, newMessages: messages, otherUpdates: [], chats: [], users: [] });
export const tooLong = (channelId: number, pts: number, topMessage: number, messages: Api.TypeMessage[]) =>
    new Api.updates.ChannelDifferenceTooLong({ final: true, dialog: dialog(channelId, pts, topMessage), messages, chats: [], users: [] });
export const announced = (channelId: number, pts?: number) => new Api.UpdateChannelTooLong({ channelId: bigInt(channelId), pts });

export const ids = (envelopes: UpdateEnvelope[]) =>
    envelopes.filter((envelope) => !(envelope.update instanceof UpdateGap)).map((envelope) => (envelope.update as { message?: { id: number } }).message?.id);
export const gapOf = (envelopes: UpdateEnvelope[]) => {
    const last = envelopes[envelopes.length - 1]?.update;
    assert.ok(last instanceof UpdateGap);
    return last;
};

export function started() {
    const clock = new Clock();
    const box = new MessageBox({ now: clock.now });
    box.setState(STATE);
    return { box, clock };
}

export function recovering() {
    const start = started();
    start.box.process(short(channelMessage(7, 1, 50)));
    start.box.process(short(announced(7, 51)));
    assert.deepEqual(start.box.takeDue().channels, ["7"]);
    return start;
}
