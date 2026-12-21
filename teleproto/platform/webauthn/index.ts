import type * as browser from "./browser";
import type { Implements } from "../implements";
import * as platform from "#platform/webauthn";
import type { WebAuthn } from "./types";

export type * from "./types";

const implementation: WebAuthn = platform;

export type BrowserImplementation = Implements<WebAuthn, typeof browser>;

export const { available, getAssertion, createCredential } = implementation;
