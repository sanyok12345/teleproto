import { afterEach, expect, test, vi } from "vitest";
import { Api, TelegramClient } from "../../teleproto";
import { RPCMessageToError } from "../../teleproto/errors";
import type { RequestState } from "../../teleproto/network";
import { SessionSlot } from "../../teleproto/network/dc/SessionSlot";
import { MemorySession } from "../../teleproto/sessions";

afterEach(() => void vi.useRealTimers());

type Answer = (state: RequestState, slot: SessionSlot) => void;

function transferring(answer: Answer, connect?: () => Promise<unknown>) {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const sent: RequestState[] = [];
    vi.spyOn(client._network, "getSession").mockImplementation(() => {
        const slot: SessionSlot = new SessionSlot({
            dcId: 2,
            idleTimeoutMs: 0,
            connect: async () => {
                await connect?.();
                return {
                    userDisconnected: false,
                    isConnected: () => true,
                    disconnect: async () => {},
                    addStateToQueue: (state: RequestState) => (sent.push(state), answer(state, slot)),
                    cancelRequest: (state: RequestState, reason: unknown) => state.reject(reason),
                } as never;
            },
        });
        return slot;
    });
    const run = (signal?: AbortSignal) => client._files.run("download", 2, () => new Api.help.GetConfig(), signal);
    return { client, run, sent };
}

const refuse = (errorCode: number, errorMessage: string): Answer => (state) =>
    state.reject(RPCMessageToError(new Api.RpcError({ errorCode, errorMessage }), new Api.help.GetConfig()));

test("a part refused for want of a login is tried on five more connections", async () => {
    for (const [code, name, count] of [[401, "SESSION_EXPIRED", 6], [401, "AUTH_KEY_UNREGISTERED", 6], [401, "ACTIVE_USER_REQUIRED", 1], [400, "LOCATION_INVALID", 1]] as const) {
        const { run, sent } = transferring(refuse(code, name));
        await expect(run()).rejects.toMatchObject({ errorMessage: name });
        expect(sent).toHaveLength(count);
    }
});
