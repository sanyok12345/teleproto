import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { errorClassName, isRenamed } from "./errorClasses";

interface KnownErrors {
    errors: Record<string, Record<string, string[]>>;
    descriptions: Record<string, string>;
}

interface ErrorDefinition {
    name: string;
    className: string;
    baseClass: string;
    description: string;
    param?: string;
}

const BASE_CLASSES: Record<number, string> = {
    303: "InvalidDCError",
    400: "BadRequestError",
    401: "UnauthorizedError",
    403: "ForbiddenError",
    404: "NotFoundError",
    406: "AuthKeyError",
    420: "FloodError",
    500: "ServerError",
    503: "TimedOutError",
};

const PARAMS: Record<string, string> = {
    "FLOOD_WAIT_%d": "seconds",
    "SLOWMODE_WAIT_%d": "seconds",
    "FLOOD_PREMIUM_WAIT_%d": "seconds",
    "TAKEOUT_INIT_DELAY_%d": "seconds",
    "FLOOD_TEST_PHONE_WAIT_%d": "seconds",
    "USER_MIGRATE_%d": "newDc",
    "PHONE_MIGRATE_%d": "newDc",
    "NETWORK_MIGRATE_%d": "newDc",
    "STATS_MIGRATE_%d": "newDc",
    "FILE_MIGRATE_%d": "newDc",
    "EMAIL_UNCONFIRMED_%d": "codeLength",
};

const UNLISTED_ERRORS = [
    {
        name: "ANONYMOUS_REACTIONS_DISABLED",
        code: 403,
        description: "Sorry, anonymous administrators cannot leave reactions or participate in polls.",
    },
    {
        name: "FLOOD_TEST_PHONE_WAIT_%d",
        code: 420,
        description: "A wait of %d seconds is required in the test servers before repeating the action.",
    },
];

const HEAD = `/* eslint-disable */
import {
${["RPCError", ...Object.values(BASE_CLASSES)].map((name) => `    ${name},`).join("\n")}
} from "./RPCBaseErrors";

export interface ErrorArgs {
    request: any;
    capture?: number | null;
}
`;

function readDefinitions(): ErrorDefinition[] {
    const file = resolve(__dirname, "static/errors/errors.json");
    const { errors, descriptions }: KnownErrors = JSON.parse(readFileSync(file, "utf8"));
    const definitions = new Map<string, ErrorDefinition>();
    const add = (name: string, code: number, description = name) => {
        if (definitions.has(name)) return;
        const baseClass = BASE_CLASSES[code] ?? "RPCError";
        const param = name.includes("%d") ? PARAMS[name] ?? "value" : undefined;
        definitions.set(name, { name, className: errorClassName(name), baseClass, description, param });
    };
    for (const [code, names] of Object.entries(errors)) {
        for (const name of Object.keys(names)) add(name, Math.abs(Number(code)), descriptions[name] || unlistedDescription(name));
    }
    for (const { name, code, description } of UNLISTED_ERRORS) add(name, code, descriptions[name] || description);
    return [...definitions.values()];
}

function unlistedDescription(name: string): string | undefined {
    return UNLISTED_ERRORS.find((error) => error.name === name)?.description;
}

function groupByClass(definitions: ErrorDefinition[]): ErrorDefinition[][] {
    const groups = new Map<string, ErrorDefinition[]>();
    for (const definition of definitions) {
        const group = groups.get(definition.className);
        if (group) group.push(definition);
        else groups.set(definition.className, [definition]);
    }
    return [...groups.values()];
}

function mainErrorOf(group: ErrorDefinition[]): ErrorDefinition {
    const namesakes = group.filter(({ name }) => !isRenamed(name));
    const candidates = namesakes.length ? namesakes : group;
    return candidates.find(({ param }) => param) ?? candidates[0];
}

function renderClass(definition: ErrorDefinition): string {
    const { name, className, baseClass, description, param } = definition;
    const comment = description.replace(/\*\//g, "*\\/").replace(/(^|\s)@(?=\w)/g, "$1\\@");
    const head = [`/** ${comment} */`, `export class ${className} extends ${baseClass} {`];
    const field = param && [`    public ${param}: number;`, ""];
    const body = [
        "    constructor(args: ErrorArgs) {",
        param && `        const ${param} = Number(args.capture || 0);`,
        `        const message = ${renderMessage(description, param)} + RPCError._fmtRequest(args.request);`,
        "        super(message, args.request);",
        "        this.message = message;",
        param ? `        this.${param} = ${param};` : `        this.errorMessage = ${JSON.stringify(name)};`,
        "    }",
        "}",
        "",
    ];
    return [...head, ...(field || []), ...body].filter((line) => line !== undefined).join("\n");
}

function renderMessage(description: string, param?: string): string {
    const parts = param ? description.split("%d") : [description];
    return parts.map((part) => JSON.stringify(part)).join(` + ${param} + `);
}

function renderTables(definitions: ErrorDefinition[]): string {
    const exact = definitions.filter(({ param }) => !param).map(({ name, className }) => `    [${JSON.stringify(name)}, ${className}],`);
    const withParam = definitions.filter(({ param }) => param).map(({ name, className }) => `    [/^${name.replaceAll("%d", "(\\d+)")}$/, ${className}],`);
    const bases = Object.entries(BASE_CLASSES).map(([code, name]) => `    [${code}, ${name}],`);
    return `
export const rpcErrorsDict: Map<string, any> = new Map<string, any>([
${exact.join("\n")}
]);

export const rpcErrorsRe: Map<RegExp, any> = new Map<RegExp, any>([
${withParam.join("\n")}
]);

export const rpcErrorRe = rpcErrorsRe;

export const baseErrors: Map<number, any> = new Map<number, any>([
${bases.join("\n")}
]);
`;
}

const groups = groupByClass(readDefinitions());
const classes = groups.map((group) => renderClass(mainErrorOf(group)));
writeFileSync(resolve(__dirname, "../teleproto/errors/RPCErrorList.ts"), `${HEAD}\n${classes.join("\n")}\n${renderTables(groups.flat())}`);
console.log(`Generated ${classes.length} error classes`);
