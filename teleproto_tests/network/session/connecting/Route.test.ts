import { expect, test } from "vitest";
import type { Connection } from "../../../../teleproto/network/connection";
import { fixedRoute } from "../../../../teleproto/network/session/connecting/Route";

const connection = (name: string): Connection => ({ toString: () => name, clone: () => connection(`${name}'`) }) as unknown as Connection;
const taken = (route: ReturnType<typeof fixedRoute>, count: number) => Array.from({ length: count }, () => `${route.next(false).connection}`);

test("a program that brings its own connection goes on with copies of it", () => {
    expect(taken(fixedRoute(connection("own")), 3)).toEqual(["own", "own'", "own''"]);
});

test("a program that brings a new connection for each attempt is asked for it", () => {
    let count = 0;
    expect(taken(fixedRoute(connection("first"), () => connection(`next ${++count}`)), 3)).toEqual(["first", "next 1", "next 2"]);
});

test("nothing is known about such connections, so none of them is checked", () => {
    const route = fixedRoute(connection("own"));
    const { needsCheck, isDirect, health } = route.next(true);
    for (const act of [health.worked, health.failed, health.checking]) act();
    expect([route.isProxied, needsCheck, isDirect]).toEqual([false, false, false]);
});
