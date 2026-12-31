import { expect, test } from "vitest";
import { Activity } from "../../../../teleproto/network/session/link/Activity";
import type { RequestState } from "../../../../teleproto/network/session/requests/RequestState";

const SILENT = -Infinity;

function activity({ isPrimary = true, isOnline = false } = {}) {
    const book = { size: 0, oldest: undefined as RequestState | undefined };
    const account = { isOnline };
    const session = new Activity(book, isPrimary, () => account.isOnline);
    session.begin(0);
    const wait = (waitsSince: number, bytes = 0) => Object.assign(book, { size: 1, oldest: { waitsSince, data: Buffer.alloc(bytes) } });
    return { session, book, account, wait };
}

test("an account that is online is watched closely by the sessions for its requests, by others while they work", () => {
    for (const [isPrimary, resting, working] of [[true, "active", "active"], [false, "idle", "busy"]] as const) {
        const { session } = activity({ isPrimary, isOnline: true });
        expect(session.pace(20_000, SILENT)).toBe(resting);
        session.use(20_000);
        expect([session.pace(20_001, SILENT), session.pace(29_999, SILENT), session.pace(30_000, SILENT)]).toEqual([working, working, resting]);
    }
});

test("an account that is offline is watched only for ten seconds after an answer was late", () => {
    const { session, wait } = activity();
    session.use(0);
    expect(session.pace(0, SILENT)).toBe("idle");
    wait(1000, 500);
    expect(session.nextLookAt(1000, SILENT)).toBe(2500);
    expect([session.pace(2499, SILENT), session.pace(2500, SILENT)]).toEqual(["idle", "busy"]);
    expect(session.nextLookAt(2500, SILENT)).toBe(12_500);
    expect([session.pace(3000, 2900), session.pace(12_499, 12_000), session.pace(12_500, 12_400)]).toEqual(["busy", "busy", "idle"]);
});

test("an answer is late by the last byte, not by the question", () => {
    const { session, wait } = activity();
    wait(1000);
    expect([session.nextLookAt(1000, SILENT), session.nextLookAt(1000, 5000)]).toEqual([2000, 6000]);
    expect([session.pace(5999, 5000), session.pace(6000, 5000)]).toEqual(["idle", "busy"]);
});

test("nobody is late while nobody waits", () => {
    const { session } = activity();
    expect([session.nextLookAt(0, SILENT), session.pace(1e9, SILENT)]).toEqual([Infinity, "idle"]);
});

test("after the program was held up the session keeps calm for 90 seconds, then it looks again", () => {
    for (const isOnline of [true, false]) {
        const { session, wait } = activity({ isOnline });
        wait(0);
        session.calmDown(1000);
        expect([session.pace(90_999, SILENT), session.nextLookAt(1000, SILENT), session.pace(91_000, SILENT)]).toEqual(["idle", 91_000, isOnline ? "active" : "busy"]);
    }
});

test("a session looks at once when the account has come online or gone offline", () => {
    const { session, account } = activity();
    session.pace(0, SILENT);
    expect(session.nextLookAt(100, SILENT)).toBe(Infinity);
    account.isOnline = true;
    expect(session.nextLookAt(100, SILENT)).toBe(100);
    session.pace(100, SILENT);
    expect(session.nextLookAt(100, SILENT)).toBe(Infinity);
    account.isOnline = false;
    expect(session.nextLookAt(200, SILENT)).toBe(200);
});

test("a session is needed by an account that is online and by requests, for ten seconds after the last one", () => {
    const { session, account, book, wait } = activity();
    expect(session.isNeeded(20_000)).toBe(false);
    wait(20_000);
    expect(session.isNeeded(90_000)).toBe(true);
    book.size = 0;
    session.use(90_000);
    expect([session.isNeeded(99_999), session.isNeeded(100_000)]).toEqual([true, false]);
    account.isOnline = true;
    expect(session.isNeeded(1e9)).toBe(true);
});

test("a session may rest some time after its last use, but not while a request is open", () => {
    const { session, book } = activity();
    session.use(500);
    expect(session.restsAt(1000)).toBe(1500);
    book.size = 1;
    expect(session.restsAt(1000)).toBe(Infinity);
});
