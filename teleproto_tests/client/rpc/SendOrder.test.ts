import { expect, test } from "vitest";
import { Api } from "../../../teleproto";
import { SendOrder, type Turn } from "../../../teleproto/client/rpc/SendOrder";
import { RequestState } from "../../../teleproto/network/session/requests/RequestState";

function ordering() {
    const order = new SendOrder();
    const names = new Map<RequestState, string>();
    const turns = new Map<string, Turn>();
    const states = new Map<string, RequestState>();
    const sent: string[] = [];
    const send = (name: string) => {
        const state = states.get(name)!;
        turns.get(name)!.whenTaken(() => sent.push([name, ...state.follows.map((earlier) => names.get(earlier))].join("<")));
    };
    const join = (name: string, ...chains: string[]) => {
        const state = new RequestState(new Api.help.GetConfig());
        names.set(state, name);
        states.set(name, state);
        turns.set(name, order.join(state, chains));
        send(name);
    };
    const refuse = (name: string) => {
        turns.get(name)!.giveBack();
        send(name);
    };
    const finish = (name: string) => turns.get(name)!.leave();
    const news = () => sent.splice(0);
    return { order, states, join, send, refuse, finish, news };
}

test("a request follows the last unfinished one of each of its chains", () => {
    const { join, finish, news } = ordering();
    join("text", "a");
    join("file", "b");
    join("forward", "b", "a");
    join("free");
    join("reply", "a");
    expect(news()).toEqual(["text", "file", "forward<file<text", "free", "reply<forward"]);
    for (const name of ["text", "file", "forward"]) finish(name);
    join("again", "a", "b");
    finish("reply");
    join("last", "a", "b");
    expect(news()).toEqual(["again<reply", "last<again<again"]);
});

test("no more than ten requests of a chain are without an answer", () => {
    const { join, finish, news } = ordering();
    for (let index = 1; index <= 13; index++) join(`${index}`, "a");
    join("other", "b");
    expect(news()).toEqual(["1", ...Array.from({ length: 9 }, (_, index) => `${index + 2}<${index + 1}`), "other"]);
    finish("1");
    finish("5");
    expect(news()).toEqual(["11<10", "12<11"]);
});

test("what was refused with an earlier request goes out again after that has ended", () => {
    const { join, send, refuse, finish, news } = ordering();
    for (const name of ["1", "2", "3", "4"]) join(name, "a");
    news();
    for (const name of ["2", "3", "4"]) refuse(name);
    join("5", "a");
    expect(news()).toEqual([]);
    send("1");
    expect(news()).toEqual(["1"]);
    finish("1");
    expect(news()).toEqual(["2", "3<2", "4<3", "5<4"]);
    refuse("4");
    refuse("5");
    finish("3");
    finish("2");
    expect(news()).toEqual(["4", "5<4"]);
});

test("a request of two chains waits for both", () => {
    const { join, refuse, finish, news } = ordering();
    join("text", "a");
    join("file", "b");
    join("both", "a", "b");
    news();
    refuse("both");
    finish("text");
    expect(news()).toEqual([]);
    finish("file");
    expect(news()).toEqual(["both"]);
});

test("a request given up while it waits is never sent, and nothing is kept", () => {
    const { order, join, finish, news } = ordering();
    for (let index = 1; index <= 12; index++) join(`${index}`, "a", "b");
    news();
    finish("11");
    finish("11");
    for (let index = 1; index <= 12; index++) finish(`${index}`);
    expect(news()).toEqual(["12<10<10"]);
    expect((order as unknown as { chains: Map<string, unknown> }).chains.size).toBe(0);
});

test("a finished request does not keep the ones before it", () => {
    const { states, join, finish } = ordering();
    join("0", "a");
    for (let index = 1; index <= 5; index++) {
        join(`${index}`, "a");
        finish(`${index - 1}`);
    }
    expect([...states.values()].map(({ follows }) => follows.length)).toEqual([0, 0, 0, 0, 0, 1]);
    finish("5");
    expect(states.get("5")!.follows).toEqual([]);
});
