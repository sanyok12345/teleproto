import { expect, test } from "vitest";
import { AuthKey } from "../../../../teleproto/crypto/AuthKey";
import { TemporaryKey } from "../../../../teleproto/network/session/keys/TemporaryKey";
import { WorkingKey } from "../../../../teleproto/network/session/keys/WorkingKey";

const home = (authorized: boolean) => ({ authKey: new AuthKey(), authorized, salts: [] });

test("requests introduce the client until three seconds after the first answer to a login", () => {
    const key = new WorkingKey(home(true));
    expect(key.needsHeader(1e9)).toBe(true);
    key.answered(1000);
    key.answered(2000);
    expect([3999, 4000].map((now) => key.needsHeader(now))).toEqual([true, false]);
    key.introduceAgain();
    expect(key.needsHeader(1e9)).toBe(true);
    key.introduced();
    expect(key.needsHeader(0)).toBe(false);
});

test("without a login every request introduces the client", () => {
    const key = new WorkingKey(home(false));
    key.answered(1000);
    expect(key.needsHeader(1e9)).toBe(true);
});

test("a temporary key counts as a login once it is bound", () => {
    const temporary = new TemporaryKey(new AuthKey(), 0, []);
    expect(temporary.authorized).toBe(false);
    temporary.isBound = true;
    expect(temporary.authorized).toBe(true);
});
