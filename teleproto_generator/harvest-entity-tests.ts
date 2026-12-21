import * as fs from "fs";
import * as https from "https";
import * as path from "path";

const COMMIT = "ba53e6aefe05047ca11c476bfad519c5d580e7d5";
const OUT = path.resolve(__dirname, "../teleproto_tests/formatting/fixtures/entities.json");
const SOURCES: { path: string; tests: Record<string, string> }[] = [
    {
        path: "test/message_entities.cpp",
        tests: {
            mention: "mentions",
            bot_command: "botCommands",
            hashtag: "hashtags",
            cashtag: "cashtags",
            media_timestamp: "mediaTimestamps",
            bank_card_number: "bankCardNumbers",
            ton_address: "tonAddresses",
            tg_url: "tgUrls",
            is_email_address: "emailAddresses",
            url: "urls",
            parse_html: "parseHtml",
            parse_markdown: "parseMarkdownV2",
            parse_markdown_v3: "parseMarkdownV3",
            get_markdown_v3: "getMarkdownV3",
        },
    },
    { path: "test/link.cpp", tests: { check_link: "checkLinks" } },
    { path: "tdutils/test/HttpUrl.cpp", tests: { parse_url: "parseUrls" } },
];

type Token =
    | { kind: "string" | "char"; value: string; line: number }
    | { kind: "number"; value: number; line: number }
    | { kind: "name" | "punct"; value: string; line: number };

type Value =
    | { t: "str"; v: string }
    | { t: "num"; v: number }
    | { t: "bool"; v: boolean }
    | { t: "enum"; v: string }
    | { t: "list"; v: Value[] }
    | { t: "id"; v: string }
    | { t: "date"; date: number; flags: number };

type Entity = (string | number)[];
type Case = Record<string, unknown>;

class Unsupported extends Error {}

const SIMPLE_ESCAPES: Record<string, number> = {
    n: 10,
    r: 13,
    t: 9,
    "\\": 92,
    '"': 34,
    "'": 39,
    "0": 0,
    a: 7,
    b: 8,
    f: 12,
    v: 11,
    "?": 63,
};

function fetchText(url: string): Promise<string> {
    return new Promise((resolve, reject) => {
        https
            .get(url, { headers: { "User-Agent": "teleproto-entity-tests-harvester" } }, (res) => {
                if (res.statusCode !== 200) {
                    res.resume();
                    reject(new Error(`HTTP ${res.statusCode} for ${url}`));
                    return;
                }
                let data = "";
                res.setEncoding("utf8");
                res.on("data", (chunk: string) => (data += chunk));
                res.on("end", () => resolve(data));
            })
            .on("error", reject);
    });
}

function readLiteral(source: string, start: number, quote: string): { value: string; end: number } {
    const bytes: number[] = [];
    let i = start + 1;
    while (source[i] !== quote) {
        if (i >= source.length || source[i] === "\n") throw new Error(`Unterminated literal at ${start}`);
        if (source[i] !== "\\") {
            const char = String.fromCodePoint(source.codePointAt(i)!);
            bytes.push(...Buffer.from(char, "utf8"));
            i += char.length;
            continue;
        }
        const next = source[i + 1];
        if (next === "u" || next === "U") {
            const digits = next === "u" ? 4 : 8;
            bytes.push(...Buffer.from(String.fromCodePoint(parseInt(source.slice(i + 2, i + 2 + digits), 16)), "utf8"));
            i += 2 + digits;
        } else if (next === "x") {
            const hex = /^[0-9a-fA-F]+/.exec(source.slice(i + 2))![0];
            bytes.push(parseInt(hex, 16));
            i += 2 + hex.length;
        } else if (/[0-7]/.test(next) && /[0-7]/.test(source[i + 2] ?? "")) {
            const octal = /^[0-7]{1,3}/.exec(source.slice(i + 1))![0];
            bytes.push(parseInt(octal, 8));
            i += 1 + octal.length;
        } else if (next in SIMPLE_ESCAPES) {
            bytes.push(SIMPLE_ESCAPES[next]);
            i += 2;
        } else {
            throw new Error(`Unknown escape \\${next} at ${i}`);
        }
    }
    return { value: new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bytes)), end: i + 1 };
}

function tokenize(source: string): Token[] {
    const tokens: Token[] = [];
    let line = 1;
    let i = 0;
    while (i < source.length) {
        const c = source[i];
        if (c === "\n") {
            line++;
            i++;
        } else if (/\s/.test(c)) {
            i++;
        } else if (source.startsWith("//", i)) {
            while (i < source.length && source[i] !== "\n") i++;
        } else if (source.startsWith("/*", i)) {
            const end = source.indexOf("*/", i + 2);
            line += source.slice(i, end).split("\n").length - 1;
            i = end + 2;
        } else if (c === '"' || c === "'" || source.startsWith('u8"', i)) {
            const quote = c === "'" ? "'" : '"';
            const literal = readLiteral(source, c === "u" ? i + 2 : i, quote);
            tokens.push({ kind: quote === "'" ? "char" : "string", value: literal.value, line });
            i = literal.end;
        } else if (/[0-9]/.test(c)) {
            const digits = /^[0-9]+/.exec(source.slice(i))![0];
            tokens.push({ kind: "number", value: Number(digits), line });
            i += digits.length;
        } else if (/[A-Za-z_]/.test(c)) {
            const name = /^[A-Za-z_][A-Za-z0-9_]*(?:::[A-Za-z_][A-Za-z0-9_]*)*/.exec(source.slice(i))![0];
            tokens.push({ kind: "name", value: name, line });
            i += name.length;
        } else {
            const punct = source.startsWith("<<", i) ? "<<" : c;
            tokens.push({ kind: "punct", value: punct, line });
            i += punct.length;
        }
    }
    return tokens;
}

class Reader {
    private pos: number;

    constructor(
        private readonly tokens: Token[],
        start: number,
        private readonly vars: Map<string, Value>
    ) {
        this.pos = start;
    }

    get position(): number {
        return this.pos;
    }

    peek(): Token | undefined {
        return this.tokens[this.pos];
    }

    is(value: string): boolean {
        const token = this.peek();
        return !!token && (token.kind === "punct" || token.kind === "name") && token.value === value;
    }

    expect(value: string): void {
        const token = this.next();
        if ((token.kind !== "punct" && token.kind !== "name") || token.value !== value) {
            throw new Unsupported(`Expected "${value}" at line ${token.line}`);
        }
    }

    expression(): Value {
        let value = this.primary();
        while (this.is("+") || this.is("-")) {
            const operator = this.next().value;
            const right = this.primary();
            if (value.t === "num" && right.t === "num") {
                value = { t: "num", v: operator === "+" ? value.v + right.v : value.v - right.v };
            } else if (operator === "+" && value.t === "str" && right.t === "str") {
                value = { t: "str", v: value.v + right.v };
            } else {
                throw new Unsupported(`Unsupported "${operator}" at line ${this.peek()?.line}`);
            }
        }
        if (this.is("<<")) throw new Unsupported(`Stream expression at line ${this.peek()?.line}`);
        return value;
    }

    private next(): Token {
        const token = this.tokens[this.pos++];
        if (!token) throw new Error("Unexpected end of input");
        return token;
    }

    private number(): number {
        const token = this.next();
        if (token.kind !== "number") throw new Unsupported(`Expected a number at line ${token.line}`);
        return token.value;
    }

    private int64Cast(): string {
        this.expect("(");
        this.expect("static_cast");
        this.expect("<");
        this.expect("td::int64");
        this.expect(">");
        this.expect("(");
        const id = this.number();
        this.expect(")");
        this.expect(")");
        return String(id);
    }

    private primary(): Value {
        const token = this.next();
        switch (token.kind) {
            case "string": {
                let value = token.value;
                while (this.peek()?.kind === "string") value += this.next().value;
                return { t: "str", v: value };
            }
            case "char":
                return { t: "str", v: token.value };
            case "number":
                return { t: "num", v: token.value };
        }
        if (token.kind === "punct") {
            if (token.value === "-") return { t: "num", v: -this.number() };
            if (token.value !== "{") throw new Unsupported(`Unexpected "${token.value}" at line ${token.line}`);
            const items: Value[] = [];
            while (!this.is("}")) {
                items.push(this.expression());
                if (!this.is("}")) this.expect(",");
            }
            this.expect("}");
            return { t: "list", v: items };
        }
        switch (token.value) {
            case "true":
            case "false":
                return { t: "bool", v: token.value === "true" };
            case "td::UserId":
            case "td::CustomEmojiId":
                return { t: "id", v: this.int64Cast() };
            case "td::FormattedDate": {
                this.expect("{");
                const date = this.number();
                this.expect(",");
                const flags = this.number();
                this.expect("}");
                return { t: "date", date, flags };
            }
            case "td::vector":
                this.expect("<");
                this.expect("td::MessageEntity");
                this.expect(">");
                this.expect("(");
                this.expect(")");
                return { t: "list", v: [] };
            case "td::string": {
                this.expect("(");
                const count = this.number();
                this.expect(",");
                const char = this.next();
                if (char.kind !== "char") throw new Unsupported(`Expected a character at line ${char.line}`);
                this.expect(")");
                return { t: "str", v: char.value.repeat(count) };
            }
        }
        if (token.value.startsWith("td::MessageEntity::Type::")) {
            return { t: "enum", v: token.value.slice("td::MessageEntity::Type::".length) };
        }
        const resolved = this.vars.get(token.value);
        if (resolved) return resolved;
        throw new Unsupported(`Unsupported expression "${token.value}" at line ${token.line}`);
    }
}

function testBody(tokens: Token[], name: string): [number, number] {
    for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        if (t.kind === "name" && t.value === "TEST" && tokens[i + 4]?.kind === "name" && tokens[i + 4].value === name) {
            let depth = 0;
            for (let j = i + 6; j < tokens.length; j++) {
                const token = tokens[j];
                if (token.kind !== "punct") continue;
                if (token.value === "{") depth++;
                if (token.value === "}" && --depth === 0) return [i + 7, j];
            }
        }
    }
    throw new Error(`TEST(*, ${name}) not found`);
}

function str(value: Value | undefined, line: number): string {
    if (value?.t !== "str") throw new Unsupported(`Expected a string at line ${line}`);
    return value.v;
}

function strings(value: Value | undefined, line: number): string[] {
    if (value?.t !== "list") throw new Unsupported(`Expected a list at line ${line}`);
    return value.v.map((item) => str(item, line));
}

function pairs(value: Value | undefined, line: number): [string, number][] {
    if (value?.t !== "list") throw new Unsupported(`Expected a list at line ${line}`);
    return value.v.map((item) => {
        if (item.t !== "list" || item.v.length !== 2 || item.v[1].t !== "num") throw new Unsupported(`Bad pair at line ${line}`);
        return [str(item.v[0], line), item.v[1].v];
    });
}

function bool(value: Value | undefined, line: number): boolean | undefined {
    if (value === undefined) return undefined;
    if (value.t !== "bool") throw new Unsupported(`Expected a boolean at line ${line}`);
    return value.v;
}

function entities(value: Value | undefined, line: number): Entity[] {
    if (value?.t !== "list") throw new Unsupported(`Expected entities at line ${line}`);
    return value.v.map((item) => {
        if (item.t !== "list") throw new Unsupported(`Expected an entity at line ${line}`);
        const [a, b, c, d] = item.v;
        if (a?.t === "num" && b?.t === "num" && c?.t === "id") return ["MentionName", a.v, b.v, c.v];
        if (a?.t !== "enum" || b?.t !== "num" || c?.t !== "num") throw new Unsupported(`Bad entity at line ${line}`);
        if (!d) return [a.v, b.v, c.v];
        if (d.t === "str" || d.t === "id") return [a.v, b.v, c.v, d.v];
        if (d.t === "date") return [a.v, b.v, c.v, d.date, d.flags];
        throw new Unsupported(`Bad entity argument at line ${line}`);
    });
}

function convert(call: string, args: Value[], line: number): Case {
    switch (call) {
        case "check_mention":
        case "check_bot_command":
        case "check_hashtag":
        case "check_cashtag":
        case "check_bank_card_number":
        case "check_ton_address":
        case "check_tg_url":
            return { line, text: str(args[0], line), found: strings(args[1], line) };
        case "check_media_timestamp":
            return { line, text: str(args[0], line), found: pairs(args[1], line) };
        case "check_is_email_address":
            return { line, text: str(args[0], line), valid: bool(args[1], line) };
        case "check_url":
            return {
                line,
                text: str(args[0], line),
                urls: strings(args[1], line),
                emails: args[2] ? strings(args[2], line) : [],
            };
        case "check_parse_html":
        case "check_parse_markdown": {
            const key = call === "check_parse_html" ? "html" : "markdown";
            if (args.length === 2) return { line, [key]: str(args[0], line), error: str(args[1], line) };
            return { line, [key]: str(args[0], line), text: str(args[1], line), entities: entities(args[2], line) };
        }
        case "check_parse_markdown_v3": {
            const [source, ...rest] = args;
            const input = rest[0]?.t === "list" ? rest.shift() : undefined;
            const [text, result, fix] = rest;
            return {
                line,
                markdown: str(source, line),
                ...(input ? { entities: entities(input, line) } : {}),
                text: str(text, line),
                resultEntities: entities(result, line),
                ...(bool(fix, line) ? { fix: true } : {}),
            };
        }
        case "check_link":
            return { line, url: str(args[0], line), expected: str(args[1], line) };
        case "test_parse_url": {
            if (args.length === 2) return { line, url: str(args[0], line), error: str(args[1], line) };
            const [, userinfo, host, ipv6, specifiedPort, port] = args;
            if (specifiedPort?.t !== "num" || port?.t !== "num") throw new Unsupported(`Bad test_parse_url at line ${line}`);
            return {
                line,
                url: str(args[0], line),
                userinfo: str(userinfo, line),
                host: str(host, line),
                ipv6: bool(ipv6, line),
                specifiedPort: specifiedPort.v,
                port: port.v,
            };
        }
        case "check_get_markdown_v3":
            return {
                line,
                text: str(args[2], line),
                entities: entities(args[3], line),
                markdown: str(args[0], line),
                markdownEntities: entities(args[1], line),
            };
    }
    throw new Unsupported(`Unknown check ${call} at line ${line}`);
}

function declaration(tokens: Token[], i: number): { name: string; start: number } | undefined {
    const t = tokens[i];
    if (t.kind !== "name") return undefined;
    const name = (offset: number) => {
        const token = tokens[i + offset];
        return token?.kind === "name" ? token.value : undefined;
    };
    const punct = (offset: number, value: string) => {
        const token = tokens[i + offset];
        return token?.kind === "punct" && token.value === value;
    };
    if (t.value === "td::string" && name(1) && punct(2, "=")) return { name: name(1)!, start: i + 3 };
    if (t.value === "td::vector" && punct(1, "<") && name(2) === "td::string" && punct(3, ">") && name(4) && punct(5, "=")) {
        return { name: name(4)!, start: i + 6 };
    }
    return undefined;
}

function harvest(tokens: Token[], name: string, skipped: string[]): { cases: Case[]; lists: Record<string, string[]> } {
    const [start, end] = testBody(tokens, name);
    const vars = new Map<string, Value>();
    const lists: Record<string, string[]> = {};
    const cases: Case[] = [];
    for (let i = start; i < end; i++) {
        const t = tokens[i];
        const declared = declaration(tokens, i);
        if (declared) {
            const reader = new Reader(tokens, declared.start, vars);
            try {
                const value = reader.expression();
                if (reader.is(";")) {
                    vars.set(declared.name, value);
                    if (value.t === "list") lists[declared.name] = strings(value, t.line);
                    i = reader.position;
                }
            } catch (error) {
                if (!(error instanceof Unsupported)) throw error;
            }
            continue;
        }
        const after = tokens[i + 1];
        if (t.kind !== "name" || !/^(check|test)_/.test(t.value) || after?.kind !== "punct" || after.value !== "(") continue;
        const reader = new Reader(tokens, i + 2, vars);
        try {
            const args: Value[] = [];
            while (!reader.is(")")) {
                args.push(reader.expression());
                if (!reader.is(")")) reader.expect(",");
            }
            reader.expect(")");
            reader.expect(";");
            cases.push(convert(t.value, args, t.line));
            i = reader.position - 1;
        } catch (error) {
            if (!(error instanceof Unsupported)) throw error;
            skipped.push(`${name}: line ${t.line}: ${error.message}`);
        }
    }
    return { cases, lists };
}

function serialize(data: Record<string, unknown>): string {
    const lines = ["{"];
    const keys = Object.keys(data);
    keys.forEach((key, index) => {
        const value = data[key];
        const comma = index < keys.length - 1 ? "," : "";
        if (!Array.isArray(value)) {
            lines.push(`    ${JSON.stringify(key)}: ${JSON.stringify(value)}${comma}`);
            return;
        }
        lines.push(`    ${JSON.stringify(key)}: [`);
        value.forEach((item, i) => lines.push(`        ${JSON.stringify(item)}${i < value.length - 1 ? "," : ""}`));
        lines.push(`    ]${comma}`);
    });
    lines.push("}");
    return lines.join("\n") + "\n";
}

async function main() {
    const localDir = process.argv[2];
    const skipped: string[] = [];
    const data: Record<string, unknown> = {
        sources: SOURCES.map((source) => `https://github.com/tdlib/td/blob/${COMMIT}/${source.path}`),
    };
    const counts: string[] = [];
    for (const source of SOURCES) {
        const text = localDir
            ? fs.readFileSync(path.join(localDir, source.path.replace(/\//g, "_")), "utf8")
            : await fetchText(`https://raw.githubusercontent.com/tdlib/td/${COMMIT}/${source.path}`);
        const tokens = tokenize(text);
        for (const [name, key] of Object.entries(source.tests)) {
            const { cases, lists } = harvest(tokens, name, skipped);
            data[key] = cases;
            if (Object.keys(lists).length) data[`${key}Lists`] = lists;
            counts.push(`${name} ${cases.length}`);
        }
    }
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, serialize(data));
    console.log(`${counts.join(", ")} -> ${path.relative(process.cwd(), OUT)}`);
    for (const line of skipped) console.log(`skipped ${line}`);
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
