import { afterEach, expect, test, vi } from "vitest";
import { Api } from "../../../../teleproto";
import { invoke } from "../../../../teleproto/client/rpc/invoke";
import { EarlierRequestGoneError } from "../../../../teleproto/network/session/requests/RequestBook";
import type { RequestState } from "../../../../teleproto/network";
import { answering, connected, message, refusal } from "../connected";

afterEach(() => void vi.useRealTimers());

const textOf = ({ request }: Pick<RequestState, "request">) => (request as Api.messages.SendMessage).message;
const logOf = (state: RequestState) => [textOf(state), ...state.follows.map(textOf)].join("<");

test("messages refused with the one before them go out again after it, without using up an attempt", async () => {
    vi.useFakeTimers({ now: 0 });
    for (const refused of [refusal(400, "MSG_WAIT_FAILED"), refusal(-503, "MSG_WAIT_TIMEOUT"), new EarlierRequestGoneError("gone")]) {
        const { client, send } = connected();
        const log: string[] = [];
        let floods = 1;
        send.mockImplementation((state) => {
            const text = textOf(state);
            log.push(logOf(state));
            if (text === "1" && floods--) return state.reject(refusal(420, "FLOOD_WAIT_2"));
            if (text !== "1" && log.length < 5) return state.reject(refused);
            state.resolve(text);
        });
        const say = (text: string) => invoke(client, message(text), undefined, undefined, text === "1" ? {} : { maxRetryCount: 0 });
        const sent = Promise.all(["1", "2", "3"].map(say));
        await vi.advanceTimersByTimeAsync(1999);
        expect(log).toEqual(["1", "2<1", "3<2"]);
        await vi.advanceTimersByTimeAsync(1);
        expect(await sent).toEqual(["1", "2", "3"]);
        expect(log.slice(3)).toEqual(["1", "2", "3<2"]);
    }
});

test("a message that failed for good does not stop the next one", async () => {
    const { client, send } = connected();
    const log: string[] = [];
    send.mockImplementation((state) => {
        const text = textOf(state);
        log.push(logOf(state));
        if (text === "1") return state.reject(refusal(400, "MESSAGE_EMPTY"));
        if (state.follows.length) return state.reject(refusal(400, "MSG_WAIT_FAILED"));
        state.resolve(text);
    });
    const [first, second] = ["1", "2"].map((text) => invoke(client, message(text)));
    await expect(first).rejects.toMatchObject({ errorMessage: "MESSAGE_EMPTY" });
    expect(await second).toBe("2");
    expect(log).toEqual(["1", "2<1", "2"]);
});

test("a message that waited out a pause is linked anew", async () => {
    vi.useFakeTimers({ now: 0 });
    const { client, send } = connected();
    const log: string[] = [];
    const open: RequestState[] = [];
    send.mockImplementation((state) => {
        log.push(logOf(state));
        if (log.length === 2) state.reject(refusal(420, "FLOOD_WAIT_2"));
        else open.push(state);
    });
    const sent = Promise.all(["1", "2"].map((text) => invoke(client, message(text))));
    await vi.advanceTimersByTimeAsync(1000);
    open.shift()!.resolve("1");
    await vi.advanceTimersByTimeAsync(1000);
    expect(log).toEqual(["1", "2<1", "2"]);
    open.shift()!.resolve("2");
    expect(await sent).toEqual(["1", "2"]);
});

test("a program that names an earlier message itself gets the refusal of Telegram", async () => {
    const refused = refusal(400, "MSG_WAIT_FAILED");
    const { client, send } = answering(refused);
    await expect(invoke(client, new Api.help.GetConfig())).rejects.toBe(refused);
    expect(send).toHaveBeenCalledTimes(1);
});
