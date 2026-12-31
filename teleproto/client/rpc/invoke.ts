import type { MTProtoSender } from "../../compat/network/MTProtoSender";
import { RequestState } from "../../compat/network/RequestState";
import type { SessionLease } from "../../compat/network/Network";
import type { Api } from "../../tl";
import * as utils from "../../Utils";
import type { TelegramClient } from "../TelegramClient";
import { acceptAnswer, rememberPeople } from "./acceptAnswer";
import type { Call } from "./Call";
import { chainsOf } from "./chainsOf";
import { mayRepeat } from "./rules";
import { RpcCallControl } from "./RpcCallControl";
import { chooseTarget, isRunning, moveToWaitFor, NOT_CONNECTED } from "./targets";

function send(call: Call): void {
    const { control, state } = call;
    const move = moveToWaitFor(call);
    if (move) return void move.then(() => send(call), state.reject);
    if (control.aborted) return;
    try {
        call.target = chooseTarget(call);
        call.target.addStateToQueue(state);
    } catch (error) {
        state.reject(error);
    }
}

async function answerTo(call: Call): Promise<unknown> {
    const { control, state, turn } = call;
    for (;;) {
        control.check();
        turn.whenTaken(() => send(call));
        try {
            return await control.wait(state.promise);
        } catch (error) {
            control.check();
            if (!(await mayRepeat(error, call))) throw error;
        }
        state.resetPromise();
    }
}

/**
 * Invokes a raw Telegram API request and returns the result.
 *
 * Handles automatic retry on transient errors (server errors, flood waits below
 * {@link TelegramClientParams.floodSleepThreshold}, DC migration, reCAPTCHA),
 * and caches any entities found in the response.
 *
 * @param client - The Telegram client instance.
 * @param request - The MTProto request to invoke.
 * @param dcId - Optional DC to send the request to (uses a borrowed sender).
 * @param otherSender - Optional explicit sender to use instead of the default.
 * @returns The response corresponding to the request type.
 * @throws {FloodWaitError} If the flood wait exceeds `floodSleepThreshold`.
 * @throws {Error} If the request fails after all retries.
 * @hidden
 */
export async function invoke<R extends Api.AnyRequest>(
    client: TelegramClient,
    request: R,
    dcId?: number,
    otherSender?: MTProtoSender | SessionLease,
    options: Api.ApiCallOptions = {}
): Promise<R["__response"]> {
    if (request.classType !== "request") throw new Error("You can only invoke MTProtoRequests");
    const control = new RpcCallControl(options);
    const { _stops: stops, _sender: main, updates: { authorizationError } } = client;
    const ownTarget = otherSender && ("sender" in otherSender ? otherSender.sender : otherSender);
    let call: Call | undefined;
    try {
        control.check();
        const canSend = ownTarget ? !ownTarget.userDisconnected : !!dcId || isRunning(client);
        if (!canSend) throw new Error(NOT_CONNECTED);
        client._needConnection();
        await control.wait(client._connectedDeferred.promise);
        control.check();
        await control.wait(request.resolve(client, utils));
        control.check();
        client._lastRequest = Date.now();
        const repeats = client._repeatPolicy.ofRequest(options, client._bot);
        const state = new RequestState(request);
        const turn = client._sendOrder.join(state, chainsOf(client, request));
        call = { client, request, options, control, repeats, state, turn, stops, main, dcId: dcId || client._businessDcs.of(request), ownTarget };
        const answer = await answerTo(call);
        turn.leave();
        const isForClient = !otherSender && call.target === call.main;
        await rememberPeople(client, answer);
        if (isForClient) acceptAnswer(client, request, answer, authorizationError);
        return answer;
    } finally {
        if (control.aborted) call?.target?.cancelRequest(call.state, control.signal.reason);
        call?.turn.leave();
        call?.state.finished.resolve();
        control.dispose();
    }
}
