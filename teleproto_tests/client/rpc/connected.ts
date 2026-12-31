import { vi } from "vitest";
import { Api, TelegramClient } from "../../../teleproto";
import type { TelegramClientParams } from "../../../teleproto/client/TelegramBaseClient";
import { RPCMessageToError } from "../../../teleproto/errors";
import { Logger } from "../../../teleproto/extensions";
import Deferred from "../../../teleproto/extensions/Deferred";
import type { MTProtoSender, RequestState } from "../../../teleproto/network";
import { MemorySession } from "../../../teleproto/sessions";

export const refusal = (errorCode: number, errorMessage: string) =>
    RPCMessageToError(new Api.RpcError({ errorCode, errorMessage }), new Api.help.GetConfig());

export const message = (text = "hi", peer: Api.TypeInputPeer = new Api.InputPeerSelf()) => new Api.messages.SendMessage({ peer, message: text });

export function connected(options: TelegramClientParams = {}) {
    const client = new TelegramClient(new MemorySession(), 1, "hash", { baseLogger: new Logger("none" as never), ...options });
    const send = vi.fn<(state: RequestState) => void>();
    const cancel = vi.fn((state: RequestState, reason: unknown) => state.reject(reason));
    client._sender = { addStateToQueue: send, cancelRequest: cancel } as unknown as MTProtoSender;
    client._connectedDeferred.resolve();
    return { client, send, cancel };
}

export function startMove(client: TelegramClient, dcId: number, reached: () => MTProtoSender, ms: number) {
    client._sender = undefined;
    const task = new Promise<boolean>((resolve) => setTimeout(() => ((client._sender = reached()), resolve(true)), ms));
    client._mainConnection.move = { dcId, task, opened: new Deferred() };
}

export function answering(...answers: unknown[]) {
    const connection = connected();
    connection.send.mockImplementation((state) => {
        const answer = answers.shift();
        if (answer instanceof Error) state.reject(answer);
        else state.resolve(answer);
    });
    return connection;
}
