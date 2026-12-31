import type * as browser from "./browser";
import type { Implements } from "../implements";
import * as platform from "#platform/storage";
import type { StorageOpener } from "./types";

export type * from "./types";

const implementation: StorageOpener = platform;

export type BrowserImplementation = Implements<StorageOpener, typeof browser>;

export const { open } = implementation;
