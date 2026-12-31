import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Api } from "../../../../teleproto";
import { BadMessageError } from "../../../../teleproto/errors";
import type { Envelope } from "../../../../teleproto/network/mtproto/packet/PacketBuilder";
import { EarlierRequestGoneError, RequestBook } from "../../../../teleproto/network/session/requests/RequestBook";
import { RequestState } from "../../../../teleproto/network/session/requests/RequestState";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const request = (...follows: RequestState[]) => Object.assign(new RequestState(new Api.help.GetConfig()), { follows });

function openBook() {
    const onReturn = vi.fn();
    const book = new RequestBook(onReturn);
    let lastId = 0n;
    const send = (state: RequestState, envelope: Envelope = {}) => {
        book.sent(state, (lastId += 4n), envelope, performance.now());
        return lastId;
    };
    const add = (...states: RequestState[]) => states.forEach((state) => book.add(state, performance.now()));
    const { queue, unanswered, postponed } = book as any;
    /** Every place where a request is. More than one would be a mistake. */
    const placesOf = (state: RequestState) => {
        const places = { again: queue.again.has(state), new: queue.fresh.has(state), held: queue.held.has(state), pauses: postponed.has(state), [state.sending?.fate ?? "sent"]: unanswered.holds(state) };
        return Object.keys(places).filter((name) => places[name]).join(" and ") || "nowhere";
    };
    /** Sends whatever may leave now. */
    const sendAll = () => {
        const sent: RequestState[] = [];
        for (const state of book.next()) {
            if (book.holdBack(state)) continue;
            book.idsBefore(state);
            send(state);
            sent.push(state);
        }
        return sent;
    };
    return { book, onReturn, add, send, sendAll, placesOf };
}

type Opened = ReturnType<typeof openBook>;

/** Brings a request into a situation. The other request is one it has to follow. */
const situations: Record<string, (opened: Opened, state: RequestState, other: RequestState) => void> = {
    "is new": ({ add }, state) => add(state),
    "is on its way": ({ add, send }, state) => (add(state), void send(state)),
    "was received": ({ add, send, book }, state) => (add(state), book.confirmed(send(state))),
    "is of unknown fate": ({ add, send, book }, state) => (add(state), send(state), book.connectionLost()),
    "is held": ({ add, send, book }, state, other) => {
        state.follows = [other];
        add(other);
        send(other);
        book.connectionLost();
        add(state);
        book.holdBack(state);
    },
    "pauses": ({ book }, state) => void book.postpone(state),
    "is the question": ({ book, send }, state) => (book.ask(state), void send(state)),
};

const events: Record<string, (opened: Opened, msgId: bigint) => void> = {
    "a receipt": ({ book }, msgId) => book.confirmed(msgId),
    "a refusal": ({ book }, msgId) => book.refused(msgId),
    "a rejection": ({ book }, msgId) => book.rejected(msgId, 64),
    "a new session": ({ book }) => book.sessionCreated(1000n),
    "a lost line": ({ book }) => book.connectionLost(),
    "a flood": ({ book }) => book.connectionFlooded(),
    "a fresh start": ({ book }) => book.startOver(),
};

const all = (place: string) => Object.fromEntries(Object.keys(events).map((event) => [event, place]));

test.each<[string, Record<string, string>]>([
    ["is new", all("new")],
    ["is on its way", { ...all("again"), "a receipt": "received", "a rejection": "sent", "a lost line": "unknown", "a flood": "pauses" }],
    ["was received", { ...all("again"), "a receipt": "received", "a rejection": "received", "a lost line": "received", "a flood": "received" }],
    ["is of unknown fate", { ...all("again"), "a receipt": "received", "a rejection": "unknown", "a lost line": "unknown", "a flood": "pauses" }],
    ["is held", { ...all("again"), "a rejection": "held", "a lost line": "held" }],
    ["pauses", all("pauses")],
    ["is the question", { ...all("nowhere"), "a receipt": "received", "a rejection": "sent", "a lost line": "unknown" }],
])("a request that %s is in one place after everything that can happen", (situation, places) => {
    const reached = Object.entries(events).map(([event, happen]) => {
        const opened = openBook();
        const [state, other] = [request(), request()];
        situations[situation](opened, state, other);
        happen(opened, state.sending?.msgId ?? other.sending?.msgId ?? 0n);
        const place = opened.placesOf(state);
        expect(state.isSettled).toBe(false);
        opened.book.failAll(() => new Error("end"));
        expect([opened.placesOf(state), opened.book.size, state.isSettled]).toEqual(["nowhere", 0, situation !== "is the question"]);
        return [event, place];
    });
    expect(Object.fromEntries(reached)).toEqual(places);
});

test.each(Object.keys(situations))("a request that %s can be cancelled, and only one that was sent is named to the server", async (situation) => {
    const opened = openBook();
    const [state, other] = [request(), request()];
    situations[situation](opened, state, other);
    const msgId = state.sending?.msgId;
    opened.book.cancel(state, new Error("enough"));
    await expect(state.promise).rejects.toThrow("enough");
    expect([opened.placesOf(state), opened.book.takeUnwanted(), opened.book.takeUnwanted()]).toEqual(["nowhere", msgId ? [msgId] : [], []]);
});

test("a rejected request stays where it is until its fate is known, and after five rejections the server has its way", async () => {
    const { book, add, send, sendAll, placesOf } = openBook();
    const state = request();
    const follower = request(state);
    add(state, follower);
    for (let i = 0; i < 4; i++) {
        const msgId = send(state);
        book.rejected(msgId, 64);
        book.connectionLost();
        expect([placesOf(state), sendAll()]).toEqual(["unknown", []]);
        book.refused(msgId);
    }
    const msgId = send(state);
    book.connectionLost();
    book.rejected(msgId, 64);
    await expect(state.promise).rejects.toBeInstanceOf(BadMessageError);
    expect([placesOf(state), placesOf(follower)]).toEqual(["nowhere", "again"]);
});

test("a container stands for all its messages until one of them has arrived", () => {
    const { book, add, send, placesOf } = openBook();
    const states = Array.from({ length: 6 }, () => request());
    add(...states);
    const [first, second] = [{ containerId: 1001n }, { containerId: 1002n }];
    const ids = states.map((state, index) => send(state, index < 3 ? first : second));
    book.confirmed(1001n);
    expect(states.map(placesOf)).toEqual(["received", "received", "received", "sent", "sent", "sent"]);
    book.takeAnswered(ids[3]);
    book.refused(1002n);
    expect(placesOf(states[4])).toBe("sent");
    book.refused(1001n);
    expect(placesOf(states[0])).toBe("received");
    const alone = [request(), request()];
    add(...alone);
    const lost = { containerId: 1003n };
    alone.forEach((state) => send(state, lost));
    book.refused(1003n);
    expect(alone.map(placesOf)).toEqual(["again", "again"]);
    send(alone[0]);
    book.refused(1003n);
    expect(placesOf(alone[0])).toBe("sent");
});

test("a new session of the server has not seen the containers from before its first message", () => {
    const { book, add, send, placesOf } = openBook();
    const states = Array.from({ length: 4 }, () => request());
    add(...states);
    send(states[0], { containerId: 100n });
    send(states[1]);
    const first = send(states[2], { containerId: 200n });
    send(states[3]);
    book.sessionCreated(first);
    expect(states.map(placesOf)).toEqual(["again", "again", "sent", "again"]);
});

test("requests leave in order: the ones that are sent again before the new ones", () => {
    const { book, add, send, sendAll } = openBook();
    const states = Array.from({ length: 5 }, () => request());
    add(...states);
    const ids = states.slice(0, 3).map((state) => send(state));
    for (const msgId of ids) book.refused(msgId);
    expect(book.oldest).toBe(states[0]);
    expect(sendAll().map((state) => states.indexOf(state))).toEqual([0, 1, 2, 3, 4]);
});

test("the question of the session goes before all requests, and only it", async () => {
    const { book, add, sendAll } = openBook();
    const [state, question] = [request(), request()];
    add(state);
    book.ask(question);
    expect([book.hasNext, book.question === question, sendAll()[0] === question, book.hasNext, sendAll()]).toEqual([true, true, true, false, []]);
    book.refused(question.sending!.msgId);
    expect(sendAll()[0]).toBe(question);
    book.ask(undefined);
    expect([sendAll()[0] === state, question.isSettled]).toEqual([true, false]);
});

test("a question that is replaced or given up is gone, also when it was on its way", () => {
    const { book, send, sendAll, placesOf } = openBook();
    for (const next of [request(), undefined]) {
        const question = request();
        book.ask(question);
        send(question);
        book.ask(next);
        expect([placesOf(question), book.size, sendAll().includes(question)]).toEqual(["nowhere", 0, false]);
    }
});

test("a request waits for its answer from the time when it was sent last", () => {
    const { book, add, send } = openBook();
    const state = request();
    add(state);
    expect(book.oldest!.waitsSince).toBe(performance.now());
    for (let i = 0; i < 2; i++) {
        vi.advanceTimersByTime(5000);
        const msgId = send(state);
        expect(book.oldest!.waitsSince).toBe(performance.now());
        book.refused(msgId);
    }
});

test("a follower names the messages before it, as long as their fate is known", () => {
    const { book, add, send, sendAll, placesOf } = openBook();
    const [first, second] = [request(), request()];
    const follower = request(first, second);
    add(first, second, follower);
    const ids = [send(first), send(second)];
    expect(book.idsBefore(follower)).toEqual(ids);
    book.connectionLost();
    expect([sendAll(), placesOf(follower)]).toEqual([[], "held"]);
    book.confirmed(ids[0]);
    expect([sendAll(), placesOf(follower)]).toEqual([[], "held"]);
    book.refused(ids[1]);
    expect(sendAll().map((state) => [first, second, follower].indexOf(state))).toEqual([1, 2]);
});

test("a follower leaves when the one of unknown fate before it is cancelled", () => {
    const { book, add, send, sendAll } = openBook();
    const first = request();
    const follower = request(first);
    add(first, follower);
    send(first);
    book.connectionLost();
    expect(sendAll()).toHaveLength(0);
    book.cancel(first, new Error("enough"));
    expect(sendAll()[0]).toBe(follower);
});

test("a follower waits while the one before it pauses", async () => {
    const { book, add, onReturn, sendAll, placesOf } = openBook();
    const first = request();
    const follower = request(first);
    book.postpone(first);
    add(follower);
    expect([sendAll(), placesOf(follower)]).toEqual([[], "held"]);
    await vi.advanceTimersByTimeAsync(1001);
    expect([onReturn.mock.calls.length, sendAll().map((state) => [first, follower].indexOf(state))]).toEqual([1, [0, 1]]);
});

test("a follower needs no link to a request that was answered or cancelled, but it does not overtake one that failed", async () => {
    const { book, add } = openBook();
    const [answered, cancelled, failed] = [request(), request(), request()];
    add(answered, cancelled, failed);
    answered.resolve(undefined);
    book.cancel(cancelled, new Error("enough"));
    book.fail(failed, new Error("400"));
    expect(book.idsBefore(request(answered, cancelled))).toEqual([]);
    expect(() => book.idsBefore(request(answered, failed))).toThrow(EarlierRequestGoneError);
    expect(() => book.idsBefore(request(request()))).toThrow("A request that help.GetConfig has to follow is not on its way");
});

test("an answer to an unknown message belongs to nobody", () => {
    const { book, send, placesOf } = openBook();
    const state = request();
    const msgId = send(state);
    expect([book.takeAnswered(msgId + 4n), placesOf(state), book.takeAnswered(msgId), book.takeAnswered(msgId)]).toEqual([undefined, "sent", state, undefined]);
});

test("requests that were answered are not kept by the later ones", () => {
    const { add, send, book } = openBook();
    const states = [request()];
    for (let i = 1; i < 10; i++) states.push(request(states[i - 1]));
    add(...states);
    for (const state of states) book.takeAnswered(send(state))!.resolve(undefined);
    expect(states.every(({ follows }) => !follows.length)).toBe(true);
});

test("a request that waits for more than a minute is overdue, and its receipt counts for nothing any more", () => {
    const { book, add, send, placesOf } = openBook();
    const state = request();
    add(state);
    book.confirmed(send(state));
    expect([book.isOverdue(performance.now()), placesOf(state)]).toEqual([false, "received"]);
    expect([book.isOverdue(performance.now() + 1), placesOf(state)]).toEqual([true, "sent"]);
});

test("a request of unknown fate is overdue however young it is", () => {
    const { book, add, send } = openBook();
    const state = request();
    add(state);
    send(state);
    expect(book.isOverdue(performance.now())).toBe(false);
    book.connectionLost();
    expect([book.isOverdue(performance.now()), book.unknownIds]).toEqual([true, [state.sending!.msgId]]);
});

test("a session that ends or starts over forgets the answers that nobody wants", () => {
    for (const end of ["startOver", "failAll"] as const) {
        const { book, add, send } = openBook();
        const state = request();
        add(state);
        send(state);
        book.cancel(state, new Error("enough"));
        book[end](() => new Error("end"));
        expect(book.takeUnwanted()).toEqual([]);
    }
});

test("any number of requests comes back in order, or fails", async () => {
    const { book, add, send } = openBook();
    const states = Array.from({ length: 130_000 }, () => request());
    add(...states.slice(0, 10));
    for (const state of states.slice(10)) add(state);
    for (const state of states) send(state);
    book.startOver();
    expect([...book.next()].every((state, index) => state === states[index])).toBe(true);
    book.failAll(() => new Error("end"));
    expect([book.size, states.every(({ isSettled }) => isSettled)]).toEqual([0, true]);
});
