import type { TlDefinition } from "../parser";
import type { InputTypes } from "./inputs";
import { argNamesOf, groupByNamespace, lowerFirst, methodKeyOf, methodPrefixOf, resultType } from "./names";

export interface ErrorMeta {
    byMethod: Record<string, Array<{ cls: string; desc: string }>>;
    userOnly: Set<string>;
    botOnly: Set<string>;
    business: Set<string>;
}

export interface MethodDocs {
    summary: string;
    params: Record<string, string>;
}

export type DocsMap = Record<string, MethodDocs>;

export interface FacadeInput {
    functions: TlDefinition[];
    errors: ErrorMeta;
    docs: DocsMap;
    inputs: InputTypes;
}

const CALL_TYPES = `export interface ApiCallOptions {
    /** Route this single call to a specific DC. */
    dcId?: number;
    /** Stops waiting and retrying; an already sent request may still execute. */
    abortSignal?: AbortSignal;
    /** Per-call FLOOD_WAIT threshold in seconds; does not change client defaults. */
    floodSleepThreshold?: number;
    /** Total call deadline in milliseconds, including resolution and retries. */
    timeout?: number;
    /** Retries after the initial attempt; defaults to the client retry policy. */
    maxRetryCount?: number;
  }

  /** Integer inputs; numbers must be safe integers. */
  export type LongInput = BigInteger | bigint | number;

  /** A user reference resolved before sending the request. */
  export type UserInput = string | LongInput | Api.TypeUser | Api.PeerUser
    | Api.InputPeerUser | Api.InputPeerUserFromMessage | Api.InputPeerSelf | Api.InputPeerEmpty;
  /** A channel or community reference resolved before sending the request. */
  export type ChannelInput = string | LongInput | Api.Channel | Api.ChannelForbidden
    | Api.Community | Api.CommunityForbidden | Api.PeerChannel
    | Api.InputPeerChannel | Api.InputPeerChannelFromMessage;`;

const READONLY_TYPE = `  /** Accepts readonly vectors and native integers while preserving mutable parameter types. */
  export type ReadonlyInput<T> = T extends BigInteger ? LongInput
    : T extends { classType: string } | Buffer | Date | Function ? T
    : T extends readonly (infer V)[] ? ReadonlyArray<ReadonlyInput<V>>
    : T extends object ? { [K in keyof T]: ReadonlyInput<T[K]> } : T;`;

const REQUEST_TYPES = `  /** A discriminated raw request, including nested query wrappers. */
  export type RawRequest = RawRequestMap[keyof RawRequestMap];
  /** Rejects extra request fields, including those inside query wrappers. */
  export type CheckedRequest<R> = R extends AnyRequest ? unknown
    : R extends { _: infer K extends keyof RawRequestMap }
      ? Record<Exclude<keyof R, keyof RawRequestMap[K]>, never>
        & (R extends { query: infer Q } ? { query: CheckedRequest<Q> } : unknown)
      : never;`;

const FACADE_HEAD = `  /**
   * Typed 1:1 facade over the raw MTProto methods.
   *
   * \`client.api.<namespace>.<method>(params, opts?)\` — no \`new\`, no manual
   * \`invoke\`, full autocomplete and strict typing straight from the schema.
   * Per-method params live in \`<Method>Params\`; throwable errors in
   * \`<Method>Errors\`.
   */
  export interface ApiFacade {
    /** Invokes a typed raw request object or an existing request instance. */
    call<R extends { _: keyof RawRequestMap }>(request: R & RawRequestMap[R["_"]] & CheckedRequest<R>, opts?: ApiCallOptions): Promise<ApiResult<R>>;
    call<R extends AnyRequest>(request: R, opts?: ApiCallOptions): Promise<R["__response"]>;
    call<R extends { _: keyof RawRequestMap } | { classType: "request"; __response: unknown }>(
      request: R & (R extends { _: infer K extends keyof RawRequestMap } ? RawRequestMap[K] & CheckedRequest<R> : R extends AnyRequest ? unknown : never),
      opts?: ApiCallOptions,
    ): Promise<ApiResult<R>>;`;

export function renderApiFacade(input: FacadeInput): string {
    const { functions, inputs } = input;
    return [
        CALL_TYPES,
        renderParams(input),
        READONLY_TYPE,
        `${renderRequestMap(functions)}\n${renderResultMap(functions)}\n${REQUEST_TYPES}\n${renderApiResult(functions)}`,
        renderErrorUnions(input),
        inputs.renderShapes(),
        `${FACADE_HEAD}\n    ${renderMethods(input)}\n  }`,
    ].join("\n\n");
}

function renderParams({ functions, docs, inputs }: FacadeInput): string {
    const withArgs = functions.filter((method) => argNamesOf(method).length);
    const interfaces = withArgs.map((method) => {
        const descriptions = docs[methodKeyOf(method)]?.params ?? {};
        const fields = argNamesOf(method).map((name) => {
            const description = descriptions[name] ? `    /** ${inComment(descriptions[name])} */\n` : "";
            return `${description}    ${inputs.renderArg(name, method.argsConfig[name])};`;
        });
        return `  export interface ${methodPrefixOf(method)}Params {\n${fields.join("\n")}\n  }`;
    });
    return interfaces.join("\n");
}

function renderRequestMap(functions: TlDefinition[]): string {
    const entries = functions.map((method) => {
        const key = methodKeyOf(method);
        const params = argNamesOf(method).length ? ` & ReadonlyInput<${methodPrefixOf(method)}Params>` : "";
        return `    "${key}": { _: "${key}" }${params};`;
    });
    return `  export interface RawRequestMap {\n${entries.join("\n")}\n  }`;
}

function renderResultMap(functions: TlDefinition[]): string {
    const entries = functions.map((method) => `    "${methodKeyOf(method)}": ${resultType(method.result)};`);
    return `  export interface RawResultMap {\n${entries.join("\n")}\n  }`;
}

function renderApiResult(functions: TlDefinition[]): string {
    const wrappers = functions.filter(({ result }) => result === "X").map((method) => `"${methodKeyOf(method)}"`);
    return `  /** Result inferred from a raw request or an existing request instance. */
  export type ApiResult<R> = R extends { _: ${wrappers.join(" | ")}; query: infer Q } ? ApiResult<Q>
    : R extends { __response: infer T } ? T
    : R extends { _: infer K extends keyof RawResultMap } ? RawResultMap[K] : never;`;
}

function renderErrorUnions({ functions, errors }: FacadeInput): string {
    const withErrors = functions.filter((method) => errors.byMethod[methodKeyOf(method)]?.length);
    const unions = withErrors.map((method) => {
        const classes = errors.byMethod[methodKeyOf(method)].map(({ cls }) => `RpcErrors.${cls}`);
        return `  export type ${methodPrefixOf(method)}Errors = ${classes.join(" | ")};`;
    });
    return unions.join("\n");
}

function renderMethods(input: FacadeInput): string {
    const { _: rootMethods = [], ...namespaces } = groupByNamespace(input.functions);
    const render = (methods: TlDefinition[], indent: string) => methods.map((method) => renderMethod(method, indent, input)).join(`\n${indent}`);
    const groups = Object.entries(namespaces).map(([namespace, methods]) => `    ${namespace}: {\n      ${render(methods, "      ")}\n    };`);
    return `${render(rootMethods, "    ")}\n${groups.join("\n")}`;
}

function renderMethod(method: TlDefinition, indent: string, input: FacadeInput): string {
    const { result, argsConfig } = method;
    const isWrapper = result === "X" && "query" in argsConfig;
    const generic = isWrapper ? "<Q extends RawRequest | AnyRequest>" : "";
    const returns = isWrapper ? "ApiResult<Q>" : resultType(result);
    return `${renderComment(method, indent, input)}\n${indent}${lowerFirst(method.name)}${generic}(${renderParameters(method, isWrapper)}): Promise<${returns}>;`;
}

function renderParameters(method: TlDefinition, isWrapper: boolean): string {
    const names = argNamesOf(method);
    if (!names.length) return "opts?: ApiCallOptions";
    const params = `${methodPrefixOf(method)}Params`;
    const type = isWrapper ? `ReadonlyInput<Omit<${params}, "query">> & { query: Q & CheckedRequest<Q> }` : `ReadonlyInput<${params}>`;
    const mark = names.every((name) => method.argsConfig[name].isFlag) ? "?" : "";
    return `params${mark}: ${type}, opts?: ApiCallOptions`;
}

function renderComment(method: TlDefinition, indent: string, { errors, docs }: FacadeInput): string {
    const key = methodKeyOf(method);
    const remarks = [
        errors.userOnly.has(key) && "user-only (bots rejected)",
        errors.botOnly.has(key) && "bots-only",
        errors.business.has(key) && "works over a business connection",
    ].filter(Boolean);
    const lines = [
        docs[key]?.summary && inComment(docs[key].summary),
        remarks.length && `@remarks ${remarks.join(" · ")}`,
        `@see https://core.telegram.org/method/${key}`,
        errors.byMethod[key]?.length && `@throws {${methodPrefixOf(method)}Errors}`,
    ].filter(Boolean);
    return `/**\n${lines.map((line) => `${indent} * ${line}`).join("\n")}\n${indent} */`;
}

function inComment(text: string): string {
    return text.replace(/\*\//g, "*\\/").trim();
}
