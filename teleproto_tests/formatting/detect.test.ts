import { test, vi } from "vitest";
import assert from "node:assert/strict";
import type { TextRange } from "../../teleproto/formatting/model";
import {
    findBankCardNumbers,
    findBotCommands,
    findCashtags,
    findEntities,
    findHashtags,
    findMediaTimestampEntities,
    findMediaTimestamps,
    findMentions,
    findTgUrls,
    findTonAddresses,
    findUrls,
    isEmailAddress,
    isFoundEntityType,
} from "../../teleproto/formatting/detect";
import { fixtures, fromEntity, type EntityTuple } from "./fixtures";

interface FoundCase {
    readonly line: number;
    readonly text: string;
    readonly found: readonly string[];
}

function slices(text: string, ranges: readonly TextRange[]): string[] {
    return ranges.map(({ offset, length }) => text.slice(offset, offset + length));
}

function checkFound(cases: readonly FoundCase[], find: (text: string) => TextRange[]) {
    for (const { line, text, found } of cases) {
        assert.deepEqual(slices(text, find(text)), found, `line ${line}: ${JSON.stringify(text)}`);
    }
}

function detected(text: string, options?: Parameters<typeof findEntities>[1]): EntityTuple[] {
    return findEntities(text, options).map(fromEntity);
}

test("mentions", () => checkFound(fixtures.mentions, findMentions));

test("bot commands", () => checkFound(fixtures.botCommands, findBotCommands));

test("hashtags", () => checkFound(fixtures.hashtags, findHashtags));

test("cashtags", () => checkFound(fixtures.cashtags, findCashtags));

test("bank card numbers", () => checkFound(fixtures.bankCardNumbers, findBankCardNumbers));

test("TON addresses", () => checkFound(fixtures.tonAddresses, findTonAddresses));

test("tg, ton and tonsite links", () => checkFound(fixtures.tgUrls, findTgUrls));

test("media timestamps", () => {
    for (const { line, text, found } of fixtures.mediaTimestamps) {
        const result = findMediaTimestamps(text).map(({ range, timestamp }) => [...slices(text, [range]), timestamp]);
        assert.deepEqual(result, found, `line ${line}: ${JSON.stringify(text)}`);
    }
});

test("email addresses", () => {
    for (const { line, text, valid } of fixtures.emailAddresses) {
        assert.equal(isEmailAddress(text), valid, `line ${line}: ${JSON.stringify(text)}`);
    }
    const lists = fixtures.emailAddressesLists;
    const userdatas = [
        [lists.bad_userdatas, false],
        [lists.good_userdatas, true],
    ] as const;
    const domains = [
        [lists.bad_domains, false],
        [lists.good_domains, true],
    ] as const;
    for (const [users, validUser] of userdatas) {
        for (const userdata of users) {
            for (const [hosts, validDomain] of domains) {
                for (const domain of hosts) {
                    assert.equal(isEmailAddress(`${userdata}@${domain}`), validUser && validDomain, `${userdata}@${domain}`);
                    assert.equal(isEmailAddress(userdata + domain), false, userdata + domain);
                }
            }
        }
    }
});

test("links and email addresses", () => {
    for (const { line, text, urls, emails } of fixtures.urls) {
        const found = findUrls(text);
        assert.deepEqual(
            {
                urls: slices(text, found.filter((url) => !url.email).map((url) => url.range)),
                emails: slices(text, found.filter((url) => url.email).map((url) => url.range)),
            },
            { urls, emails },
            `line ${line}: ${JSON.stringify(text)}`
        );
    }
});

test("findEntities collects every type in order and can skip bot commands", () => {
    for (const [text, shift] of [
        ["  /test @abaca #ORD $ABC  telegram.org ", 2],
        ["/test @abaca #ORD $ABC  telegram.org", 0],
    ] as const) {
        const expected: EntityTuple[] = [
            ["BotCommand", shift, 5],
            ["Mention", shift + 6, 6],
            ["Hashtag", shift + 13, 4],
            ["Cashtag", shift + 18, 4],
            ["Url", shift + 24, 12],
        ];
        assert.deepEqual(detected(text), expected);
        assert.deepEqual(detected(text, { botCommands: false }), expected.slice(1));
    }
});

test("findEntities uses UTF-16 offsets and drops entities inside earlier ones", () => {
    const text = "👍 @durov 1:23 https://t.me";
    assert.deepEqual(detected(text), [
        ["Mention", 3, 6],
        ["MediaTimestamp", 10, 4, 83],
        ["Url", 15, 12],
    ]);
    assert.deepEqual(detected(text, { mediaTimestamps: false }), [
        ["Mention", 3, 6],
        ["Url", 15, 12],
    ]);
    assert.deepEqual(detected("http://test.com/#hash"), [["Url", 0, 21]]);
    assert.deepEqual(detected("mailto:test@example.com"), [["EmailAddress", 7, 16]]);
    assert.deepEqual(findMediaTimestampEntities("0:00 and 1:1:01 @durov").map(fromEntity), [
        ["MediaTimestamp", 0, 4, 0],
        ["MediaTimestamp", 9, 6, 3661],
    ]);
});

test("isFoundEntityType follows the detection options", () => {
    assert.equal(isFoundEntityType("phone"), true);
    assert.equal(isFoundEntityType("bold"), false);
    assert.equal(isFoundEntityType("textUrl"), false);
    assert.equal(isFoundEntityType("botCommand"), true);
    assert.equal(isFoundEntityType("botCommand", { botCommands: false }), false);
    assert.equal(isFoundEntityType("mediaTimestamp", { mediaTimestamps: false }), false);
});

test("the work of a search grows with the text, not with its square", () => {
    const text = "?.".repeat(500);
    const codePointAt = vi.spyOn(String.prototype, "codePointAt");
    const found = findEntities(text);
    const reads = codePointAt.mock.calls.length;
    codePointAt.mockRestore();
    assert.deepEqual(found, []);
    assert.ok(reads < 50 * text.length, `${reads} symbols read`);
});

test("a path that several dots lead to is measured from each of them", () => {
    const found = (text: string) => slices(text, findUrls(text).map(({ range }) => range));
    assert.deepEqual(found("x.?t.me/a?.! t.me?b."), ["t.me?b"]);
    assert.deepEqual(found("t.me/a.?t.me/b.?"), ["t.me/a.?t.me/b"]);
    assert.deepEqual(found("?.?.a.com/b.?x"), []);
});

test("limits are measured in code points and UTF-8 bytes", () => {
    const letter = "\u{1d400}";
    assert.deepEqual(slices("#" + letter.repeat(300), findHashtags("#" + letter.repeat(300))), ["#" + letter.repeat(256)]);
    assert.deepEqual(slices("tg://atg://xé", findTgUrls("tg://atg://xé")), ["tg://atg", "tg://x"]);
    const longLabel = `http://${"а".repeat(32)}.рф`;
    const label = `http://${"а".repeat(31)}.рф`;
    assert.deepEqual(findUrls(longLabel), []);
    assert.deepEqual(slices(label, findUrls(label).map((url) => url.range)), [label]);
});

test("top-level domains are lowercased with Unicode tables", () => {
    assert.deepEqual(slices("google.İNFO", findUrls("google.İNFO").map((url) => url.range)), ["google.İNFO"]);
    assert.deepEqual(findUrls("google.İnfo"), []);
    assert.deepEqual(slices("ТеСт.МоСкВа", findUrls("ТеСт.МоСкВа").map((url) => url.range)), ["ТеСт.МоСкВа"]);
});

test("tonsite links start three characters before the colon", () => {
    assert.deepEqual(slices("tonsite://ton", findTgUrls("tonsite://ton")), ["ite://ton"]);
    assert.deepEqual(detected("tonsite://ton"), [["Url", 4, 9]]);
    assert.deepEqual(detected("tonsite://telegram.ton"), [["Url", 0, 22]]);
});
