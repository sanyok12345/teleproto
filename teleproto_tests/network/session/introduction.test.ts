import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../teleproto";
import { answersQuestions, knownSalts, nearest, openSession, outcome, pass, question, refusal, stopTheClock } from "../openSession";

stopTheClock();

async function asking(...[options, setting]: Parameters<typeof openSession>) {
    const opened = await openSession(options, { salts: knownSalts(), ...setting });
    const { server, session } = opened;
    /** Asks, answers with this and tells whether the request had introduced the client. */
    const ask = async (answer: { getBytes(): Buffer } = nearest()) => {
        server.answer = (request) => (request instanceof Api.help.GetNearestDc ? answer : undefined);
        const asked = session.send(question());
        asked.catch(() => {});
        await pass(5);
        return server.seen("help.GetNearestDc").at(-1)!.hasHeader;
    };
    return { ...opened, ask };
}

test("requests introduce the client until three seconds after the first success, also over the next connections", async () => {
    const { server, ask } = await asking();
    expect([await ask(refusal(400, "BAD_REQUEST")), await ask()]).toEqual([true, true]);
    await pass(2900);
    expect(await ask()).toBe(true);
    await pass(200);
    expect(await ask()).toBe(false);
    server.drop();
    await pass(1100);
    expect(await ask()).toBe(false);
});

const authorization = new Api.auth.Authorization({ user: new Api.UserEmpty({ id: bigInt(1) }) });

test.each([authorization, new Api.auth.LoginTokenSuccess({ authorization }), new Api.auth.SentCodeSuccess({ authorization })])(
    "a key without a login introduces the client until the answer to a sign-in: $className",
    async (signedIn) => {
        const { dc, ask } = await asking({}, { authorized: false });
        await ask();
        await pass(10_000);
        expect([await ask(signedIn), dc.authorized, await ask()]).toEqual([true, true, true]);
        await pass(3100);
        expect(await ask()).toBe(false);
    }
);

test("a login that is refused introduces the client again, a step of a sign-in does not", async () => {
    const { dc, ask } = await asking();
    await ask();
    await pass(3100);
    expect([await ask(refusal(401, "SESSION_PASSWORD_NEEDED")), await ask(), dc.authorized]).toEqual([false, false, true]);
    expect([await ask(refusal(401, "AUTH_KEY_UNREGISTERED")), await ask(), dc.authorized]).toEqual([false, true, false]);
    await pass(10_000);
    expect(await ask()).toBe(true);
});

test.each([
    ["users", false, [0, 1, 3, 7, 15, 31]],
    ["bots", true, [0, 1, 3, 7]],
])("a request whose introduction is refused comes again after 1, 2, 4 ... seconds, for %s", async (_who, _bot, seconds) => {
    const { server, session } = await openSession({ client: { _bot } as never }, { salts: knownSalts() });
    const startedAt = Date.now();
    const sentAt: number[] = [];
    server.answer = (request) => {
        if (!(request instanceof Api.help.GetNearestDc)) return undefined;
        sentAt.push(Math.round((Date.now() - startedAt) / 1000));
        return refusal(400, "CONNECTION_NOT_INITED");
    };
    const asked = session.send(question());
    await pass(40_000);
    expect([sentAt, await outcome(asked)]).toEqual([seconds, "ConnectionNotInitedError: CONNECTION_NOT_INITED"]);
    expect(server.seen("help.GetNearestDc").every(({ hasHeader }) => hasHeader)).toBe(true);
});

test("an owner that introduces itself in every request need not know how to do it for others", async () => {
    const { server, session } = await openSession({ client: { _buildInitConnection: undefined } as never }, { salts: knownSalts() });
    const introduction = { apiId: 1, deviceModel: "own", systemVersion: "1", appVersion: "1", systemLangCode: "en", langPack: "", langCode: "en" };
    const introduced = () => session.send(new Api.InvokeWithLayer({ layer: 1, query: new Api.InitConnection({ ...introduction, query: question() }) }));
    const [first, unknown] = [introduced(), session.send(question())];
    await pass(10);
    const second = introduced();
    await pass(10);
    expect(await Promise.all([first, second].map(outcome))).toEqual(["NearestDc", "NearestDc"]);
    expect([await outcome(unknown), session.isConnected(), server.dialed.length]).toEqual([expect.stringContaining("_buildInitConnection"), true, 1]);
});

test("a server that has forgotten the client is introduced to it again", async () => {
    const { server, ask } = await asking();
    await ask();
    await pass(3100);
    const wasIntroduced = await ask(refusal(400, "CONNECTION_NOT_INITED"));
    server.answer = answersQuestions;
    await pass(1100);
    expect([wasIntroduced, server.seen("help.GetNearestDc").at(-1)!.hasHeader]).toEqual([false, true]);
});

test("a request that waits to be introduced again ends with the session", async () => {
    const { server, session } = await openSession({}, { salts: knownSalts() });
    server.answer = () => refusal(400, "CONNECTION_LAYER_INVALID");
    const asked = session.send(question());
    await pass(10);
    expect(await outcome(asked)).toBe("waits");
    await session.disconnect();
    expect(await outcome(asked)).toBe("Error: Disconnected from dc 2");
});

test("a session that starts anew introduces the client again and takes its requests along", async () => {
    const { server, session, ask } = await asking();
    await ask();
    await pass(4000);
    expect(await ask()).toBe(false);
    server.answer = () => undefined;
    const asked = session.send(question());
    await pass(5);
    const before = server.requests.at(-1)!.session;
    server.answer = (request) => (request instanceof Api.help.GetNearestDc ? nearest() : undefined);
    server.forgetWhatWasSeen();
    session.restartSession();
    await pass(1100);
    const [again] = server.requests;
    expect([again.name, again.seqNo, again.hasHeader, again.session === before, await outcome(asked)]).toEqual(["help.GetNearestDc", 1, true, false, "NearestDc"]);
});
