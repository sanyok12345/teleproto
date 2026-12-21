import { describe, test } from "vitest";
import assert from "node:assert/strict";
import { FormattingError } from "../../teleproto/formatting/FormattingError";
import { checkLink, checkedLink, parseUrl } from "../../teleproto/formatting/links/url";
import { linkCustomEmojiId, linkFormattedDate, linkUserId } from "../../teleproto/formatting/links/tgLinks";
import { formatDateFormat, parseDateFormat } from "../../teleproto/formatting/links/dateFormat";
import { findTgUrls, findUrls } from "../../teleproto/formatting/detect";
import { fixtures } from "./fixtures";

const QUERIES = ["", "/.com", "#", "?t=1"];

function parsed(url: string, userinfo: string, host: string, isIpv6: boolean, specifiedPort: number, port: number) {
    for (const query of QUERIES) {
        const result = parseUrl(url + query);
        assert.deepEqual(
            { userinfo: result.userinfo, host: result.host, isIpv6: result.isIpv6, specifiedPort: result.specifiedPort, port: result.port },
            { userinfo, host, isIpv6, specifiedPort, port },
            url + query
        );
    }
}

function failed(url: string, message: string) {
    for (const query of QUERIES) {
        assert.throws(() => parseUrl(url + query), (error: unknown) => error instanceof FormattingError && error.message === message, url + query);
    }
}

describe("parse_url", () => {
    for (const c of fixtures.parseUrls as { line: number; url: string; error?: string; userinfo?: string; host?: string; ipv6?: boolean; specifiedPort?: number; port?: number }[]) {
        test(`#${c.line} ${JSON.stringify(c.url)}`, () => {
            if (c.error !== undefined) failed(c.url, c.error);
            else parsed(c.url, c.userinfo!, c.host!, c.ipv6!, c.specifiedPort!, c.port!);
        });
    }

    test("every character in userinfo and host", () => {
        for (let code = 1; code <= 255; code++) {
            if (code === 0x25) continue;
            const ch = String.fromCharCode(code);
            if (/[0-9A-Za-z]/.test(ch) || code >= 128 || ".-_!$,~*'();&+=".includes(ch)) {
                parsed(`${ch}a@b${ch}`, `${ch}a`, `b${ch.replace(/[A-Z]/, (letter) => letter.toLowerCase())}`, false, 0, 80);
            } else if (ch === ":") {
                parsed(`${ch}a@b${ch}1`, `${ch}a`, "b", false, 1, 1);
                failed(`${ch}a@b${ch}`, "Wrong port number specified in the URL");
                parsed(`${ch}a@b`, `${ch}a`, "b", false, 0, 80);
            } else if (ch === "#" || ch === "?" || ch === "/") {
                failed(`${ch}a@b${ch}`, "URL host is empty");
            } else if (ch === "@") {
                failed(`${ch}a@b${ch}`, "URL host is empty");
                failed(`${ch}a@b${ch}1`, "Disallowed character in URL userinfo");
            } else {
                failed(`${ch}a@b${ch}`, "Disallowed character in URL host");
                failed(`a@b${ch}`, "Disallowed character in URL host");
                failed(`${ch}a@b`, "Disallowed character in URL userinfo");
            }
        }
    });
});

describe("check_link", () => {
    for (const c of fixtures.checkLinks as { line: number; url: string; expected: string }[]) {
        test(`#${c.line} ${JSON.stringify(c.url)}`, () => {
            assert.equal(checkedLink(c.url), c.expected);
            if (c.expected) assert.equal(checkLink(c.url), c.expected);
            else assert.throws(() => checkLink(c.url), FormattingError);
        });
    }

    test("#17 found URLs match checked links", () => {
        for (const c of fixtures.checkLinks as { url: string; expected: string }[]) {
            const valid = c.expected !== "";
            const lower = c.url.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
            const tgUrls = findTgUrls(c.url).map(({ offset, length }) => c.url.slice(offset, offset + length));
            if (valid && (lower.startsWith("tg://") || lower.startsWith("ton://"))) assert.deepEqual(tgUrls, [c.url], c.url);
            else assert.ok(!tgUrls.length || tgUrls[0] !== c.url, c.url);
            const plainUrl =
                (lower.startsWith("http") || lower.startsWith("t.me")) &&
                c.url.includes(".") &&
                !c.url.includes(" ") &&
                c.url !== "http://.." &&
                !c.url.includes("ra.ph") &&
                !c.url.includes("Aph");
            if (valid && plainUrl) {
                const urls = findUrls(c.url).map(({ range }) => c.url.slice(range.offset, range.offset + range.length));
                assert.deepEqual(urls, [c.url], c.url);
            }
        }
    });
});

test("checkLink reports the link and the reason", () => {
    assert.throws(() => checkLink("sftp://google.com"), { message: "URL 'sftp://google.com' is invalid: Unsupported URL protocol" });
    assert.throws(() => checkLink("tg://http://google.com"), { message: "URL 'tg://http://google.com' is invalid: Wrong tg URL" });
    assert.throws(() => checkLink("tg://resolve", { httpOnly: true }), { message: "URL 'tg://resolve' is invalid: Only HTTP links are allowed" });
    assert.throws(() => checkLink("http://telegram.org", { httpsOnly: true }), { message: "URL 'http://telegram.org' is invalid: Only HTTPS links are allowed" });
});

test("tg://user links", () => {
    assert.equal(linkUserId("tg://user?id=123456"), 123456n);
    assert.equal(linkUserId("TG:USER?ID=123456"), 123456n);
    assert.equal(linkUserId("tg:user/?id=1&id=2#id=3"), 1n);
    assert.equal(linkUserId("tg://user?id=007"), undefined);
    assert.equal(linkUserId("tg://user?ids=1"), undefined);
    assert.equal(linkUserId("tg://users?id=1"), undefined);
    assert.equal(linkUserId("tg://user"), undefined);
    assert.equal(linkUserId("https://t.me/user?id=1"), undefined);
});

test("tg://emoji and tg://time links", () => {
    assert.equal(linkCustomEmojiId("TG://EMoJI/?test=1231&id=25#id=32"), 25n);
    assert.throws(() => linkCustomEmojiId("tg://emoji?id=0"), { message: "Invalid custom emoji identifier specified" });
    assert.throws(() => linkCustomEmojiId("tg://emoji?ids=1"), { message: "Custom emoji URL must have an emoji identifier" });
    assert.throws(() => linkCustomEmojiId("tg://emojis?id=1"), { message: 'URL must have host "emoji"' });
    assert.throws(() => linkCustomEmojiId("https://emoji?id=1"), { message: "URL must have scheme tg" });
    assert.throws(() => linkCustomEmojiId("tg://emoji"), { message: "URL must have parameters" });
    assert.deepEqual(linkFormattedDate("TG://TiME/?test=1231&format=Wt&unix=25#unix=32"), {
        date: 25,
        format: parseDateFormat("wt"),
    });
    assert.throws(() => linkFormattedDate("tg://time?unix=0"), { message: "Invalid Unix time specified" });
    assert.throws(() => linkFormattedDate("tg://time?format=r"), { message: "URL must have the corresponding Unix time" });
    assert.throws(() => linkFormattedDate("tg://time?unix=1&format=x"), { message: "Invalid date format used" });
});

test("date formats", () => {
    assert.equal(formatDateFormat(parseDateFormat("R")), "r");
    assert.equal(formatDateFormat(parseDateFormat("tttTTdDwW")), "wdDtT");
    assert.equal(formatDateFormat(parseDateFormat("")), "");
    assert.throws(() => parseDateFormat("rt"), { message: "Invalid date format used" });
});
