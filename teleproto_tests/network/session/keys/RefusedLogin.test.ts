import { expect, test, vi } from "vitest";
import { Api } from "../../../../teleproto";
import { RefusedLogin } from "../../../../teleproto/network/session/keys/RefusedLogin";
import type { SessionOptions } from "../../../../teleproto/network/session/SessionOptions";
import { SessionReplacedError, SessionStopped } from "../../../../teleproto/network/session/SessionStopped";
import type { RequestState } from "../../../../teleproto/network/session/requests/RequestState";
import { logger } from "../../openSession";

function refused(options: Partial<SessionOptions> = {}) {
    const done: string[] = [];
    const act = (name: string) => vi.fn(async () => void done.push(name));
    const [keys, book, events] = [{ giveUpLogin: act("give up the login"), forget: act("forget the key") }, { failAll: vi.fn(() => void done.push("fail all")) }, { broken: vi.fn(() => void done.push("broken")), keyChanged: act("tell the program") }];
    const login = new RefusedLogin({ dcId: 4 } as never, keys as never, book as never, events as never, { logger, isMainSender: true, ...options } as SessionOptions);
    return { login, done, book };
}

const named = (request: Api.AnyRequest) => ({ request }) as RequestState;

test("a kept key changes nothing", async () => {
    const { login, done } = refused();
    await login.keyRefused("kept");
    expect([done, login.isSuspended]).toEqual([[], false]);
});

test("a key that is gone is forgotten, and the program hears of it", async () => {
    const { login, done } = refused();
    await login.keyRefused("gone");
    expect([done, login.isSuspended]).toEqual([["broken", "forget the key", "tell the program"], false]);
});

test("while a login is suspended requests fail at once, and the program hears of it once", async () => {
    const { login, done, book } = refused();
    await login.keyRefused("suspended");
    await login.keyRefused("suspended");
    expect([done, login.isSuspended]).toEqual([["broken", "fail all", "fail all"], true]);
    const errorOf = book.failAll.mock.calls[0] as unknown as [(state: RequestState) => { errorMessage: string }];
    expect(errorOf[0](named(new Api.help.GetConfig())).errorMessage).toBe("AUTH_KEY_UNREGISTERED");
    expect([login.accepted(), login.isSuspended, login.accepted()]).toEqual([true, false, false]);
});

test("a request that signs in gives the suspended login up, all others are refused", async () => {
    const { login, done } = refused();
    const [signIn, question] = [new Api.auth.ExportLoginToken({ apiId: 1, apiHash: "", exceptIds: [] }), new Api.users.GetUsers({ id: [] })];
    expect([login.admit(named(question)), done]).toEqual([true, []]);
    await login.keyRefused("suspended");
    done.length = 0;
    expect([question, new Api.help.GetConfig()].map((request) => login.admit(named(request)))).toEqual([false, false]);
    expect(done).toEqual([]);
    expect([signIn, new Api.help.GetNearestDc()].map((request) => login.admit(named(request)))).toEqual([true, true]);
    expect(done).toEqual(["give up the login", "give up the login"]);
});

test("elsewhere a lost key ends the session, and another one takes its requests over", async () => {
    const { login, done } = refused({ isMainSender: false });
    for (const verdict of ["gone", "suspended"] as const) {
        const end = await login.keyRefused(verdict).catch((error) => error);
        expect([end instanceof SessionStopped, end.reason, end.cause instanceof SessionReplacedError]).toEqual([true, "auth-broken", true]);
    }
    expect(done).toEqual([]);
});

test("home is where the program says, or the main session", () => {
    const isAtHome = (options: Partial<SessionOptions>) => refused(options).login.isAtHome;
    expect([isAtHome({}), isAtHome({ isMainSender: false }), isAtHome({ isMainSender: false, isHome: () => true })]).toEqual([true, false, true]);
});
