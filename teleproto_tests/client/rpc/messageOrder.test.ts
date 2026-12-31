import { afterEach, beforeEach, expect, test, vi } from "vitest";
import bigInt, { type BigInteger } from "big-integer";
import { Api } from "../../../teleproto";
import { Logger } from "../../../teleproto/extensions";
import { FakeServer, clientOf, config, rpcResult } from "../../network/fakeServer";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const chat = (id: number) => new Api.InputPeerUser({ userId: bigInt(id), accessHash: bigInt(1) });
const refusal = (errorCode: number, errorMessage: string) => new Api.RpcError({ errorCode, errorMessage });

type Chaos = (count: number) => "lose the request" | "lose the answer" | "refuse" | undefined;

async function chatting(chaos: Chaos = () => undefined) {
    const server = new FakeServer();
    const posted: string[] = [];
    const answers = new Map<string, Buffer>();
    const done = new Set<string>();
    let count = 0;
    const post = (text: string, msgId: string, after?: string) => {
        if (after && !done.has(after)) return refusal(400, "MSG_WAIT_FAILED");
        if (posted.includes(text)) return refusal(500, "RANDOM_ID_DUPLICATE");
        posted.push(text);
        done.add(msgId);
        return new Api.UpdateShortSentMessage({ out: true, id: posted.length, pts: posted.length, ptsCount: 1, date: 1 });
    };
    const answerAgain = (msgIds: BigInteger[], msgId: BigInteger) => {
        const isKnown = (id: BigInteger) => answers.has(`${id}`);
        server.push(new Api.MsgsStateInfo({ reqMsgId: msgId, info: Buffer.from(msgIds.map((id) => (isKnown(id) ? 4 : 1))) }).getBytes(), server.nextId(), 0);
        for (const id of msgIds.filter(isKnown)) server.push(rpcResult(id, answers.get(`${id}`)!));
        return new Promise<undefined>(() => {});
    };
    server.answer = (request, msgId) => {
        if (request instanceof Api.help.GetConfig) return config();
        if (request instanceof Api.MsgsStateReq) return answerAgain(request.msgIds, msgId);
        if (!(request instanceof Api.messages.SendMessage)) return undefined;
        const event = chaos(++count);
        if (event === "refuse") return refusal(420, "FLOOD_WAIT_1");
        if (event !== "lose the request") {
            const answer = post(request.message, `${msgId}`, server.requests.at(-1)!.after);
            answers.set(`${msgId}`, answer.getBytes());
            if (!event) return answer;
        }
        server.drop();
        return new Promise<undefined>(() => {});
    };
    const client = clientOf(server, { baseLogger: new Logger("none" as never) });
    const connecting = client.connect();
    await vi.advanceTimersByTimeAsync(100);
    await connecting;
    client._selfInputPeer = chat(1);
    server.requests.length = server.packets.length = 0;
    const say = (text: string, to = 7) => client.invoke(new Api.messages.SendMessage({ peer: chat(to), message: text, randomId: bigInt(text) }));
    const sends = () => server.requests.filter(({ name }) => name === "messages.SendMessage");
    return { client, server, posted, say, sends };
}

const numbers = (count: number) => Array.from({ length: count }, (_, index) => `${index + 1}`);

test("messages to one chat are linked, ten at a time, and do not wait for those of other chats", async () => {
    const { client, server, posted, say, sends } = await chatting();
    server.isSilent = true;
    void Promise.allSettled([...numbers(12).map((text) => say(text)), say("100", 8)]);
    await vi.advanceTimersByTimeAsync(10);
    const sent = sends();
    expect(sent.map(({ request }) => request.message)).toEqual([...numbers(10), "100"]);
    expect(sent.map(({ after }) => after)).toEqual([undefined, ...sent.slice(0, 9).map(({ msgId }) => `${msgId}`), undefined]);
    expect([posted, server.packets.length]).toEqual([[], 1]);
    await client.destroy();
});

test("a thousand messages to one chat arrive once and in order, whatever happens on the way", async () => {
    const events = { 7: "lose the answer", 13: "lose the request", 29: "refuse" } as const;
    const chaos: Chaos = (count) => Object.entries(events).find(([every]) => count % Number(every) === 0)?.[1];
    const { client, posted, say } = await chatting(chaos);
    const texts = numbers(1000);
    const outcomes = Promise.all(texts.map((text) => say(text).then(() => "sent", (error) => error.errorMessage)));
    let isDone = false;
    void outcomes.then(() => (isDone = true));
    for (let minute = 0; minute < 120 && !isDone; minute++) await vi.advanceTimersByTimeAsync(60_000);
    expect(isDone).toBe(true);
    expect(posted).toEqual(texts);
    expect(new Set(await outcomes)).toEqual(new Set(["sent"]));
    await client.destroy();
});

test("messages of an outage arrive in order as soon as the connection is back", async () => {
    const { client, server, posted, say, sends } = await chatting();
    server.accept = () => {
        throw new Error("ECONNREFUSED");
    };
    server.drop();
    const outcomes = Promise.all(numbers(1000).map((text) => say(text)));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sends()).toHaveLength(0);
    server.accept = () => {};
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await outcomes).length).toBe(1000);
    expect(posted).toEqual(numbers(1000));
    expect(sends()).toHaveLength(1000);
    await client.destroy();
});

test("messages on their way when the account moves arrive once and in order at its new data center", async () => {
    let isMoved = false;
    const { client, server, posted, say } = await chatting();
    const { answer } = server;
    server.answer = (request, msgId) => {
        if (request instanceof Api.messages.SendMessage && !isMoved && request.message === "5") return refusal(303, "USER_MIGRATE_4");
        return answer(request, msgId);
    };
    vi.spyOn(client, "getDC").mockResolvedValue({ id: 4, ipAddress: "10.0.0.4", port: 443 });
    client.session.setAuthKey(client._sender!.authKey, 4);
    server.accept = () => void (isMoved = true);
    const outcomes = Promise.all(numbers(40).map((text) => say(text)));
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await outcomes).length).toBe(40);
    expect([posted, client.session.dcId]).toEqual([numbers(40), 4]);
    await client.destroy();
});

test("messages that wait for their turn end with the client, whether it is stopped or destroyed", async () => {
    for (const stop of ["disconnect", "destroy"] as const) {
        const { client, server, say, sends } = await chatting();
        server.isSilent = true;
        const outcomes = Promise.all(numbers(500).map((text) => say(text).then(() => "sent", (error: Error) => error.message)));
        await vi.advanceTimersByTimeAsync(10);
        await client[stop]();
        await vi.advanceTimersByTimeAsync(10);
        expect(new Set(await outcomes)).toEqual(new Set(["Disconnected from dc 2", "Cannot send messages.SendMessage: sender for dc 2 is disconnected"]));
        expect(sends()).toHaveLength(10);
        await client.destroy();
        expect(vi.getTimerCount()).toBe(0);
    }
});

test("messages through a connection of the program keep their order as well", async () => {
    const { client, posted } = await chatting();
    const send = (text: string) => client.invokeWithSender(new Api.messages.SendMessage({ peer: chat(7), message: text, randomId: bigInt(text) }), client._sender);
    const sent = Promise.all(numbers(30).map(send));
    await vi.advanceTimersByTimeAsync(100);
    await sent;
    expect(posted).toEqual(numbers(30));
    await client.destroy();
});
